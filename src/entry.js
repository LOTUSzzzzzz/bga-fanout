/* BGA 自动扇出 - 沙箱入口（Task 5：拾取器件与读焊盘）
 * 可重入：每次触发都会重新执行整个文件，顶层只放常量与函数声明，不放副作用。
 * 沙箱禁止 document / window / fetch / eval / Function / localStorage；一切走 eda.*。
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
      plan: null,
      params: JSON.parse(JSON.stringify(BGA_DEFAULTS)),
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

function bgaShowFrame() {
  return bgaAsPromise(function () {
    return eda.sys_IFrame.showIFrame(BGA.iframeId);
  }).catch(function () {
    return false;
  }).then(function (shown) {
    if (shown === true) { return true; }
    return bgaAsPromise(function () {
      return eda.sys_IFrame.openIFrame(BGA.html, BGA.width, BGA.height, BGA.iframeId, {
        title: 'BGA 自动扇出'
      });
    });
  }).then(function (opened) {
    if (opened !== true) { throw new Error('openIFrame did not report success'); }
    return true;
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
      st.error = null;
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
      // 全部成功后才提交：失败时旧 component/pads/array 保持同源。
      st.component = component;
      st.pads = pads;
      st.array = array;
      return st;
    });
  });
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
