/* BGA 自动扇出 - 沙箱入口（Task 6：参数面板 / 网络清单 / 预览用的 IPC）
 * 可重入：每次触发都会重新执行整个文件，顶层只放常量与函数声明，不放副作用。
 * 沙箱禁止 document / window / fetch / eval / Function / localStorage；一切走 eda.*。
 * 弹窗（iframe/fanout.html）只能通过 eda.__bgaFanout 读写状态、经 __bgaFanout.actions
 * 回调本文件的函数；顶层函数不会暴露到 script space 上。
 */

var BGA = {
  iframeId: 'bgaFanout',
  html: '/iframe/fanout.html',
  width: 820,
  height: 660,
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

function bgaState() {
  if (!eda[BGA.stateKey]) {
    eda[BGA.stateKey] = {
      phase: 'idle',
      component: null,
      pads: [],
      array: null,
      // 计划是纯派生数据：参数 / 网络清单 / 器件任一变化都整份重算。
      plan: null,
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

function activate(eventName) {
  if (eventName === 'onEditorPcb') {
    bgaToast('BGA 扇出插件已就绪', 'success');
  }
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
    bgaToast('打开 BGA 扇出窗口失败', 'error');
    return;
  }
  pending.then(function () {
    bgaBump();
  }, function () {
    bgaToast('打开 BGA 扇出窗口失败', 'error');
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

function bgaOpenFrameOnce() {
  return bgaAsPromise(function () {
    return eda.sys_IFrame.openIFrame(BGA.html, BGA.width, BGA.height, BGA.iframeId, {
      title: 'BGA 自动扇出'
    });
  });
}

function bgaShowFrame() {
  return bgaAsPromise(function () {
    return eda.sys_IFrame.showIFrame(BGA.iframeId);
  }).catch(function () {
    return false;
  }).then(function (shown) {
    if (shown === true) { return true; }
    /* 残留窗口先清掉：客户端 Dialog 卸载是异步的，立即用同名 id 重开会失败。
       用户点 ✕ 关掉弹窗后再点菜单，窗口就再也开不出来（真机复现）。 */
    return bgaAsPromise(function () {
      return eda.sys_IFrame.closeIFrame(BGA.iframeId);
    }).catch(function () { return false; })
      .then(function () { return bgaWait(300); })
      .then(function () { return bgaOpenFrameOnce(); })
      // 首次 open 被拒时平台也可能已经清理掉窗口，归一化成 false 走下面的一次重试；
      // 重试再被拒则让 rejection 冒出（openFanoutDialog 的 error toast 才有个由头）。
      .catch(function () { return false; })
      .then(function (ok) {
        if (ok !== false) { return true; }
        return bgaWait(300).then(function () { return bgaOpenFrameOnce(); })
          .then(function (retry) { return retry !== false; });
      });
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

/* iframe 只能通过 eda.__bgaFanout.actions 调用沙箱函数（顶层函数不会暴露到
 * script space 上）。每次开窗重装一遍：状态挂在 eda 上，重入后引用换成新一份即可。
 * actions.apply 属 Task 7（写入图元），此处刻意不预置，避免引用未定义的函数。 */
function bgaInstallActions() {
  var st = bgaState();
  st.actions = {
    pick: bgaRequestPick,
    setParams: bgaSetParams,
    setNets: bgaSetNets,
    highlight: bgaHighlightNets,
    cancelPick: bgaCancelPick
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
