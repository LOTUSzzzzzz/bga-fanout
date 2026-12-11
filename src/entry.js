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

function bgaShowFrame() {
  return eda.sys_IFrame.showIFrame(BGA.iframeId).then(function (ok) {
    if (ok) { return true; }
    return eda.sys_IFrame.openIFrame(BGA.html, BGA.width, BGA.height, BGA.iframeId, {
      title: 'BGA 自动扇出'
    });
  }).then(function (ok) {
    if (ok === false) { throw new Error('openIFrame returned false'); }
    return true;
  });
}

function bgaHideFrame() {
  return eda.sys_IFrame.hideIFrame(BGA.iframeId).catch(function () { return false; });
}

function bgaRequestPick() {
  var st = bgaState();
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
  });
}

function bgaOnCanvasPick() {
  try { eda.pcb_Event.removeEventListener('bgaPick'); } catch (e) { /* 忽略 */ }
  eda.pcb_SelectControl.getAllSelectedPrimitives().then(function (prims) {
    var comp = bgaPickComponent(prims || []);
    if (!comp) {
      bgaToast('请点在器件本体上（当前选中的不是器件）', 'warn');
      bgaRequestPick();
      return;
    }
    return bgaLoadComponent(comp).then(function () {
      var st = bgaState();
      st.phase = 'loaded';
      bgaBump();
      return bgaShowFrame();
    });
  }).catch(function (e) {
    bgaToast('读取选中器件失败：' + (e && e.message ? e.message : e), 'error');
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

function bgaLoadComponent(comp) {
  var st = bgaState();
  return eda.pcb_PrimitiveComponent.get(comp.primitiveId).then(function (full) {
    if (!full) { throw new Error('器件不存在'); }
    st.component = {
      primitiveId: comp.primitiveId,
      designator: full.getState_Designator ? full.getState_Designator() : (full.designator || ''),
      x: full.getState_X ? full.getState_X() : full.x,
      y: full.getState_Y ? full.getState_Y() : full.y,
      rotation: full.getState_Rotation ? full.getState_Rotation() : full.rotation
    };
    return eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(comp.primitiveId);
  }).then(function (pins) {
    if (!pins || !pins.length) { throw new Error('该器件读不到焊盘'); }
    var mm = function (v) { return eda.sys_Unit.milToMm(v); };
    var pads = pins.map(function (pin) {
      var dia = (pin.diameter || pin.padSize || pin.size || 0);
      return {
        number: pin.padNumber || pin.number || pin.pinNumber || '',
        x: mm(pin.x),
        y: mm(pin.y),
        net: pin.net || pin.netName || '',
        r: mm(dia) / 2
      };
    });
    st.pads = pads;
    st.array = geoDetectArray(pads, { minPads: 40 });
    return st;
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
