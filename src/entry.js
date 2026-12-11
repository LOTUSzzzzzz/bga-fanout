/* BGA 自动扇出 - 沙箱入口（Task 7：把预览出的扇出真正写到 PCB 上）
 * 可重入：每次触发都会重新执行整个文件，顶层只放常量与函数声明，不放副作用。
 * 沙箱禁止 document / window / fetch / eval / Function / localStorage；一切走 eda.*。
 * 弹窗（iframe/fanout.html）只能通过 eda.__bgaFanout 读写状态、经 __bgaFanout.actions
 * 回调本文件的函数；顶层函数不会暴露到 script space 上。
 */

var BGA = {
  // 版本号必须和 extension.json 的 version 同步：诊断信息里要报出来，
  // 用户反馈"还是打不开"时先确认他装的到底是哪一版。
  version: '0.2.3',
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
      params: JSON.parse(JSON.stringify(BGA_DEFAULTS)),
      // 网络清单：netClasses 是分类结果（signal|power|ground|none），
      // allowedNets 是弹窗里勾选框的真实来源（net -> boolean），
      // netsDirty 记住"用户手动改过清单"，之后 skip* 开关不再覆盖它。
      netClasses: {},
      allowedNets: null,
      netsDirty: false,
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
  st.error = null;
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
    return eda.sys_IFrame.openIFrame(BGA.html, BGA.width, BGA.height, BGA.iframeId, {
      title: 'BGA 自动扇出'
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
  if (st.phase === 'picking') {
    st.phase = st.component ? 'loaded' : 'idle';
    hadPick = true;
  }
  // Task 6 才安装 actions；已经安装过就把取消入口挂上去（幂等）。
  if (st.actions) { st.actions.cancelPick = bgaCancelPick; }
  if (hadPick) { bgaBump(); }
}

function bgaRequestPick() {
  var st = bgaState();
  var prevPhase = st.phase;
  try {
    st.phase = 'picking';
    st.error = null;
    bgaBump();
    bgaHideFrame().then(function () {
      bgaToast('请在画布上点击目标 BGA', 'info');
      try {
        eda.pcb_SelectControl.clearSelected();
      } catch (e) { /* 忽略 */ }
      if (!eda.pcb_Event.isEventListenerAlreadyExist('bgaPick')) {
        eda.pcb_Event.addMouseEventListener('bgaPick', 'selected', bgaOnCanvasPick, true);
      }
    }).catch(function () {
      st.phase = prevPhase;
      bgaToast('无法进入拾取模式', 'error');
    });
  } catch (e) {
    // 同步抛（sys_IFrame / pcb_Event 缺失或形状不符）也必须收口，不能冒到菜单处理器。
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
  try { eda.pcb_Event.removeEventListener('bgaPick'); } catch (e) { /* 忽略 */ }
  // 平台可能在这里同步抛（监听已摘了）：必须归一化成 rejection，否则异常会冒进
  // 事件分发器，而 phase 永远停在 'picking'。
  bgaAsPromise(function () {
    return eda.pcb_SelectControl.getAllSelectedPrimitives();
  }).then(function (prims) {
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
    // 第二参数只盖住"读选中集"这一步：消息才能和"读器件/焊盘"失败区分开，
    // 用户看到"读取选中对象失败"知道该重选，看到"读取选中器件失败"知道是板数据读不出。
    bgaPickFailed(st, '读取选中对象失败：' + (e && e.message ? e.message : e), 'error');
  }).catch(function (e) {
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
        return {
          number: String(num),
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
      // 旧计划必须和 component/pads/array 在同一个提交块里失效：任何一条失败路径
      // 都不允许让新器件配上上一颗的计划（几何会写到错的位置上）。
      st.plan = null;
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

// 计划整份重算，不做增量修改。失败路径一律 plan=null 并写 error：
// 界面据此禁用"应用"，旧计划不会残留成"可以写"的假象。
function bgaComputePlan() {
  var st = bgaState();
  st.plan = null;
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
  ['viaDrill', 'viaDiameter', 'trackWidth', 'clearance'].forEach(function (k) {
    var v = parseFloat(params[k]);
    if (isFinite(v) && v > 0) { p[k] = v; }
  });
  if (params.direction && GEO_DIRS[params.direction]) { p.direction = params.direction; }
  var skipChanged = false;
  // 部分更新：只有真的带上这个键才改。`p.skipPower = !!params.skipPower` 会让
  // "只改方向"的调用顺手把两个 skip 开关关掉（弹窗每次 change 只发变化的字段）。
  if (Object.prototype.hasOwnProperty.call(params, 'skipPower')) {
    var sp = !!params.skipPower;
    if (sp !== p.skipPower) { p.skipPower = sp; skipChanged = true; }
  }
  if (Object.prototype.hasOwnProperty.call(params, 'skipNC')) {
    var sn = !!params.skipNC;
    if (sn !== p.skipNC) { p.skipNC = sn; skipChanged = true; }
  }
  if (Object.prototype.hasOwnProperty.call(params, 'allowSkipConflict')) {
    p.allowSkipConflict = !!params.allowSkipConflict;
  }
  // 用户还没手动改过清单时，skip* 开关仍然决定初始勾选；改过之后清单是权威。
  if (skipChanged && !st.netsDirty && st.pads.length) {
    st.allowedNets = bgaDefaultAllowedNets(st.netClasses, p);
  }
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
  var plan = st.plan;
  var items = (plan && plan.items) ? plan.items : [];
  if (!items.length) {
    bgaToast('没有可写入的扇出项', 'warn');
    return Promise.resolve();
  }
  var conflicts = (plan.conflicts && plan.conflicts.length) ? plan.conflicts : [];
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
  return bgaWriteBatch(st, list, toMil, acc).then(function () {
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
 * apply 自 0.2.0 起安装（Task 7 写入图元）；undoLast 自 0.2.3 起安装。 */
function bgaInstallActions() {
  var st = bgaState();
  st.actions = {
    pick: bgaRequestPick,
    setParams: bgaSetParams,
    setNets: bgaSetNets,
    highlight: bgaHighlightNets,
    cancelPick: bgaCancelPick,
    apply: bgaApply,
    undoLast: bgaUndoLastApply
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
