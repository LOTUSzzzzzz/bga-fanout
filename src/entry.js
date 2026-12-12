/* BGA 自动扇出 - 沙箱入口（Task 7：把预览出的扇出真正写到 PCB 上）
 * 可重入：每次触发都会重新执行整个文件，顶层只放常量与函数声明，不放副作用。
 * 沙箱禁止 document / window / fetch / eval / Function / localStorage；一切走 eda.*。
 * 弹窗（iframe/fanout.html）只能通过 eda.__bgaFanout 读写状态、经 __bgaFanout.actions
 * 回调本文件的函数；顶层函数不会暴露到 script space 上。
 */

var BGA = {
  // 版本号必须和 extension.json 的 version 同步：诊断信息里要报出来，
  // 用户反馈"还是打不开"时先确认他装的到底是哪一版。
  version: '0.4.1',
  iframeId: 'bgaFanout',
  html: '/iframe/fanout.html',
  width: 820,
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

// 一批并发写多少条。几百个球一条条 await 会慢到用户以为卡死；一次全发又会压垮
// 客户端。10 条一批是"够快 + 单条失败还能各自记账"的折中。
var BGA_WRITE_BATCH = 10;

/* 盘中孔（via-in-pad / POFV）的参数收敛（0.2.6）。
 * 孔环必须留在焊盘内部：单边至少要留一圈环宽，否则孔环会从焊盘边缘溢出去，
 * 板厂也没法做树脂塞孔 + 电镀填平。0.05mm 是 0.8mm pitch / 0.39mm 焊盘下的经验下限
 * （0.39 − 2×0.05 = 0.29mm 盘径，孔径再留 0.1mm 余量 -> 0.19mm）。 */
var BGA_VIP_RING = 0.05;
var BGA_VIP_DRILL_GAP = 0.1;

/* 自建撤销（0.2.3）。平台没有事务/命令组 API，apply 写出去的每个图元都是独立的
 * undo 步骤（实测 380 孔 + 380 线要按 760 次 Ctrl+Z）。因此由扩展记住"最近一次
 * 扇出创建了哪些图元"，用批量 delete 一次撤掉。
 * 只保留最近一次；上限防止反复 apply 后状态无限增长。 */
var BGA_MAX_UNDO_IDS = 5000;

function bgaState() {
  if (!eda[BGA.stateKey]) {
    eda[BGA.stateKey] = {
      phase: 'idle',
      component: null,
      pads: [],
      array: null,
      // 计划是纯派生数据：参数 / 网络清单 / 器件任一变化都整份重算。
      plan: null,
      // 最近一次 apply 写出的图元 id（自建撤销用）。null = 没有可撤销的扇出。
      lastApply: null,
      // ECO 局部重布线（实验分支）：eco 是最近一次预览（board + result），计划一变就置空；
      // ecoUndo 是应用账本（写前落账，撤销时照账回放）；ecoBusy = 正在读板 / 写板。
      eco: null,
      ecoUndo: null,
      ecoBusy: false,
      applyBusy: false,
      // 差分对默认不拆（规格 §2.2）。用户可以在 ECO 面板取消勾选：取消后差分对按单端重布
      //（连通性不变，但耦合与阻抗会变），结果里照常校验间距与连通。
      ecoProtectDiff: true,
      params: JSON.parse(JSON.stringify(BGA_DEFAULTS)),
      // 网络清单：netClasses 是分类结果（signal|power|ground|none），
      // allowedNets 是弹窗里勾选框的真实来源（net -> boolean）。
      // netsDirty 只记录"用户手动改过清单"这件事本身（供诊断/后续功能用）：
      // 0.3.2 起它**不再**挡住 skip* 开关 —— 那两个开关是整组批量操作，任何时候都生效。
      netClasses: {},
      allowedNets: null,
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
    bgaToast('BGA 扇出插件已就绪', 'success');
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
      title: 'BGA 自动扇出',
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
      var pads = pins.map(function (pin) {
        var w = pin.width || pin.padWidth || 0;
        var h = pin.height || pin.padHeight || 0;
        var dia = pin.diameter || pin.padSize || pin.size || 0;
        // 实测 pcb_PrimitivePad.getAll 会返回 pad: ["ELLIPSE", 9.4, 9.4]（mil）。
        if (!dia && Object.prototype.toString.call(pin.pad) === '[object Array]' && pin.pad.length >= 3) {
          dia = pin.pad[1];
        }
        var num = (pin.padNumber !== undefined) ? pin.padNumber
                : (pin.number !== undefined ? pin.number : (pin.pinNumber !== undefined ? pin.pinNumber : ''));
        // 图元 ID：点击冲突定位时要按 ID 选中这颗焊盘。接口形状各版本不一，逐级回退；取不到就留空。
        var pid = '';
        try {
          if (typeof pin.getState_PrimitiveId === 'function') { pid = pin.getState_PrimitiveId(); }
          else if (pin.primitiveId) { pid = pin.primitiveId; }
          else if (pin.id) { pid = pin.id; }
        } catch (e) { pid = ''; }
        return {
          number: String(num),
          primitiveId: (pid === undefined || pid === null) ? '' : String(pid),
          x: mm(pin.x),
          y: mm(pin.y),
          net: (pin.net !== undefined && pin.net !== null) ? String(pin.net)
             : ((pin.netName !== undefined && pin.netName !== null) ? String(pin.netName) : ''),
          // 宽高必须原样投影：geoRadiusOf 的 width/2、height/2 回退否则永远打不到，
          // 矩形无 diameter 的焊盘会静默 r:0，从而跳过该盘的间距校验。
          width: mm(w),
          height: mm(h),
          r: mm(dia || w || h) / 2
        };
      });
      var array = geoDetectArray(pads, { minPads: 40 });
      var netClasses = bgaClassifyNets(pads);
      // 全部成功后才提交：失败时旧 component/pads/array/netClasses 保持同源。
      st.component = component;
      st.pads = pads;
      st.array = array;
      st.netClasses = netClasses;
      st.allowedNets = bgaDefaultAllowedNets(netClasses, st.params);
      st.netsDirty = false;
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
        if (recPadDia !== null) { st.recommend = geoRecommend(array.pitch, recPadDia); }
        // 严格判等：热更新后复用旧状态时 paramsDirty 可能是 undefined，不能当成“没改过”。
        if (st.recommend && st.recommend.ok && st.paramsDirty === false) {
          geoApplyRecommend(st.params, st.recommend);
        }
      }
      // 规则只读：换器件后顺手读一次，弹窗里的"设计规则（过孔）"才有值，
      // 几何上限也才有 pitch/padR 可算。写规则永远只由用户点按钮触发。
      bgaReadViaRule();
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

// 向下取整到 0.01mm：收敛只能往小里取，宁可再紧一点也不能超出焊盘。
function bgaFloor2(v) { return Math.floor(v * 100) / 100; }

/* center 模式下把过孔参数压进焊盘，返回收敛说明（没收敛就是空数组）。
 *  - 只降不升：狗骨模式一个字都不改；收敛值只属于盘中孔，切回狗骨时由
 *    bgaSetParams 用 st.dogBoneVia 恢复切之前的那一组；
 *  - 没有器件（读不到焊盘）就不收敛 —— 上限算不出来时宁可不动作；
 *  - 退化焊盘（收敛结果 < 0.01mm）同样不动作：把盘径写成 0 比溢出更糟。 */
function bgaConvergeVipParams(st) {
  var notes = [];
  var p = st ? st.params : null;
  if (!p || p.direction !== 'center') { return notes; }
  var padDia = bgaPadDiaMm(st);
  if (padDia === null) { return notes; }

  var maxVia = padDia - 2 * BGA_VIP_RING;
  if (maxVia > 0 && p.viaDiameter > maxVia) {
    var toVia = bgaFloor2(maxVia);
    if (toVia >= 0.01) {
      var fromVia = p.viaDiameter;
      p.viaDiameter = toVia;
      notes.push('已把盘径从 ' + bgaMmText(fromVia) + ' 收敛为 ' + bgaMmText(toVia) +
        ' mm（焊盘 ' + bgaMmText(padDia) + ' − 环宽 ' + (2 * BGA_VIP_RING).toFixed(2) + '）');
    }
  }

  // 孔径上限跟**盘径上限**走（不是跟最终盘径）：0.29 盘径最多配 0.19 孔径。
  var maxDrill = maxVia - BGA_VIP_DRILL_GAP;
  if (maxDrill > 0 && p.viaDrill > maxDrill) {
    var toDrill = bgaFloor2(maxDrill);
    if (toDrill >= 0.01) {
      var fromDrill = p.viaDrill;
      p.viaDrill = toDrill;
      notes.push('已把孔径从 ' + bgaMmText(fromDrill) + ' 收敛为 ' + bgaMmText(toDrill) +
        ' mm（上限 = 盘径 ' + bgaMmText(maxVia) + ' − ' + bgaMmText(BGA_VIP_DRILL_GAP) + '）');
    }
  }
  return notes;
}

/* 「采用推荐参数」：用户随时一键回到推荐值，并清掉 paramsDirty
 * （之后换器件会重新自动套用）。无器件 / 无解都只提示，不改任何状态。 */
function bgaRecommendParams() {
  var st = bgaState();
  var rec = st.recommend;
  if (!st.component || !rec) {
    bgaToast('请先选择器件', 'warn');
    return st.params;
  }
  if (!rec.ok) {
    bgaToast('这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）', 'warn');
    return st.params;
  }
  geoApplyRecommend(st.params, rec);
  st.paramsDirty = false;
  st.vipNotes = [];
  bgaUpdatePlanWarning(st);
  bgaComputePlan();
  bgaBump();
  bgaToast('已采用推荐参数', 'success');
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
    if (padDia !== null && !geoViaFitsPad(p.viaDiameter, padDia)) {
      notes.push('过孔盘径大于焊盘直径，盘中孔会溢出焊盘边缘');
    }
    notes.push('盘中孔需要树脂塞孔+电镀填平（POFV）工艺，请确认板厂支持');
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
  // 计划一变，旧的 ECO 预览结果就不再对应这块板子：置空，强制重新预览。
  // 撤销账本（ecoUndo）不动：它记的是已经写到板上的东西，与计划无关。
  st.eco = null;
  // 规则与本板几何能不能共存，跟着同一份数据（pitch / padR / clearance）重算。
  bgaUpdateRuleCheck(st);
  // 软提示只依赖参数与焊盘尺寸，不依赖这一轮计划是否成立：放在早退之前，
  // 换器件 / 改方向都不会把上一条过期的 warning 留在界面上。
  bgaUpdatePlanWarning(st);
  if (!st.component || !st.pads.length) { return null; }
  var arr = st.array;
  if (!arr || !arr.ok) {
    // v1 只支持规则方阵；识别不出就明确拒绝，不静默降级成"按默认 pitch 摆孔"。
    st.error = (arr && arr.reason) ? arr.reason : 'no-array';
    return null;
  }
  st.plan = geoPlan(st.pads, {
    pitch: arr.pitch,
    direction: st.params.direction,
    skipPower: st.params.skipPower,
    skipNC: st.params.skipNC,
    // allowedNets 非空时 geoPlan 以清单为准：勾选优先于"跳过电源/地"开关。
    allowedNets: st.allowedNets || undefined,
    viaDiameter: st.params.viaDiameter,
    trackWidth: st.params.trackWidth,
    clearance: st.params.clearance,
    obstacles: {}
  });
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

// 弹窗里的网络清单：整份替换（"全选/全不选/单个勾选"都走这里）。
// 空对象语义是"一个都不扇"，因此不能退化成 null（null 会回到 skip* 分支）。
function bgaSetNets(map) {
  var st = bgaState();
  var next = {};
  if (map && typeof map === 'object') {
    for (var k in map) {
      if (Object.prototype.hasOwnProperty.call(map, k)) { next[k] = !!map[k]; }
    }
  }
  st.allowedNets = next;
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
 * 入参不是有限数（或 pitch 非正）时返回 null —— 没读器件就不该报一个假的几何上限。 */
function bgaRuleCeiling(pitchMm, padRMm, clearanceMm) {
  if (typeof pitchMm !== 'number' || typeof padRMm !== 'number' || typeof clearanceMm !== 'number') {
    return null;
  }
  if (!isFinite(pitchMm) || !isFinite(padRMm) || !isFinite(clearanceMm) || pitchMm <= 0) { return null; }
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

// 给 toast 用的 mm 文本：最多 3 位小数、去掉尾随零（0.4 / 0.441 / 10）。
function bgaMmText(v) {
  if (typeof v !== 'number' || !isFinite(v)) { return '—'; }
  var s = v.toFixed(3);
  return s.replace(/\.?0+$/, '') || '0';
}

// 规则快照 + 几何上限一起算：pitch 取已识别阵列的间距、padR 取第一个焊盘的半径、
// clearance 取当前参数。三者任一缺失就 ceilingMm=null、conflict=false。
function bgaUpdateRuleCheck(st) {
  var s = st || bgaState();
  var pitch = (s.array && s.array.ok && typeof s.array.pitch === 'number') ? s.array.pitch : null;
  var padR = (s.pads && s.pads.length && typeof s.pads[0].r === 'number') ? s.pads[0].r : null;
  var clr = (s.params && typeof s.params.clearance === 'number') ? s.params.clearance : null;
  var ceiling = (pitch === null || padR === null || clr === null) ? null : bgaRuleCeiling(pitch, padR, clr);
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
function bgaReadViaRule() {
  var st = bgaState();
  st.ruleRoot = null;
  st.viaRule = { ok: false };
  st.ruleDebug = null;

  var api = null;
  try { api = (typeof eda === 'undefined') ? null : eda.pcb_Drc; } catch (e0) { api = null; }
  var shape = bgaRuleApiShape(api);
  if (!bgaFnOk(api, 'getCurrentRuleConfiguration')) {
    // 接口不在或改了名：ruleDebug.api 里 hasDrc / 四个 typeof 就是直接答案。
    st.ruleDebug = bgaRuleDebugMake('api-missing', shape, null, undefined);
    try { bgaUpdateRuleCheck(st); } catch (e1) { /* 忽略：上限算不出来也不影响读取结论 */ }
    return st.viaRule;
  }

  var root;
  try {
    root = api.getCurrentRuleConfiguration();
  } catch (e2) {
    st.ruleRoot = null;
    st.viaRule = { ok: false };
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
    try {
      root.then(function (cfg) {
        try { bgaRuleApplyConfig(st, shape, cfg); } catch (e6) { /* 回调里绝不让异常冒出去 */ }
        try { bgaBump(); } catch (e7) { /* 界面重画失败也不影响结论 */ }
      }, function (err) {
        try {
          st.ruleRoot = null;
          st.viaRule = { ok: false };
          st.ruleDebug = bgaRuleDebugMake('reject', shape, bgaErrText(err), undefined);
          bgaUpdateRuleCheck(st);
        } catch (e8) { /* 忽略 */ }
        try { bgaBump(); } catch (e9) { /* 忽略 */ }
      });
    } catch (e10) { /* then 不可靠：保留 empty 结论，不再往下走 */ }
    return st.viaRule;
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
    wrote = eda.pcb_Drc.overwriteCurrentRuleConfiguration(st.ruleRoot);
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
    wrote = eda.pcb_Drc.overwriteCurrentRuleConfiguration(st.ruleRoot);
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
  if (id === undefined || id === null || id === '') { return; }
  if (acc.viaIds.length + acc.lineIds.length >= BGA_MAX_UNDO_IDS) { return; }
  acc[key].push(id);
}

// 写一条计划项：先过孔，再短线。返回的 promise 永不 reject（Promise.all 才敢用）。
// 过孔没写成就跳过短线：没有孔的短线是悬空的，还要多记一次失败，坏处更大。
// 成功的图元 id 记进 acc.viaIds / acc.lineIds，供"撤销本次扇出"批量删除。
function bgaWriteItem(st, it, toMil, acc) {
  var via;
  try {
    via = eda.pcb_PrimitiveVia.create(it.net, toMil(it.via.x), toMil(it.via.y),
      toMil(st.params.viaDrill), toMil(st.params.viaDiameter));
  } catch (e) {
    // 同步抛（接口缺失/参数被拒）与异步 reject 等价：这一项记失败，继续下一项。
    acc.viaFail++;
    return Promise.resolve();
  }
  return Promise.resolve(via).then(function (v) {
    // 平台成功时可能 resolve undefined / null，只有明确的 false 才算失败。
    if (v === false) { acc.viaFail++; return; }
    acc.viaOk++;
    bgaPushUndoId(acc, 'viaIds', bgaPrimitiveId(v));
    // 盘中孔（center）的计划项没有短线：孔铜直接连焊盘，这里一条线都不写。
    // 跳过不是失败，也不能记 lineOk —— 计数必须如实反映"写了几段线"。
    if (!it.trace) { return; }
    var line;
    try {
      line = eda.pcb_PrimitiveLine.create(it.net, BGA_TOP_LAYER,
        toMil(it.trace.x1), toMil(it.trace.y1), toMil(it.trace.x2), toMil(it.trace.y2),
        toMil(st.params.trackWidth));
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
function bgaWriteBatch(st, list, toMil, acc) {
  var at = 0;
  var run = function () {
    if (at >= list.length) { return Promise.resolve(); }
    var batch = list.slice(at, at + BGA_WRITE_BATCH);
    at += BGA_WRITE_BATCH;
    return Promise.all(batch.map(function (it) {
      return bgaWriteItem(st, it, toMil, acc);
    })).then(run);
  };
  return run();
}

function bgaApply() {
  var st = bgaState();
  // ECO 应用时已经把扇出写到了板上：再写一份就是重复的铜皮。
  if (st.ecoUndo) {
    bgaToast('板子上已有 ECO 写出的扇出：请先在 ECO 面板点「撤销」', 'warn');
    return Promise.resolve();
  }
  if (st.ecoBusy || st.applyBusy) {
    bgaToast('正在执行其它写入，请稍候', 'warn');
    return Promise.resolve();
  }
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

  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  var acc = { viaOk: 0, lineOk: 0, viaFail: 0, lineFail: 0, viaIds: [], lineIds: [] };
  st.applyBusy = true;
  return bgaWriteBatch(st, list, toMil, acc).then(function () {
    st.applyBusy = false;
    var failed = acc.viaFail + acc.lineFail;
    var msg = '已生成 ' + acc.viaOk + ' 个过孔、' + acc.lineOk + ' 段短线' + (failed ? '，失败 ' + failed : '');
    bgaToast(msg, failed ? 'warn' : 'success');
    bgaLogLine('[bga-fanout] 写入结果：' + msg +
      '（计划 ' + items.length + ' 项，跳过冲突 ' + (items.length - list.length) + ' 项）');
    // 一条都没写出去就别覆盖上一次的撤销清单：旧扇出仍然可以撤。
    var kept = acc.viaIds.length + acc.lineIds.length;
    if (kept) {
      st.lastApply = { vias: acc.viaIds, lines: acc.lineIds, at: bgaNow(), count: kept };
    }
    bgaBump();
  }, function (e) {
    // 单条从不 reject，走到这里只能是批次机制自身出错：兜住它，调用方永远拿不到 rejection。
    var text = bgaErrText(e);
    st.applyBusy = false;
    bgaLogLine('[bga-fanout] 写入异常：' + text);
    bgaToast('写入失败：' + text, 'error');
  });
}

/* 撤销本次扇出（0.2.3）：平台没有事务，只能记住 apply 写出的图元 id 再批量删。
 * 规则：
 *  - 没有 lastApply（或 id 全空）→ 只提示，绝不调 delete；
 *  - 过孔、短线各一次 delete（批量，不逐条）；
 *  - 全部成功 → 清掉 lastApply；部分失败 → 只留失败那一类 id，用户可再点一次；
 *  - 永不抛：同步异常（接口缺失/参数被拒）也要归一化成"失败了 N 个"。 */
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

  var res = { viaOk: 0, viaFail: 0, lineOk: 0, lineFail: 0 };
  var jobs = [];
  if (vias.length) {
    jobs.push(bgaAsPromise(function () {
      return eda.pcb_PrimitiveVia.delete(vias);
    }).then(function () {
      res.viaOk = vias.length;
    }, function () {
      res.viaFail = vias.length;
    }));
  }
  if (lines.length) {
    jobs.push(bgaAsPromise(function () {
      return eda.pcb_PrimitiveLine.delete(lines);
    }).then(function () {
      res.lineOk = lines.length;
    }, function () {
      res.lineFail = lines.length;
    }));
  }

  return Promise.all(jobs).then(function () {
    var keepVias = res.viaFail ? vias : [];
    var keepLines = res.lineFail ? lines : [];
    var failed = res.viaFail + res.lineFail;
    var msg = '已撤销 ' + res.viaOk + ' 个过孔、' + res.lineOk + ' 段短线' +
      (failed ? '，失败 ' + failed + ' 个（可再点一次重试）' : '');
    // 失败的那一类必须留着：否则"再点一次"就再也删不掉这些图元。
    st.lastApply = (keepVias.length || keepLines.length)
      ? { vias: keepVias, lines: keepLines, at: bgaNow(), count: keepVias.length + keepLines.length }
      : null;
    bgaToast(msg, failed ? 'warn' : 'success');
    bgaLogLine('[bga-fanout] 撤销结果：' + msg);
    bgaBump();
  }).catch(function (e) {
    // 两个 delete 各自都有失败分支，理论上到不了这里；兜住它，调用方永远拿不到 rejection。
    var text = bgaErrText(e);
    bgaLogLine('[bga-fanout] 撤销异常：' + text);
    bgaToast('撤销失败：' + text, 'error');
  });
}

/* iframe 只能通过 eda.__bgaFanout.actions 调用沙箱函数（顶层函数不会暴露到
 * script space 上）。每次开窗重装一遍：状态挂在 eda 上，重入后引用换成新一份即可。
 * apply 自 0.2.0 起安装（Task 7 写入图元）；undoLast 自 0.2.3 起安装；
 * lowerRule 自 0.2.4 起安装（只由弹窗按钮显式调用，绝不自动改规则）；
 * resize 自 0.2.5 起安装（顶栏折叠按钮改窗口高度，失败只记日志）；
 * writeRule 自 0.3.0 起安装（表格六项逐项写回，同样只由按钮触发）。 */
/* ---------------- ECO 局部重布线（实验分支 feat/eco-reroute） ----------------
 * 引擎是纯函数（src/eco*.js，pack.ps1 把它们拼进本作用域）；这里只做三件事：
 * 读板上图元成板模型 -> 调 ecoRun -> 把结果应用到板上（可撤销）。
 *
 * 破坏性写入的规矩（评审后收紧）：
 *  - 先读后写：读不到板上图元（超时 / 抛错 / 返回值不对）就不做 ECO —— 看不见板子却去改板子，
 *    比不做危险得多。离窗口很远、读不到外形的焊盘可以忽略，近的一律拒绝。
 *  - 写前落账：第一次删除之前就把账本挂到 st.ecoUndo；之后每一步都按"读回板上实际状态"核对，
 *    不相信写入接口的返回值（真机上成功时可能 resolve undefined）。
 *  - 破坏性三步（删线 / 删孔 / 改短）任何一条没核对上就停手，不再新建铜皮，
 *    避免"旧线还在窗口里 + 新线又接上端口"的重叠；新建两步尽力而为。
 *  - 撤销保留失败项，用户可以再点一次；撤销账本不会被重新预览冲掉。
 *  - 入口没有事务：任何中断都只能靠撤销恢复，所以提示里必须说清楚。
 */

var BGA_ECO_CALL_MS = 8000;                    // 单次平台调用的超时（ms）
var BGA_ECO_TIMEOUT = { timeout: true };       // 超时 / 抛错时 bgaEcoCall 的返回值
var BGA_ECO_NEAR_MM = 5;                       // 读不到外形的焊盘离窗口这么近就拒绝整个 ECO
var BGA_ECO_COORD_TOL = 1e-3;                  // 核对端点坐标的容差（mil）

function bgaEcoState(obj, getter, field) {
  try {
    if (obj && typeof obj[getter] === 'function') { return obj[getter](); }
  } catch (e) { /* 回落到字段 */ }
  return obj ? obj[field] : undefined;
}

function bgaEcoNum(v) {
  return (typeof v === 'number' && isFinite(v)) ? v : 0;
}

function bgaEcoIsNum(v) {
  return typeof v === 'number' && isFinite(v);
}

// 一次平台调用：同步抛 / reject / 超时都归一化成 BGA_ECO_TIMEOUT，永不 reject。
function bgaEcoCall(fn) {
  return bgaWithTimeout(bgaAsPromise(fn), BGA_ECO_CALL_MS, BGA_ECO_TIMEOUT);
}

// 读某一类图元的全部图元 ID，返回 { id: true } 的普通对象；读不到返回 null。
// 账本靠"操作前后的 ID 差集"确定新建了哪些图元，所以读不到就不做 ECO。
function bgaEcoIdMap(getIds) {
  if (typeof getIds !== 'function') { return Promise.resolve(null); }
  return bgaEcoCall(getIds).then(function (list) {
    if (!Array.isArray(list)) { return null; }
    var map = Object.create(null);
    for (var i = 0; i < list.length; i++) { map[String(list[i])] = true; }
    return map;
  });
}

function bgaEcoDiffIds(before, after) {
  if (!before || !after) { return null; }
  var out = [];
  for (var k in after) {
    if (Object.prototype.hasOwnProperty.call(after, k) && !before[k]) { out.push(k); }
  }
  return out;
}

// 分批执行（每批 BGA_WRITE_BATCH 条并行，批间串行）。fn 永不 reject；
// 结果数组按输入顺序给出每条是否成功。
function bgaEcoEach(list, fn) {
  var at = 0;
  var results = [];
  var run = function () {
    if (at >= list.length) { return Promise.resolve(results); }
    var batch = list.slice(at, at + BGA_WRITE_BATCH);
    at += BGA_WRITE_BATCH;
    return Promise.all(batch.map(function (item) {
      return bgaAsPromise(function () { return fn(item); }).then(function () { return true; }, function () { return false; });
    })).then(function (oks) {
      for (var i = 0; i < oks.length; i++) { results.push(oks[i]); }
      return run();
    });
  };
  return run();
}

// 多边形 / 折线轮廓 -> mm 点列（去掉首尾重复点）。读不到返回 null。
function bgaEcoPoints(poly, mm) {
  if (!poly || typeof poly.discretize !== 'function') { return null; }
  var raw = poly.discretize();
  if (!raw || !raw.length || raw.length < 2) { return null; }
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    if (!bgaEcoIsNum(raw[i].x) || !bgaEcoIsNum(raw[i].y)) { return null; }
    out.push([mm(raw[i].x), mm(raw[i].y)]);
  }
  var last = out[out.length - 1];
  if (out.length > 3 && last[0] === out[0][0] && last[1] === out[0][1]) { out.pop(); }
  return out;
}

// 焊盘外形 -> 板模型的形状。宁可多算（外接），不漏算（内切）：
//   RECT 且旋转是 90° 的整数倍 -> 轴对齐矩形（宽高按旋转交换）
//   其余（椭圆 / 腰形 / 正多边形 / 任意旋转 / 读不到外形数组）-> 外接圆，半径取长短边较大者的一半
// 读不到任何尺寸时返回 null。
function bgaEcoPadModel(pad, mm) {
  var shape = bgaEcoState(pad, 'getState_Pad', 'pad');
  var isArr = Object.prototype.toString.call(shape) === '[object Array]';
  var kind = isArr ? String(shape[0]) : '';
  var w = (isArr && shape.length >= 3) ? bgaEcoNum(shape[1]) : 0;
  var h = (isArr && shape.length >= 3) ? bgaEcoNum(shape[2]) : 0;
  if (!w) { w = bgaEcoNum(pad.width || pad.padWidth); }
  if (!h) { h = bgaEcoNum(pad.height || pad.padHeight); }
  var dia = bgaEcoNum(pad.diameter || pad.padSize || pad.size);
  if (!w && dia) { w = dia; }
  if (!h && dia) { h = dia; }
  if (!(w > 0) || !(h > 0)) { return null; }
  var rotRaw = bgaEcoState(pad, 'getState_Rotation', 'rotation');
  var rot = bgaEcoNum(rotRaw) % 360;
  if (rot < 0) { rot += 360; }
  var quarter = Math.round(rot / 90) % 4;
  var axisAligned = bgaEcoIsNum(rotRaw) && Math.abs(rot - quarter * 90) < 1e-6;
  if (kind === 'RECT') {
    if (axisAligned) {
      var hw = mm(w) / 2;
      var hh = mm(h) / 2;
      return { shape: 'rect', hw: (quarter % 2 === 0) ? hw : hh, hh: (quarter % 2 === 0) ? hh : hw, r: Math.min(hw, hh) };
    }
    // 任意旋转的矩形：外接圆（半对角线），比轴对齐矩形更保守
    var rr = mm(Math.sqrt(w * w + h * h)) / 2;
    return { shape: 'circle', hw: rr, hh: rr, r: rr };
  }
  var r = mm(Math.max(w, h)) / 2;
  return { shape: 'circle', hw: r, hh: r, r: r };
}

// 焊盘图元 / 引脚 -> 板模型里的焊盘。null = 读不到坐标；unreadable = 读不到外形。
function bgaEcoPadOfPin(pad, compId, seq, mm) {
  var x = bgaEcoState(pad, 'getState_X', 'x');
  var y = bgaEcoState(pad, 'getState_Y', 'y');
  if (!bgaEcoIsNum(x) || !bgaEcoIsNum(y)) { return null; }
  var id = String(bgaPrimitiveId(pad) || ('cp' + compId + '_' + seq));
  var model = bgaEcoPadModel(pad, mm);
  if (!model) { return { id: id, x: mm(x), y: mm(y), unreadable: true }; }
  var hole = bgaEcoState(pad, 'getState_Hole', 'hole') || pad.hole || null;
  var layerRaw = bgaEcoState(pad, 'getState_Layer', 'layer');
  if (layerRaw === undefined || layerRaw === null) { layerRaw = pad.layerId; }
  var net = bgaEcoState(pad, 'getState_Net', 'net');
  if (net === undefined || net === null) { net = (pad.netName !== undefined && pad.netName !== null) ? pad.netName : ''; }
  return {
    id: id, x: mm(x), y: mm(y), r: model.r, shape: model.shape, hw: model.hw, hh: model.hh,
    net: String(net || ''), comp: compId,
    // 通孔焊盘存在于所有层；贴片焊盘读不到层时也按通孔处理（宁可多挡，不漏挡）
    layer: hole ? null : (bgaEcoIsNum(layerRaw) ? layerRaw : null),
    layerUnknown: !hole && !bgaEcoIsNum(layerRaw)
  };
}

// 读板上图元（mm）。window 是引擎将要使用的窗口，用来判断"读不到外形的焊盘"离得近不近。
// 返回的 board 里：rawSeg / rawVia 是 mil 原值（撤销时逐位还原用），
// locked 标在不能拆的铜皮上，fatal 非空表示读板失败（调用方必须拒绝整个 ECO）。
function bgaReadBoardModel(window) {
  var mm = function (v) { return eda.sys_Unit.milToMm(bgaEcoNum(v)); };
  var board = {
    layers: [1, 2], pads: [], vias: [], segs: [], pours: [],
    notes: [], noteKeys: {}, rawSeg: {}, rawVia: {}, fatal: null
  };
  var st = bgaState();
  var seq = 0;
  var chain = Promise.resolve();
  var near = function (x, y) {
    return !window || (x >= window.x0 - BGA_ECO_NEAR_MM && x <= window.x1 + BGA_ECO_NEAR_MM &&
      y >= window.y0 - BGA_ECO_NEAR_MM && y <= window.y1 + BGA_ECO_NEAR_MM);
  };
  var noteOnce = function (key, text) {
    if (board.noteKeys[key]) { return; }
    board.noteKeys[key] = true;
    board.notes.push(text);
  };
  var fatal = function (text) {
    if (!board.fatal) { board.fatal = text; }
    noteOnce('fatal:' + text, text);
  };
  // 读一类图元。copper = true 表示这一类是铜皮：读不到就不能判断间距，整次 ECO 拒绝。
  // each 可以返回 promise（逐器件读引脚），由这里串进同一条链。
  // soft：读不到不拒绝整个 ECO，但标记 board.blind（面板红字提示）。
  // 铜皮类（走线 / 过孔 / 折线 / 弧线 / 填充 / 焊盘）接口缺失或读失败一律 fatal：
  // 看不见板子却去改板子比不做危险。
  var softFail = function (key, msg) {
    board.blind = true;
    noteOnce(key, msg + '（未纳入判断）');
  };
  var read = function (name, fn, each, copper, soft) {
    chain = chain.then(function () {
      if (typeof fn !== 'function') {
        var noapi = '当前版本没有' + name + '接口';
        if (copper) { fatal(noapi + '，无法判断间距'); }
        else if (soft) { softFail('noapi:' + name, noapi); }
        else { noteOnce('noapi:' + name, noapi + '，未纳入判断'); }
        return null;
      }
      return bgaEcoCall(fn).then(function (list) {
        if (!Array.isArray(list)) {
          var msg = (list === BGA_ECO_TIMEOUT) ? ('读' + name + '超时') : ('读' + name + '的返回值不是数组');
          if (copper) { fatal(msg + '，无法判断间距'); }
          else if (soft) { softFail('read:' + name, msg); }
          else { noteOnce('read:' + name, msg); }
          return null;
        }
        var seqChain = Promise.resolve();
        for (var k = 0; k < list.length; k++) {
          (function (item) {
            seqChain = seqChain.then(function () {
              return bgaAsPromise(function () { return each(item); }).then(null, function (e) {
                var emsg = '读' + name + '时出错：' + bgaErrText(e);
                if (copper) { fatal(emsg); }
                else if (soft) { softFail('err:' + name, emsg); }
                else { noteOnce('err:' + name, emsg); }
              });
            });
          })(list[k]);
        }
        return seqChain;
      });
    });
  };
  var lockOf = function (obj) { return bgaEcoState(obj, 'getState_PrimitiveLock', 'primitiveLock') === true; };
  var netOf = function (obj) { return String(bgaEcoState(obj, 'getState_Net', 'net') || ''); };
  var idOf = function (obj, prefix) { return String(bgaPrimitiveId(obj) || (prefix + (seq++))); };

  var lineApi = eda.pcb_PrimitiveLine;
  read('走线', lineApi && lineApi.getAll ? function () { return lineApi.getAll(); } : null, function (ln) {
    var x1 = bgaEcoState(ln, 'getState_StartX', 'startX');
    var y1 = bgaEcoState(ln, 'getState_StartY', 'startY');
    var x2 = bgaEcoState(ln, 'getState_EndX', 'endX');
    var y2 = bgaEcoState(ln, 'getState_EndY', 'endY');
    var layerRaw = bgaEcoState(ln, 'getState_Layer', 'layer');
    if (!bgaEcoIsNum(x1) || !bgaEcoIsNum(y1) || !bgaEcoIsNum(x2) || !bgaEcoIsNum(y2)) { fatal('有走线读不到坐标'); return; }
    if (!bgaEcoIsNum(layerRaw)) { fatal('有走线读不到所在层'); return; }
    var wRaw = bgaEcoState(ln, 'getState_LineWidth', 'lineWidth');
    if (!bgaEcoIsNum(wRaw)) { noteOnce('linew', '有走线读不到线宽，按 0 处理（可能偏细）'); }
    var id = idOf(ln, 'L');
    var raw = { id: id, net: netOf(ln), layer: layerRaw, x1: x1, y1: y1, x2: x2, y2: y2, w: bgaEcoNum(wRaw), lock: lockOf(ln) };
    board.rawSeg[id] = raw;
    board.segs.push({
      id: id, net: raw.net, layer: raw.layer, w: mm(raw.w),
      x1: mm(x1), y1: mm(y1), x2: mm(x2), y2: mm(y2), locked: raw.lock
    });
  }, true);

  var viaApi = eda.pcb_PrimitiveVia;
  read('过孔', viaApi && viaApi.getAll ? function () { return viaApi.getAll(); } : null, function (v) {
    var x = bgaEcoState(v, 'getState_X', 'x');
    var y = bgaEcoState(v, 'getState_Y', 'y');
    var dia = bgaEcoState(v, 'getState_Diameter', 'diameter');
    if (!bgaEcoIsNum(x) || !bgaEcoIsNum(y) || !bgaEcoIsNum(dia)) { fatal('有过孔读不到坐标或盘径'); return; }
    var id = idOf(v, 'V');
    var raw = {
      id: id, net: netOf(v), x: x, y: y, diameter: dia,
      hole: bgaEcoNum(bgaEcoState(v, 'getState_HoleDiameter', 'holeDiameter')),
      viaType: bgaEcoState(v, 'getState_ViaType', 'viaType'),
      blindName: bgaEcoState(v, 'getState_DesignRuleBlindViaName', 'designRuleBlindViaName'),
      mask: bgaEcoState(v, 'getState_SolderMaskExpansion', 'solderMaskExpansion'),
      lock: lockOf(v)
    };
    board.rawVia[id] = raw;
    board.vias.push({ id: id, net: raw.net, x: mm(x), y: mm(y), r: mm(dia) / 2, drill: mm(raw.hole), locked: raw.lock });
  }, true);

  var pourApi = eda.pcb_PrimitivePour;
  read('覆铜边框', pourApi && pourApi.getAll ? function () { return pourApi.getAll(); } : null, function (p) {
    var pts = bgaEcoPoints(bgaEcoState(p, 'getState_ComplexPolygon', 'complexPolygon'), mm);
    var layerRaw = bgaEcoState(p, 'getState_Layer', 'layer');
    if (!pts || pts.length < 3 || !bgaEcoIsNum(layerRaw)) { softFail('pour', '有覆铜读不到轮廓或所在层'); return; }
    board.pours.push({ id: idOf(p, 'G'), net: netOf(p), layer: layerRaw, pts: pts, kind: 'pour' });
  }, false, true);

  var polyApi = eda.pcb_PrimitivePolyline;
  read('折线', polyApi && polyApi.getAll ? function () { return polyApi.getAll(); } : null, function (pl) {
    var pts = bgaEcoPoints(bgaEcoState(pl, 'getState_Polygon', 'polygon'), mm);
    var layerRaw = bgaEcoState(pl, 'getState_Layer', 'layer');
    if (!pts || pts.length < 2 || !bgaEcoIsNum(layerRaw)) { fatal('有折线读不到轮廓或所在层'); return; }
    var id = idOf(pl, 'PL');
    var w = mm(bgaEcoNum(bgaEcoState(pl, 'getState_LineWidth', 'lineWidth')));
    var net = netOf(pl);
    for (var i = 0; i + 1 < pts.length; i++) {
      // 折线不能按窗口切开（平台没有"改折线一段"的接口）：整条按锁定处理
      board.segs.push({ id: id + '_' + i, net: net, layer: layerRaw, w: w, x1: pts[i][0], y1: pts[i][1], x2: pts[i + 1][0], y2: pts[i + 1][1], locked: true });
    }
  }, true);

  var arcApi = eda.pcb_PrimitiveArc;
  read('弧线', arcApi && arcApi.getAll ? function () { return arcApi.getAll(); } : null, function (arc) {
    var x1 = bgaEcoState(arc, 'getState_StartX', 'startX');
    var y1 = bgaEcoState(arc, 'getState_StartY', 'startY');
    var x2 = bgaEcoState(arc, 'getState_EndX', 'endX');
    var y2 = bgaEcoState(arc, 'getState_EndY', 'endY');
    var layerRaw = bgaEcoState(arc, 'getState_Layer', 'layer');
    if (!bgaEcoIsNum(x1) || !bgaEcoIsNum(y1) || !bgaEcoIsNum(x2) || !bgaEcoIsNum(y2) || !bgaEcoIsNum(layerRaw)) {
      fatal('有弧线读不到端点或所在层');
      return;
    }
    // 弧线同样不能按窗口切：用弦（始终在弧的凸包内）当锁定线段，再按弓高把线宽加粗，
    // 保证不漏报。圆弧角度按"度"解释；万一平台给的是弧度，弓高取两种解释里较大的那个。
    var chord = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
    var ang = Math.abs(bgaEcoNum(bgaEcoState(arc, 'getState_ArcAngle', 'arcAngle')));
    var inflate = 0;
    if (chord > 1e-9 && ang > 1e-9) {
      var aDeg = Math.min(ang, 360) * Math.PI / 180;
      var aRad = Math.min(ang, 2 * Math.PI - 0.01);
      inflate = Math.min(chord / 2, Math.max((chord / 2) * Math.tan(aDeg / 4), (chord / 2) * Math.tan(aRad / 4)));
    }
    board.segs.push({
      id: idOf(arc, 'AR') + '_0', net: netOf(arc), layer: layerRaw,
      w: mm(bgaEcoNum(bgaEcoState(arc, 'getState_LineWidth', 'lineWidth')) + 2 * inflate),
      x1: mm(x1), y1: mm(y1), x2: mm(x2), y2: mm(y2), locked: true
    });
  }, true);

  var fillApi = eda.pcb_PrimitiveFill;
  read('填充', fillApi && fillApi.getAll ? function () { return fillApi.getAll(); } : null, function (f) {
    var pts = bgaEcoPoints(bgaEcoState(f, 'getState_ComplexPolygon', 'complexPolygon'), mm);
    var layerRaw = bgaEcoState(f, 'getState_Layer', 'layer');
    if (!pts || pts.length < 3 || !bgaEcoIsNum(layerRaw)) { fatal('有填充读不到轮廓或所在层'); return; }
    // 填充是实心铜皮，不会被重铺：按锁定多边形处理，与计划铜皮冲突时整次 ECO 拒绝
    board.pours.push({ id: idOf(f, 'F'), net: netOf(f), layer: layerRaw, pts: pts, kind: 'fill', locked: true });
  }, true);

  var regionApi = eda.pcb_PrimitiveRegion;
  read('区域', regionApi && regionApi.getAll ? function () { return regionApi.getAll(); } : null, function (rg) {
    var types = bgaEcoState(rg, 'getState_RuleType', 'ruleType');
    var list = Array.isArray(types) ? types : [];
    // 只有"禁止走线 / 禁止内电层 / 跟随区域规则"会挡住走线；禁止器件、禁止铺铜之类与走线无关
    if (list.indexOf(5) < 0 && list.indexOf(8) < 0 && list.indexOf(9) < 0) { return; }
    var pts = bgaEcoPoints(bgaEcoState(rg, 'getState_ComplexPolygon', 'complexPolygon'), mm);
    var layerRaw = bgaEcoState(rg, 'getState_Layer', 'layer');
    if (!pts || pts.length < 3 || !bgaEcoIsNum(layerRaw)) { softFail('region', '有禁止走线的区域读不到轮廓或所在层'); return; }
    board.pours.push({ id: 'region_' + idOf(rg, 'RG'), net: '', layer: layerRaw, pts: pts, kind: 'region', locked: true });
  }, false);

  // 焊盘：优先一次读全板（pcb_PrimitivePad.getAll，实测可用）；老客户端退回逐器件读引脚。
  // 选中器件自己的焊盘由扇出入参提供，这里不重复建模。
  var selPos = {};
  for (var s = 0; s < st.pads.length; s++) {
    selPos[Math.round(st.pads[s].x * 1000) + ',' + Math.round(st.pads[s].y * 1000)] = true;
  }
  var eachPad = function (pad, compId, index) {
    var parent = bgaEcoState(pad, 'getState_ParentComponentPrimitiveId', 'parentComponentPrimitiveId');
    if (st.component && parent && String(parent) === String(st.component.primitiveId)) { return; }
    var model = bgaEcoPadOfPin(pad, compId, index, mm);
    if (!model) { fatal('有焊盘读不到坐标'); return; }
    if (selPos[Math.round(model.x * 1000) + ',' + Math.round(model.y * 1000)]) { return; }
    if (model.unreadable) {
      if (near(model.x, model.y)) { fatal('有焊盘读不到外形且离窗口不到 ' + BGA_ECO_NEAR_MM + ' mm'); }
      else { noteOnce('padshape', '有焊盘读不到外形且离窗口较远，已忽略'); }
      return;
    }
    if (model.layerUnknown) { noteOnce('padlayer', '有贴片焊盘读不到所在层，按通孔处理'); }
    board.pads.push(model);
  };
  var padApi = eda.pcb_PrimitivePad;
  if (padApi && typeof padApi.getAll === 'function') {
    read('焊盘', function () { return padApi.getAll(); }, function (pad) { eachPad(pad, '', seq++); }, true);
  } else {
    var compApi = eda.pcb_PrimitiveComponent;
    read('器件', compApi && compApi.getAll ? function () { return compApi.getAll(); } : null, function (comp) {
      var id = String(bgaPrimitiveId(comp) || '');
      if (st.component && id === String(st.component.primitiveId)) { return null; }
      return bgaEcoCall(function () { return compApi.getAllPinsByPrimitiveId(id); }).then(function (pins) {
        if (!Array.isArray(pins)) { fatal('读不到器件 ' + id + ' 的焊盘'); return; }
        for (var k = 0; k < pins.length; k++) { eachPad(pins[k], id, k); }
      });
    }, true);
  }

  return chain.then(function () { return board; });
}

// 引擎将要使用的窗口与外扩量（与 ecoRun 内部算法一致）：扇出焊盘 / 孔 / 短线包围盒外扩 margin。
function bgaEcoWindow(st) {
  var shapes = [];
  var i;
  for (i = 0; i < st.pads.length; i++) {
    shapes.push({ t: 'c', x: st.pads[i].x, y: st.pads[i].y, r: st.pads[i].r });
  }
  var items = (st.plan && st.plan.items) ? st.plan.items : [];
  for (i = 0; i < items.length; i++) {
    shapes.push({ t: 'c', x: items[i].via.x, y: items[i].via.y, r: items[i].via.r });
    if (items[i].trace) {
      shapes.push(ecoShapeOfSeg({
        x1: items[i].trace.x1, y1: items[i].trace.y1, x2: items[i].trace.x2, y2: items[i].trace.y2,
        w: items[i].trace.width || st.params.trackWidth
      }));
    }
  }
  var pitch = (st.array && st.array.pitch) ? st.array.pitch : 0.8;
  var margin = Math.max(3, 6 * pitch);
  return { window: ecoWindowOf(shapes, margin), margin: margin };
}

// 选中器件的扇出计划 -> ecoRun 的 fanout 入参。
function bgaEcoFanout(st) {
  var pads = st.pads.map(function (p, i) {
    return { id: 'sel' + i, x: p.x, y: p.y, r: p.r, net: p.net || '', comp: st.component.primitiveId, layer: BGA_TOP_LAYER, shape: 'circle' };
  });
  var items = (st.plan && st.plan.items ? st.plan.items : []).map(function (it) {
    return {
      padNumber: it.number,
      net: it.net || '',
      via: { x: it.via.x, y: it.via.y, r: it.via.r, drill: st.params.viaDrill },
      trace: it.trace ? { x1: it.trace.x1, y1: it.trace.y1, x2: it.trace.x2, y2: it.trace.y2, w: it.trace.width || st.params.trackWidth } : null
    };
  });
  return { componentId: st.component.primitiveId, pads: pads, items: items };
}

// 差分对默认不拆（规格 §2.2）：按网络名识别 —— 末尾带 P / N 或 + / -，且配对的另一半也在板上。
// 识别只是启发式：宁可多保护一条普通网络，也不把差分对拆开按单端重布。
// protect = false 时不保护（用户取消勾选）。
function bgaEcoProtectedNets(board, protect) {
  if (protect === false) { return {}; }
  var seen = {};
  var add = function (n) { if (n) { seen[n] = true; } };
  var i;
  for (i = 0; i < board.pads.length; i++) { add(board.pads[i].net); }
  for (i = 0; i < board.vias.length; i++) { add(board.vias[i].net); }
  for (i = 0; i < board.segs.length; i++) { add(board.segs[i].net); }
  var perNet = {};
  var names = Object.keys(seen);
  for (i = 0; i < names.length; i++) {
    var m = /^(.*?)(_P|_N|P|N|\+|-)$/.exec(names[i]);
    if (!m) { continue; }
    var base = m[1];
    var suf = m[2];
    var mate = suf === '_P' ? base + '_N' : suf === '_N' ? base + '_P'
      : suf === 'P' ? base + 'N' : suf === 'N' ? base + 'P'
      : suf === '+' ? base + '-' : base + '+';
    if (seen[mate]) { perNet[names[i]] = { protected: true }; perNet[mate] = { protected: true }; }
  }
  return perNet;
}

function bgaEcoReasonText(res) {
  var map = {
    'input': '输入不完整',
    'read-failed': '读板失败',
    'plan-conflict': '扇出计划本身有冲突',
    'protected-net': '冲突的网络受保护（差分对），不能拆',
    'locked': '窗口里有不能拆的铜皮（弧线 / 折线 / 填充 / 禁布区 / 锁定图元）',
    'no-net': '窗口里有无网络的铜皮压到新扇出（不能拆，也不知道该连到哪）',
    'dangling': '牺牲者网络在窗口里有悬空的铜皮（重布接不回去）',
    'multi-layer': '牺牲者网络在窗口内跨层换线（本轮不换层、不新打过孔）',
    'unroutable': '窗口内重布不出路',
    'budget': '搜索预算用尽（板子太密或窗口太大），没有重布完',
    'drc': '窗口内间距校验未过',
    'broken': '连通性被破坏',
    'outside': '窗口外发生了变化',
    'contain': '新增图元越出窗口',
    'length': '等长未达标'
  };
  var text = map[res.reason] || res.reason || '未知原因';
  var netsOf = res.lockedNets || res.danglingNets || res.multiLayerNets;
  if ((res.reason === 'locked' || res.reason === 'dangling' || res.reason === 'multi-layer') &&
      netsOf && netsOf.length) { text += '：' + netsOf.join('、'); }
  if (res.reason === 'unroutable' && res.unroutable && res.unroutable.length) {
    text += '：' + res.unroutable.map(function (u) { return u.net; }).join('、');
  }
  if (res.reason === 'protected-net' && res.victims && res.victims.length) { text += '：' + res.victims.join('、'); }
  return text;
}

// 「ECO 预览」：读板、跑引擎、把结果挂到 st.eco（不写板子，也不碰撤销账本）。
function bgaEcoPreview() {
  var st = bgaState();
  if (st.ecoBusy) { bgaToast('ECO 正在执行，请稍候', 'warn'); return Promise.resolve(null); }
  if (!st.component || !st.plan || !st.plan.items.length) {
    bgaToast('请先选择器件并生成扇出计划', 'warn');
    return Promise.resolve(null);
  }
  if (st.lastApply) {
    bgaToast('板子上已有「应用」写出的扇出：请先点「撤销」撤掉它，再做 ECO', 'warn');
    return Promise.resolve(null);
  }
  var win = bgaEcoWindow(st);
  st.ecoBusy = true;
  bgaBump();
  return bgaAsPromise(function () { return bgaReadBoardModel(win.window); })
    .then(function (board) {
      var result;
      if (board.fatal) {
        result = ecoEmptyResult('read-failed');
        result.window = win.window;
      } else {
        result = ecoRun(board, bgaEcoFanout(st), {
          margin: win.margin,
          grid: 0.05,
          topLayer: BGA_TOP_LAYER,
          rules: { clearance: st.params.clearance, trackWidth: st.params.trackWidth },
          perNet: bgaEcoProtectedNets(board, st.ecoProtectDiff !== false)
        });
      }
      st.eco = {
        board: board, result: result, window: win.window, blind: !!board.blind,
        reasonText: result.ok ? '通过' : bgaEcoReasonText(result)
      };
      if (result.ok) {
        bgaToast('ECO 通过：让路 ' + result.stats.rippedNets + ' 个网络，窗口外零改动', 'success');
      } else {
        bgaToast('ECO 未通过：' + st.eco.reasonText, 'warn');
      }
      bgaLogLine('[bga-fanout] ecoRun ok=' + result.ok + ' reason=' + result.reason +
        ' victims=' + result.victims.join(',') + ' fatal=' + board.fatal + ' notes=' + board.notes.join(' | '));
      return st.eco;
    })
    .catch(function (e) {
      st.eco = null;   // 异常时不能留着上一份 ok=true 的结果继续应用
      bgaLogLine('[bga-fanout] ECO 预览异常：' + bgaErrText(e));
      bgaToast('ECO 预览失败：' + bgaErrText(e), 'error');
      return null;
    })
    .then(function (v) {
      st.ecoBusy = false;
      bgaBump();
      return v;
    });
}

// 读回一条线段的端点（mil）。读不到返回 null。
function bgaEcoLineEnds(lineApi, id) {
  if (typeof lineApi.get !== 'function') { return Promise.resolve(null); }
  return bgaEcoCall(function () { return lineApi.get(id); }).then(function (ln) {
    if (!ln || ln === BGA_ECO_TIMEOUT) { return null; }
    var ends = {
      x1: bgaEcoState(ln, 'getState_StartX', 'startX'), y1: bgaEcoState(ln, 'getState_StartY', 'startY'),
      x2: bgaEcoState(ln, 'getState_EndX', 'endX'), y2: bgaEcoState(ln, 'getState_EndY', 'endY')
    };
    if (!bgaEcoIsNum(ends.x1) || !bgaEcoIsNum(ends.y1) || !bgaEcoIsNum(ends.x2) || !bgaEcoIsNum(ends.y2)) { return null; }
    return ends;
  });
}

function bgaEcoEndsMatch(a, b) {
  return Math.abs(a.x1 - b.x1) <= BGA_ECO_COORD_TOL && Math.abs(a.y1 - b.y1) <= BGA_ECO_COORD_TOL &&
    Math.abs(a.x2 - b.x2) <= BGA_ECO_COORD_TOL && Math.abs(a.y2 - b.y2) <= BGA_ECO_COORD_TOL;
}

// 读回一个过孔的位置与尺寸（mil）。读不到返回 null。
function bgaEcoViaState(viaApi, id) {
  if (typeof viaApi.get !== 'function') { return Promise.resolve(null); }
  return bgaEcoCall(function () { return viaApi.get(id); }).then(function (v) {
    if (!v || v === BGA_ECO_TIMEOUT) { return null; }
    var s = {
      x: bgaEcoState(v, 'getState_X', 'x'), y: bgaEcoState(v, 'getState_Y', 'y'),
      diameter: bgaEcoState(v, 'getState_Diameter', 'diameter'),
      hole: bgaEcoState(v, 'getState_HoleDiameter', 'holeDiameter')
    };
    if (!bgaEcoIsNum(s.x) || !bgaEcoIsNum(s.y) || !bgaEcoIsNum(s.diameter)) { return null; }
    return s;
  });
}

// 逐条核对（任何一条不一致就抛 ecoAbort）。check 返回 promise。
function bgaEcoVerifyEach(list, check) {
  var i = 0;
  var next = function () {
    if (i >= list.length) { return Promise.resolve(); }
    return check(list[i++]).then(next);
  };
  return next();
}

// 跨窗口线段逐条处理（不能并行：每条都要读回核对）：
//   核对线段还是预览时的样子 -> 写前落账 -> 改短到第一段保留段 -> 读回端点核对 -> 补建其余保留段。
// 账在 modify 发出之前就记：之后无论核对不上、补建失败还是超时，撤销都能把它改回原始端点（幂等）。
function bgaEcoCuts(cuts, lineApi, rawSeg, toMil, log) {
  var i = 0;
  var next = function () {
    if (i >= cuts.length) { return Promise.resolve(); }
    var r = cuts[i++];
    var keep = r.keep;
    var raw = rawSeg[r.id] || null;
    var want = { x1: toMil(keep[0].x1), y1: toMil(keep[0].y1), x2: toMil(keep[0].x2), y2: toMil(keep[0].y2) };
    return bgaEcoLineEnds(lineApi, r.id).then(function (before) {
      if (!raw || !before || !bgaEcoEndsMatch(before, raw)) {
        throw { ecoAbort: '跨窗口线段 ' + r.id + ' 与预览时不一致（板子已变化），请重新预览' };
      }
      log.cuts.push({ id: r.id, raw: raw, done: false });   // 写前落账
      return bgaEcoCall(function () {
        return lineApi.modify(r.id, { startX: want.x1, startY: want.y1, endX: want.x2, endY: want.y2 });
      });
    }).then(function (v) {
      if (v === false) { throw { ecoAbort: '跨窗口线段 ' + r.id + ' 改短失败' }; }
      return bgaEcoLineEnds(lineApi, r.id).then(function (ends) {
        if (ends && !bgaEcoEndsMatch(ends, want)) { throw { ecoAbort: '跨窗口线段 ' + r.id + ' 改短后端点核对不上' }; }
        if (!ends) {
          // 读不回来核对：不知道改没改成。账已经记了，撤销会把它改回原样；这里停手。
          log.uncertain = true;
          throw { ecoAbort: '跨窗口线段 ' + r.id + ' 改短结果无法核对' };
        }
        var k = 1;
        var addNext = function () {
          if (k >= keep.length) { return Promise.resolve(); }
          var kp = keep[k++];
          return bgaEcoCall(function () {
            return lineApi.create(r.net, r.layer, toMil(kp.x1), toMil(kp.y1), toMil(kp.x2), toMil(kp.y2), toMil(r.w));
          }).then(function (cv) {
            if (cv === false) { throw { ecoAbort: '跨窗口线段 ' + r.id + ' 的保留段补建失败' }; }
            if (cv === undefined || cv === null || cv === BGA_ECO_TIMEOUT) { log.unknown++; }
            return addNext();
          });
        };
        return addNext();
      });
    }).then(next);
  };
  return next();
}

// 「ECO 应用」：只有校验通过的结果才写板子。顺序：删窗口内线段 -> 删窗口内过孔
// -> 跨窗口线段改短 -> 新建过孔 -> 新建线段。
//  - 每一步动手之前先核对要动的图元还是预览时的样子（板子变了就停手，要求重新预览）；
//  - 账在每一次破坏性写入发出之前就记（写前落账），结果核对不上时也留着；
//  - 前三步任何一条没核对上就停手，不再新建铜皮；新建两步尽力而为；
//  - 新建了哪些图元按图元 ID 的前后差集确定（中断后也尽量补记，撤销才不会留下孤儿图元）。
function bgaEcoApply() {
  var st = bgaState();
  if (st.ecoBusy) { bgaToast('ECO 正在执行，请稍候', 'warn'); return Promise.resolve(); }
  if (st.applyBusy) { bgaToast('普通「应用」正在执行，请稍候', 'warn'); return Promise.resolve(); }
  var eco = st.eco;
  if (!eco || !eco.result) { bgaToast('请先点「ECO 预览」', 'warn'); return Promise.resolve(); }
  var res = eco.result;
  if (!res.ok) {
    bgaToast('ECO 没有通过校验（' + bgaEcoReasonText(res) + '），未修改板子', 'error');
    return Promise.resolve();
  }
  if (st.ecoUndo) { bgaToast('已经应用过一次 ECO：请先点「撤销」，再重新预览与应用', 'warn'); return Promise.resolve(); }
  if (st.lastApply) { bgaToast('板子上已有「应用」写出的扇出：请先点「撤销」撤掉它', 'warn'); return Promise.resolve(); }

  var lineApi = eda.pcb_PrimitiveLine;
  var viaApi = eda.pcb_PrimitiveVia;
  var missing = !lineApi || !viaApi ||
    typeof lineApi.getAllPrimitiveId !== 'function' || typeof viaApi.getAllPrimitiveId !== 'function' ||
    typeof lineApi.get !== 'function' || typeof viaApi.get !== 'function' ||
    typeof lineApi.delete !== 'function' || typeof viaApi.delete !== 'function' ||
    typeof lineApi.modify !== 'function' || typeof lineApi.create !== 'function' || typeof viaApi.create !== 'function';
  if (missing) {
    bgaToast('当前版本缺少 ECO 需要的写入 / 读回 / 图元 ID 接口，未修改板子', 'error');
    return Promise.resolve();
  }

  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  var rawSeg = (eco.board && eco.board.rawSeg) || {};
  var rawVia = (eco.board && eco.board.rawVia) || {};
  var log = {
    delLines: [], delVias: [], cuts: [], newLines: [], newVias: [],
    failed: 0, unknown: 0, uncertain: false, aborted: null, incomplete: false, stuck: false, at: bgaNow()
  };
  var delLines = [], delVias = [], cuts = [];
  res.removed.forEach(function (r) {
    if (r.kind === 'seg') {
      if (r.keep && r.keep.length) { cuts.push(r); } else { delLines.push(r); }
    } else if (r.kind === 'via') { delVias.push(r); }
  });
  var snapLine = null;
  var snapVia = null;
  var lineIds = function () { return bgaEcoIdMap(function () { return lineApi.getAllPrimitiveId(); }); };
  var viaIds = function () { return bgaEcoIdMap(function () { return viaApi.getAllPrimitiveId(); }); };
  // 删窗口内线段：先核对还是预览时的样子，写前落账，再删。
  var deleteLine = function (r) {
    var raw = rawSeg[r.id] || null;
    return bgaEcoLineEnds(lineApi, r.id).then(function (ends) {
      if (!raw || !ends || !bgaEcoEndsMatch(ends, raw)) {
        throw { ecoAbort: '线 ' + r.id + ' 与预览时不一致（板子已变化），请重新预览' };
      }
      log.delLines.push({ id: r.id, raw: raw, removed: undefined, done: false });
      return bgaEcoCall(function () { return lineApi.delete([r.id]); });
    });
  };
  var deleteVia = function (r) {
    var raw = rawVia[r.id] || null;
    return bgaEcoViaState(viaApi, r.id).then(function (s) {
      if (!raw || !s || Math.abs(s.x - raw.x) > BGA_ECO_COORD_TOL || Math.abs(s.y - raw.y) > BGA_ECO_COORD_TOL ||
          Math.abs(s.diameter - raw.diameter) > BGA_ECO_COORD_TOL) {
        throw { ecoAbort: '过孔 ' + r.id + ' 与预览时不一致（板子已变化），请重新预览' };
      }
      log.delVias.push({ id: r.id, raw: raw, removed: undefined, done: false });
      return bgaEcoCall(function () { return viaApi.delete([r.id]); });
    });
  };
  // 删完按图元 ID 列表核对：还在的说明没删掉（从账本里去掉并停手）；读不回列表就标"不确定"并停手。
  var settleDeletes = function (entries, readIds, what) {
    return readIds().then(function (now) {
      if (!now) {
        log.uncertain = true;
        throw { ecoAbort: '删' + what + '后读不回图元 ID 列表' };
      }
      var still = 0;
      for (var i = 0; i < entries.length; i++) {
        if (now[entries[i].id]) { entries[i].removed = false; still++; } else { entries[i].removed = true; }
      }
      for (var k = entries.length - 1; k >= 0; k--) {
        if (entries[k].removed === false) { entries.splice(k, 1); }
      }
      if (still) { throw { ecoAbort: '有 ' + still + ' 个窗口内' + what + '没能删掉' }; }
    });
  };
  // 账本收尾：按图元 ID 的前后差集确定"这次新建了哪些图元"（不看 create 的返回值）。
  var diffStep = function () {
    if (!snapLine || !snapVia) { return Promise.resolve(); }
    return Promise.all([lineIds(), viaIds()]).then(function (now) {
      var nl = bgaEcoDiffIds(snapLine, now[0]);
      var nv = bgaEcoDiffIds(snapVia, now[1]);
      if (!nl || !nv) { log.incomplete = true; }
      else { log.newLines = nl; log.newVias = nv; }
    });
  };

  st.ecoBusy = true;
  bgaBump();

  var finish = function (abortReason) {
    st.ecoBusy = false;
    var touched = log.delLines.length || log.delVias.length || log.cuts.length ||
      log.newLines.length || log.newVias.length || log.incomplete || log.uncertain;
    if (!touched) { st.ecoUndo = null; }
    if (abortReason) {
      log.aborted = abortReason;
      bgaToast(touched
        ? ('ECO 应用中断：' + abortReason + '。板子可能已被改动，请点「撤销」恢复')
        : ('ECO 没有应用：' + abortReason + '。板子未改动'), 'error');
    } else if (!touched) {
      bgaToast('ECO 没有任何改动', 'info');
    } else {
      var msg = 'ECO 已应用：拆 ' + log.delLines.length + ' 段线 / ' + log.delVias.length + ' 个孔，改短 ' +
        log.cuts.length + ' 段，新建 ' + log.newVias.length + ' 个孔 / ' + log.newLines.length + ' 段线' +
        (log.failed ? '，失败 ' + log.failed : '') + (log.unknown ? '，结果未知 ' + log.unknown : '') +
        (log.incomplete ? '；读不到图元 ID 列表，撤销可能不完整' : '');
      bgaToast(msg, (log.failed || log.unknown || log.incomplete) ? 'warn' : 'success');
    }
    bgaLogLine('[bga-fanout] ECO apply ' + JSON.stringify({
      aborted: abortReason || null, delLines: log.delLines.length, delVias: log.delVias.length,
      cuts: log.cuts.length, newLines: log.newLines.length, newVias: log.newVias.length,
      failed: log.failed, unknown: log.unknown, uncertain: log.uncertain, incomplete: log.incomplete
    }));
    bgaBump();
  };

  return Promise.all([lineIds(), viaIds()]).then(function (snaps) {
    snapLine = snaps[0];
    snapVia = snaps[1];
    if (!snapLine || !snapVia) { throw { ecoAbort: '读不到图元 ID 列表，无法建立可撤销的账本' }; }
    st.ecoUndo = log;   // 写前落账：之后的每一步失败都能靠它恢复
    bgaBump();
    return bgaEcoVerifyEach(delLines, deleteLine);
  }).then(function () {
    return settleDeletes(log.delLines, lineIds, '线段');
  }).then(function () {
    return bgaEcoVerifyEach(delVias, deleteVia);
  }).then(function () {
    return settleDeletes(log.delVias, viaIds, '过孔');
  }).then(function () {
    return bgaEcoCuts(cuts, lineApi, rawSeg, toMil, log);
  }).then(function () {
    // 新建扇出孔（尽力而为：失败只计数，不停手）
    var vias = res.added.filter(function (a) { return a.kind === 'via'; });
    return bgaEcoEach(vias, function (a) {
      return bgaEcoCall(function () {
        return viaApi.create(a.net, toMil(a.x), toMil(a.y), toMil(a.drill), toMil(a.r * 2));
      }).then(function (v) {
        if (v === false) { log.failed++; }
        else if (v === undefined || v === null || v === BGA_ECO_TIMEOUT) { log.unknown++; }
      });
    });
  }).then(function () {
    // 新建线段（扇出短线 + 重布线）
    var segs = res.added.filter(function (a) { return a.kind === 'seg'; });
    return bgaEcoEach(segs, function (a) {
      return bgaEcoCall(function () {
        return lineApi.create(a.net, a.layer, toMil(a.x1), toMil(a.y1), toMil(a.x2), toMil(a.y2), toMil(a.w));
      }).then(function (v) {
        if (v === false) { log.failed++; }
        else if (v === undefined || v === null || v === BGA_ECO_TIMEOUT) { log.unknown++; }
      });
    });
  }).then(function () {
    return diffStep();
  }).then(function () {
    finish(null);
  }, function (e) {
    var why = (e && e.ecoAbort) ? e.ecoAbort : ('写入异常：' + bgaErrText(e));
    // 中断后也尽量把"新建了哪些图元"补记进账本，否则撤销会留下孤儿图元。
    return diffStep().then(function () { finish(why); }, function () { finish(why); });
  });
}

// 「ECO 撤销」：删掉新建的、把跨窗口线段改回原始端点、重建删掉的。
// 失败项留在账本里，用户可以再点一次；实在撤不干净时可以「放弃撤销」。
function bgaEcoUndo() {
  var st = bgaState();
  if (st.ecoBusy) { bgaToast('ECO 正在执行，请稍候', 'warn'); return Promise.resolve(); }
  var log = st.ecoUndo;
  if (!log) { bgaToast('没有可撤销的 ECO', 'warn'); return Promise.resolve(); }
  var lineApi = eda.pcb_PrimitiveLine;
  var viaApi = eda.pcb_PrimitiveVia;
  var lineIds = function () { return bgaEcoIdMap(function () { return lineApi.getAllPrimitiveId(); }); };
  var viaIds = function () { return bgaEcoIdMap(function () { return viaApi.getAllPrimitiveId(); }); };
  var left = { lines: 0, vias: 0, cuts: 0, delLines: 0, delVias: 0 };

  st.ecoBusy = true;
  bgaBump();

  // 删掉这次新建的图元：按图元 ID 列表核对，删完还在的算失败、留着下次再试。
  var dropNew = function (api, readIds, key, leftKey) {
    return readIds().then(function (now) {
      var todo = log[key].filter(function (id) { return !now || now[id]; });
      return bgaEcoEach(todo, function (id) {
        return bgaEcoCall(function () { return api.delete([id]); });
      }).then(function () { return readIds(); }).then(function (after) {
        if (!after) { log[key] = todo; left[leftKey] = todo.length; return; }
        log[key] = todo.filter(function (id) { return after[id]; });
        left[leftKey] = log[key].length;
      });
    });
  };

  // 重建删掉的线 / 孔：用读板时记下的 mil 原值。
  // create 返回对象 = 成功；false / 超时 = 失败；undefined / null = 不知道 —— 用图元 ID 列表的前后
  // 数量差来判：多了就当建成了（从账本移除），没多就留着下次再试。
  var rebuild = function (list, create, readIds, key, leftKey) {
    var todo = list.filter(function (d) { return d.removed !== false && !!d.raw; });
    if (!todo.length) { log[key] = []; left[leftKey] = 0; return Promise.resolve(); }
    return readIds().then(function (before) {
      var states = [];
      return bgaEcoEach(todo, function (d) {
        return bgaEcoCall(function () { return create(d.raw); }).then(function (v) {
          states.push(v === false || v === BGA_ECO_TIMEOUT ? 'fail' : (v === undefined || v === null ? 'unknown' : 'ok'));
        });
      }).then(function () { return readIds(); }).then(function (after) {
        var okCount = 0, unknownCount = 0, i;
        for (i = 0; i < states.length; i++) {
          if (states[i] === 'ok') { okCount++; }
          else if (states[i] === 'unknown') { unknownCount++; }
        }
        var created = (before && after) ? (Object.keys(after).length - Object.keys(before).length) : null;
        var unknownLeft = (created === null) ? unknownCount : Math.max(0, unknownCount - Math.max(0, created - okCount));
        var keep = [];
        for (i = 0; i < todo.length; i++) {
          if (states[i] === 'fail') { keep.push(todo[i]); }
          else if (states[i] === 'unknown' && unknownLeft > 0) { keep.push(todo[i]); unknownLeft--; }
        }
        log[key] = keep;
        left[leftKey] = keep.length;
      });
    });
  };

  var chain = dropNew(lineApi, lineIds, 'newLines', 'lines');
  chain = chain.then(function () { return dropNew(viaApi, viaIds, 'newVias', 'vias'); });
  // 跨窗口线段改回原始端点（幂等：改没改成过都改一遍，再读回核对）
  chain = chain.then(function () {
    var list = log.cuts.slice();
    return bgaEcoEach(list, function (c) {
      if (!c.raw) { return Promise.resolve(false); }
      var ret = null;
      return bgaEcoCall(function () {
        return lineApi.modify(c.id, { startX: c.raw.x1, startY: c.raw.y1, endX: c.raw.x2, endY: c.raw.y2 });
      }).then(function (v) {
        ret = v;
        if (v === false) { return false; }
        return bgaEcoLineEnds(lineApi, c.id).then(function (ends) {
          if (ends) { return bgaEcoEndsMatch(ends, c.raw); }
          return !(ret === undefined || ret === null || ret === BGA_ECO_TIMEOUT);
        });
      });
    }).then(function (oks) {
      log.cuts = list.filter(function (c, i) { return !oks[i]; });
      left.cuts = log.cuts.length;
    });
  });
  chain = chain.then(function () {
    return rebuild(log.delLines, function (raw) {
      return lineApi.create(raw.net, raw.layer, raw.x1, raw.y1, raw.x2, raw.y2, raw.w, raw.lock);
    }, lineIds, 'delLines', 'delLines');
  });
  chain = chain.then(function () {
    return rebuild(log.delVias, function (raw) {
      return viaApi.create(raw.net, raw.x, raw.y, raw.hole, raw.diameter, raw.viaType, raw.blindName, raw.mask, raw.lock);
    }, viaIds, 'delVias', 'delVias');
  });

  return chain.then(function () {
    st.ecoBusy = false;
    st.eco = null;
    var leftCount = left.lines + left.vias + left.cuts + left.delLines + left.delVias;
    if (log.incomplete) {
      // 新建图元的 ID 没记下来：撤销删不掉它们。账本留着只会把 ECO 与普通「应用」永久锁死，
      // 所以放弃这份账本，并明确告诉用户要手动检查。
      st.ecoUndo = null;
      bgaToast('撤销不完整：这次新建的图元没能记下 ID，请手动检查并删除。已放弃这份撤销账本', 'warn');
    } else if (leftCount) {
      log.stuck = true;
      bgaToast('撤销未完成：还有 ' + leftCount + ' 项失败，可再点一次「撤销」重试', 'warn');
    } else {
      st.ecoUndo = null;
      bgaToast('已撤销 ECO', 'success');
    }
    bgaLogLine('[bga-fanout] ECO undo ' + JSON.stringify(left) + ' incomplete=' + log.incomplete);
    bgaBump();
  }, function (e) {
    st.ecoBusy = false;
    log.stuck = true;
    bgaBump();
    bgaLogLine('[bga-fanout] ECO 撤销异常：' + bgaErrText(e));
    bgaToast('撤销异常：' + bgaErrText(e) + '。可再点一次「撤销」', 'error');
  });
}

// 「放弃撤销」：不再尝试恢复，清掉账本。板子上可能残留 ECO 写出的图元，由用户手动检查。
function bgaEcoForget() {
  var st = bgaState();
  if (st.ecoBusy) { bgaToast('ECO 正在执行，请稍候', 'warn'); return Promise.resolve(); }
  if (!st.ecoUndo) { bgaToast('没有可放弃的撤销账本', 'info'); return Promise.resolve(); }
  st.ecoUndo = null;
  st.eco = null;
  bgaBump();
  bgaToast('已放弃撤销账本：板子上可能残留 ECO 写出的图元，请手动检查', 'warn');
  return Promise.resolve();
}

// 「ECO 选项」：差分对是否受保护。改了选项旧的预览结果就不对应了，置空重算。
function bgaEcoOption(o) {
  var st = bgaState();
  if (o && typeof o.protectDiff === 'boolean') {
    st.ecoProtectDiff = o.protectDiff;
    st.eco = null;
  }
  bgaBump();
  return st.ecoProtectDiff !== false;
}

function bgaInstallActions() {
  var st = bgaState();
  st.actions = {
    pick: bgaRequestPick,
    setParams: bgaSetParams,
    setNets: bgaSetNets,
    highlight: bgaHighlightNets,
    cancelPick: bgaCancelPickFromUi,
    apply: bgaApply,
    undoLast: bgaUndoLastApply,
    lowerRule: bgaLowerRuleToParams,
    writeRule: bgaWriteViaRule,
    recommend: bgaRecommendParams,
    locate: bgaLocateConflict,
    ecoPreview: bgaEcoPreview,
    ecoApply: bgaEcoApply,
    ecoUndo: bgaEcoUndo,
    ecoOption: bgaEcoOption,
    ecoForget: bgaEcoForget,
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
