/* 自定义BGA扇出 - 沙箱入口（Task 7：把预览出的扇出真正写到 PCB 上）
 * 可重入：每次触发都会重新执行整个文件，顶层只放常量与函数声明，不放副作用。
 * 沙箱禁止 document / window / fetch / eval / Function / localStorage；一切走 eda.*。
 * 弹窗（iframe/fanout.html）只能通过 eda.__bgaFanout 读写状态、经 __bgaFanout.actions
 * 回调本文件的函数；顶层函数不会暴露到 script space 上。
 */

var BGA = {
  // 版本号必须和 extension.json 的 version 同步：诊断信息里要报出来，
  // 用户反馈"还是打不开"时先确认他装的到底是哪一版。
  version: '0.4.2',
  iframeId: 'bgaFanout',
  html: '/iframe/fanout.html',
  width: 1250,   // 两列侧栏 698（参数 244 + 网络选择 405）+ 画布 552
  height: 660,
  // 每次平台调用的超时兜底（ms）。真机上窗口销毁后 showIFrame 可能永不 settle，
  // 没有它整条开窗链会挂死，"点菜单毫无反应"就是这么来的。
  frameTimeout: 800,
  uuid: '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b',
  aliveKey: '__bgaFanoutAlive',
  stateKey: '__bgaFanout',
  aliveTtl: 2000
};

var BGA_DEFAULTS = {
  viaDrill: 0.2,
  viaDiameter: 0.4,
  trackWidth: 0.15,
  clearance: 0.15,
  direction: 'ne',
  skipPower: true,
  skipNC: true,
  allowSkipConflict: false
};

/* ---------------- 写入图元用的常量（Task 7） ----------------
 * 过孔/短线要传"层 id"。官方文档给的是数字，但具体哪一层是顶层**没有在真机验证**
 * （0.2.0 只在真机上验到弹窗、拾取、预览）。真机写入后如果孔没出现在顶层铜箔上，
 * 只改 BGA_TOP_LAYER 这一处，别去改调用点。
 */
var BGA_TOP_LAYER = 1;

// 紧焊盘阈值（mm）：到最近邻焊盘的中心距 ≤ 它 → 只做盘中孔，写入前由用户确认。
var BGA_TIGHT_PITCH = 0.4;

// 一批并发写多少条。几百个球一条条 await 会慢到用户以为卡死；一次全发又会压垮
// 客户端。10 条一批是"够快 + 单条失败还能各自记账"的折中。
var BGA_WRITE_BATCH = 10;

/* 过孔规则检查用的环宽（0.2.6）：孔径上限 = 盘径几何上限 − 2×环宽。
 * 盘中孔自己的尺寸规则（环宽、阻焊桥、孔边距、板厂下限）在 geometry.js 的 GEO_VIP_RULES 里，
 * 由 bgaConvergeVipParams / bgaUpdatePlanWarning 统一调用。 */
var BGA_VIP_RING = 0.05;

/* 自建撤销（0.2.3）。平台没有事务/命令组 API，apply 写出去的每个图元都是独立的
 * undo 步骤（实测 380 孔 + 380 线要按 760 次 Ctrl+Z）。因此由扩展记住"最近一次
 * 扇出创建了哪些图元"，再批量 delete 撤掉。
 * 每次 apply 的 id 总数有上限；applyHistory 最多留 5 次更早的应用，连点「撤销」可以一批批往回撤。 */
var BGA_MAX_UNDO_IDS = 5000;
var BGA_MAX_UNDO_APPLIES = 5;

function bgaState() {
  if (!eda[BGA.stateKey]) {
    eda[BGA.stateKey] = {
      phase: 'idle',
      component: null,
      pads: [],
      array: null,
      // 计划是纯派生数据：参数 / 网络清单 / 器件任一变化都整份重算。
      plan: null,
      // 计划怎么来的：'array'（规则阵列）/ 'loose'（焊盘不在规则网格上，逐球避让）。
      planMode: 'array',
      // 封装的丝印 / 装配层外框（已换算到板坐标，mm）：[{ kind: 'line'|'fill', layer, width, pts }]。
      outline: [],
      outlineTexts: [],
      outlineInfo: null,
      // 正在读封装外框：弹窗据此显示转圈。
      outlineLoading: false,
      // 最近一次 apply 写出的图元 id（自建撤销用）。null = 没有可撤销的扇出。
      lastApply: null,
      // 更早几次 apply 的清单（新的在最后）；lastApply 撤完就露出最后一条。
      applyHistory: [],
      // 已撤销、可以重做的批次（最近撤销的在最后）：{ items, params }。新的「应用」会清空它。
      redoStack: [],
      // 按网络选的过孔类型：只有选了盲埋孔的网络记在这里（'blind'），其余默认通孔。
      netViaType: {},
      // 按网络选的盲埋孔规则（哪两层）：没单独选的网络用默认规则 st.blindRuleName。
      netBlindRule: {},
      // 单颗焊盘的过孔类型 / 盲埋孔层（键是焊盘在 st.pads 里的序号）：
      // 只记用户在焊盘行上显式改过的，没记录的跟网络走。换器件清空。
      padViaType: {},
      padBlindRule: {},
      // 板子的盲埋孔规则（真机：config.Physics['Blind/Buried Via'].blindVia.table）与当前选中的那条规则名。
      blindRules: [],
      blindRuleName: '',
      // 板子的铜箔层数；读不到就是 null（判定时按"未知"处理）。
      layerCount: null,
      // 「一键生成盲埋孔规则」给出的方案（只出方案，写入由用户点按钮触发）。
      blindProposal: null,
      params: JSON.parse(JSON.stringify(BGA_DEFAULTS)),
      // 网络清单：netClasses 是分类结果（signal|power|ground|none），
      // allowedNets 是弹窗里勾选框的真实来源（net -> boolean）。
      // netsDirty 只记录"用户手动改过清单"这件事本身（供诊断/后续功能用）：
      // 0.3.2 起它**不再**挡住 skip* 开关 —— 那两个开关是整组批量操作，任何时候都生效。
      netClasses: {},
      allowedNets: null,
      // 单颗焊盘的勾选（键是焊盘在 st.pads 里的序号）：只记用户显式改过的，
      // 没有记录的焊盘跟网络清单走。只在同一次会话内有意义（换器件就清空）。
      allowedPads: {},
      netsDirty: false,
      // 设计规则（过孔）：viaRule 是给弹窗看的快照——raw 是规则里原样的半径（mil），
      // mm 是六项直径（mm）；另有 minDiaMm/minHoleMm 等旧别名。
      // ruleCheck 是本板几何能不能满足规则下限，ruleRoot 是平台返回的根配置对象
      // （不参与渲染，只在用户点「同步到设计规则」时原地改回去写）。
      viaRule: null,
      ruleCheck: null,
      ruleRoot: null,
      // 规则读取失败时的现场（0.3.1）：stage / api 形状 / 顶层键 / 候选路径 / 前 4000 字 JSON。
      // 只在 ok=false 时存在；读到规则就清空（null），不占常驻状态。
      ruleDebug: null,
      // 计划级别的软提示（盘中孔工艺、参数收敛、孔环溢出）。硬失败只写 error。
      warning: null,
      // 最近一次切到盘中孔时自动收敛的说明（空数组 = 这一轮没有收敛）。
      // 与 warning 分开存：warning 每次重算，收敛说明只在"真的改了参数"时才有。
      vipNotes: [],
      // 切进盘中孔之前的狗骨过孔参数（{ viaDiameter, viaDrill }）；切回狗骨方向时恢复。
      // null = 还没切过盘中孔。
      dogBoneVia: null,
      // 用户是否手动改过几何参数（孔径 / 盘径 / 线宽 / 间距 / 方向）。
      // false 时载入器件会自动套用推荐值；true 之后换器件不再自动套用。
      paramsDirty: false,
      // 当前器件的推荐参数（geoRecommend 的结果）；没有器件或识别不出方阵时为 null。
      recommend: null,
      // 拾取序号：每次开始 / 取消拾取都加一；结果返回时序号对不上就说明已被取消，丢弃。
      pickSeq: 0,
      error: null,
      revision: 0
    };
  }
  return eda[BGA.stateKey];
}

function bgaBump() {
  var st = bgaState();
  st.revision++;
}

function bgaToast(msg, type) {
  try { eda.sys_Message.showToastMessage(msg, type || 'info'); } catch (e) { /* 忽略 */ }
}

/* ---------------- 诊断：开窗失败必须留痕（0.1.2） ----------------
 * 现象：点 ✕ 关掉弹窗后再点菜单，窗口再也开不出来，用户只看到一句笼统的 toast，
 * 我们看不到"哪一步返回了什么"。做法：把 showIFrame / closeIFrame / openIFrame
 * 每次的返回值、错误消息与时间点记进 eda.__bgaFanout.diag（状态挂在 eda 上，
 * 文件重入也不丢），失败时按 stage 上报并把整份 JSON 写进 sys_Log；
 * 菜单「诊断信息」可随时把当前快照打出来。永远不在顶层建 diag。
 */
function bgaDiag() {
  var st = bgaState();
  if (!st.diag) { st.diag = {}; }
  return st.diag;
}

function bgaNow() {
  try { return Date.now(); } catch (e) { return 0; }
}

// 记录平台返回值用：undefined 必须显式写出来（"什么都没返回"和"返回 false"是两条线索），
// 循环引用 / 函数等 JSON.stringify 处理不了的值退化成 String(v)，绝不让记录本身再抛。
function bgaValStr(v) {
  if (v === undefined) { return 'undefined'; }
  try {
    var s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch (e) {
    return String(v);
  }
}

function bgaErrText(e) {
  if (e === undefined) { return 'undefined'; }
  if (e && e.message !== undefined) { return String(e.message); }
  return String(e);
}

function bgaClip(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// 统一失败出口：stage 标明是哪一步（api | call | reopen），detail 是记录到的序列。
// sys_Log 先落盘再看 toast 能不能弹——真机上 toast 可能被其它提示挤掉。
function bgaFailToast(stage, detail) {
  var msg = '打开窗口失败[' + stage + ']' + (detail ? '：' + detail : '');
  try { eda.sys_Log && eda.sys_Log.add && eda.sys_Log.add(msg); } catch (e) { /* 忽略 */ }
  bgaToast(msg, 'error');
}

function bgaLogDiag(tag, val) {
  try {
    if (eda.sys_Log && typeof eda.sys_Log.add === 'function') {
      eda.sys_Log.add(tag + '=' + bgaValStr(val));
    }
  } catch (e) { /* 忽略 */ }
}

function bgaFnOk(obj, name) {
  try { return !!(obj && typeof obj[name] === 'function'); } catch (e) { return false; }
}

// 平台 API 形状未验证：这里只回答"哪个函数在、哪个不在"，不调用。
function bgaIFrameApi() {
  var f = null;
  try { f = (typeof eda === 'undefined') ? null : eda.sys_IFrame; } catch (e) { f = null; }
  return {
    openIFrame: bgaFnOk(f, 'openIFrame'),
    showIFrame: bgaFnOk(f, 'showIFrame'),
    hideIFrame: bgaFnOk(f, 'hideIFrame'),
    closeIFrame: bgaFnOk(f, 'closeIFrame')
  };
}

// 把一轮开窗的记录压成一行：ok / fail / show / close / 每次 open（含错误消息）。
function bgaDiagSeq(d) {
  var bits = [];
  var or = function (v) { return (v === null || v === undefined) ? '未执行' : v; };
  bits.push('ok=' + (d.ok || '未成功'));
  if (d.fail) { bits.push('fail=' + d.fail); }
  if (d.timeout) { bits.push('timeout=' + d.timeout); }
  bits.push('show=' + or(d.show));
  bits.push('close=' + or(d.close));
  var opens = d.open || [];
  for (var i = 0; i < opens.length; i++) {
    var o = opens[i] || {};
    bits.push('open' + (i + 1) + '=' + (o.timeout ? 'timeout'
      : ((o.err === null || o.err === undefined) ? o.r : 'err:' + o.err)));
  }
  if (d.attempts) { bits.push('attempts=' + d.attempts); }
  return bits.join(' ');
}

function activate(eventName) {
  if (eventName === 'onEditorPcb') {
    bgaToast('自定义BGA扇出插件已就绪', 'success');
  }
}

/* 一行说清"规则为什么读不到"（0.3.1）：stage + 候选对象数量。
 * 例：no-candidate candidates=2（完整候选路径与前 4000 字 JSON 进 sys_Log）。
 * 真机上用户只要截这一行就能定位是接口没了还是结构变了。 */
function bgaRuleDiagText(st) {
  var d = (st && st.ruleDebug) ? st.ruleDebug : null;
  if (!d || !d.stage) {
    return (st && st.viaRule && st.viaRule.ok) ? 'ok' : 'none';
  }
  if (d.stage === 'ok') { return 'ok'; }
  var n = (d.candidates && d.candidates.length) ? d.candidates.length : 0;
  return d.stage + ' candidates=' + n;
}

/* 菜单「诊断信息」：把"现在到底有什么"报给用户。
 * toast 只放 ≤190 字的摘要（一条 toast 显示不下多行），完整内容进 sys_Log。
 * 这里刻意不调 bgaState()：只是看一眼，不能顺手把状态建出来。 */
function bgaDiagnose() {
  var edaType = (typeof eda === 'undefined') ? 'undefined' : typeof eda;
  var api = bgaIFrameApi();
  var st = null;
  try { st = eda[BGA.stateKey] || null; } catch (e) { st = null; }
  var fn = function (on) { return on ? 'fn' : '-'; };
  var hasPins = bgaFnOk(eda.pcb_PrimitiveComponent, 'getAllPinsByPrimitiveId');

  var parts = [];
  parts.push('v' + BGA.version);
  parts.push('eda=' + edaType);
  parts.push('IFrame[open:' + fn(api.openIFrame) + ' show:' + fn(api.showIFrame) +
    ' hide:' + fn(api.hideIFrame) + ' close:' + fn(api.closeIFrame) + ']');
  parts.push(st ? ('state:phase=' + st.phase + ' rev=' + st.revision) : 'state:无');
  if (st && st.diag) { parts.push('diag{' + bgaDiagSeq(st.diag) + '}'); }
  // 0.3.1：规则读取的结论（stage + 候选数量）。真机"六项全是—"就看这一段。
  var ruleText = st ? bgaRuleDiagText(st) : 'none';
  parts.push('rule:' + ruleText);
  parts.push('pcb_Event=' + (eda.pcb_Event ? '有' : '无'));
  parts.push('SelectControl=' + (eda.pcb_SelectControl ? '有' : '无'));
  parts.push('getAllPinsByPrimitiveId=' + fn(hasPins));

  var lines = [];
  lines.push('[bga-fanout] 诊断 v' + BGA.version);
  lines.push('eda=' + edaType + ' uuid=' + BGA.uuid);
  lines.push('sys_IFrame: openIFrame=' + fn(api.openIFrame) + ' showIFrame=' + fn(api.showIFrame) +
    ' hideIFrame=' + fn(api.hideIFrame) + ' closeIFrame=' + fn(api.closeIFrame));
  lines.push('eda.__bgaFanout: ' + (st ? ('存在 phase=' + st.phase + ' revision=' + st.revision) : '不存在'));
  lines.push('pcb_Event=' + (eda.pcb_Event ? '有' : '无') +
    ' pcb_SelectControl=' + (eda.pcb_SelectControl ? '有' : '无') +
    ' pcb_PrimitiveComponent.getAllPinsByPrimitiveId=' + fn(hasPins));
  lines.push('diag=' + bgaValStr(st ? st.diag : null));
  // 0.3.1：rule= 与 toast 里的 rule: 同源；完整 ruleDebug（含候选路径与 sample）只进日志，
  // 弹窗里不显示任何调试信息（读不到规则时整块规则区都收起来）。
  lines.push('rule=' + (st ? bgaRuleDiagText(st) : 'none'));
  if (st && st.ruleDebug) { lines.push('ruleDebug=' + bgaValStr(st.ruleDebug)); }

  try {
    if (eda.sys_Log && typeof eda.sys_Log.add === 'function') { eda.sys_Log.add(lines.join('\n')); }
  } catch (e) { /* 忽略 */ }
  bgaToast(bgaClip(parts.join(' '), 190), 'info');
}

function openFanoutDialog() {
  var st = bgaState();
  // actions 必须在窗口出现之前挂好：iframe 一打开就开始轮询并可能立刻点"选择器件"，
  // 晚一步挂就等于第一次点击静默丢失（iframe 只认 st.actions 里已有的函数）。
  bgaInstallActions();
  // 上一次会话可能留下一次性拾取监听（弹窗被关掉但监听还在），先清掉再开窗，
  // 否则用户下一次普通选中会被当成拾取，导致弹窗无故重开。
  bgaCancelPick();
  // 规则在开窗时读一次，弹窗里的"设计规则（过孔尺寸）"表格立刻有值。
  // 读失败只落 ok:false（界面显示"—"/禁用），不弹 toast、不 bump —— 开窗成功与否另有判据。
  try { bgaReadViaRule(); } catch (e0) { /* 忽略 */ }
  st.error = null;
  // 折叠后从菜单重新打开：窗口可能还停在"只有顶栏"的高度，show 之前先把高度改回
  // 全尺寸。顺序不能反 —— 先 show 会让用户看到"打开了却只有一个顶栏"。
  try { bgaResizeFrame({ height: BGA.height }); } catch (e1) { /* 改高度失败不影响开窗 */ }
  var pending;
  try {
    pending = bgaShowFrame();
  } catch (e) {
    // 沙箱里 sys_IFrame 可能整体缺失；此处必须收口，不能让菜单点击抛异常。
    bgaFailToast('call', bgaErrText(e));
    return;
  }
  pending.then(function () {
    bgaBump();
  }, function () {
    /* 失败提示已由 bgaShowFrame 按 stage 发出（完整序列也进了 sys_Log），
       这里不再重复 toast，也不 bump：没开出来就不能当成一次刷新。 */
  });
}

// 平台 API 形状未验证：可能同步抛、可能返回裸 boolean、可能整体缺失。
// 一律先归一化成 promise，后续只跟 promise 打交道。
function bgaAsPromise(fn) {
  try {
    return Promise.resolve(fn());
  } catch (e) {
    return Promise.reject(e);
  }
}

function bgaWait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

/* 平台调用统一包一层超时。
 * 真机症状：点 ✕ 关掉弹窗后再点菜单"完全没反应、一条提示都没有"。
 * 成功和失败两条路都会弹 toast，所以"连 toast 都没有"只能说明 promise 链
 * 既没 resolve 也没 reject —— 卡死在 showIFrame 上。窗口被销毁后平台很可能
 * 返回一个永不 settle 的 promise，因此每个平台调用都加 800ms 兜底，
 * 超时一律当 false 处理，后续照常 close → wait → open → retry。
 * 契约：永不 reject，调用方只拿值：{ v } | { e } | { timeout: true }。 */
function bgaWithTimeout(promise, ms, fallback) {
  return new Promise(function (resolve) {
    var done = false;
    var t = null;
    var fire = function () {
      if (done) { return; }
      done = true;
      resolve(fallback);
    };
    try {
      t = setTimeout(fire, ms);
    } catch (e) {
      // 沙箱没有 setTimeout 时不把异常丢进链路：至少 still 跟 promise，不会挂死在这里。
      t = null;
    }
    var stop = function () {
      if (t === null) { return; }
      try { clearTimeout(t); } catch (e) { /* 忽略：没有 clearTimeout 也不影响结论 */ }
    };
    promise.then(function (v) {
      if (done) { return; }
      done = true;
      stop();
      resolve(v);
    }, function (e) {
      if (done) { return; }
      done = true;
      stop();
      resolve(fallback === undefined ? false : fallback);
    });
  });
}

// 一次平台调用 + 超时兜底 + 错误消息归一化。
function bgaCall(promise, ms) {
  return bgaWithTimeout(promise.then(function (v) {
    return { v: v };
  }, function (e) {
    return { e: bgaErrText(e) };
  }), ms, { timeout: true });
}

function bgaShowOnce(d) {
  return bgaCall(bgaAsPromise(function () {
    return eda.sys_IFrame.showIFrame(BGA.iframeId);
  }), BGA.frameTimeout).then(function (o) {
    d.showAt = bgaNow();
    if (o.timeout) {
      d.show = 'timeout';
      d.timeout = 'show';
      d.ok = 'timeout-show';
      return false;
    }
    if (o.e !== undefined) {
      d.show = 'err:' + o.e;
      return false;
    }
    d.show = 'ok:' + bgaValStr(o.v);
    return o.v;
  });
}

function bgaCloseOnce(d) {
  return bgaCall(bgaAsPromise(function () {
    return eda.sys_IFrame.closeIFrame(BGA.iframeId);
  }), BGA.frameTimeout).then(function (o) {
    d.closeAt = bgaNow();
    if (o.timeout) {
      d.close = 'timeout';
      d.timeout = 'close';
      d.ok = 'timeout-close';
      return false;
    }
    if (o.e !== undefined) {
      d.close = 'err:' + o.e;
      return false;
    }
    d.close = 'ok:' + bgaValStr(o.v);
    return true;
  });
}

// 单次 open：把返回值 / 错误消息 / 超时写进本轮 diag，再按 `!== false` 判成功。
// 平台成功时可能 resolve undefined，因此只有明确的 false / reject / 超时才算失败。
function bgaOpenOnce(d) {
  var rec = { at: bgaNow(), r: null, err: null, timeout: false };
  d.open.push(rec);
  return bgaCall(bgaAsPromise(function () {
    /* 0.3.7：关掉原生最小化。客户端的 collapsed 风格最小化会把整个对话框收成它自己的
     * 标题栏，我们的蓝顶栏（以及常驻的「撤销」）跟着一起消失 —— 用户刚应用完几百个孔，
     * 想撤销还得先把窗口拉回来。现在收起只有一条路径：顶栏最右端的 #collapseBtn
     * （iframe/fanout.html），它只藏内容、保留顶栏。
     * 显式传 false 而不是删掉这个键：有的客户端缺省会自己画一个最小化按钮。 */
    return eda.sys_IFrame.openIFrame(BGA.html, BGA.width, BGA.height, BGA.iframeId, {
      title: '自定义BGA扇出',
      minimizeButton: false
    });
  }), BGA.frameTimeout).then(function (o) {
    rec.ms = bgaNow() - rec.at;
    if (o.timeout) {
      rec.timeout = true;
      d.timeout = 'open';
      d.ok = 'timeout-open';
      return false;
    }
    if (o.e !== undefined) {
      rec.err = o.e;
      return false;
    }
    rec.r = bgaValStr(o.v);
    return o.v;
  });
}

// 最终失败：先按 stage 报 toast（带记录到的序列，超时会把阶段标出来），
// 再把整份 diag 写进 sys_Log，最后才抛出——调用方据此跳过 bump。
function bgaReopenFailed(d) {
  d.fail = 'reopen';
  d.failAt = bgaNow();
  var brief = bgaDiagSeq(d);
  var stage = 'reopen' + ((d.ok && d.ok.indexOf('timeout-') === 0) ? '+' + d.ok : '');
  bgaFailToast(stage, bgaClip(brief, 160));
  bgaLogDiag('[bga-fanout] 诊断（完整 diag）', d);
  throw new Error('reopen BGA iframe failed: ' + brief);
}

/* ---------------- 弹窗判活：只信心跳（0.2.1） ----------------
 * 平台实证（batch-import 在同一个坑上验证过，源码里的结论）：用户点标题栏 ✕ 把弹窗
 * 销毁之后，showIFrame / openIFrame 的去重 / hideIFrame 的返回值全部失真 ——
 * showIFrame 会对一个已经不存在的窗口 resolve true。0.2.0 采信了它，于是
 * "点菜单 → 什么都不发生"：不开窗、不 toast、不报错。
 * 唯一可信的存活信号是 iframe 的心跳：fanout.html 每轮轮询（250ms）写一次
 * eda.__bgaFanoutAlive = Date.now()，✕ 之后心跳必然停摆、最多 TTL 后过期。
 * 心跳新鲜 → show 恢复；心跳过期（✕ 已关 / 从未打开）→ close + open 重建。 */
function bgaFrameAlive() {
  try {
    return (Date.now() - (eda[BGA.aliveKey] || 0)) < BGA.aliveTtl;
  } catch (e) {
    return false;
  }
}

// 每一轮都把结论重置：上一次成功留下的 ok='show' 绝不能盖住这一次的失败。
function bgaShowFrame() {
  var d = bgaDiag();
  d.attempts = (d.attempts || 0) + 1;
  d.at = bgaNow();
  d.api = bgaIFrameApi();
  d.alive = bgaFrameAlive();
  d.ok = null;
  d.fail = null;
  d.timeout = null;
  d.show = null;
  d.close = null;
  d.open = [];
  if (!d.api.showIFrame && !d.api.openIFrame) {
    // 连开窗能力都没有：先报 api 阶段，再走统一的拒绝收口（openFanoutDialog 不重复提醒）。
    d.fail = 'api';
    d.failAt = bgaNow();
    bgaFailToast('api', 'eda.sys_IFrame 不可用（showIFrame/openIFrame 都不是函数）');
    bgaLogDiag('[bga-fanout] 诊断（完整 diag）', d);
    return Promise.reject(new Error('eda.sys_IFrame unavailable'));
  }
  /* 心跳过期：窗口已被 ✕ 销毁（或从未打开）。此时 showIFrame 会谎报成功，
     不能采信，连调都不该调 —— 直接重建。 */
  if (!d.alive) { return bgaShowOrRebuild(d); }
  return bgaShowOnce(d).then(function (shown) {
    if (shown === true) {
      d.ok = 'show';
      d.okAt = bgaNow();
      return true;
    }
    // 心跳新鲜但 show 没成功：show 失败也要重建（不看它返回的是 false 还是超时）。
    return bgaShowOrRebuild(d);
  });
}

// show 路径没成功后统一收口到重建，再按 `!== false` 判成功；两次 open 都失败才算 reopen 失败。
function bgaShowOrRebuild(d) {
  return bgaRebuildFrame(d).then(function (ok) {
    if (ok !== false) {
      d.ok = 'reopen';
      d.okAt = bgaNow();
      return true;
    }
    return bgaReopenFailed(d);
  });
}

/* 重建弹窗：残留窗口先清掉，等 300ms 让客户端把 Dialog 真正卸载，再用同名 id 重开。
   首次 open 被拒时平台也可能已经清理掉窗口，归一化成 false 走一次重试；
   重试再被拒才算失败（stage=reopen），把整条序列报给用户和日志。
   d 是这一轮的 diag（由 bgaShowFrame 建好并传进来），close/open 的返回值都记在上面。 */
function bgaRebuildFrame(d) {
  if (!d) { d = bgaDiag(); }
  return bgaCloseOnce(d)
    .then(function () { return bgaWait(300); })
    .then(function () { return bgaOpenOnce(d); })
    .catch(function () { return false; })
    .then(function (ok) {
      if (ok !== false) { return true; }
      return bgaWait(300).then(function () { return bgaOpenOnce(d); })
        .then(function (retry) { return retry !== false; });
    });
}

function bgaHideFrame() {
  return bgaAsPromise(function () {
    return eda.sys_IFrame.hideIFrame(BGA.iframeId);
  }).then(function (r) {
    return r === true;
  }, function () {
    return false;
  });
}

/* 折叠/展开（0.2.5）：弹窗只改自己的 DOM，窗口高度必须由沙箱改 ——
 * 平台唯一的运行期改窗口接口是 eda.sys_IFrame.modifyIFrame(id, { height })。
 * 高度上下限是防御：iframe 传来的可能是 0 / NaN / 被截断的大数，按 1200 以上调
 * 会把窗口顶出屏幕。失败只记日志（折叠后窗口没变矮而已，CSS 仍然只显示顶栏），
 * 绝不让弹窗的按钮因为"改高度失败"而抛异常。 */
var BGA_FRAME_MIN_H = 40;
var BGA_FRAME_MAX_H = 1200;

function bgaResizeFrame(size) {
  var raw = (size && size.height !== undefined && size.height !== null) ? size.height : null;
  var h = (raw === null) ? NaN : Number(raw);
  if (!isFinite(h)) { return Promise.resolve(false); }
  h = Math.round(h);
  if (h < BGA_FRAME_MIN_H) { h = BGA_FRAME_MIN_H; }
  if (h > BGA_FRAME_MAX_H) { h = BGA_FRAME_MAX_H; }
  return bgaAsPromise(function () {
    return eda.sys_IFrame.modifyIFrame(BGA.iframeId, { height: h });
  }).then(function (r) {
    return r;
  }, function (e) {
    bgaLogLine('[bga-fanout] 调整窗口高度失败(h=' + h + ')：' + bgaErrText(e));
    return false;
  });
}

// 取消拾取：摘掉一次性监听并把 phase 收回到合法终态。
// 只在真的撤销了监听/纠正了 phase 时 bump，避免"点菜单开窗"也白白多一次刷新。
function bgaCancelPick() {
  var st = bgaState();
  var hadPick = false;
  try {
    hadPick = !!eda.pcb_Event.isEventListenerAlreadyExist('bgaPick');
  } catch (e) { /* 忽略 */ }
  try {
    eda.pcb_Event.removeEventListener('bgaPick');
  } catch (e) { /* 忽略 */ }
  // 序号加一：在途的拾取结果（读选中集 / 读器件的 promise）回来时靠它认出"已取消"。
  st.pickSeq = (st.pickSeq || 0) + 1;
  if (st.phase === 'picking') {
    st.phase = st.component ? 'loaded' : 'idle';
    hadPick = true;
  }
  // Task 6 才安装 actions；已经安装过就把取消入口挂上去（幂等）。
  if (st.actions) { st.actions.cancelPick = bgaCancelPickFromUi; }
  if (hadPick) { bgaBump(); }
}

// 弹窗发起的取消（「取消选择」按钮）：除了收口，再给用户一句明确的反馈。
function bgaCancelPickFromUi() {
  bgaCancelPick();
  bgaToast('已取消选择器件', 'info');
}

function bgaRequestPick() {
  var st = bgaState();
  var prevPhase = st.phase;
  try {
    st.phase = 'picking';
    st.error = null;
    st.pickSeq = (st.pickSeq || 0) + 1;
    bgaBump();
    // 拾取期间弹窗只折叠、不隐藏：顶栏留着「取消选择」。
    bgaToast('请在画布上点击目标 BGA', 'info');
    try {
      eda.pcb_SelectControl.clearSelected();
    } catch (e) { /* 忽略 */ }
    if (!eda.pcb_Event.isEventListenerAlreadyExist('bgaPick')) {
      eda.pcb_Event.addMouseEventListener('bgaPick', 'selected', bgaOnCanvasPick, true);
    }
  } catch (e) {
    // 同步抛（pcb_Event / pcb_SelectControl 缺失或形状不符）也必须收口，不能冒到菜单处理器。
    st.phase = prevPhase;
    bgaToast('无法进入拾取模式', 'error');
  }
}

// 拾取失败的统一收口：取消拾取 -> 记下原因 -> 提示 -> 重开弹窗。
// 任何失败都不允许留下 phase==='picking' 却没有监听的悬空状态。
function bgaPickFailed(st, msg, type) {
  bgaCancelPick();
  st.error = msg;
  bgaToast(msg, type);
  bgaShowFrame().catch(function () { /* 忽略：窗口打不开时拾取至少已经取消 */ });
}

function bgaOnCanvasPick() {
  var st = bgaState();
  var seq = st.pickSeq || 0;
  try { eda.pcb_Event.removeEventListener('bgaPick'); } catch (e) { /* 忽略 */ }
  // 平台可能在这里同步抛（监听已摘了）：必须归一化成 rejection，否则异常会冒进
  // 事件分发器，而 phase 永远停在 'picking'。
  bgaAsPromise(function () {
    return eda.pcb_SelectControl.getAllSelectedPrimitives();
  }).then(function (prims) {
    // 期间用户已取消（「取消选择」按钮）：迟到的结果直接丢弃，不载入、不报错。
    if (st.pickSeq !== seq) { return null; }
    var comp = bgaPickComponent(prims || []);
    if (!comp) {
      bgaPickFailed(st, '请点在器件本体上（当前选中的不是器件）', 'warn');
      return null;
    }
    return bgaLoadComponent(comp).then(function () {
      st.phase = 'loaded';
      // error 只由 bgaLoadComponent / bgaComputePlan 决定：器件读到了但计划算不出
      // （例如不是规则方阵）时，原因必须留给弹窗显示，这里不能再清空。
      bgaBump();
      return bgaShowFrame().catch(function () { /* 忽略：板数据已读到，窗口打不开不改变结论 */ });
    });
  }, function (e) {
    if (st.pickSeq !== seq) { return; }
    // 第二参数只盖住"读选中集"这一步：消息才能和"读器件/焊盘"失败区分开，
    // 用户看到"读取选中对象失败"知道该重选，看到"读取选中器件失败"知道是板数据读不出。
    bgaPickFailed(st, '读取选中对象失败：' + (e && e.message ? e.message : e), 'error');
  }).catch(function (e) {
    if (st.pickSeq !== seq) { return; }
    bgaPickFailed(st, '读取选中器件失败：' + (e && e.message ? e.message : e), 'error');
  });
}

function bgaPickComponent(prims) {
  for (var i = 0; i < prims.length; i++) {
    var p = prims[i];
    if (!p) { continue; }
    if (p.primitiveType === 'Component' || p.primitiveType === 'COMPONENT') { return p; }
    if (p.componentId) { return { primitiveId: p.componentId }; }
  }
  return null;
}

// 读器件 -> 读焊盘 -> 识别阵列，三步全部成功后才一次性写 st。
// 任何一步失败都必须保持旧状态原封不动：半提交会让新器件名字配上上一颗的
// pads / array，Task 6 再据此重算、Task 7 就会把上一颗的几何写到新名字下。
/* 读封装的丝印 / 装配层外框（只读）：封装源文件 -> 线条、圆弧、填充，换算到板坐标。
 * 读不到 / 解析失败都只留空数组：外框只是预览用的，不影响扇出。 */
function bgaReadOutline(full, component) {
  var st = bgaState();
  st.outline = [];
  st.outlineTexts = [];
  st.outlineInfo = null;
  st.outlineLoading = false;
  var token = st.component ? st.component.primitiveId : null;
  function current() { return !!st.component && st.component.primitiveId === token; }
  function finish() {
    if (!current()) { return; }
    st.outlineLoading = false;
    bgaBump();
  }
  try {
    var fp = full && full.footprint;
    var lib = (typeof eda === 'undefined') ? null : eda.lib_Footprint;
    if (!fp || !fp.uuid || !lib || typeof lib.getDocumentSource !== 'function') { return Promise.resolve(null); }
    st.outlineLoading = true;   // 弹窗据此显示转圈
    bgaBump();
    return Promise.resolve(lib.getDocumentSource(fp.uuid, fp.libraryUuid)).then(function (src) {
      var res = geoParseFootprintSource(src, component.xMil, component.yMil, component.rotation, 0.0254);
      if (current()) {
        st.outline = res.shapes;
        st.outlineTexts = res.texts;
        st.outlineInfo = {
          records: res.records, bad: res.bad, shapes: res.shapes.length, texts: res.texts.length, truncated: res.truncated
        };
      }
      finish();
      return st.outline;
    }, function () {
      finish();   // 读失败也要结束转圈
      return null;
    });
  } catch (e) {
    finish();
    return Promise.resolve(null);
  }
}

function bgaLoadComponent(comp) {
  var st = bgaState();
  return bgaAsPromise(function () {
    return eda.pcb_PrimitiveComponent.get(comp.primitiveId);
  }).then(function (full) {
    if (!full) { throw new Error('器件不存在'); }
    var component = {
      primitiveId: comp.primitiveId,
      designator: full.getState_Designator ? full.getState_Designator() : (full.designator || ''),
      // 单元后缀写进字段名：EDA 给的是 mil，别让下游误当 mm。
      xMil: full.getState_X ? full.getState_X() : full.x,
      yMil: full.getState_Y ? full.getState_Y() : full.y,
      rotation: full.getState_Rotation ? full.getState_Rotation() : full.rotation
    };
    return bgaAsPromise(function () {
      return eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(comp.primitiveId);
    }).then(function (pins) {
      if (!pins || !pins.length) { throw new Error('该器件读不到焊盘'); }
      var mm = function (v) { return eda.sys_Unit.milToMm(v); };
      var isArr = function (v) { return Object.prototype.toString.call(v) === '[object Array]'; };
      // getState_xxx 的安全读：接口形状各版本不一，方法不存在 / 抛异常都当"没有"。
      var gs = function (pin, name) {
        try {
          var fn = pin ? pin['getState_' + name] : null;
          return (typeof fn === 'function') ? fn.call(pin) : undefined;
        } catch (e) { return undefined; }
      };
      var first = function () {
        for (var i = 0; i < arguments.length; i++) {
          var v = arguments[i];
          if (v !== undefined && v !== null) { return v; }
        }
        return undefined;
      };
      var pads = pins.map(function (pin) {
        // 焊盘外形：["ELLIPSE" | "OVAL" | "NGON", 宽, 高]、["RECT", 宽, 高, 圆角比例]（mil）。
        var shape = isArr(pin.pad) ? pin.pad : gs(pin, 'Pad');
        // POLYGON 的外形数组是 ["POLYGON", [路径]]，只有两项：单独认。
        var isPolyShape = isArr(shape) && String(shape[0]) === 'POLYGON';
        var hasShape = isArr(shape) && (isPolyShape || shape.length >= 3);
        var w = pin.width || pin.padWidth || 0;
        var h = pin.height || pin.padHeight || 0;
        var dia = pin.diameter || pin.padSize || pin.size || 0;
        // 实测 pcb_PrimitivePad.getAll 会返回 pad: ["ELLIPSE", 9.4, 9.4]（mil）。
        if (!dia && hasShape) { dia = shape[1]; }
        var num = first(pin.padNumber, pin.number, pin.pinNumber, gs(pin, 'PadNumber'));
        if (num === undefined) { num = ''; }
        // 图元 ID：点击冲突定位时要按 ID 选中这颗焊盘。接口形状各版本不一，逐级回退；取不到就留空。
        var pid = '';
        try {
          if (typeof pin.getState_PrimitiveId === 'function') { pid = pin.getState_PrimitiveId(); }
          else if (pin.primitiveId) { pid = pin.primitiveId; }
          else if (pin.id) { pid = pin.id; }
        } catch (e) { pid = ''; }
        var x = first(pin.x, gs(pin, 'X'));
        var y = first(pin.y, gs(pin, 'Y'));
        var net = first(pin.net, pin.netName, gs(pin, 'Net'));
        var layer = first(pin.layer, gs(pin, 'Layer'));
        var rot = first(pin.rotation, gs(pin, 'Rotation'));
        // 宽高按外形数组投影（真机的平铺字段里没有 width / height）：
        // geoRadiusOf 的 width/2、height/2 回退否则永远打不到，
        // 矩形无 diameter 的焊盘会静默 r:0，从而跳过该盘的间距校验。
        var isPoly = hasShape && String(shape[0]) === 'POLYGON';
        var poly = null;
        var polyW = 0;
        var polyH = 0;
        if (isPoly) {
          // POLYGON：路径是板上绝对坐标（mil）。换成相对焊盘中心的点（mm），宽高取包围盒。
          poly = geoPolyPoints(shape).map(function (q) { return [mm(q[0] - x), mm(q[1] - y)]; });
          var pbox = poly.length ? geoPolyBBox(poly) : null;
          polyW = pbox ? pbox.maxX - pbox.minX : 0;
          polyH = pbox ? pbox.maxY - pbox.minY : 0;
        }
        var sw = isPoly ? polyW : (hasShape ? shape[1] : (w || dia));
        var sh = isPoly ? polyH : (hasShape ? shape[2] : (h || dia));
        // 孔：["ROUND", 直径]（mil）。没有孔就是 0。
        var hole = pin.hole;
        var holeDiameter = (isArr(hole) && hole.length >= 2 && typeof hole[1] === 'number') ? mm(hole[1]) : 0;
        return {
          number: String(num),
          primitiveId: (pid === undefined || pid === null) ? '' : String(pid),
          x: mm(x),
          y: mm(y),
          net: (net === undefined || net === null) ? '' : String(net),
          width: isPoly ? polyW : mm(sw || w || dia),
          height: isPoly ? polyH : mm(sh || h || dia),
          r: isPoly ? Math.max(polyW, polyH) / 2 : mm(dia || w || h) / 2,
          // 多边形点（相对焊盘中心，mm；仅 POLYGON）与孔径（mm）。
          poly: poly,
          holeDiameter: holeDiameter,
          // 预览与顶部属性行要用的：层（1 顶层 / 2 底层 / 12 多层）、外形、圆角比例（仅矩形）、旋转角度。
          layer: (typeof layer === 'number' && isFinite(layer)) ? layer : null,
          shape: hasShape ? String(shape[0]) : '',
          corner: (hasShape && shape[0] === 'RECT' && typeof shape[3] === 'number' && isFinite(shape[3])) ? shape[3] : null,
          rotation: (typeof rot === 'number' && isFinite(rot)) ? rot : 0
        };
      });
      var array = geoDetectArray(pads, { minPads: 40 });
      var netClasses = bgaClassifyNets(pads);
      // 全部成功后才提交：失败时旧 component/pads/array/netClasses 保持同源。
      st.component = component;
      st.pads = pads;
      st.outline = [];
      st.outlineTexts = [];
      st.outlineInfo = null;
      st.outlineLoading = false;
      st.array = array;
      // 焊盘不在规则网格上（两套网格错开之类）：不拒绝，改逐球避让。
      st.planMode = (array && array.reason === 'ragged-grid') ? 'loose' : 'array';
      st.netClasses = netClasses;
      st.allowedNets = bgaDefaultAllowedNets(netClasses, st.params);
      st.allowedPads = {};
      st.netsDirty = false;
      // 过孔类型是"这颗器件的某张网络"的属性：换器件就不能带到下一颗上。
      st.netViaType = {};
      st.netBlindRule = {};
      st.padViaType = {};
      st.padBlindRule = {};
      // 收敛说明属于"上一颗器件的那次调整"，不能跟着新器件走（新的焊盘尺寸可能更大，
      // 旧的收敛结论就不再成立）。参数本身保留：只降不升，绝不因为换器件而放大。
      st.vipNotes = [];
      // 旧计划必须和 component/pads/array 在同一个提交块里失效：任何一条失败路径
      // 都不允许让新器件配上上一颗的计划（几何会写到错的位置上）。
      st.plan = null;
      // 推荐参数（0.4.0）：只在用户没手动改过参数时套用。0.8mm 档算出来就是现行默认值，
      // 所以老用户的行为不变；0.65 / 0.5mm 档才会真的换值。纯函数都在 geometry.js。
      st.recommend = null;
      if (array && array.ok) {
        var recPadDia = bgaPadDiaMm(st);
        if (recPadDia !== null) {
          var recPx = (typeof array.pitchX === 'number') ? array.pitchX : array.pitch;
          var recPy = (typeof array.pitchY === 'number') ? array.pitchY : recPx;
          st.recommend = geoRecommend(recPx, recPadDia, { pitchY: recPy });
        }
        // 严格判等：热更新后复用旧状态时 paramsDirty 可能是 undefined，不能当成“没改过”。
        if (st.recommend && st.recommend.ok && st.paramsDirty === false) {
          geoApplyRecommend(st.params, st.recommend);
        }
      }
      // 规则只读：换器件后顺手读一次，弹窗里的"设计规则（过孔）"才有值，
      // 几何上限也才有 pitch/padR 可算。写规则永远只由用户点按钮触发。
      bgaReadViaRule();
      try { bgaReadLayerCount().then(function () { bgaBump(); }); } catch (e) { /* 读不到层数不影响扇出 */ }
      bgaReadOutline(full, component);
      bgaComputePlan();
      return st;
    });
  });
}

// 网络分类：net -> 'signal' | 'power' | 'ground' | 'none'。EDA 层可能给 undefined，
// 统一归一化成 ''（与焊盘投影里的空网络一致），否则 map 里会多出 'undefined' 键。
function bgaClassifyNets(pads) {
  var classes = {};
  for (var i = 0; i < pads.length; i++) {
    var raw = pads[i].net;
    var net = (raw === undefined || raw === null) ? '' : String(raw);
    classes[net] = geoClassifyNet(net);
  }
  return classes;
}

// 初始勾选：信号网 true，电源/地/无网络按 skip* 开关（默认跳掉）。
// 弹窗渲染的勾选态一律以 st.allowedNets 为准，不在 iframe 里另存一份。
function bgaDefaultAllowedNets(netClasses, params) {
  var p = params || BGA_DEFAULTS;
  var skipPower = p.skipPower !== false;
  var skipNC = p.skipNC !== false;
  var map = {};
  for (var net in netClasses) {
    if (!Object.prototype.hasOwnProperty.call(netClasses, net)) { continue; }
    var cls = netClasses[net];
    if (cls === 'none') { map[net] = !skipNC; }
    else if (cls === 'power' || cls === 'ground') { map[net] = !skipPower; }
    else { map[net] = true; }
  }
  return map;
}

/* 0.3.2（真机 bug）：两个"跳过"开关必须随时是**整组批量操作**。
 * 旧写法只在"用户还没动过网络清单"（!netsDirty）时才重建 allowedNets，于是用户只要
 * 手动勾过一次网络，`跳过电源/地` 与 `跳过无网络球` 就彻底失效：能点、能改 params、
 * 但 geoPlan 只看 allowedNets，计划一动不动（看起来"点了没反应"）。
 *
 * 语义（与 bgaDefaultAllowedNets 一致，但作用在现有清单上）：
 *   - power / ground -> params.skipPower（true = 全不扇）；
 *   - none           -> params.skipNC；
 *   - signal         -> 原样保留 allowed 里的值（缺失视为 false），手动勾选必须活下来。
 * 电源/地/空网络里的手动勾选会被整组重置 —— 这是刻意的：开关就是这一组的
 * "一键全选/全不选"，调用方据此给用户一条 toast 说明。
 * 纯函数：返回新 map，绝不修改入参（allowed 可能是 null 或缺键）。 */
function bgaApplyGroupOverride(allowed, netClasses, params) {
  var p = params || BGA_DEFAULTS;
  var skipPower = p.skipPower !== false;
  var skipNC = p.skipNC !== false;
  var src = allowed || {};
  var map = {};
  var net;
  // 先原样抄一份：不在 netClasses 里的历史键不该被凭空丢掉（换器件前的残留选择）。
  for (net in src) {
    if (Object.prototype.hasOwnProperty.call(src, net)) { map[net] = !!src[net]; }
  }
  for (net in netClasses) {
    if (!Object.prototype.hasOwnProperty.call(netClasses, net)) { continue; }
    var cls = netClasses[net];
    if (cls === 'none') { map[net] = !skipNC; }
    else if (cls === 'power' || cls === 'ground') { map[net] = !skipPower; }
    // signal 以外的未知分类按"保留"处理：宁可不动，也不能替用户取消勾选。
    else { map[net] = !!src[net]; }
  }
  return map;
}

// 某一组网络有几个（只用于"已按开关重置 N 个…"的计数，不参与任何判断）。
function bgaCountGroupNets(netClasses, kinds) {
  var n = 0;
  for (var net in netClasses) {
    if (!Object.prototype.hasOwnProperty.call(netClasses, net)) { continue; }
    if (kinds[netClasses[net]]) { n++; }
  }
  return n;
}

/* ---------------- 盘中孔（0.2.6） ----------------
 * 孔心与焊盘同心、不画短线（孔铜直接连焊盘）。代价是板厂必须做树脂塞孔 + 电镀填平，
 * 所以这里有三件事：① 参数按焊盘尺寸自动收敛（只降不升）；② 把工艺要求与溢出风险
 * 作为软提示写进 st.warning；③ 写入时跳过短路线段（bgaWriteItem）。
 * 焊盘直径取所有焊盘半径的**最小值** ×2：BGA 上可能混着略小的球，按最小的算最保守。
 */

// 焊盘直径（mm）；没有焊盘 / 半径全缺时返回 null（没有尺寸就不该"猜"一个出来）。
// mil -> mm 会带出 0.38999922 这类尾数，先取到 3 位小数：否则 0.39 − 0.10 会被
// 向下取整成 0.28，凭空少给用户 0.01mm。
function bgaPadDiaMm(st) {
  var pads = (st && st.pads) ? st.pads : [];
  var min = null;
  for (var i = 0; i < pads.length; i++) {
    var r = geoRadiusOf(pads[i], 0);
    if (r > 0) {
      var d = r * 2;
      if (min === null || d < min) { min = d; }
    }
  }
  if (min === null) { return null; }
  return Math.round(min * 1000) / 1000;
}

// 盘中孔相关计算用的间距：矩形阵取较窄的那个方向（孔边距、阻焊桥都按它卡）。
function bgaMinPitch(st) {
  var a = st && st.array;
  if (!a || !a.ok || typeof a.pitch !== 'number') { return null; }
  var px = (typeof a.pitchX === 'number') ? a.pitchX : a.pitch;
  var py = (typeof a.pitchY === 'number') ? a.pitchY : a.pitch;
  return Math.min(px, py);
}

// 向下取整到 0.01mm：收敛只能往小里取，宁可再紧一点也不能超出焊盘。
function bgaFloor2(v) { return Math.floor(v * 100) / 100; }

/* center 模式下把过孔参数压进板厂规则，返回收敛说明（没收敛就是空数组）。
 *  0.4mm 起盘中孔的规则（geometry.js 的 geoVipLimits）：
 *   - 孔盘不超过焊盘（焊盘比板厂最小孔盘还小时取最小孔盘），也不超过 pitch − 阻焊桥；
 *   - 孔径不超过 pitch − 孔边距，也不超过 孔盘 − 2×最小环宽；
 *  - 只降不升：收敛值只属于盘中孔，切回狗骨时由 bgaSetParams 用 st.dogBoneVia 恢复；
 *  - 没有器件 / 识别不出间距（上限算不出来）就不动作；
 *  - 这档 pitch 连最小的盘中孔也放不下时不动作，由 warning 说明原因。 */
function bgaConvergeVipParams(st) {
  var notes = [];
  var p = st ? st.params : null;
  if (!p || p.direction !== 'center') { return notes; }
  var padDia = bgaPadDiaMm(st);
  var pitch = bgaMinPitch(st);
  if (padDia === null || pitch === null) { return notes; }
  var lim = geoVipLimits(pitch, padDia);
  if (!lim.ok) { return notes; }
  var R = GEO_VIP_RULES;

  if (p.viaDiameter > lim.maxVia + 1e-9) {
    var toVia = bgaFloor2(lim.maxVia);
    if (toVia >= 0.01) {
      var fromVia = p.viaDiameter;
      p.viaDiameter = toVia;
      notes.push('已把盘径从 ' + bgaMmText(fromVia) + ' 收敛为 ' + bgaMmText(toVia) +
        ' mm（孔盘不超过焊盘 ' + bgaMmText(padDia) + '，也不超过间距 ' + bgaMmText(pitch) +
        ' − 阻焊桥 ' + bgaMmText(R.bridge) + '）');
    }
  }

  // 孔径上限跟**收敛后的盘径**走：0.25 盘径最多配 0.15 孔径（环宽 0.05）。
  var maxDrill = Math.min(pitch - R.minHoleGap, p.viaDiameter - 2 * R.minRing);
  if (p.viaDrill > maxDrill + 1e-9) {
    var toDrill = bgaFloor2(maxDrill);
    if (toDrill >= 0.01) {
      var fromDrill = p.viaDrill;
      p.viaDrill = toDrill;
      notes.push('已把孔径从 ' + bgaMmText(fromDrill) + ' 收敛为 ' + bgaMmText(toDrill) +
        ' mm（上限 = 盘径 ' + bgaMmText(p.viaDiameter) + ' − 2×环宽 ' + bgaMmText(R.minRing) +
        '，且孔边到孔边 ≥ ' + bgaMmText(R.minHoleGap) + '）');
    }
  }
  return notes;
}

/* 「采用推荐参数」：用户随时一键回到推荐值，并清掉 paramsDirty
 * （之后换器件会重新自动套用）。无器件 / 无解都只提示，不改任何状态。 */
function bgaRecommendParams() {
  var st = bgaState();
  var rec = st.recommend;
  if (!st.component) {
    bgaToast('请先选择器件', 'warn');
    return st.params;
  }
  if (!rec) {
    bgaToast('这个封装识别不出规则阵列，没有推荐参数（按当前参数逐球避让）', 'warn');
    return st.params;
  }
  if (!rec.ok) {
    bgaToast((rec.notes && rec.notes.length) ? rec.notes[0] : '这档 pitch 放不下', 'warn');
    return st.params;
  }
  geoApplyRecommend(st.params, rec);
  st.paramsDirty = false;
  st.vipNotes = [];
  // 推荐可能直接把方向切进盘中孔（不经过 bgaSetParams）：留着旧快照的话，下次切回狗骨
  // 会把过期的过孔值带回来。
  st.dogBoneVia = null;
  bgaUpdatePlanWarning(st);
  bgaComputePlan();
  bgaBump();
  bgaToast(rec.mode === 'vip' ? '已采用盘中孔推荐参数' : '已采用推荐参数', 'success');
  return st.params;
}

/* 重算 st.warning（软提示）：任何模式都可能有提示，没有提示时为 null。
 * center 模式保留原有的三条；板厂下限与推荐无解对所有模式生效（纯函数在 geometry.js）。
 * 全部是软提示：不阻止应用。 */
function bgaUpdatePlanWarning(st) {
  var s = st || bgaState();
  var p = s.params || {};
  var notes = [];
  var i;
  if (p.direction === 'center') {
    var vip = s.vipNotes || [];
    for (i = 0; i < vip.length; i++) { notes.push(vip[i]); }
    var padDia = bgaPadDiaMm(s);
    var pitch = bgaMinPitch(s);
    if (padDia !== null && pitch !== null) {
      // 板厂规则：超限（做不了）与提示（能做但不推荐 / 有附加条件）分开报。
      var chk = geoVipCheck(pitch, padDia, p.viaDrill, p.viaDiameter);
      for (i = 0; i < chk.errors.length; i++) { notes.push('超限：' + chk.errors[i]); }
      for (i = 0; i < chk.warnings.length; i++) { notes.push(chk.warnings[i]); }
      // 内层逃逸：孔间距窄到相邻孔之间走不下一根线时提醒（每个球都打通孔会堵死内层）。
      var esc = geoVipEscapeNote(pitch, p.viaDrill);
      if (esc) { notes.push(esc); }
    } else if (padDia !== null && !geoViaFitsPad(p.viaDiameter, padDia)) {
      notes.push('过孔盘径大于焊盘直径，盘中孔会溢出焊盘边缘');
    }
    notes.push('盘中孔需要树脂塞孔+电镀填平（POFV）工艺，请确认板厂支持');
  }
  var blindNets = bgaCountBlindNets(s);
  if (blindNets) {
    var usedRules = [];
    var typeMap = s.netViaType || {};
    for (var bk in typeMap) {
      if (!Object.prototype.hasOwnProperty.call(typeMap, bk) || typeMap[bk] !== 'blind') { continue; }
      var rn = bgaBlindRuleForNet(s, bk);
      if (rn && usedRules.indexOf(rn) < 0) { usedRules.push(rn); }
    }
    notes.push(blindNets + ' 个网络用盲埋孔（规则 ' + (usedRules.length ? usedRules.join('、') : '未选') +
      '），属于 HDI 工艺，请确认板厂支持');
  }
  if (s.planMode === 'loose') {
    var lp = s.plan;
    var nNo = (lp && lp.conflicts) ? lp.conflicts.length : 0;
    notes.push(nNo
      ? '焊盘不在规则网格上，按逐球避让扇出：' + nNo + ' 颗球找不到不冲突的位置，不会写入'
      : '焊盘不在规则网格上，按逐球避让扇出');
  }
  // 紧焊盘（间距 ≤0.4 mm）：规则阵列与不规则排布都一样提示。
  if (s.plan && s.plan.tightCount) {
    notes.push(s.plan.tightCount + ' 颗焊盘间距 ≤0.4 mm，放不下狗骨孔，只能用盘中孔；点「应用」后确认是否按盲埋孔生成');
    if (s.plan.tightOver) { notes.push('其中 ' + s.plan.tightOver + ' 颗超出板厂盘中孔极限'); }
  }
  var fab = geoFabNotes(p, s.recommend);
  for (i = 0; i < fab.length; i++) { notes.push(fab[i]); }
  s.warning = notes.length ? notes.join('；') : null;
  return s.warning;
}

// 计划整份重算，不做增量修改。失败路径一律 plan=null 并写 error：
// 界面据此禁用"应用"，旧计划不会残留成"可以写"的假象。
function bgaComputePlan() {
  var st = bgaState();
  st.plan = null;
  // 规则与本板几何能不能共存，跟着同一份数据（pitch / padR / clearance）重算。
  bgaUpdateRuleCheck(st);
  // 软提示只依赖参数与焊盘尺寸，不依赖这一轮计划是否成立：放在早退之前，
  // 换器件 / 改方向都不会把上一条过期的 warning 留在界面上。
  bgaUpdatePlanWarning(st);
  if (!st.component || !st.pads.length) { return null; }
  var arr = st.array;
  // 焊盘不在规则网格上（两套网格错开之类）：不拒绝，改逐球避让。
  var loose = !!(arr && !arr.ok && arr.reason === 'ragged-grid');
  st.planMode = loose ? 'loose' : 'array';
  if (!loose && (!arr || !arr.ok)) {
    // 其余识别不出的情况（焊盘太少、压根没有网格）明确拒绝，不静默降级成"按默认 pitch 摆孔"。
    st.error = (arr && arr.reason) ? arr.reason : 'no-array';
    return null;
  }
  var planOpts = {
    direction: st.params.direction,
    skipPower: st.params.skipPower,
    skipNC: st.params.skipNC,
    // allowedNets 非空时以清单为准：勾选优先于"跳过电源/地"开关。
    allowedNets: st.allowedNets || undefined,
    // 单颗焊盘的勾选（序号 -> boolean）：有记录的以它为准。
    allowedPads: st.allowedPads || undefined,
    viaDiameter: st.params.viaDiameter,
    // 孔径也要传：逐球避让里孔边到孔边按它查。
    viaDrill: st.params.viaDrill,
    trackWidth: st.params.trackWidth,
    clearance: st.params.clearance,
    tightLimit: BGA_TIGHT_PITCH
  };
  if (loose) {
    var step = geoLooseStep(st.pads);
    if (!step) { st.error = 'no-array'; return null; }
    planOpts.step = step;
    st.plan = geoPlanLoose(st.pads, planOpts);
    // 提示里要带上"多少颗球放不下"，得等计划算出来再刷一次。
    bgaUpdatePlanWarning(st);
  } else {
    planOpts.pitch = arr.pitch;
    planOpts.pitchX = (typeof arr.pitchX === 'number') ? arr.pitchX : arr.pitch;
    planOpts.pitchY = (typeof arr.pitchY === 'number') ? arr.pitchY : arr.pitch;
    planOpts.obstacles = {};
    st.plan = geoPlan(st.pads, planOpts);
  }
  st.error = null;
  return st.plan;
}

function bgaSetParams(params) {
  var st = bgaState();
  if (!params) { return st.params; }
  var p = st.params;
  var prevDir = p.direction;
  // 几何参数交给 geometry.js 的纯函数合并：只有"真的变了"才置 paramsDirty。
  // 弹窗每次 change 都把八个字段全推过来（pushParams 不做差量），只勾了「跳过电源/地」
  // 不该被当成"用户手动改过参数"。
  if (geoMergeParams(p, params)) { st.paramsDirty = true; }
  /* 盘中孔会把过孔参数压进焊盘（只降不升）。这组收敛值只属于盘中孔：
   *   - 从狗骨切进盘中孔：记下切之前的盘径 / 孔径；
   *   - 从盘中孔切回任何狗骨方向：恢复那一组，不让收敛值跟到别的方向上；
   *   - 在盘中孔里改的值属于盘中孔，不会带到狗骨。 */
  if (prevDir !== p.direction) {
    if (p.direction === 'center') {
      st.dogBoneVia = { viaDiameter: p.viaDiameter, viaDrill: p.viaDrill };
    } else if (prevDir === 'center' && st.dogBoneVia) {
      p.viaDiameter = st.dogBoneVia.viaDiameter;
      p.viaDrill = st.dogBoneVia.viaDrill;
    }
  }
  var skipChanged = false;
  var powerChanged = false;
  var ncChanged = false;
  // 部分更新：只有真的带上这个键才改。`p.skipPower = !!params.skipPower` 会让
  // "只改方向"的调用顺手把两个 skip 开关关掉（弹窗每次 change 只发变化的字段）。
  if (Object.prototype.hasOwnProperty.call(params, 'skipPower')) {
    var sp = !!params.skipPower;
    if (sp !== p.skipPower) { p.skipPower = sp; skipChanged = true; powerChanged = true; }
  }
  if (Object.prototype.hasOwnProperty.call(params, 'skipNC')) {
    var sn = !!params.skipNC;
    if (sn !== p.skipNC) { p.skipNC = sn; skipChanged = true; ncChanged = true; }
  }
  if (Object.prototype.hasOwnProperty.call(params, 'allowSkipConflict')) {
    p.allowSkipConflict = !!params.allowSkipConflict;
  }
  /* 0.3.2 修复：skip* 开关是整组批量操作，任何时候都生效 —— 不再被 netsDirty 挡住。
   * 旧写法（`skipChanged && !st.netsDirty`）在用户动过一次网络清单之后就让两个勾选框
   * 彻底失效：params 变了、界面也重绘了，但 allowedNets 不动，geoPlan 的结果自然不动。
   * 现在：power/ground 按 skipPower、none 按 skipNC 整组重置，signal 原样保留。
   * 电源/地/空网络里的手动勾选被重置是刻意的，用 toast 明确告知（否则用户会以为
   * 自己刚点的那个网络"丢"了）。 */
  if (skipChanged && st.pads.length) {
    var baseNets = st.allowedNets || bgaDefaultAllowedNets(st.netClasses, p);
    st.allowedNets = bgaApplyGroupOverride(baseNets, st.netClasses, p);
    // 开关是整组批量操作：这三组里的单颗勾选也一并清掉，否则界面上会留下过期的勾。
    st.allowedPads = {};
    if (powerChanged) {
      var nPG = bgaCountGroupNets(st.netClasses, { power: true, ground: true });
      if (nPG) { bgaToast('已按开关重置 ' + nPG + ' 个电源/地网络', 'info'); }
    }
    if (ncChanged) {
      var nNC = bgaCountGroupNets(st.netClasses, { none: true });
      if (nNC) { bgaToast('已按开关重置 ' + nNC + ' 个无网络球', 'info'); }
    }
  }
  // 盘中孔：参数必须收进焊盘里（只降不升）。必须在 bgaComputePlan 之前跑，
  // 否则这一轮计划会按收敛前的盘径算出来，和实际写入的孔对不上。
  st.vipNotes = bgaConvergeVipParams(st);
  // 还没有器件时 bgaComputePlan 会早退，但"要不要提示 POFV"跟焊盘无关，
  // 所以这里无条件刷一次 warning。
  bgaUpdatePlanWarning(st);
  if (st.component) { bgaComputePlan(); }
  bgaBump();
  return st.params;
}

/* ---------------- 板子层数与盲埋孔规则（刷新 / 校验 / 一键生成） ---------------- */

// 铜箔层数（真机 Promise<number>）。读不到就是 null：判定时按"未知"处理，不冤枉用户。
function bgaReadLayerCount() {
  var st = bgaState();
  var api = null;
  try { api = (typeof eda === 'undefined') ? null : eda.pcb_Layer; } catch (e) { api = null; }
  if (!api || typeof api.getTheNumberOfCopperLayers !== 'function') {
    st.layerCount = null;
    return Promise.resolve(null);
  }
  var r;
  try { r = api.getTheNumberOfCopperLayers(); } catch (e2) {
    st.layerCount = null;
    return Promise.resolve(null);
  }
  return bgaAsPromise(function () { return r; }).then(function (n) {
    st.layerCount = (typeof n === 'number' && isFinite(n) && n > 0) ? Math.round(n) : null;
    return st.layerCount;
  }, function () {
    st.layerCount = null;
    return null;
  });
}

// 板子状态的签名：层数 + 盲埋孔规则 + 过孔尺寸规则（读得到时）。用来判断"重读之后到底变没变"。
function bgaBoardSig(st) {
  var rules = st.blindRules || [];
  var parts = [];
  for (var i = 0; i < rules.length; i++) {
    parts.push(rules[i].name + ':' + rules[i].startLayer + '-' + rules[i].endLayer);
  }
  var via = '';
  try { via = (st.viaRule && st.viaRule.ok) ? JSON.stringify(st.viaRule.mm) : ''; } catch (e) { via = ''; }
  return String(st.layerCount) + '|' + parts.join(',') + '|' + via;
}

/* 重新读板子的层数与盲埋孔规则：弹窗展开 / 获得焦点 / 改过孔类型之前都先走一遍，
 * 这样用户在 EDA 里改了层数或加了规则之后，弹窗不用重开就能看到。返回 promise。 */
function bgaRefreshBoard() {
  var st;
  try { st = bgaState(); } catch (e) { return Promise.resolve(null); }
  var before = bgaBoardSig(st);
  return bgaReadLayerCount().then(function () {
    return bgaAsPromise(function () { return bgaReadViaRule(); });
  }).then(function () {
    if (bgaBoardSig(st) !== before) { bgaBump(); }
    return st;
  }, function () { return st; });
}

// 现在能不能把网络改成盲埋孔：不能就返回一句给用户看的原因，能就返回 ''。
function bgaBlindBlockReason(st) {
  var n = st.layerCount;
  if (typeof n === 'number' && n < 4) {
    return n + ' 层板层数太低，请把板子层数改为至少 4 层';
  }
  if (!st.blindRules || !st.blindRules.length) {
    return '当前画布没有盲埋孔规则，请添加盲埋孔规则后再更改';
  }
  return '';
}

/* 按网络选过孔类型：整份替换，只有 'blind'（盲埋孔）会被记下，其余网络一律通孔。
 * 第二个参数（可选）是各网络的盲埋孔规则，一并整份替换 —— 弹窗里"选一层"就是
 * 一次调用同时把网络改成盲埋孔并指定用哪条规则。
 * 先重读板子再判定（层数 / 盲埋孔规则可能刚被用户在 EDA 里改过）：
 *   - 层数低于 4 层，或板子没有盲埋孔规则 -> 一条都不改，toast 说明原因；
 *   - 没有任何网络要盲埋孔 -> 直接接受（通孔不需要规则）。
 * 返回 promise。 */
function bgaSetNetViaType(map, ruleMap) {
  var st = bgaState();
  var wants = false;
  var next = {};
  if (map && typeof map === 'object') {
    for (var k in map) {
      if (!Object.prototype.hasOwnProperty.call(map, k)) { continue; }
      if (map[k] === 'blind') { wants = true; next[k] = 'blind'; }
    }
  }
  var hasRules = !!(ruleMap && typeof ruleMap === 'object');
  return bgaRefreshBoard().then(function () {
    if (wants) {
      var why = bgaBlindBlockReason(st);
      if (why) {
        bgaToast(why, 'warn');
        bgaLogLine('[bga-fanout] 过孔类型未改：' + why);
        bgaBump();   // 弹窗据此把下拉弹回原值
        return st.netViaType;
      }
    }
    if (hasRules) {
      // 只记板子里已有的规则名；不在板子上的名字一律丢掉。
      var rules = st.blindRules || [];
      var nextRules = {};
      for (var rk in ruleMap) {
        if (!Object.prototype.hasOwnProperty.call(ruleMap, rk)) { continue; }
        for (var ri = 0; ri < rules.length; ri++) {
          if (rules[ri].name === ruleMap[rk]) { nextRules[rk] = ruleMap[rk]; break; }
        }
      }
      st.netBlindRule = nextRules;
    }
    st.netViaType = next;
    bgaUpdatePlanWarning(st);
    bgaBump();
    return st.netViaType;
  });
}

/* 按焊盘选过孔类型（单颗焊盘）：整份替换。键是焊盘在 st.pads 里的序号（数字字符串）。
 *   - 只收 'blind' / 'through'；序号越界 / 非数字的键丢掉；
 *   - 第二个参数（可选）是各焊盘的盲埋孔规则，一并整份替换（只记板子里已有的规则名）；
 *   - 先重读板子再判定：有焊盘要盲埋孔而板子不能做（层数 < 4 或没有盲埋孔规则）时一条都不改、toast 说明。
 * 返回 promise。 */
function bgaSetPadViaType(map, ruleMap) {
  var st = bgaState();
  var pads = st.pads || [];
  var idxOk = function (k) {
    return /^(0|[1-9]\d*)$/.test(k) && Number(k) < pads.length;
  };
  var wants = false;
  var next = {};
  if (map && typeof map === 'object') {
    for (var k in map) {
      if (!Object.prototype.hasOwnProperty.call(map, k)) { continue; }
      if (!idxOk(k)) { continue; }
      if (map[k] === 'blind') { wants = true; next[k] = 'blind'; }
      else if (map[k] === 'through') { next[k] = 'through'; }
    }
  }
  var hasRules = !!(ruleMap && typeof ruleMap === 'object');
  return bgaRefreshBoard().then(function () {
    if (wants) {
      var why = bgaBlindBlockReason(st);
      if (why) {
        bgaToast(why, 'warn');
        bgaLogLine('[bga-fanout] 焊盘过孔类型未改：' + why);
        bgaBump();
        return st.padViaType;
      }
    }
    if (hasRules) {
      var rules = st.blindRules || [];
      var nextRules = {};
      for (var rk in ruleMap) {
        if (!Object.prototype.hasOwnProperty.call(ruleMap, rk)) { continue; }
        if (!idxOk(rk)) { continue; }
        for (var ri = 0; ri < rules.length; ri++) {
          if (rules[ri].name === ruleMap[rk]) { nextRules[rk] = ruleMap[rk]; break; }
        }
      }
      st.padBlindRule = nextRules;
    }
    st.padViaType = next;
    bgaUpdatePlanWarning(st);
    bgaBump();
    return st.padViaType;
  });
}

// 板子的叠层顺序（按图层 id）：顶层、内层1…内层(n-2)、底层。EPCB_LayerId.INNER_1 = 15，往下依次 +1。
function bgaBlindStack(n) {
  var ids = [1];
  for (var i = 0; i < n - 2; i++) { ids.push(15 + i); }
  ids.push(2);
  return ids;
}

function bgaBlindLayerLabel(pos, n) {
  if (pos === 1) { return '顶层'; }
  if (pos === n) { return '底层'; }
  return '内层' + (pos - 1);
}

/* 一键生成盲埋孔规则（只出方案，不写板子）：
 *   'all'      全部层对：1-2、1-3、…、9-10（默认）。任何两层的孔都可能是盲埋孔，
 *              不只是相邻两层；顶层直连底层是通孔，不生成。
 *   'adjacent' 只要相邻两层：1-2、2-3、3-4…
 * 返回 { ok, reason, layerCount, items: [{ name, startLayer, endLayer, startLabel, endLabel, kind, exists }] }。 */
function bgaGenerateBlindRules(mode) {
  var st = bgaState();
  return bgaRefreshBoard().then(function () {
    var n = st.layerCount;
    if (typeof n !== 'number' || n < 4) {
      var why = (typeof n === 'number') ? bgaBlindBlockReason(st) : '读不到板子层数，无法生成盲埋孔规则';
      bgaToast(why, 'warn');
      st.blindProposal = null;
      bgaBump();
      return { ok: false, reason: 'layers', layerCount: (typeof n === 'number') ? n : null, items: [] };
    }
    var ids = bgaBlindStack(n);
    var existing = {};
    var rules = st.blindRules || [];
    for (var i = 0; i < rules.length; i++) { existing[rules[i].name] = true; }
    var items = [];
    var adjacentOnly = (mode === 'adjacent');
    for (var a = 0; a + 1 < n; a++) {
      for (var b = a + 1; b < n; b++) {
        if (adjacentOnly && b > a + 1) { break; }
        // 顶层直连底层是通孔，不算盲埋孔（平台也不接受这样的规则）。
        if (a === 0 && b === n - 1) { continue; }
        var name = (a + 1) + '-' + (b + 1);
        items.push({
          name: name,
          startLayer: ids[a],
          endLayer: ids[b],
          startLabel: bgaBlindLayerLabel(a + 1, n),
          endLabel: bgaBlindLayerLabel(b + 1, n),
          kind: (a === 0 || b === n - 1) ? '盲孔' : '埋孔',
          exists: !!existing[name]
        });
      }
    }
    st.blindProposal = { mode: adjacentOnly ? 'adjacent' : 'all', layerCount: n, items: items };
    bgaBump();
    return { ok: true, reason: '', layerCount: n, items: items };
  });
}

// 写规则时该传什么：真机要的是 getCurrentRuleConfiguration 返回值里的 config 字段，旧结构传整份。
function bgaRuleWritePayload(root) {
  return (root && typeof root === 'object' && root.config && typeof root.config === 'object') ? root.config : root;
}

/* 把生成的盲埋孔规则写进板子的设计规则，写完重读。返回 { ok, count }，永不抛。 */
function bgaWriteBlindRules() {
  var st = bgaState();
  var proposal = st.blindProposal;
  var todo = [];
  if (proposal && proposal.items) {
    for (var i = 0; i < proposal.items.length; i++) {
      if (!proposal.items[i].exists) { todo.push(proposal.items[i]); }
    }
  }
  if (!todo.length) {
    bgaToast('没有可写入的新盲埋孔规则', 'info');
    return Promise.resolve({ ok: false, count: 0 });
  }
  var api = null;
  try { api = (typeof eda === 'undefined') ? null : eda.pcb_Drc; } catch (e) { api = null; }
  if (!api || typeof api.getCurrentRuleConfiguration !== 'function' ||
      typeof api.overwriteCurrentRuleConfiguration !== 'function') {
    bgaToast('读不到设计规则，无法写入盲埋孔规则', 'error');
    return Promise.resolve({ ok: false, count: 0 });
  }
  var read;
  try { read = api.getCurrentRuleConfiguration(); } catch (e2) {
    bgaToast('读不到设计规则，无法写入盲埋孔规则', 'error');
    return Promise.resolve({ ok: false, count: 0 });
  }
  var failRead = function () {
    bgaToast('读不到设计规则，无法写入盲埋孔规则', 'error');
    return { ok: false, count: 0 };
  };
  return bgaAsPromise(function () { return read; }).then(function (root) {
    if (!root || typeof root !== 'object') { return failRead(); }
    var copy;
    try { copy = JSON.parse(JSON.stringify(bgaRuleWritePayload(root))); } catch (e3) {
      bgaToast('设计规则结构无法复制，未写入', 'error');
      return { ok: false, count: 0 };
    }
    var blind = bgaFindBlindTable(copy);
    if (!blind || blind.kind !== 'table') {
      bgaToast('读不到设计规则里的盲埋孔列表，无法写入', 'error');
      return { ok: false, count: 0 };
    }
    // key 不能和已有的撞：接着现有 blindN 往下编。
    var nextKey = 0;
    for (var j = 0; j < blind.list.length; j++) {
      var m = /^blind(\d+)$/.exec(String((blind.list[j] && blind.list[j].key) || ''));
      if (m && Number(m[1]) >= nextKey) { nextKey = Number(m[1]) + 1; }
    }
    for (var t = 0; t < todo.length; t++) {
      blind.list.push({
        name: todo[t].name, startLayer: todo[t].startLayer, endLayer: todo[t].endLayer,
        used: false, key: 'blind' + (nextKey + t), viaSizeRule: ''
      });
    }
    var wrote;
    var writeErr = null;
    try { wrote = api.overwriteCurrentRuleConfiguration(copy); } catch (e4) { wrote = false; writeErr = bgaErrText(e4); }
    return bgaAsPromise(function () { return wrote; }).then(function (ok) {
      if (ok === false) {
        bgaToast('写入盲埋孔规则失败：' + (writeErr || '平台拒绝了本次写入'), 'error');
        bgaLogLine('[bga-fanout] 盲埋孔规则写入失败：' + (writeErr || 'rejected'));
        return bgaAsPromise(function () { return bgaReadViaRule(); }).then(function () {
          bgaBump();
          return { ok: false, count: 0 };
        });
      }
      st.blindProposal = null;
      return bgaAsPromise(function () { return bgaReadViaRule(); }).then(function () {
        var msg = '已写入 ' + todo.length + ' 条盲埋孔规则';
        bgaToast(msg, 'success');
        bgaLogLine('[bga-fanout] ' + msg + '：' + todo.map(function (x) { return x.name; }).join('、'));
        bgaBump();
        return { ok: true, count: todo.length };
      });
    });
  }, failRead);
}

// 某个网络实际用哪条盲埋孔规则：自己选过的那条（板子上还在）优先，否则用默认规则。
function bgaBlindRuleForNet(st, net) {
  var rules = (st && st.blindRules) || [];
  var own = (st && st.netBlindRule) ? st.netBlindRule[net] : '';
  var i;
  if (own) {
    for (i = 0; i < rules.length; i++) { if (rules[i].name === own) { return own; } }
  }
  var def = (st && st.blindRuleName) || '';
  for (i = 0; i < rules.length; i++) { if (rules[i].name === def) { return def; } }
  return '';
}

/* 按网络选盲埋孔规则（哪两层）：整份替换，只记板子里已有的规则名。
 * 先重读板子再记（规则可能刚被用户在 EDA 里改过）。返回 promise。 */
function bgaSetNetBlindRule(map) {
  var st = bgaState();
  return bgaRefreshBoard().then(function () {
    var rules = st.blindRules || [];
    var next = {};
    if (map && typeof map === 'object') {
      for (var k in map) {
        if (!Object.prototype.hasOwnProperty.call(map, k)) { continue; }
        for (var i = 0; i < rules.length; i++) {
          if (rules[i].name === map[k]) { next[k] = map[k]; break; }
        }
      }
    }
    st.netBlindRule = next;
    bgaUpdatePlanWarning(st);
    bgaBump();
    return st.netBlindRule;
  });
}

// 选一条板子里已有的盲埋孔规则；不存在的名字原样忽略。
function bgaSetBlindRule(name) {
  var st = bgaState();
  var rules = st.blindRules || [];
  for (var i = 0; i < rules.length; i++) {
    if (rules[i].name === name) {
      st.blindRuleName = name;
      bgaUpdatePlanWarning(st);
      bgaBump();
      break;
    }
  }
  return st.blindRuleName;
}

// 当前器件里选了盲埋孔的网络数（只数还存在的网络，换器件前的残留不算）。
function bgaCountBlindNets(st) {
  var map = st.netViaType || {};
  var classes = st.netClasses || {};
  var n = 0;
  for (var k in map) {
    if (Object.prototype.hasOwnProperty.call(map, k) && map[k] === 'blind' &&
        Object.prototype.hasOwnProperty.call(classes, k)) { n++; }
  }
  return n;
}

// 弹窗里的网络清单：整份替换（"全选/全不选/单个勾选"都走这里）。
// 空对象语义是"一个都不扇"，因此不能退化成 null（null 会回到 skip* 分支）。
// map 为 null / 省略 = 不改网络清单（只改单颗勾选时用）；
// padsMap 为 null / 省略 = 不改单颗勾选；{} = 清空单颗勾选。
function bgaSetNets(map, padsMap) {
  var st = bgaState();
  var k;
  if (map !== null && map !== undefined) {
    var next = {};
    if (map && typeof map === 'object') {
      for (k in map) {
        if (Object.prototype.hasOwnProperty.call(map, k)) { next[k] = !!map[k]; }
      }
    }
    st.allowedNets = next;
  }
  if (padsMap !== null && padsMap !== undefined) {
    var nextPads = {};
    if (padsMap && typeof padsMap === 'object') {
      for (k in padsMap) {
        // 只收焊盘序号（非负整数）其他键不认。
        if (Object.prototype.hasOwnProperty.call(padsMap, k) && /^(0|[1-9]\d*)$/.test(k)) { nextPads[k] = !!padsMap[k]; }
      }
    }
    st.allowedPads = nextPads;
  }
  st.netsDirty = true;
  if (st.component) { bgaComputePlan(); }
  bgaBump();
  return st.allowedNets;
}

// 高亮"将要扇出"的网络：按计划里出现的网络去重，一个网络只调一次。
// pcb_Net.highlightNet 的形状尚未在真机验证，所以逐个 try：单个失败不中断其余，
// 并且按真实成功数报结果，不谎报"已高亮 N 个"。
function bgaHighlightNets() {
  var st = bgaState();
  var used = {};
  var items = (st.plan && st.plan.items) ? st.plan.items : [];
  for (var i = 0; i < items.length; i++) {
    var net = items[i].net;
    if (typeof net === 'string' && net !== '') { used[net] = true; }
  }
  var names = Object.keys(used);
  if (!names.length) { bgaToast('当前没有勾选任何网络', 'warn'); return; }
  if (!(eda.pcb_Net && eda.pcb_Net.highlightNet)) {
    bgaToast('当前版本不支持网络高亮', 'warn');
    return;
  }
  var done = 0;
  var failed = 0;
  names.forEach(function (n) {
    try { eda.pcb_Net.highlightNet(n); done++; } catch (e) { failed++; }
  });
  if (done) {
    bgaToast('已高亮 ' + done + ' 个网络' + (failed ? '，失败 ' + failed + ' 个' : ''), failed ? 'warn' : 'info');
  } else {
    bgaToast('网络高亮失败（' + failed + ' 个网络都没能高亮）', 'warn');
  }
}

/* ---------------- 0.4.1：点击冲突定位到画布 ----------------
 * 只选中这颗球的焊盘图元，并把视图缩放到以它为中心的窗口。
 * 选中失败（接口缺失 / 抛 / 已选列表里没有它）时退回"只高亮它所在的网络"。
 * 返回 true = 定位成功（弹窗据此收起）；false = 只提示，不动视图。
 * 永不抛：平台接口缺失或同步抛都只吞掉。 */
function bgaLocateConflict(arg) {
  var st = bgaState();
  var number = (arg && arg.number !== undefined && arg.number !== null) ? String(arg.number) : '';
  if (!st.component || !st.pads.length) {
    bgaToast('请先选择器件', 'warn');
    return false;
  }
  if (number === '*') {
    bgaToast('计划级冲突没有可定位的球', 'info');
    return false;
  }
  var pad = null;
  for (var i = 0; i < st.pads.length; i++) {
    if (String(st.pads[i].number) === number) { pad = st.pads[i]; break; }
  }
  if (!pad) {
    bgaToast('找不到球 ' + number, 'warn');
    return false;
  }
  var net = (typeof pad.net === 'string') ? pad.net : '';
  var sel = eda.pcb_SelectControl || {};
  // 先清掉上一次的选中：画布上只留这一颗。
  try { if (typeof sel.clearSelected === 'function') { sel.clearSelected(); } } catch (e) { /* 忽略 */ }
  var pid = (typeof pad.primitiveId === 'string') ? pad.primitiveId : '';
  if (pid && typeof sel.doSelectPrimitives === 'function' &&
      typeof sel.getAllSelectedPrimitives_PrimitiveId === 'function') {
    // 选中后读一次已选列表确认：接口返回 true 不等于真的选中了。
    bgaAsPromise(function () { return sel.doSelectPrimitives([pid]); })
      .then(function () {
        return bgaAsPromise(function () { return sel.getAllSelectedPrimitives_PrimitiveId(); })
          .then(function (ids) {
            return !!(ids && typeof ids.indexOf === 'function' && ids.indexOf(pid) >= 0);
          }, function () { return false; });
      }, function () { return false; })
      .then(function (selected) {
        if (!selected) { bgaFallbackHighlight(net); }
      });
  } else {
    bgaFallbackHighlight(net);
  }
  var pitch = (st.array && st.array.ok && typeof st.array.pitch === 'number') ? st.array.pitch : 0.8;
  var half = pitch * 20;
  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  try {
    if (eda.dmt_EditorControl && typeof eda.dmt_EditorControl.zoomToRegion === 'function') {
      eda.dmt_EditorControl.zoomToRegion(toMil(pad.x - half), toMil(pad.x + half),
        toMil(pad.y - half), toMil(pad.y + half));
    } else if (eda.pcb_Document && typeof eda.pcb_Document.navigateToRegion === 'function') {
      eda.pcb_Document.navigateToRegion(toMil(pad.x - half), toMil(pad.x + half),
        toMil(pad.y - half), toMil(pad.y + half));
    }
  } catch (e2) { /* 视图移动失败不影响高亮 */ }
  bgaToast(net ? '已定位到球 ' + number + '（网络 ' + net + '）' : '已定位到球 ' + number, 'info');
  return true;
}

// 定位的退路：清掉所有网络高亮后只高亮这一条网络。net 为空什么都不做。
function bgaFallbackHighlight(net) {
  if (!net) { return; }
  try {
    if (eda.pcb_Net && typeof eda.pcb_Net.unhighlightAllNets === 'function') { eda.pcb_Net.unhighlightAllNets(); }
  } catch (e) { /* 忽略 */ }
  try {
    if (eda.pcb_Net && typeof eda.pcb_Net.highlightNet === 'function') { eda.pcb_Net.highlightNet(net); }
  } catch (e2) { /* 忽略 */ }
}

/* ---------------- Task 10 / 13：设计规则（过孔） ----------------
 * 真机证据：0.8 mm pitch BGA 上扇出后 DRC 报
 *   过孔外径为 15.7mil，应该在 19.7mil ~ 393.7mil
 *   过孔内径为 7.9mil，应该在 11.8mil ~ 248mil
 * 这两条上下限来自板子的 viaSize 规则，其中 minRadius / minInner 是**半径（mil）**
 * （尽管 ruleContext.unit 写着 "mm"）：9.8425 → 直径 19.685 mil = 0.5 mm，
 * 5.9055 → 孔径 11.811 mil = 0.3 mm。而本板对角狗骨的几何上限只有
 * 2 × (pitch/√2 − padR − clearance) ≈ 0.441 mm —— 规则与封装物理上不兼容。
 * 规则节点共六个字段（半径，mil）：minRadius / defRadius / maxRadius /
 * minInner / defInner / maxInner —— 0.3.0 起六项全读、全表可改、逐项写回；
 * 0.2.x 的"只降下限"入口（bgaLowerRuleToParams）保留，语义不变。
 * 平台接口（已确认）：
 *   eda.pcb_Drc.getCurrentRuleConfiguration()      -> object | undefined（未定型）
 *   eda.pcb_Drc.overwriteCurrentRuleConfiguration(config) -> boolean
 */

/* RULE-HELPERS-START */
// 深搜深度上限：规则配置是嵌套的 { [rulePath]: { ruleContext: {...} } }，
// 真实层级个位数；8 层足够，同时挡住超大/环状结构把沙箱拖死。
var BGA_RULE_MAX_DEPTH = 8;
// 六个字段的固定顺序：raw 是规则里原样存着的半径（mil），mm 是给界面用的直径（mm），
// 两个数组下标一一对应（0/1/2 = 盘径的最小/默认/最大，3/4/5 = 孔径的）。
var BGA_RULE_RAW_KEYS = ['minRadius', 'defRadius', 'maxRadius', 'minInner', 'defInner', 'maxInner'];
var BGA_RULE_MM_KEYS = ['diMin', 'diDef', 'diMax', 'hoMin', 'hoDef', 'hoMax'];
// 报错/提示里用的中文名（"最小盘径不能大于默认值"这种句子要能直接读）。
var BGA_RULE_LABEL = {
  diMin: '最小盘径', diDef: '默认盘径', diMax: '最大盘径',
  hoMin: '最小孔径', hoDef: '默认孔径', hoMax: '最大孔径'
};

/* 递归寻找"同时含数值型 minRadius 与 minInner"的对象。
 * 返回 { node, path } 或 null；path 是从根到该节点的键路径（用 . 连接），
 * 用于在报告/日志里说明命中在哪一条规则上。
 *  - 环状结构：已访问对象记进 seen，第二次遇到就跳过（否则自引用会无限递归）；
 *  - 深度上限：depth > BGA_RULE_MAX_DEPTH 直接返回；
 *  - 优先级：path 里含 via / RADIUS 的那个（viaSize 规则），否则第一个命中的。 */
function bgaFindViaRuleNode(node, path, depth) {
  var matches = [];
  var seen = [];
  var start = (typeof depth === 'number' && isFinite(depth)) ? depth : 0;
  var base = (path === undefined || path === null) ? '' : String(path);
  var isNum = function (v) { return typeof v === 'number' && isFinite(v); };

  var walk = function (cur, p, d) {
    if (!cur || typeof cur !== 'object') { return; }
    if (d > BGA_RULE_MAX_DEPTH) { return; }
    if (seen.indexOf(cur) >= 0) { return; }
    seen.push(cur);
    if (isNum(cur.minRadius) && isNum(cur.minInner)) {
      matches.push({ node: cur, path: p });
    }
    var keys = Object.keys(cur);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var v;
      // 取属性可能触发 getter 抛异常（未定型对象）：单条读不到就跳过，不放弃整份配置。
      try { v = cur[k]; } catch (e) { continue; }
      if (v && typeof v === 'object') {
        walk(v, p ? (p + '.' + k) : k, d + 1);
      }
    }
  };

  walk(node, base, start);
  if (!matches.length) { return null; }
  for (var j = 0; j < matches.length; j++) {
    if (/via|radius/i.test(matches[j].path)) { return matches[j]; }
  }
  return matches[0];
}

/* ---------------- 规则读取诊断（0.3.1） ----------------
 * 真机症状：弹窗里六项全是"—"，而 bgaReadViaRule 只会说 ok=false，排除不了任何可能：
 * pcb_Drc 整体没有 / 函数改了名 / 同步抛 / 返回空 / 结构变了（盘径改叫 padSize、
 * 外面套 configurations[]、或者干脆异步回包）。做法：每条失败路径都记一份 st.ruleDebug
 * —— stage、api 形状、顶层键、≤20 条候选路径、前 4000 字 JSON，只由菜单「诊断信息」
 * 输出（toast 带 stage 与候选数量，完整 JSON 进 sys_Log）；弹窗里不显示调试信息。
 * 只记不判：搜索策略仍是"数值型 minRadius + minInner"，0.3.1 不改变它。
 * 全程不抛：诊断自身出错只少一条线索，绝不影响 ok=false 的收口。
 */
var BGA_RULE_DEBUG_DEPTH = 6;        // 候选遍历深度上限
var BGA_RULE_DEBUG_CANDS = 20;       // 候选对象上限
var BGA_RULE_DEBUG_NODES = 400;      // 访问对象总数上限（防超大树把沙箱拖住）
var BGA_RULE_DEBUG_KEYS = 30;        // topKeys 上限
var BGA_RULE_DEBUG_KEY_MAX = 40;     // 单个候选记多少键
var BGA_RULE_DEBUG_SAMPLE = 4000;    // sample 截断长度
var BGA_RULE_DEBUG_CAND_RE = /radius|inner|dia|hole|drill|size/i;

// 只回答"接口在不在、typeof 是什么"，一个都不调用（调用哪个由 stage 决定）。
function bgaRuleApiShape(api) {
  var t = function (name) {
    try { return typeof api[name]; } catch (e) { return 'undefined'; }
  };
  return {
    hasDrc: !!api,
    getCurrent: t('getCurrentRuleConfiguration'),
    overwrite: t('overwriteCurrentRuleConfiguration'),
    getRuleConfiguration: t('getRuleConfiguration')
  };
}

function bgaRuleTopType(v) {
  if (v === undefined) { return 'undefined'; }
  if (v === null) { return 'null'; }
  try {
    if (Object.prototype.toString.call(v) === '[object Array]') { return 'array'; }
  } catch (e) { /* 退化成 typeof */ }
  return typeof v;
}

// 顶层键：对象取前 30 个；数组只记长度（真机上"套了一层数组"用长度比下标更有用）。
function bgaRuleTopKeys(v) {
  try {
    if (!v || typeof v !== 'object') { return []; }
    if (Object.prototype.toString.call(v) === '[object Array]') { return ['#length=' + v.length]; }
    return Object.keys(v).slice(0, BGA_RULE_DEBUG_KEYS);
  } catch (e) { return []; }
}

// 环状对象 JSON.stringify 会抛：退化成一句话，诊断本身不许炸。
function bgaRuleSample(v) {
  if (v === undefined) { return ''; }
  try {
    var s = JSON.stringify(v);
    return (typeof s === 'string') ? s.slice(0, BGA_RULE_DEBUG_SAMPLE) : String(v);
  } catch (e) {
    return '[unserializable] ' + bgaErrText(e);
  }
}

// 键名拼路径：对象用 .key，数组用 [i]，与真机报告里"命中在哪条规则"的写法一致。
function bgaRuleChildPath(parent, key, parentIsArray) {
  if (parentIsArray) { return parent + '[' + key + ']'; }
  return parent ? (parent + '.' + key) : String(key);
}

/* 收集"键名像尺寸"的对象：至少一个键命中 /radius|inner|dia|hole|drill|size/i。
 * 只用于失败时给人看——真机上如果盘径改叫 padSize、或者外面套了 configurations[]，
 * 这里会直接把那条路径和它的键名摊出来。环状结构靠 visited 收敛，深度/条数双上限。 */
function bgaRuleCandidates(root) {
  var out = [];
  var seen = [];
  var nodes = 0;

  var walk = function (cur, p, d) {
    if (out.length >= BGA_RULE_DEBUG_CANDS || nodes >= BGA_RULE_DEBUG_NODES) { return; }
    if (!cur || typeof cur !== 'object') { return; }
    if (seen.indexOf(cur) >= 0) { return; }   // 自引用/互相引用：第二次遇到直接跳过
    seen.push(cur);
    nodes++;
    var isArr = false;
    var keys = [];
    try {
      isArr = Object.prototype.toString.call(cur) === '[object Array]';
      keys = Object.keys(cur);
    } catch (e) { keys = []; }
    var hit = false;
    for (var i = 0; i < keys.length; i++) {
      if (BGA_RULE_DEBUG_CAND_RE.test(keys[i])) { hit = true; break; }
    }
    if (hit) {
      out.push({ path: p || '(root)', keys: keys.slice(0, BGA_RULE_DEBUG_KEY_MAX) });
    }
    if (d >= BGA_RULE_DEBUG_DEPTH) { return; }
    for (var j = 0; j < keys.length; j++) {
      var v;
      // 取属性可能触发 getter 抛异常：单条读不到就跳过，不放弃整份配置。
      try { v = cur[keys[j]]; } catch (e2) { continue; }
      if (v && typeof v === 'object') {
        walk(v, bgaRuleChildPath(p, keys[j], isArr), d + 1);
      }
    }
  };

  try { walk(root, '', 0); } catch (e3) { /* 诊断失败就只报已收到的部分 */ }
  return out;
}

// 组一份 ruleDebug。api 传形状（避免重复探测），top 传平台返回的原值。
function bgaRuleDebugMake(stage, shape, err, top) {
  var d = {
    stage: stage,
    api: shape || bgaRuleApiShape(null),
    error: (err === undefined || err === null) ? null : String(err),
    topType: 'undefined',
    topKeys: [],
    candidates: [],
    sample: ''
  };
  try {
    d.topType = bgaRuleTopType(top);
    d.topKeys = bgaRuleTopKeys(top);
    d.sample = bgaRuleSample(top);
    d.candidates = bgaRuleCandidates(top);
  } catch (e) { /* 单项算不出来就留默认值 */ }
  return d;
}

/* 本板几何上限（mm）：对角狗骨的孔心到焊盘中心距离是 pitch/√2，
 * 扣掉焊盘半径与安全间距后剩下的就是"过孔半径"的余量，直径再 ×2。
 * 给了第四个参数（Y 方向间距）就按矩形阵算：孔心距 = 对角线的一半，另外不能超过
 * 较窄方向的"相邻孔盘"限制（min(X, Y) − 间距）。
 * 入参不是有限数（或 pitch 非正）时返回 null —— 没读器件就不该报一个假的几何上限。 */
function bgaRuleCeiling(pitchMm, padRMm, clearanceMm, pitchYMm) {
  if (typeof pitchMm !== 'number' || typeof padRMm !== 'number' || typeof clearanceMm !== 'number') {
    return null;
  }
  if (!isFinite(pitchMm) || !isFinite(padRMm) || !isFinite(clearanceMm) || pitchMm <= 0) { return null; }
  if (typeof pitchYMm === 'number' && isFinite(pitchYMm) && pitchYMm > 0) {
    var diag = 0.5 * Math.sqrt(pitchMm * pitchMm + pitchYMm * pitchYMm);
    return Math.min(2 * (diag - padRMm - clearanceMm), Math.min(pitchMm, pitchYMm) - clearanceMm);
  }
  return 2 * (pitchMm / Math.SQRT2 - padRMm - clearanceMm);
}
/* 半径（mil）-> 直径（mm）。非数值一律 null：宁可界面显示"—"，
 * 也不能把 undefined 当成 0 画成"上限 0，处处冲突"。 */
function bgaRuleRadiusToDiaMm(radiusMil) {
  if (typeof radiusMil !== 'number' || !isFinite(radiusMil)) { return null; }
  return radiusMil * 2 * 0.0254;
}

/* 直径（mm）-> 半径（mil）。与上面严格互逆：界面改成 0.4 mm，写回 7.874015… mil，
 * 再读回来还是 0.4 mm（往返只在浮点末位有差）。 */
function bgaRuleDiaMmToRadius(diaMm) {
  if (typeof diaMm !== 'number' || !isFinite(diaMm)) { return null; }
  return diaMm / 2 / 0.0254;
}

/* 六项一次转全：raw 是规则里原样的半径（mil），mm 是直径（mm）。
 * 缺字段记 null（界面显示"—"），绝不拿 0 冒充"没有下限"。 */
function bgaRuleSnapshot(node) {
  var out = { raw: {}, mm: {} };
  for (var i = 0; i < BGA_RULE_RAW_KEYS.length; i++) {
    var v = node ? node[BGA_RULE_RAW_KEYS[i]] : undefined;
    var r = (typeof v === 'number' && isFinite(v)) ? v : null;
    out.raw[BGA_RULE_RAW_KEYS[i]] = r;
    out.mm[BGA_RULE_MM_KEYS[i]] = bgaRuleRadiusToDiaMm(r);
  }
  return out;
}

/* 六项整体校验（入参是 mm 直径）。通过返回 null，否则返回一句能直接给用户看的原因。
 * 顺序即优先级：先"有没有值"，再两条链的单调性，最后"盘一定比孔大"。
 * 界面那套单格自动回滚是逐格版本（bgaValidateRuleField），两者语义必须一致。 */
function bgaRuleCheck(mm) {
  var m = mm || {};
  for (var i = 0; i < BGA_RULE_MM_KEYS.length; i++) {
    var v = m[BGA_RULE_MM_KEYS[i]];
    if (typeof v !== 'number' || !isFinite(v) || v <= 0) {
      return '过孔规则六项都必须填入大于 0 的数值';
    }
  }
  if (m.diMin > m.diDef) { return '盘径最小值不能大于默认盘径'; }
  if (m.diDef > m.diMax) { return '默认盘径不能大于盘径最大值'; }
  if (m.hoMin > m.hoDef) { return '孔径最小值不能大于默认孔径'; }
  if (m.hoDef > m.hoMax) { return '默认孔径不能大于孔径最大值'; }
  if (m.diMin <= m.hoMin) { return '盘径最小值必须大于孔径最小值'; }
  if (m.diDef <= m.hoDef) { return '默认盘径必须大于默认孔径'; }
  if (m.diMax <= m.hoMax) { return '盘径最大值必须大于孔径最大值'; }
  return null;
}

/* 单格校验（0.3.0 表格用）：value 是这一格的新值（mm 直径），key 是它对应的字段，
 * others 是其余五项（mm 直径）。通过返回 null，否则返回"这一格哪里不对"的谓语
 * （调用方补主语："最小盘径" + "不能大于默认值" + "，已恢复为 0.5 mm"）。
 * 与 bgaRuleCheck 同一套语义，只是把结论收敛到被改的那一格上。 */
function bgaValidateRuleField(value, key, others) {
  if (typeof value !== 'number' || !isFinite(value) || value <= 0) {
    return '必须是大于 0 的数值';
  }
  var o = others || {};
  var num = function (v) { return typeof v === 'number' && isFinite(v); };
  if (key === 'diMin') {
    if (num(o.diDef) && value > o.diDef) { return '不能大于默认值'; }
    if (num(o.hoMin) && value <= o.hoMin) { return '必须大于最小孔径'; }
    return null;
  }
  if (key === 'diDef') {
    if (num(o.diMin) && value < o.diMin) { return '不能小于最小值'; }
    if (num(o.diMax) && value > o.diMax) { return '不能大于最大值'; }
    if (num(o.hoDef) && value <= o.hoDef) { return '必须大于默认孔径'; }
    return null;
  }
  if (key === 'diMax') {
    if (num(o.diDef) && value < o.diDef) { return '不能小于默认值'; }
    if (num(o.hoMax) && value <= o.hoMax) { return '必须大于最大孔径'; }
    return null;
  }
  if (key === 'hoMin') {
    if (num(o.hoDef) && value > o.hoDef) { return '不能大于默认值'; }
    if (num(o.diMin) && value >= o.diMin) { return '必须小于最小盘径'; }
    return null;
  }
  if (key === 'hoDef') {
    if (num(o.hoMin) && value < o.hoMin) { return '不能小于最小值'; }
    if (num(o.hoMax) && value > o.hoMax) { return '不能大于最大值'; }
    if (num(o.diDef) && value >= o.diDef) { return '必须小于默认盘径'; }
    return null;
  }
  if (key === 'hoMax') {
    if (num(o.hoDef) && value < o.hoDef) { return '不能小于默认值'; }
    if (num(o.diMax) && value >= o.diMax) { return '必须小于最大盘径'; }
    return null;
  }
  return null;
}
/* RULE-HELPERS-END */

// 给 toast 用的 mm 文本：最多 2 位小数、去掉尾随零（0.4 / 0.201 -> 0.2 / 0.3988 -> 0.4 / 10）。
// 取整方式与 geometry.js 的 geoMmText、弹窗的 unitToDisplay 一致。
function bgaMmText(v) {
  if (typeof v !== 'number' || !isFinite(v)) { return '—'; }
  var s = (Math.round(v * 100) / 100).toFixed(2);
  return s.replace(/\.?0+$/, '') || '0';
}

// 规则快照 + 几何上限一起算：pitch 取已识别阵列的间距、padR 取第一个焊盘的半径、
// clearance 取当前参数。三者任一缺失就 ceilingMm=null、conflict=false。
function bgaUpdateRuleCheck(st) {
  var s = st || bgaState();
  var arr = s.array;
  var hasPitch = !!(arr && arr.ok && typeof arr.pitch === 'number');
  var px = hasPitch ? ((typeof arr.pitchX === 'number') ? arr.pitchX : arr.pitch) : null;
  var py = hasPitch ? ((typeof arr.pitchY === 'number') ? arr.pitchY : arr.pitch) : null;
  var padR = (s.pads && s.pads.length && typeof s.pads[0].r === 'number') ? s.pads[0].r : null;
  var clr = (s.params && typeof s.params.clearance === 'number') ? s.params.clearance : null;
  var ceiling = (px === null || padR === null || clr === null) ? null : bgaRuleCeiling(px, padR, clr, py);
  var ruleMinHole = (s.viaRule && s.viaRule.ok) ? s.viaRule.minHoleMm : null;
  s.ruleCheck = {
    ceilingMm: ceiling,
    conflict: !!(s.viaRule && s.viaRule.ok && ceiling !== null &&
      typeof s.viaRule.minDiaMm === 'number' && s.viaRule.minDiaMm > ceiling),
    // 孔径下限也要查：盘径放得下不代表孔径放得下（0.5mm 档孔径上限只有 0.157）。
    holeCeilingMm: geoRuleHoleCeiling(ceiling, BGA_VIP_RING),
    holeConflict: geoRuleHoleConflict(ceiling, BGA_VIP_RING, ruleMinHole)
  };
  return s.ruleCheck;
}

/* 只读地读一次板子的过孔规则。永不抛：平台接口缺失 / 同步抛 / 结构不认识
 * 一律落成 st.viaRule = { ok: false }，弹窗把整块规则区收起来（不显示六个"—"）。
 * 成功后 st.ruleRoot 保留根配置对象（写回时用它，保证写的是同一份结构）。
 * 每条失败路径同时写 st.ruleDebug（0.3.1）：真机读不到时必须能回答"到底拿到了什么"。 */
/* 板子的盲埋孔规则。真机（4.1.130）在 config.Physics['Blind/Buried Via'].blindVia.table，
 * 每条 { name, startLayer, endLayer, used, key, viaSizeRule }；旧结构在 viaSize 节点的
 * blinds.content，每条 { name, staLayerId, endLayerId, viaSizeRule }。残缺条目不算规则。 */
function bgaBlindRuleFromEntry(b, kind) {
  if (!b || typeof b !== 'object' || typeof b.name !== 'string' || !b.name) { return null; }
  var s = Number(kind === 'table' ? b.startLayer : b.staLayerId);
  var e = Number(kind === 'table' ? b.endLayer : b.endLayerId);
  if (!isFinite(s) || !isFinite(e) || s <= 0 || e <= 0 || s === e) { return null; }
  return { name: b.name, startLayer: s, endLayer: e };
}

function bgaBlindRulesFromList(list, kind) {
  var out = [];
  try {
    if (Object.prototype.toString.call(list) !== '[object Array]') { return out; }
    for (var i = 0; i < list.length; i++) {
      var r = bgaBlindRuleFromEntry(list[i], kind);
      if (r) { out.push(r); }
    }
  } catch (e) { return []; }
  return out;
}

// 在整份规则配置里找盲埋孔列表：先找真机的 blindVia.table，找不到再找旧结构的 blinds.content。
// 返回 { list, kind, path }，找不到就是 null。
function bgaFindBlindTable(root) {
  var found = null;
  var seen = [];
  var isArr = function (v) { return Object.prototype.toString.call(v) === '[object Array]'; };
  var walkTable = function (cur, path, d) {
    if (found || !cur || typeof cur !== 'object' || d > 14 || seen.indexOf(cur) >= 0) { return; }
    seen.push(cur);
    var keys = Object.keys(cur);
    var i;
    var v;
    for (i = 0; i < keys.length; i++) {
      if (keys[i] !== 'blindVia') { continue; }
      try { v = cur.blindVia; } catch (e) { continue; }
      if (v && typeof v === 'object' && isArr(v.table)) {
        found = { list: v.table, kind: 'table', path: path ? (path + '.blindVia') : 'blindVia' };
        return;
      }
    }
    for (i = 0; i < keys.length; i++) {
      try { v = cur[keys[i]]; } catch (e2) { continue; }
      if (v && typeof v === 'object') {
        walkTable(v, path ? (path + '.' + keys[i]) : keys[i], d + 1);
        if (found) { return; }
      }
    }
  };
  try { walkTable(root, '', 0); } catch (e3) { found = null; }
  if (found) { return found; }

  seen = [];
  var walkContent = function (cur, path, d) {
    if (found || !cur || typeof cur !== 'object' || d > 14 || seen.indexOf(cur) >= 0) { return; }
    seen.push(cur);
    var b = cur.blinds;
    if (b && typeof b === 'object' && isArr(b.content)) {
      found = { list: b.content, kind: 'content', path: path ? (path + '.blinds') : 'blinds' };
      return;
    }
    var keys = Object.keys(cur);
    for (var i = 0; i < keys.length; i++) {
      var v;
      try { v = cur[keys[i]]; } catch (e) { continue; }
      if (v && typeof v === 'object') {
        walkContent(v, path ? (path + '.' + keys[i]) : keys[i], d + 1);
        if (found) { return; }
      }
    }
  };
  try { walkContent(root, '', 0); } catch (e4) { found = null; }
  return found;
}

// 选中的盲埋孔规则：原来的那条还在就留着，否则取第一条，没有就是 ''。
function bgaPickBlindRuleName(rules, prev) {
  var i;
  for (i = 0; i < rules.length; i++) {
    if (rules[i].name === prev) { return prev; }
  }
  return rules.length ? rules[0].name : '';
}

function bgaReadViaRule() {
  var st = bgaState();
  var sigBefore = bgaBoardSig(st);
  st.ruleRoot = null;
  st.viaRule = { ok: false };
  st.ruleDebug = null;
  st.blindRules = [];

  var api = null;
  try { api = (typeof eda === 'undefined') ? null : eda.pcb_Drc; } catch (e0) { api = null; }
  var shape = bgaRuleApiShape(api);
  if (!bgaFnOk(api, 'getCurrentRuleConfiguration')) {
    // 接口不在或改了名：ruleDebug.api 里 hasDrc / 四个 typeof 就是直接答案。
    st.ruleDebug = bgaRuleDebugMake('api-missing', shape, null, undefined);
    st.blindRuleName = '';
    try { bgaUpdateRuleCheck(st); } catch (e1) { /* 忽略：上限算不出来也不影响读取结论 */ }
    return st.viaRule;
  }

  var root;
  try {
    root = api.getCurrentRuleConfiguration();
  } catch (e2) {
    st.ruleRoot = null;
    st.viaRule = { ok: false };
    st.blindRules = [];
    st.blindRuleName = '';
    st.ruleDebug = bgaRuleDebugMake('throw', shape, bgaErrText(e2), undefined);
    try { bgaUpdateRuleCheck(st); } catch (e3) { /* 忽略 */ }
    return st.viaRule;
  }

  // 平台可能返回 promise（真机未验证）。先记 empty，settle 后按同一套规则重落一次：
  // 同步返回值和异步回包共用 bgaRuleApplyConfig，不各写一份分析。
  var thenable = false;
  try { thenable = !!(root && typeof root === 'object' && typeof root.then === 'function'); } catch (e4) { thenable = false; }
  if (thenable) {
    st.ruleDebug = bgaRuleDebugMake('empty', shape, null, root);
    try { bgaUpdateRuleCheck(st); } catch (e5) { /* 忽略 */ }
    var pending = null;
    try {
      pending = root.then(function (cfg) {
        try { bgaRuleApplyConfig(st, shape, cfg); } catch (e6) { /* 回调里绝不让异常冒出去 */ }
        // 没变就不 bump：刷新会重画网络清单，不能打断用户正在点的下拉。
        try { if (bgaBoardSig(st) !== sigBefore) { bgaBump(); } } catch (e7) { /* 界面重画失败也不影响结论 */ }
      }, function (err) {
        try {
          st.ruleRoot = null;
          st.viaRule = { ok: false };
          st.blindRules = [];
          st.blindRuleName = '';
          st.ruleDebug = bgaRuleDebugMake('reject', shape, bgaErrText(err), undefined);
          bgaUpdateRuleCheck(st);
        } catch (e8) { /* 忽略 */ }
        try { bgaBump(); } catch (e9) { /* 忽略 */ }
      });
    } catch (e10) { pending = null; /* then 不可靠：保留 empty 结论，不再往下走 */ }
    // 异步返回时把 promise 交给调用方（刷新 / 写入都要等它落定）。
    return (pending && typeof pending.then === 'function') ? pending : st.viaRule;
  }

  return bgaRuleApplyConfig(st, shape, root);
}

/* 拿平台返回的配置落一次结论（同步返回值与 promise resolve 共用）。
 * 成功 -> ok=true、清 ruleDebug；失败 -> stage=no-candidate（是对象但结构不认识）
 * 或 empty（压根没返回对象）。深搜/取值自己抛了也算一次失败，异常留给诊断看。 */
function bgaRuleApplyConfig(st, shape, root) {
  st.ruleRoot = null;
  st.viaRule = { ok: false };
  st.ruleDebug = null;
  var isObj = false;
  try { isObj = !!(root && typeof root === 'object'); } catch (e0) { isObj = false; }
  // 盲埋孔规则与过孔尺寸规则各读各的：真机上没有旧版 minRadius / minInner，
  // 过孔尺寸表照旧收起，但盲埋孔列表必须照读。
  st.blindRules = [];
  try {
    var blind = isObj ? bgaFindBlindTable(root) : null;
    if (blind) { st.blindRules = bgaBlindRulesFromList(blind.list, blind.kind); }
  } catch (eB) { st.blindRules = []; }
  st.blindRuleName = bgaPickBlindRuleName(st.blindRules, st.blindRuleName);
  try {
    if (isObj) {
      var hit = bgaFindViaRuleNode(root, '', 0);
      if (hit && hit.node) {
        var snap = bgaRuleSnapshot(hit.node);
        st.ruleRoot = root;
        st.viaRule = {
          ok: true,
          path: hit.path,
          // raw: 规则里原样存着的半径（mil）；mm: 界面用的直径（mm 直径）。
          raw: snap.raw,
          mm: snap.mm,
          // 0.2.x 的四个别名保留（规则冲突检查与旧调用点还在用它们）。
          minDiaMm: snap.mm.diMin,
          defDiaMm: snap.mm.diDef,
          maxDiaMm: snap.mm.diMax,
          minHoleMm: snap.mm.hoMin,
          defHoleMm: snap.mm.hoDef,
          maxHoleMm: snap.mm.hoMax
        };
        st.ruleDebug = null;
        try { bgaUpdateRuleCheck(st); } catch (e1) { /* 忽略 */ }
        return st.viaRule;
      }
    }
    st.ruleDebug = bgaRuleDebugMake(isObj ? 'no-candidate' : 'empty', shape, null, root);
  } catch (e2) {
    st.ruleRoot = null;
    st.viaRule = { ok: false };
    st.ruleDebug = bgaRuleDebugMake('throw', shape, bgaErrText(e2), root);
  }
  try { bgaUpdateRuleCheck(st); } catch (e3) { /* 忽略：上限算不出来也不影响读取结论 */ }
  return st.viaRule;
}

/* 取"当前这份配置里"的 viaSize 节点。每次重找，不缓存 node 引用：
 * 平台的 get 每次都可能给一份新对象，抓旧引用会改到一份已经没人认的孤立结构。 */
function bgaRuleLiveNode(st) {
  var s = st || bgaState();
  var node = null;
  try {
    var hit = bgaFindViaRuleNode(s.ruleRoot, '', 0);
    node = hit ? hit.node : null;
  } catch (e) { node = null; }
  if (!node || typeof node.minRadius !== 'number' || typeof node.minInner !== 'number') { return null; }
  return node;
}

/* 把规则下限降为当前参数（**只降不升**，且只由用户点按钮触发）。
 *  - 读不到规则 -> error toast，一个字都不写；
 *  - 半径换算：minRadius(mil) = 盘径(mm) / 0.0254 / 2，minInner 同理；
 *  - 新值不小于旧值就跳过该字段；两个都没变 -> info toast，不调 overwrite；
 *  - defRadius / defInner 低于新下限时抬到下限（默认值不得低于最小值）；
 *  - 写成功 -> 重读一遍（界面显示的是平台的真实值）再 toast；
 *    写失败 -> error toast，同样重读，绝不谎报"已改"。 */
function bgaLowerRuleToParams() {
  var st;
  try { st = bgaState(); } catch (e) { return null; }
  var rule = st.viaRule;
  if (!rule || !rule.ok) {
    bgaToast('读不到过孔规则，未做任何修改（请先在「设计规则」里确认 viaSize）', 'error');
    return null;
  }
  // 每次重找节点：不缓存 node 引用，避免改了上一份配置里的孤立对象。
  var node = bgaRuleLiveNode(st);
  if (!node) {
    bgaToast('读不到过孔规则，未做任何修改', 'error');
    return st.viaRule;
  }

  var params = st.params || BGA_DEFAULTS;
  var minRadiusMil = Number(params.viaDiameter) / 0.0254 / 2;
  var minInnerMil = Number(params.viaDrill) / 0.0254 / 2;
  var changed = false;
  if (isFinite(minRadiusMil) && minRadiusMil < node.minRadius) {
    node.minRadius = minRadiusMil;
    // 默认值不允许低于最小值，否则规则自身自相矛盾（DRC 又会报另一条）。
    if (typeof node.defRadius === 'number' && node.defRadius < minRadiusMil) {
      node.defRadius = minRadiusMil;
    }
    changed = true;
  }
  if (isFinite(minInnerMil) && minInnerMil < node.minInner) {
    node.minInner = minInnerMil;
    if (typeof node.defInner === 'number' && node.defInner < minInnerMil) {
      node.defInner = minInnerMil;
    }
    changed = true;
  }
  if (!changed) {
    bgaToast('规则下限已满足，无需修改', 'info');
    return st.viaRule;
  }

  var wrote;
  var writeErr = null;
  try {
    wrote = eda.pcb_Drc.overwriteCurrentRuleConfiguration(bgaRuleWritePayload(st.ruleRoot));
  } catch (e3) {
    wrote = false;
    writeErr = bgaErrText(e3);
  }
  if (wrote === false) {
    bgaToast('修改规则失败：' + (writeErr || '平台拒绝了本次写入'), 'error');
    bgaLogLine('[bga-fanout] 规则写入失败：' + (writeErr || 'rejected'));
    // 重读一遍：界面必须显示"平台里现在到底是什么"，不能留着我们改过的假象。
    try { bgaReadViaRule(); } catch (e4) { /* 忽略 */ }
    return st.viaRule;
  }

  // 写成功：以平台回读为准（弹窗里的三个数字必须和规则面板一致）。
  try { bgaReadViaRule(); } catch (e5) { /* 忽略：读失败也只是显示不出新值 */ }
  var now = st.viaRule || {};
  var msg = '规则已更新：最小盘径 ' + bgaMmText(now.minDiaMm) + ' mm / 最小孔径 ' +
    bgaMmText(now.minHoleMm) + ' mm，请重跑 DRC';
  bgaToast(msg, 'success');
  bgaLogLine('[bga-fanout] ' + msg + '（规则节点 ' + (now.path || '?') + '）');
  bgaBump();
  return now;
}

/* 批量写规则（0.3.0）：六项里改任意几项，逐项写回同一份 ruleRoot。
 * edits: { diMin?, diDef?, diMax?, hoMin?, hoDef?, hoMax? }，单位 mm **直径**。
 * 契约：
 *  - 只由弹窗的「同步到设计规则」按钮显式调用，绝不自动触发；
 *  - 先把"当前六项 + 本次 edits"合并后整体校验（改一项不能让另一条链越界），
 *    不通过 -> error toast，一个字都不写；
 *  - 只写 edits 里给出的字段，其余五项原样保留；
 *  - 半径换算只有一处：radius_mil = mm / 2 / 0.0254（bgaRuleDiaMmToRadius）；
 *  - overwrite 失败 -> error toast + 重读（界面显示平台里的旧值，绝不谎报"已改"）；
 *  - 成功 -> 重读一遍再 toast，界面以平台回读为准。
 * 界面那套"非法输入立刻回滚"只是第一道闸；这里是第二道，防止程序化调用绕过 UI。 */
function bgaWriteViaRule(edits) {
  var st = bgaState();
  var rule = st.viaRule;
  if (!rule || !rule.ok || !rule.mm) {
    bgaToast('读不到过孔规则，未做任何修改（请先在「设计规则」里确认 viaSize）', 'error');
    return st.viaRule;
  }
  var node = bgaRuleLiveNode(st);
  if (!node) {
    bgaToast('读不到过孔规则，未做任何修改', 'error');
    return st.viaRule;
  }

  // 只认六个已知键：拼错/多余字段一律忽略，绝不写成规则里的野字段。
  var merged = {};
  var given = [];
  var i;
  for (i = 0; i < BGA_RULE_MM_KEYS.length; i++) {
    var k = BGA_RULE_MM_KEYS[i];
    merged[k] = (typeof rule.mm[k] === 'number') ? rule.mm[k] : null;
    if (edits && Object.prototype.hasOwnProperty.call(edits, k)) {
      var v = Number(edits[k]);
      if (!isFinite(v)) {
        bgaToast('设计规则未修改：' + BGA_RULE_LABEL[k] + '不是有效数字', 'error');
        return st.viaRule;
      }
      merged[k] = v;
      given.push(k);
    }
  }
  if (!given.length) {
    bgaToast('没有要修改的规则项，未写入', 'info');
    return st.viaRule;
  }

  var bad = bgaRuleCheck(merged);
  if (bad) {
    // 尽量指出"哪一格"不对：把这次真的改过的格子逐格过一遍，拿单格结论拼一句人话。
    var detail = null;
    for (i = 0; i < given.length && !detail; i++) {
      var others = {};
      for (var q = 0; q < BGA_RULE_MM_KEYS.length; q++) {
        var qk = BGA_RULE_MM_KEYS[q];
        if (qk !== given[i]) { others[qk] = merged[qk]; }
      }
      var why = bgaValidateRuleField(merged[given[i]], given[i], others);
      if (why) { detail = BGA_RULE_LABEL[given[i]] + why; }
    }
    bgaToast('设计规则未修改：' + (detail || bad), 'error');
    return st.viaRule;
  }

  // 值没变就什么都不写：一次规则写入必须是"用户真的改了东西"。
  var changed = [];
  for (i = 0; i < given.length; i++) {
    if (!(typeof rule.mm[given[i]] === 'number') ||
        Math.abs(merged[given[i]] - rule.mm[given[i]]) > 1e-9) {
      changed.push(given[i]);
    }
  }
  if (!changed.length) {
    bgaToast('规则值未变化，未写入', 'info');
    return st.viaRule;
  }

  // 落盘：只动 edits 里给出的字段（mm 直径 -> mil 半径）。
  for (i = 0; i < changed.length; i++) {
    node[BGA_RULE_RAW_KEYS[BGA_RULE_MM_KEYS.indexOf(changed[i])]] =
      bgaRuleDiaMmToRadius(merged[changed[i]]);
  }

  var wrote;
  var writeErr = null;
  try {
    wrote = eda.pcb_Drc.overwriteCurrentRuleConfiguration(bgaRuleWritePayload(st.ruleRoot));
  } catch (e3) {
    wrote = false;
    writeErr = bgaErrText(e3);
  }
  if (wrote === false) {
    bgaToast('修改规则失败：' + (writeErr || '平台拒绝了本次写入'), 'error');
    bgaLogLine('[bga-fanout] 规则写入失败：' + (writeErr || 'rejected'));
    // 重读一遍：界面必须显示"平台里现在到底是什么"，不能留着我们改过的假象。
    try { bgaReadViaRule(); } catch (e4) { /* 忽略 */ }
    bgaBump();
    return st.viaRule;
  }

  // 写成功：以平台回读为准（表格里的六个数必须和规则面板一致）。
  try { bgaReadViaRule(); } catch (e5) { /* 忽略：读失败也只是显示不出新值 */ }
  var now = st.viaRule || {};
  var m = now.mm || {};
  var msg = '设计规则已更新：盘径 ' + bgaMmText(m.diMin) + ' / ' + bgaMmText(m.diDef) + ' / ' +
    bgaMmText(m.diMax) + ' mm，孔径 ' + bgaMmText(m.hoMin) + ' / ' + bgaMmText(m.hoDef) + ' / ' +
    bgaMmText(m.hoMax) + ' mm，请重跑 DRC';
  bgaToast(msg, 'success');
  bgaLogLine('[bga-fanout] ' + msg + '（规则节点 ' + (now.path || '?') + '）');
  bgaBump();
  return now;
}

/* ---------------- Task 7：写入图元 ----------------
 * 计划里的长度全是 mm（geometry 只认 mm），eda 的图元接口吃 mil：
 * 换算只在 bgaWriteItem 里调一次 eda.sys_Unit.mmToMil，别在别处再乘/除 0.0254。
 * 契约要点：
 *  - 有冲突且没勾"允许跳过冲突球" -> 一条都不写（半份扇出比不扇更糟）；
 *  - 单条失败只记自己那一笔，绝不让异常冒出去，也绝不中断其余；
 *  - 分批并发（BGA_WRITE_BATCH），不是几百个 await 串行。
 */
function bgaLogLine(msg) {
  // 与 bgaFailToast / bgaLogDiag 同一套路：sys_Log 可能整体缺失，记录本身不许抛。
  try {
    if (eda.sys_Log && typeof eda.sys_Log.add === 'function') { eda.sys_Log.add(String(msg)); }
  } catch (e) { /* 忽略 */ }
}

/* 从 create() 的返回值里取图元 id。
 * 文档说 create resolve 一个 primitive 对象，真机上可能是裸 id / { id } / { primitiveId }：
 * 按"方法 > 字段"的顺序试，全都取不到就返回 null（这一条不记进撤销清单，宁少删不错删）。 */
function bgaPrimitiveId(p) {
  if (p === undefined || p === null) { return null; }
  try {
    if (typeof p.getState_PrimitiveId === 'function') {
      var id = p.getState_PrimitiveId();
      if (id !== undefined && id !== null && id !== '') { return id; }
    }
  } catch (e) { /* 回退到字段 */ }
  if (p.primitiveId !== undefined && p.primitiveId !== null) { return p.primitiveId; }
  if (p.id !== undefined && p.id !== null) { return p.id; }
  return null;
}

// 过孔 id 与短线 id 共用一个上限：超出的不再记，避免几百次 apply 后状态无限增长。
function bgaPushUndoId(acc, key, id) {
  if (id === undefined || id === null || id === '') { return false; }
  if (acc.viaIds.length + acc.lineIds.length >= BGA_MAX_UNDO_IDS) { return false; }
  acc[key].push(id);
  return true;
}

// 上一次的清单挪进历史（最多留 BGA_MAX_UNDO_APPLIES 次）：连点几次「应用」也能一次撤一批。
function bgaPushApplyHistory(st) {
  if (!st.lastApply) { return; }
  if (!st.applyHistory) { st.applyHistory = []; }
  st.applyHistory.push(st.lastApply);
  while (st.applyHistory.length > BGA_MAX_UNDO_APPLIES) { st.applyHistory.shift(); }
}

// 写一条计划项：先过孔，再短线。返回的 promise 永不 reject（Promise.all 才敢用）。
// 过孔没写成就跳过短线：没有孔的短线是悬空的，还要多记一次失败，坏处更大。
// 成功的图元 id 记进 acc.viaIds / acc.lineIds，供"撤销本次扇出"批量删除。
// params 是写的时候用的那组尺寸（viaDrill / viaDiameter / trackWidth），重做要按它写回去。
function bgaWriteItem(params, it, toMil, acc) {
  var via;
  // 紧焊盘（间距 ≤0.4 mm）：用户选「不生成」就不写；选「按盲埋孔生成」就只能写盲埋孔，
  // 尺寸用计划项里定的那组。
  var tight = !!it.tight;
  if (tight && params.tightMode === 'skip') {
    acc.tightSkipped = (acc.tightSkipped || 0) + 1;
    return Promise.resolve();
  }
  // 过孔类型：紧焊盘按 tightMode；其余先看这颗焊盘自己设的（padViaType，按 padIndex），再看网络；
  // 盲埋孔（1）必须带板子里已有的盲埋孔规则名，通孔（0）不带。
  var padKey = (typeof it.padIndex === 'number') ? String(it.padIndex) : null;
  var padType = (padKey !== null && params.padViaType &&
    Object.prototype.hasOwnProperty.call(params.padViaType, padKey)) ? params.padViaType[padKey] : '';
  var blind;
  if (tight) { blind = params.tightMode === 'blind'; }
  else if (padType === 'blind') { blind = true; }
  else if (padType === 'through') { blind = false; }
  else { blind = !!(params.netViaType && params.netViaType[it.net] === 'blind'); }
  var drill = tight && it.tightVia ? it.tightVia.drill : params.viaDrill;
  var dia = tight && it.tightVia ? it.tightVia.diameter : params.viaDiameter;
  // 规则：焊盘自己选的 > 网络自己选的 > 当时的默认规则。
  var own = (params.netBlindRule && params.netBlindRule[it.net]) || '';
  var ownPad = (padKey !== null && params.padBlindRule && params.padBlindRule[padKey]) || '';
  var ruleName = blind ? (ownPad || own || params.blindRuleName || '') : '';
  if (blind && !ruleName) {
    // 选了盲埋孔却没有任何规则：宁可不写，也不能写成一个没有层定义的"盲埋孔"。
    acc.viaFail++;
    acc.blindNoRule = (acc.blindNoRule || 0) + 1;
    return Promise.resolve();
  }
  try {
    via = eda.pcb_PrimitiveVia.create(it.net, toMil(it.via.x), toMil(it.via.y),
      toMil(drill), toMil(dia), blind ? 1 : 0, blind ? ruleName : null);
  } catch (e) {
    // 同步抛（接口缺失/参数被拒）与异步 reject 等价：这一项记失败，继续下一项。
    acc.viaFail++;
    return Promise.resolve();
  }
  return Promise.resolve(via).then(function (v) {
    // 平台成功时可能 resolve undefined / null，只有明确的 false 才算失败。
    if (v === false) { acc.viaFail++; return; }
    acc.viaOk++;
    // 记进撤销清单的才同时记进重做清单：没记 id 的图元撤销删不掉，重做再写一遍就成了重复。
    if (bgaPushUndoId(acc, 'viaIds', bgaPrimitiveId(v)) && acc.items) { acc.items.push(it); }
    // 盘中孔（center）的计划项没有短线：孔铜直接连焊盘，这里一条线都不写。
    // 跳过不是失败，也不能记 lineOk —— 计数必须如实反映"写了几段线"。
    if (!it.trace) { return; }
    var line;
    try {
      line = eda.pcb_PrimitiveLine.create(it.net, BGA_TOP_LAYER,
        toMil(it.trace.x1), toMil(it.trace.y1), toMil(it.trace.x2), toMil(it.trace.y2),
        toMil(params.trackWidth));
    } catch (e2) {
      acc.lineFail++;
      return;
    }
    return Promise.resolve(line).then(function (w) {
      if (w === false) { acc.lineFail++; return; }
      acc.lineOk++;
      bgaPushUndoId(acc, 'lineIds', bgaPrimitiveId(w));
    }, function () {
      acc.lineFail++;
    });
  }, function () {
    acc.viaFail++;
  });
}

// 分批跑：每批 Promise.all，批与批之间串行。单条不 reject，所以一批里坏一条
// 不会把整批拖成失败。
function bgaWriteBatch(params, list, toMil, acc) {
  var at = 0;
  var run = function () {
    if (at >= list.length) { return Promise.resolve(); }
    var batch = list.slice(at, at + BGA_WRITE_BATCH);
    at += BGA_WRITE_BATCH;
    return Promise.all(batch.map(function (it) {
      return bgaWriteItem(params, it, toMil, acc);
    })).then(run);
  };
  return run();
}

// 紧焊盘清单：应用前交回弹窗，由用户决定。
function bgaTightReport(st, items) {
  var pads = items.map(function (it) {
    var size = it.tightVia || { diameter: st.params.viaDiameter, drill: st.params.viaDrill };
    return {
      number: it.number, net: it.net, pitch: it.tightPitch, status: it.tightStatus,
      reason: it.tightReason || '', overflow: !!it.tightOverflow,
      viaDiameter: size.diameter, viaDrill: size.drill,
      rule: bgaBlindRuleForNet(st, it.net)
    };
  });
  return {
    count: pads.length, hasRule: !!((st.blindRules || []).length), ruleName: st.blindRuleName || '', pads: pads
  };
}

function bgaApply(opts) {
  var st = bgaState();
  var plan = st.plan;
  var items = (plan && plan.items) ? plan.items : [];
  if (!items.length) {
    bgaToast('没有可写入的扇出项', 'warn');
    return Promise.resolve();
  }
  var conflicts = (plan.conflicts && plan.conflicts.length) ? plan.conflicts : [];
  // 计划级冲突（number === '*'）影响每一个球，没有"跳过冲突球"这回事：勾了开关也一律拒绝。
  var planGap = geoFirstPlanGap(conflicts);
  if (planGap) {
    bgaToast('存在计划级冲突（' + planGap + '），按整片阵列的间隙计算，无法逐球跳过，已禁止写入', 'error');
    return Promise.resolve();
  }
  if (conflicts.length && !st.params.allowSkipConflict) {
    bgaToast('存在冲突，已禁止写入（可勾选「允许跳过冲突球」）', 'error');
    return Promise.resolve();
  }
  // 只跳过"在冲突表里出现过"的球，其余照写；冲突表可能对同一球记多条，这里按球号去重。
  var bad = {};
  for (var i = 0; i < conflicts.length; i++) { bad[conflicts[i].number] = true; }
  var list = [];
  for (var j = 0; j < items.length; j++) {
    if (!bad[items[j].number]) { list.push(items[j]); }
  }
  if (!list.length) {
    // 冲突球全被跳过：仍然一条图元都不写，"已生成 0 个过孔"是假成功。
    bgaToast('冲突球已全部跳过，没有可写入的扇出项', 'warn');
    return Promise.resolve();
  }

  // 紧焊盘（间距 ≤0.4 mm）只能生成盲埋孔：没带决定先不写，把清单交回弹窗。
  var tightMode = (opts && (opts.tight === 'blind' || opts.tight === 'skip')) ? opts.tight : '';
  var tightItems = list.filter(function (it) { return !!it.tight; });
  if (tightItems.length && !tightMode) {
    return Promise.resolve({ pending: bgaTightReport(st, tightItems) });
  }
  if (tightMode === 'blind' && !(st.blindRules && st.blindRules.length)) {
    bgaToast('板子没有盲埋孔规则，无法按盲埋孔生成；请先点「一键生成盲埋孔规则」', 'error');
    return Promise.resolve();
  }

  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  var acc = { viaOk: 0, lineOk: 0, viaFail: 0, lineFail: 0, viaIds: [], lineIds: [], items: [] };
  // 写的时候用哪组参数要记下来：重做按当时的尺寸与过孔类型写回去，而不是按"现在的"参数。
  var typeMap = {};
  var srcTypes = st.netViaType || {};
  for (var tk in srcTypes) {
    if (Object.prototype.hasOwnProperty.call(srcTypes, tk) && srcTypes[tk] === 'blind') { typeMap[tk] = 'blind'; }
  }
  var ruleMap = {};
  var srcRules = st.netBlindRule || {};
  for (var rk in srcRules) {
    if (Object.prototype.hasOwnProperty.call(srcRules, rk) && srcRules[rk]) { ruleMap[rk] = srcRules[rk]; }
  }
  // 单颗焊盘的过孔类型 / 规则也快照进去：重做按当时的设置写回。
  var padTypeMap = {};
  var srcPadTypes = st.padViaType || {};
  for (var pk in srcPadTypes) {
    if (Object.prototype.hasOwnProperty.call(srcPadTypes, pk) &&
        (srcPadTypes[pk] === 'blind' || srcPadTypes[pk] === 'through')) { padTypeMap[pk] = srcPadTypes[pk]; }
  }
  var padRuleMap = {};
  var srcPadRules = st.padBlindRule || {};
  for (var pk2 in srcPadRules) {
    if (Object.prototype.hasOwnProperty.call(srcPadRules, pk2) && srcPadRules[pk2]) { padRuleMap[pk2] = srcPadRules[pk2]; }
  }
  var params = {
    viaDrill: st.params.viaDrill, viaDiameter: st.params.viaDiameter, trackWidth: st.params.trackWidth,
    netViaType: typeMap, blindRuleName: st.blindRuleName || '', netBlindRule: ruleMap,
    padViaType: padTypeMap, padBlindRule: padRuleMap,
    tightMode: tightMode
  };
  return bgaWriteBatch(params, list, toMil, acc).then(function () {
    var failed = acc.viaFail + acc.lineFail;
    var msg = '已生成 ' + acc.viaOk + ' 个过孔、' + acc.lineOk + ' 段短线' + (failed ? '，失败 ' + failed : '');
    if (acc.blindNoRule) { msg += '（' + acc.blindNoRule + ' 个盲埋孔没有可用的盲埋孔规则，未写入）'; }
    if (tightItems.length) {
      msg += tightMode === 'blind'
        ? '；' + tightItems.length + ' 颗 ≤0.4 mm 焊盘按盲埋孔生成'
        : '；' + tightItems.length + ' 颗 ≤0.4 mm 焊盘未扇出';
    }
    bgaToast(msg, failed ? 'warn' : 'success');
    bgaLogLine('[bga-fanout] 写入结果：' + msg +
      '（计划 ' + items.length + ' 项，跳过冲突 ' + (items.length - list.length) + ' 项）');
    // 一条都没写出去就别覆盖上一次的撤销清单：旧扇出仍然可以撤。
    var kept = acc.viaIds.length + acc.lineIds.length;
    if (kept) {
      bgaPushApplyHistory(st);
      st.lastApply = { vias: acc.viaIds, lines: acc.lineIds, at: bgaNow(), count: kept, items: acc.items, params: params };
      st.redoStack = [];   // 新的应用之后，更早撤销的那批不能再重做
    }
    bgaBump();
  }, function (e) {
    // 单条从不 reject，走到这里只能是批次机制自身出错：兜住它，调用方永远拿不到 rejection。
    var text = bgaErrText(e);
    bgaLogLine('[bga-fanout] 写入异常：' + text);
    bgaToast('写入失败：' + text, 'error');
  });
}

/* 撤销最近一次「应用」（0.2.3）：平台没有事务，只能记住 apply 写出的图元 id 再删掉。
 * 规则：
 *  - 没有 lastApply（或 id 全空）→ 只提示，绝不调 delete；
 *  - 删除分四档往下救：整批（10 个一批）→ 单元素数组 → 裸 id → 按对象（get 读回来再删）。
 *    真机上批量 delete 的失败形态没有验证过（可能 reject、可能 resolve false、可能只认某一种参数形式），
 *    所以任何一档的 false / reject 都算失败并继续往下试，失败原因拼成一句给用户看；
 *  - 全部成功 → 露出上一次的清单（applyHistory），可以接着撤；部分失败 → 只留失败的 id，可再点一次；
 *  - 永不抛：同步异常（接口缺失 / 参数被拒）也要归一化成"失败了 N 个"。 */
function bgaUndoLastApply() {
  var st;
  try {
    st = bgaState();
  } catch (e) {
    return Promise.resolve();
  }
  var last = st.lastApply || null;
  var vias = (last && last.vias) ? last.vias.slice() : [];
  var lines = (last && last.lines) ? last.lines.slice() : [];
  if (!vias.length && !lines.length) {
    bgaToast('没有可撤销的扇出', 'info');
    return Promise.resolve();
  }

  var res = { viaOk: 0, viaFail: 0, lineOk: 0, lineFail: 0, why: [] };
  var noteWhy = function (text) {
    var t = bgaClip(text, 160);   // 平台给的错误可能很长，提示里只留一句能读的
    if (text && res.why.length < 3 && res.why.indexOf(t) < 0) { res.why.push(t); }
  };

  // 删一个 id：单元素数组 -> 裸 id -> 读回对象再删。成功返回 null，失败返回原因。
  function dropOne(api, id) {
    var why = '';
    var fail = function (text) {
      if (!text) { return; }
      if (!why) { why = text; } else if (why.slice(-text.length) !== text) { why += '；' + text; }
    };
    var asObject = function () {
      if (typeof api.get !== 'function') { return Promise.resolve(why || '删除失败'); }
      return bgaAsPromise(function () { return api.get(id); }).then(function (obj) {
        if (!obj) { fail('按 id 读不到该图元'); return why || '删除失败'; }
        return bgaAsPromise(function () { return api.delete(obj); }).then(function (v) {
          if (v === false) { fail('按对象删除返回 false'); return why; }
          return null;
        }, function (e) {
          fail('按对象删除失败：' + bgaErrText(e));
          return why;
        });
      }, function (e) {
        fail('读图元失败：' + bgaErrText(e));
        return why;
      });
    };
    var asBare = function () {
      return bgaAsPromise(function () { return api.delete(id); }).then(function (v) {
        if (v !== false) { return null; }
        fail('delete 返回 false');
        return asObject();
      }, function (e) {
        fail(bgaErrText(e));
        return asObject();
      });
    };
    return bgaAsPromise(function () { return api.delete([id]); }).then(function (v) {
      if (v !== false) { return null; }
      fail('delete 返回 false');
      return asBare();
    }, function (e) {
      fail(bgaErrText(e));
      return asBare();
    });
  }

  // 删一批 id：整批成功就过；整批失败（reject 或 false）就逐个补删。返回没删掉的 id。
  function dropMany(api, ids, okKey, failKey) {
    var left = [];
    var at = 0;
    var oneByOne = function (list, k) {
      if (k >= list.length) { return Promise.resolve(); }
      var id = list[k];
      return dropOne(api, id).then(function (why) {
        if (why === null) { res[okKey]++; } else { res[failKey]++; left.push(id); noteWhy(why); }
        return oneByOne(list, k + 1);
      });
    };
    var runBatch = function () {
      if (at >= ids.length) { return Promise.resolve(); }
      var batch = ids.slice(at, at + BGA_WRITE_BATCH);
      at += BGA_WRITE_BATCH;
      return bgaAsPromise(function () { return api.delete(batch); }).then(function (v) {
        if (v !== false) { res[okKey] += batch.length; return runBatch(); }
        return oneByOne(batch, 0);
      }, function () {
        return oneByOne(batch, 0);
      });
    };
    return runBatch().then(function () { return left; });
  }

  var keepVias = [];
  var keepLines = [];
  var chain = Promise.resolve();
  if (vias.length) {
    chain = chain.then(function () {
      return dropMany(eda.pcb_PrimitiveVia, vias, 'viaOk', 'viaFail');
    }).then(function (left) { keepVias = left; });
  }
  if (lines.length) {
    chain = chain.then(function () {
      return dropMany(eda.pcb_PrimitiveLine, lines, 'lineOk', 'lineFail');
    }).then(function (left) { keepLines = left; });
  }

  return chain.then(function () {
    var failed = res.viaFail + res.lineFail;
    var msg = '已撤销 ' + res.viaOk + ' 个过孔、' + res.lineOk + ' 段短线' +
      (failed ? '，失败 ' + failed + ' 个（可再点一次重试）' : '');
    if (failed && res.why.length) { msg += '；原因：' + res.why.join('；'); }
    if (failed) {
      // 失败的必须留着：否则"再点一次"就再也删不掉这些图元。
      st.lastApply = { vias: keepVias, lines: keepLines, at: bgaNow(), count: keepVias.length + keepLines.length };
    } else {
      // 全部撤掉：这一批进重做栈（带着当时的计划项与参数），再露出上一次的清单。
      if (last.items && last.items.length) {
        if (!st.redoStack) { st.redoStack = []; }
        st.redoStack.push({ items: last.items, params: last.params || null });
        while (st.redoStack.length > BGA_MAX_UNDO_APPLIES) { st.redoStack.shift(); }
      }
      st.lastApply = (st.applyHistory && st.applyHistory.length) ? st.applyHistory.pop() : null;
    }
    bgaToast(msg, failed ? 'warn' : 'success');
    bgaLogLine('[bga-fanout] 撤销结果：' + msg +
      (failed ? '｜失败过孔 id：' + keepVias.slice(0, 10).join(',') + '｜失败短线 id：' + keepLines.slice(0, 10).join(',') : ''));
    bgaBump();
  }).catch(function (e) {
    // 每一档 delete 都有失败分支，理论上到不了这里；兜住它，调用方永远拿不到 rejection。
    var text = bgaErrText(e);
    bgaLogLine('[bga-fanout] 撤销异常：' + text);
    bgaToast('撤销失败：' + text, 'error');
  });
}

/* 重做最近一次撤销的扇出：把刚撤掉的那一批（计划项 + 当时的尺寸）原样写回板子。
 *  - 没有可重做的 → 只提示，不写图元；
 *  - 写出去的图元重新记进撤销清单（上一次的清单挪进历史），所以重做之后还能再撤；
 *  - 一条都没写出来 → 放回重做栈，用户可以再点一次；
 *  - 永不抛。 */
function bgaRedoLastApply() {
  var st;
  try {
    st = bgaState();
  } catch (e) {
    return Promise.resolve();
  }
  var stack = st.redoStack || [];
  var redo = stack.length ? stack[stack.length - 1] : null;
  if (!redo || !redo.items || !redo.items.length) {
    bgaToast('没有可重做的扇出', 'info');
    return Promise.resolve();
  }
  var params = redo.params || {
    viaDrill: st.params.viaDrill, viaDiameter: st.params.viaDiameter, trackWidth: st.params.trackWidth,
    netViaType: {}, blindRuleName: '', netBlindRule: {}, padViaType: {}, padBlindRule: {}
  };
  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  var acc = { viaOk: 0, lineOk: 0, viaFail: 0, lineFail: 0, viaIds: [], lineIds: [], items: [] };
  return bgaWriteBatch(params, redo.items, toMil, acc).then(function () {
    var failed = acc.viaFail + acc.lineFail;
    var kept = acc.viaIds.length + acc.lineIds.length;
    var msg = '已重做 ' + acc.viaOk + ' 个过孔、' + acc.lineOk + ' 段短线' + (failed ? '，失败 ' + failed : '');
    if (kept) {
      stack.pop();
      bgaPushApplyHistory(st);
      st.lastApply = { vias: acc.viaIds, lines: acc.lineIds, at: bgaNow(), count: kept, items: acc.items, params: params };
    }
    bgaToast(msg, failed ? 'warn' : 'success');
    bgaLogLine('[bga-fanout] 重做结果：' + msg);
    bgaBump();
  }, function (e) {
    var text = bgaErrText(e);
    bgaLogLine('[bga-fanout] 重做异常：' + text);
    bgaToast('重做失败：' + text, 'error');
  });
}

/* iframe 只能通过 eda.__bgaFanout.actions 调用沙箱函数（顶层函数不会暴露到
 * script space 上）。每次开窗重装一遍：状态挂在 eda 上，重入后引用换成新一份即可。
 * apply 自 0.2.0 起安装（Task 7 写入图元）；undoLast 自 0.2.3 起安装；
 * lowerRule 自 0.2.4 起安装（只由弹窗按钮显式调用，绝不自动改规则）；
 * resize 自 0.2.5 起安装（顶栏折叠按钮改窗口高度，失败只记日志）；
 * writeRule 自 0.3.0 起安装（表格六项逐项写回，同样只由按钮触发）。 */
function bgaInstallActions() {
  var st = bgaState();
  // 版本号每次开窗都重写一遍：热更新后状态对象可能是旧版留下的，没有这个字段。
  st.version = BGA.version;
  st.actions = {
    pick: bgaRequestPick,
    setParams: bgaSetParams,
    setNets: bgaSetNets,
    highlight: bgaHighlightNets,
    cancelPick: bgaCancelPickFromUi,
    apply: bgaApply,
    undoLast: bgaUndoLastApply,
    redoLast: bgaRedoLastApply,
    setNetViaType: bgaSetNetViaType,
    setPadViaType: bgaSetPadViaType,
    setBlindRule: bgaSetBlindRule,
    setNetBlindRule: bgaSetNetBlindRule,
    refreshBoard: bgaRefreshBoard,
    generateBlindRules: bgaGenerateBlindRules,
    writeBlindRules: bgaWriteBlindRules,
    lowerRule: bgaLowerRuleToParams,
    writeRule: bgaWriteViaRule,
    recommend: bgaRecommendParams,
    locate: bgaLocateConflict,
    resize: bgaResizeFrame
  };
  return st.actions;
}

function bgaInspect() {
  eda.pcb_SelectControl.getAllSelectedPrimitives().then(function (prims) {
    var first = prims && prims[0];
    bgaToast('首图元字段：' + (first ? Object.keys(first).join(',') : '无选中'), 'info');
    if (typeof console !== 'undefined') {
      console.log('[bga-fanout] primitive keys:', first ? Object.keys(first) : null, first);
    }
  });
}
