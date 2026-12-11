/* geometry.js - BGA 扇出纯几何逻辑
 * 不引用 eda；所有输入输出长度单位统一为 mm。
 * 末尾的 module.exports 仅用于 Node 单测，沙箱里 module 未定义不执行。
 */
'use strict';

var GEO_DIRS = {
  ne: { x: 1, y: 1 },
  nw: { x: -1, y: 1 },
  se: { x: 1, y: -1 },
  sw: { x: -1, y: -1 }
};

function geoClusters(values, tol) {
  var sorted = values.slice().sort(function (a, b) { return a - b; });
  var out = [];
  for (var i = 0; i < sorted.length; i++) {
    if (!out.length || sorted[i] - out[out.length - 1] > tol) {
      out.push(sorted[i]);
    }
  }
  return out;
}

function geoMedianStep(centers) {
  if (!centers || centers.length < 2) { return 0; }
  var ds = [];
  for (var i = 1; i < centers.length; i++) { ds.push(centers[i] - centers[i - 1]); }
  ds.sort(function (a, b) { return a - b; });
  var mid = Math.floor(ds.length / 2);
  return ds.length % 2 === 1 ? ds[mid] : (ds[mid - 1] + ds[mid]) / 2;
}

function geoDetectArray(pads, opts) {
  opts = opts || {};
  var minPads = opts.minPads || 40;
  if (!pads || pads.length < minPads) {
    return { ok: false, reason: 'too-few-pads', count: pads ? pads.length : 0, minPads: minPads };
  }
  var tol = opts.clusterTolerance || 0.05;
  var xs = geoClusters(pads.map(function (p) { return p.x; }), tol);
  var ys = geoClusters(pads.map(function (p) { return p.y; }), tol);
  var pitchX = geoMedianStep(xs);
  var pitchY = geoMedianStep(ys);
  if (!(pitchX > 0) || !(pitchY > 0)) {
    return { ok: false, reason: 'no-grid', cols: xs.length, rows: ys.length };
  }
  if (Math.abs(pitchX - pitchY) / Math.max(pitchX, pitchY) > 0.01) {
    return { ok: false, reason: 'not-square', pitchX: pitchX, pitchY: pitchY };
  }
  var cols = xs.length;
  var rows = ys.length;
  var slots = cols * rows;
  var occupancy = pads.length / slots;
  return {
    ok: true,
    cols: cols,
    rows: rows,
    pitchX: pitchX,
    pitchY: pitchY,
    pitch: (pitchX + pitchY) / 2,
    slots: slots,
    occupancy: occupancy,
    warn: occupancy < 0.95 ? 'depopulated' : null
  };
}

// 判定顺序：空 -> 信号提示词 -> 地 -> 电源 -> 默认信号。
// 提示词优先是刻意的：把 VCC_EN2 / GND_SENSE 这类"引用电源名的信号"判成电源会导致漏扇，
// 而多扇一个电源球只是浪费一个过孔 —— 宁可多扇，不可漏扇。
var GEO_SIGNAL_HINT_RE = /(^|[_\-/])(DET|SENSE|MON|FAULT|PG|EN|STAT|ALERT|INT)([\d_\-/]|$)/i;
var GEO_GROUND_RE = /(^|[_\-/])(GND|AGND|DGND|PGND|GNDA|GNDD|VSS|VSSA|VSSD)([_\-/]|\d|$)/i;
var GEO_ZERO_V_RE = /^0V([_\-/]|$)/i;
var GEO_POWER_RE = /(^|[_\-/])(VCC|VDD|VDDA|VDDD|VDDQ|VDDIO|VCCIO|AVDD|DVDD|PVDD|VBAT|VIN|VBUS|VTT|VREF|PVIN|PVCC)([_\-/]|\d|$)/i;
var GEO_VOLTAGE_RE = /^[+\-]?\d+(\.\d+)?V\d*([_\-/]|$)/i;

function geoClassifyNet(netName) {
  if (netName === null || netName === undefined) { return 'none'; }
  var n = String(netName).trim();
  if (!n) { return 'none'; }
  if (GEO_SIGNAL_HINT_RE.test(n)) { return 'signal'; }
  if (GEO_GROUND_RE.test(n) || GEO_ZERO_V_RE.test(n)) { return 'ground'; }
  if (GEO_POWER_RE.test(n) || GEO_VOLTAGE_RE.test(n)) { return 'power'; }
  return 'signal';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GEO_DIRS: GEO_DIRS,
    geoClusters: geoClusters,
    geoMedianStep: geoMedianStep,
    geoDetectArray: geoDetectArray,
    geoClassifyNet: geoClassifyNet
  };
}
