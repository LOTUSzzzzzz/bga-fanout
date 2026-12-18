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

/* 网格是否"忽大忽小"：相邻两簇的间距里，偏离中位数超过容差的有好几处（至少 3 处且超过两成）
 * 就算。零星几个不在网格上的焊盘（安装孔之类）只会多出一两处，不会被判成 ragged。 */
function geoGridRagged(centers, tol) {
  if (!centers || centers.length < 3) { return false; }
  var ds = [];
  var i;
  for (i = 1; i < centers.length; i++) { ds.push(centers[i] - centers[i - 1]); }
  var sorted = ds.slice().sort(function (a, b) { return a - b; });
  var mid = Math.floor(sorted.length / 2);
  var median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  var dev = tol + 0.01 * median;
  var bad = 0;
  for (i = 0; i < ds.length; i++) {
    if (Math.abs(ds[i] - median) > dev) { bad++; }
  }
  return bad >= 3 && bad / ds.length > 0.2;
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
  /* X、Y 间距不同（矩形阵）是支持的：pitchX / pitchY 分开给。
   * 但列距 / 行距必须均匀 —— 忽大忽小说明焊盘不在同一套网格上（例如两套网格错开一点），
   * 硬按网格扇出会把孔摆到焊盘上，所以明确拒绝。 */
  var rx = geoGridRagged(xs, tol);
  var ry = geoGridRagged(ys, tol);
  if (rx || ry) {
    return {
      ok: false, reason: 'ragged-grid', axis: rx && ry ? 'xy' : (rx ? 'x' : 'y'),
      pitchX: pitchX, pitchY: pitchY, cols: xs.length, rows: ys.length
    };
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
// 电源轨常写成 +VCCCORE / +VCCGT / +VCCIN_AUX_CPU：开头带"+"就按电源轨处理，词后面不再要求分隔符
// （VCCCORE、VCCIN 这种连写词用上面的边界规则判不出来）。信号提示词先判，所以 +VCC_EN2 仍是信号。
var GEO_PLUS_GROUND_RE = /^\++(GND|AGND|DGND|PGND|GNDA|GNDD|VSS|VSSA|VSSD)/i;
var GEO_PLUS_POWER_RE = /^\++(VCC|VDD|VDDA|VDDD|VDDQ|VDDIO|VCCIO|AVDD|DVDD|PVDD|VBAT|VIN|VBUS|VTT|VREF|PVIN|PVCC)/i;

function geoClassifyNet(netName) {
  if (netName === null || netName === undefined) { return 'none'; }
  var n = String(netName).trim();
  if (!n) { return 'none'; }
  if (GEO_SIGNAL_HINT_RE.test(n)) { return 'signal'; }
  if (GEO_PLUS_GROUND_RE.test(n)) { return 'ground'; }
  if (GEO_PLUS_POWER_RE.test(n)) { return 'power'; }
  if (GEO_GROUND_RE.test(n) || GEO_ZERO_V_RE.test(n)) { return 'ground'; }
  if (GEO_POWER_RE.test(n) || GEO_VOLTAGE_RE.test(n)) { return 'power'; }
  return 'signal';
}

function geoDistancePointSegment(px, py, x1, y1, x2, y2) {
  var vx = x2 - x1;
  var vy = y2 - y1;
  var len2 = vx * vx + vy * vy;
  var t = len2 === 0 ? 0 : (((px - x1) * vx + (py - y1) * vy) / len2);
  if (t < 0) { t = 0; } else if (t > 1) { t = 1; }
  var cx = x1 + t * vx;
  var cy = y1 + t * vy;
  return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
}

// bRadius 可选：障碍物自身的半径可能缺失，由调用方先归一化再传进来；
// 不传则沿用 b.r（旧行为，保留给已有圆对象）。
function geoGapCircles(a, b, bRadius) {
  var dx = a.x - b.x;
  var dy = a.y - b.y;
  var rb = typeof bRadius === 'number' ? bRadius : b.r;
  return Math.sqrt(dx * dx + dy * dy) - a.r - rb;
}

// 半径归一化：EDA 层送来的焊盘可能只有 {number,x,y,width,height,net}，没有 r。
// 直接用 obj.r 会得到 undefined，间距变成 NaN；而 NaN < clearance 恒为 false，
// 冲突会被静默吞掉。所有半径必须先过这里，保证比较项是有限数。
function geoRadiusOf(obj, fallback) {
  if (obj && typeof obj.r === 'number' && obj.r > 0) { return obj.r; }
  if (obj && typeof obj.width === 'number' && obj.width > 0) { return obj.width / 2; }
  if (obj && typeof obj.height === 'number' && obj.height > 0) { return obj.height / 2; }
  if (obj && typeof obj.diameter === 'number' && obj.diameter > 0) { return obj.diameter / 2; }
  return fallback;
}

// 盘中孔（via-in-pad / POFV）的可用性判据：过孔盘径不得超过焊盘直径，
// 超了孔环就会从焊盘边缘溢出去。纯函数，供 entry 层出提示用。
function geoViaFitsPad(viaDiameter, padDiameter) {
  return viaDiameter <= padDiameter;
}

/* ---------------- 狗骨几何（0.4.0：0.65 / 0.5 mm pitch） ----------------
 * 同一方向扇出时，阵列里每一对相邻图元的关系完全一样，所以"焊盘到孔盘"这类间隙
 * 算一次就代表全部球，不需要两两比较。记号：p = pitch，r_pad = 焊盘半径，
 * r_via = 孔盘半径，w = 线宽。
 */
var GEO_GAP_PAIRS = {
  padToVia: '焊盘到孔盘',
  padToTrack: '焊盘到线',
  viaToTrack: '孔盘到线',
  trackToTrack: '线到线',
  viaToVia: '相邻孔盘'
};

// 浮点容差（mm）：0.5 − 0.4 在浮点下是 0.09999999999999998，恰好达标不应算冲突。
// 逐球检查与计划级检查用同一个容差（0.4 − 0.125 − 0.125 = 0.1499999999999999）。
// 1e-9 mm 远小于任何工艺尺寸，只用来吸收浮点舍入。
var GEO_GAP_EPS = 1e-9;

// 入参必须全是有限正数，任何一个不是就不猜：返回 false，让调用方明确知道"算不出来"。
function geoFitNumsOk(nums) {
  for (var i = 0; i < nums.length; i++) {
    if (typeof nums[i] !== 'number' || !isFinite(nums[i]) || nums[i] <= 0) { return false; }
  }
  return true;
}

// 五对间隙一起判：最紧的一对、没达标的几对（差得最多的排前面）。
function geoFitJudge(gaps, clearance) {
  var limiting = null;
  var shortfalls = [];
  for (var k in gaps) {
    if (!Object.prototype.hasOwnProperty.call(gaps, k)) { continue; }
    if (limiting === null || gaps[k] < gaps[limiting]) { limiting = k; }
    if (gaps[k] < clearance - GEO_GAP_EPS) {
      shortfalls.push({ key: k, pair: GEO_GAP_PAIRS[k], gap: gaps[k] });
    }
  }
  shortfalls.sort(function (a, b) { return a.gap - b.gap; });
  return { ok: shortfalls.length === 0, gaps: gaps, limiting: limiting, shortfalls: shortfalls };
}

function geoDogBoneFit(pitch, padDia, viaPad, trackWidth, clearance) {
  if (!geoFitNumsOk([pitch, padDia, viaPad, trackWidth, clearance])) { return null; }
  var diag = pitch / Math.SQRT2;
  return geoFitJudge({
    padToVia: diag - padDia / 2 - viaPad / 2,
    padToTrack: diag - padDia / 2 - trackWidth / 2,
    viaToTrack: diag - viaPad / 2 - trackWidth / 2,
    trackToTrack: diag - trackWidth,
    viaToVia: pitch - viaPad
  }, clearance);
}

/* 矩形阵（X、Y 间距不同）的同一组间隙。孔心在 (焊盘 ± px/2, 焊盘 ± py/2)：
 *   孔心到焊盘中心（也是到相邻焊盘中心）= 对角线的一半 D = √(px² + py²) / 2
 *   相邻短线之间的垂距（也是相邻焊盘 / 孔盘到短线的垂距）= H = px·py / √(px² + py²)
 *   相邻孔盘取较窄的那个方向：min(px, py) − 盘径
 * px = py 时与 geoDogBoneFit 的结论完全一致。 */
function geoDogBoneFitRect(pitchX, pitchY, padDia, viaPad, trackWidth, clearance) {
  if (!geoFitNumsOk([pitchX, pitchY, padDia, viaPad, trackWidth, clearance])) { return null; }
  var span = Math.sqrt(pitchX * pitchX + pitchY * pitchY);
  var diag = span / 2;
  var lane = pitchX * pitchY / span;
  return geoFitJudge({
    padToVia: diag - padDia / 2 - viaPad / 2,
    padToTrack: lane - padDia / 2 - trackWidth / 2,
    viaToTrack: lane - viaPad / 2 - trackWidth / 2,
    trackToTrack: lane - trackWidth,
    viaToVia: Math.min(pitchX, pitchY) - viaPad
  }, clearance);
}

/* 推荐参数：按"过孔从大到小、间距从大到小、线宽从大到小"找第一组五项全部达标的。
 * 候选表是固定的，不做连续搜索：推荐值必须可复现、可写进文档。
 * 0.8mm / 0.39 焊盘命中的第一组就是现行默认值，所以老用户的行为不变。 */
var GEO_VIA_CANDIDATES = [
  { pad: 0.4, hole: 0.2 },
  { pad: 0.35, hole: 0.2 },
  { pad: 0.3, hole: 0.15 },
  { pad: 0.25, hole: 0.15 }
];
var GEO_CLEARANCE_CANDIDATES = [0.15, 0.10];
var GEO_TRACK_CANDIDATES = [0.15, 0.09];

function geoRecommend(pitch, padDia, opts) {
  if (typeof pitch !== 'number' || typeof padDia !== 'number' ||
      !isFinite(pitch) || !isFinite(padDia) || pitch <= 0 || padDia <= 0) {
    return { ok: false, mode: null, params: null, gaps: null, notes: ['参数无效，无法给出推荐值'] };
  }
  // 矩形阵：opts.pitchY 给出 Y 方向间距（没给就按方阵算）。
  var pitchY = (opts && typeof opts.pitchY === 'number' && isFinite(opts.pitchY) && opts.pitchY > 0) ? opts.pitchY : pitch;
  for (var i = 0; i < GEO_VIA_CANDIDATES.length; i++) {
    for (var j = 0; j < GEO_CLEARANCE_CANDIDATES.length; j++) {
      for (var k = 0; k < GEO_TRACK_CANDIDATES.length; k++) {
        var v = GEO_VIA_CANDIDATES[i];
        var clr = GEO_CLEARANCE_CANDIDATES[j];
        var w = GEO_TRACK_CANDIDATES[k];
        var fit = geoDogBoneFitRect(pitch, pitchY, padDia, v.pad, w, clr);
        if (fit && fit.ok) {
          return {
            ok: true,
            mode: 'dogbone',
            params: {
              direction: 'ne',
              viaDiameter: v.pad,
              viaDrill: v.hole,
              trackWidth: w,
              clearance: clr
            },
            gaps: fit.gaps,
            notes: []
          };
        }
      }
    }
  }
  // 狗骨放不下（0.4 mm 档）：改推盘中孔，按较窄的那个方向算。仍然放不下时由 geoRecommendVip 给出原因。
  return geoRecommendVip(Math.min(pitch, pitchY), padDia, opts && opts.rules);
}

/* ---------------- 盘中孔规则（0.4 mm pitch） ----------------
 * 嘉立创公开的盘中孔（栟脂 / 铜浆塞孔 + 电镀盖帽）最小值，2026-12-14 取自官网
 * 「工艺参数」与「盘中孔设计指引及规则」。这些是板厂公开的下限，不是推荐值：
 * 满足它们只说明“能做”，不代表是常规工艺。 */
var GEO_VIP_RULES = {
  minViaDrill: 0.15,   // 盘中孔孔径范围 0.15–0.55 mm
  maxViaDrill: 0.55,
  minViaPad: 0.25,     // 最小孔盘
  minRing: 0.05,       // 环宽必须值：孔盘须比孔径大 0.10 mm
  recRing: 0.075,      // 环宽推荐值：孔盘宜比孔径大 0.15 mm
  minHoleGap: 0.20,    // 孔边到孔边
  bridge: 0.10,        // 阻焅桥（绿等；黑 / 白油 0.13）
  minPad: 0.20,        // BGA 最小焊盘
  enigPadMax: 0.25     // 焊盘 ≤0.25 mm 只能沉金
};

function geoVipRules(rules) {
  var r = rules || {};
  var out = {};
  for (var k in GEO_VIP_RULES) {
    if (Object.prototype.hasOwnProperty.call(GEO_VIP_RULES, k)) {
      out[k] = (typeof r[k] === 'number' && isFinite(r[k])) ? r[k] : GEO_VIP_RULES[k];
    }
  }
  return out;
}

function geoVipRound3(v) { return Math.round(v * 1000) / 1000; }

// 盘中孔的尺寸上限（mm）。入参不是有限正数时 ok=false —— 没有器件就不该报一个假的上限。
//   maxOuter：铜皮外径上限 = pitch − 阻焅桥（焊盘与孔盘都受它约束）
//   maxVia  ：孔盘上限 = min(max(焊盘, 最小孔盘), maxOuter)
//             —— 孔盘可以等于焊盘；焊盘比板厂最小孔盘还小时取最小孔盘
//   maxDrill：孔径上限 = min(pitch − 孔边距, maxVia − 2×最小环宽, 板厂最大孔径)
function geoVipLimits(pitch, padDia, rules) {
  var R = geoVipRules(rules);
  var out = { ok: false, maxOuter: null, maxVia: null, maxDrill: null, notes: [] };
  if (typeof pitch !== 'number' || typeof padDia !== 'number' ||
      !isFinite(pitch) || !isFinite(padDia) || pitch <= 0 || padDia <= 0) {
    out.notes.push('参数无效，无法给出盘中孔上限');
    return out;
  }
  out.maxOuter = pitch - R.bridge;
  out.maxVia = Math.min(Math.max(padDia, R.minViaPad), out.maxOuter);
  out.maxDrill = Math.min(pitch - R.minHoleGap, out.maxVia - 2 * R.minRing, R.maxViaDrill);
  if (padDia < R.minPad - GEO_GAP_EPS) {
    out.notes.push('焊盘 ' + geoMmText(padDia) + ' mm 低于板厂 BGA 焊盘下限 ' + geoMmText(R.minPad) + ' mm');
  }
  if (out.maxOuter < R.minViaPad - GEO_GAP_EPS) {
    out.notes.push('这档 pitch 连最小的盘中孔也放不下：阻焅桥 ' + geoMmText(R.bridge) +
      ' mm 要求铜皮外径 ≤ ' + geoMmText(out.maxOuter) + ' mm，小于板厂最小孔盘 ' + geoMmText(R.minViaPad) + ' mm');
  } else if (out.maxDrill < R.minViaDrill - GEO_GAP_EPS) {
    out.notes.push('这档 pitch 的孔径上限 ' + geoMmText(out.maxDrill) + ' mm 低于板厂盘中孔下限 ' +
      geoMmText(R.minViaDrill) + ' mm');
  }
  out.ok = out.notes.length === 0;
  return out;
}

// 盘中孔参数对照板厂规则的校验。errors = 板厂做不了（超限）；
// warnings = 能做但不推荐 / 有附加条件。
function geoVipCheck(pitch, padDia, viaDrill, viaPad, rules) {
  var R = geoVipRules(rules);
  var out = { ok: false, errors: [], warnings: [], numbers: null };
  var nums = [pitch, padDia, viaDrill, viaPad];
  for (var i = 0; i < nums.length; i++) {
    if (typeof nums[i] !== 'number' || !isFinite(nums[i]) || nums[i] <= 0) {
      out.errors.push('参数无效，无法校验盘中孔');
      return out;
    }
  }
  var E = GEO_GAP_EPS;
  var outer = Math.max(padDia, viaPad);
  var ring = (viaPad - viaDrill) / 2;
  var holeGap = pitch - viaDrill;
  out.numbers = { outer: outer, ring: ring, holeGap: holeGap, bridge: pitch - outer };
  if (viaDrill < R.minViaDrill - E || viaDrill > R.maxViaDrill + E) {
    out.errors.push('孔径 ' + geoMmText(viaDrill) + ' mm 不在板厂盘中孔范围 ' +
      geoMmText(R.minViaDrill) + '–' + geoMmText(R.maxViaDrill) + ' mm');
  }
  if (viaPad < R.minViaPad - E) {
    out.errors.push('孔盘 ' + geoMmText(viaPad) + ' mm 低于板厂最小孔盘 ' + geoMmText(R.minViaPad) + ' mm');
  }
  if (ring < R.minRing - E) {
    out.errors.push('环宽 ' + geoMmText(ring) + ' mm 低于必须值 ' + geoMmText(R.minRing) +
      ' mm（孔盘须比孔径大 ' + geoMmText(2 * R.minRing) + ' mm）');
  }
  if (holeGap < R.minHoleGap - E) {
    out.errors.push('孔边到孔边 ' + geoMmText(holeGap) + ' mm 低于板厂下限 ' + geoMmText(R.minHoleGap) + ' mm');
  }
  if (outer > pitch - R.bridge + E) {
    out.errors.push('铜皮外径 ' + geoMmText(outer) + ' mm 超出阻焅桥 ' + geoMmText(R.bridge) +
      ' mm 允许的 ' + geoMmText(pitch - R.bridge) + ' mm');
  }
  if (padDia < R.minPad - E) {
    out.errors.push('焊盘 ' + geoMmText(padDia) + ' mm 低于板厂 BGA 焊盘下限 ' + geoMmText(R.minPad) + ' mm');
  }
  if (viaPad > padDia + E) {
    out.warnings.push('过孔盘径大于焊盘直径，盘中孔会溢出焊盘边缘');
  }
  if (ring < R.recRing - E) {
    // 推荐环宽 0.075 是三位小数，提示只显示两位：改印"孔盘宜比孔径大 0.15 mm"。
    out.warnings.push('环宽 ' + geoMmText(ring) + ' mm 低于推荐值（孔盘宜比孔径大 ' +
      geoMmText(2 * R.recRing) + ' mm）');
  }
  if (padDia <= R.enigPadMax + E) {
    out.warnings.push('焊盘 ' + geoMmText(padDia) + ' mm 只能沉金，不能喷锡');
  }
  out.ok = out.errors.length === 0;
  return out;
}

// 内层逃逸提示用的两个公开下限：孔到线 0.15 mm、最细线 2.5 mil。
var GEO_VIP_HOLE_TO_TRACK = 0.15;
var GEO_VIP_MIN_TRACK = 0.0635;

// 每个球都打通孔时，相邻孔之间还能不能走线：净宽 = 孔边到孔边 − 两侧孔到线。
// 走不下一根最细的线就返回一句提示，否则 null（入参无效也返回 null）。
function geoVipEscapeNote(pitch, viaDrill) {
  if (typeof pitch !== 'number' || typeof viaDrill !== 'number' ||
      !isFinite(pitch) || !isFinite(viaDrill) || pitch <= 0 || viaDrill <= 0) { return null; }
  var holeGap = pitch - viaDrill;
  if (holeGap - 2 * GEO_VIP_HOLE_TO_TRACK >= GEO_VIP_MIN_TRACK - GEO_GAP_EPS) { return null; }
  return '孔边到孔边只有 ' + geoMmText(holeGap) + ' mm，扣掉两侧孔到线各 ' + geoMmText(GEO_VIP_HOLE_TO_TRACK) +
    ' mm 走不下一根线：每个球都打通孔会把阵列下方的内层堵死。' +
    '内层布线要靠只跨 L1–L2 的盲孔把 L3、L4 留空，或错开打孔。';
}

// 盘中孔推荐：孔盘取焊盘大小（焊盘比最小孔盘小时取最小孔盘），
// 孔径取“孔盘 − 推荐环宽”但不小于板厂下限；间距取阻焅桥
// （计划里相邻孔盘的间隙就按它查）。推荐里没有线宽：盘中孔不画短线。
function geoRecommendVip(pitch, padDia, rules) {
  var R = geoVipRules(rules);
  var lim = geoVipLimits(pitch, padDia, rules);
  if (!lim.ok) {
    return {
      ok: false, mode: 'vip', params: null, gaps: null,
      notes: lim.notes.length ? lim.notes : ['这档 pitch 放不下盘中孔']
    };
  }
  var viaPad = geoVipRound3(lim.maxVia);
  var drill = Math.max(R.minViaDrill, viaPad - 2 * R.recRing);
  drill = geoVipRound3(Math.min(drill, pitch - R.minHoleGap, R.maxViaDrill));
  if (drill < R.minViaDrill - GEO_GAP_EPS) {
    return {
      ok: false, mode: 'vip', params: null, gaps: null,
      notes: ['这档 pitch 的孔径上限 ' + geoMmText(drill) + ' mm 低于板厂盘中孔下限 ' +
        geoMmText(R.minViaDrill) + ' mm']
    };
  }
  var notes = ['这档 pitch 狗骨放不下，改用盘中孔：孔 ' + geoMmText(drill) + ' / 盘 ' +
    geoMmText(viaPad) + ' mm'];
  if (viaPad > padDia + GEO_GAP_EPS) {
    notes.push('孔盘 ' + geoMmText(viaPad) + ' mm 大于焊盘 ' + geoMmText(padDia) +
      ' mm（板厂不建议孔盘比焊盘大）');
  }
  return {
    ok: true,
    mode: 'vip',
    params: { direction: 'center', viaDiameter: viaPad, viaDrill: drill, clearance: R.bridge },
    gaps: null,
    notes: notes
  };
}

// 焊盘直径（mm）：取所有焊盘里最小的半径 ×2，缺半径的焊盘按 fallback 算（与逐球检查
// 同一套归一化 geoRadiusOf）。geoPlan 的计划级检查目前只保留不依赖焊盘直径的三对
// （相邻孔盘 / 孔盘到线 / 线到线），所以这个返回值不影响任何一条 plan-gap；传它只是为了
// 满足 geoDogBoneFit 的入参校验（入参必须是有限正数）。
function geoMinPadDia(pads, fallbackRadius) {
  var min = null;
  for (var i = 0; i < pads.length; i++) {
    var r = geoRadiusOf(pads[i], fallbackRadius);
    if (r > 0 && (min === null || r < min)) { min = r; }
  }
  return min === null ? null : min * 2;
}

/* ---------------- 0.4.0：入口层接线用的纯函数 ----------------
 * entry.js 归 UI 窗口所有，算法侧只提供不碰 eda、不碰 DOM 的纯函数，
 * 由 UI 窗口在 entry.js 里接线（CONTRIBUTING.md 的文件所有权）。
 */

// mm 文本：最多 2 位小数、去掉尾随零（0.4 / 0.201 -> 0.2 / 0.3988 -> 0.4 / 10）。给提示文案用。
// 先 Math.round 再 toFixed：与弹窗 unitToDisplay 的取整方式一致。
function geoMmText(v) {
  if (typeof v !== 'number' || !isFinite(v)) { return '—'; }
  var s = (Math.round(v * 100) / 100).toFixed(2);
  return s.replace(/\.?0+$/, '') || '0';
}

// 孔径上限 = 盘径几何上限 − 2×环宽。环宽由调用方传（entry 侧用 BGA_VIP_RING = 0.05）。
// 入参不合法返回 null：没有器件 / 没有规则时不该报一个假的上限。
function geoRuleHoleCeiling(ceilingMm, ringMm) {
  if (typeof ceilingMm !== 'number' || typeof ringMm !== 'number') { return null; }
  if (!isFinite(ceilingMm) || !isFinite(ringMm) || ringMm < 0) { return null; }
  return ceilingMm - 2 * ringMm;
}

// 规则孔径下限是否高于本板孔径上限。ruleMinHoleMm 不是有限数（没读到规则）时恒为 false。
function geoRuleHoleConflict(ceilingMm, ringMm, ruleMinHoleMm) {
  var holeCeiling = geoRuleHoleCeiling(ceilingMm, ringMm);
  if (holeCeiling === null || typeof ruleMinHoleMm !== 'number' || !isFinite(ruleMinHoleMm)) {
    return false;
  }
  return ruleMinHoleMm > holeCeiling;
}

// 板厂下限软提示 + 推荐无解提示（任何模式都查）。只产出与"当前参数"有关的句子；
// center 模式原有的三条（收敛说明 / 孔环溢出 / POFV 工艺）仍由 entry 自己拼在前面。
function geoFabNotes(params, recommend) {
  var p = params || {};
  var notes = [];
  if (typeof p.viaDrill === 'number' && p.viaDrill > 0 && p.viaDrill < 0.2) {
    notes.push('孔径 ' + geoMmText(p.viaDrill) + ' mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）');
  }
  if (typeof p.clearance === 'number' && p.clearance > 0 && p.clearance < 0.10) {
    // 0.09 是嘉立创 BGA 处的最小间距：低于它不能说"已是下限"，要说低于最小值。
    notes.push(p.clearance < 0.09
      ? '间距 ' + geoMmText(p.clearance) + ' mm 低于嘉立创 BGA 处最小间距 0.09 mm'
      : '间距 ' + geoMmText(p.clearance) + ' mm 已是 BGA 处下限');
  }
  if (recommend && !recommend.ok) {
    // 狗骨与盘中孔都放不下：优先说推荐自己给的原因。
    notes.push((recommend.notes && recommend.notes.length)
      ? recommend.notes[0]
      : '这档 pitch 狗骨放不下，盘中孔也放不下');
  } else if (recommend && recommend.mode === 'vip' && p.direction !== 'center') {
    notes.push('这档 pitch 狗骨放不下，需要盘中孔（点「采用推荐参数」切换）');
  }
  return notes;
}

// 把推荐参数写进 params。只动几何相关的五项：skip* 与 allowSkipConflict 是用户的选择。
// 推荐无解时什么都不做，返回 false。
function geoApplyRecommend(params, recommend) {
  if (!params || !recommend || !recommend.ok || !recommend.params) { return false; }
  var r = recommend.params;
  params.direction = r.direction;
  params.viaDiameter = r.viaDiameter;
  params.viaDrill = r.viaDrill;
  // 盘中孔推荐不带线宽（不画短线）：没有就不动它。
  if (typeof r.trackWidth === 'number') { params.trackWidth = r.trackWidth; }
  params.clearance = r.clearance;
  return true;
}

// 合并弹窗推来的几何参数，返回"是否有几何参数真的变了"。
// 弹窗每次 change 都把八个字段全推过来（不做差量），所以判据是"新值与当前值不同"，
// 不是"调用里带了这个键"；skip* / allowSkipConflict 不在这里处理。
// 数值项有效 = parseFloat 后有限且大于 0；方向有效 = 属于 GEO_DIRS 或 'center'。
function geoMergeParams(params, incoming) {
  if (!params || !incoming) { return false; }
  var touched = false;
  ['viaDrill', 'viaDiameter', 'trackWidth', 'clearance'].forEach(function (k) {
    var v = parseFloat(incoming[k]);
    if (isFinite(v) && v > 0 && v !== params[k]) { params[k] = v; touched = true; }
  });
  var d = incoming.direction;
  var dirOk = d === 'center' || (d && Object.prototype.hasOwnProperty.call(GEO_DIRS, d));
  if (dirOk && d !== params.direction) { params.direction = d; touched = true; }
  return touched;
}

// 第一条计划级冲突的 detail（没有则 null）。计划级冲突影响所有球，不能逐球跳过。
function geoFirstPlanGap(conflicts) {
  var list = conflicts || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].kind === 'plan-gap') { return list[i].detail || '计划级'; }
  }
  return null;
}

/* ---------------- 逐球避让（不要求阵列） ----------------
 * 焊盘不在规则网格上时，没有"一个间距代表全部球"这回事：每个球单独找位置。
 * 候选位置 = 四个对角方向 × 几档距离（以参考半间距 step 为基准），首选方向优先；
 * 第一个与所有焊盘、已放的孔和线都满足安全间距的位置就采用；都不行就记一条 no-spot（这颗球不写）。
 * 放进去的图元按构造满足间距，所以返回的计划里除了 no-spot 不会有别的冲突。 */

var GEO_LOOSE_MAGS = [1, 1.15, 0.85, 1.3, 0.7, 1.5, 1.8];
var GEO_LOOSE_DIRS = ['ne', 'nw', 'se', 'sw'];

// 参考半间距（mm）：每颗焊盘到最近邻距离的中位数 ÷ 2。焊盘不足两颗时返回 null。
function geoLooseStep(pads) {
  var n = pads ? pads.length : 0;
  if (n < 2) { return null; }
  var nn = [];
  var i;
  var j;
  for (i = 0; i < n; i++) {
    var best = Infinity;
    for (j = 0; j < n; j++) {
      if (i === j) { continue; }
      var dx = pads[i].x - pads[j].x;
      var dy = pads[i].y - pads[j].y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < best) { best = d; }
    }
    nn.push(best);
  }
  nn.sort(function (a, b) { return a - b; });
  var mid = Math.floor(nn.length / 2);
  var med = nn.length % 2 === 1 ? nn[mid] : (nn[mid - 1] + nn[mid]) / 2;
  return (isFinite(med) && med > 0) ? med / 2 : null;
}

function geoOrient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

// 两条线段之间的最短距离（相交为 0）。
function geoDistanceSegmentSegment(x1, y1, x2, y2, x3, y3, x4, y4) {
  var d1 = geoOrient(x3, y3, x4, y4, x1, y1);
  var d2 = geoOrient(x3, y3, x4, y4, x2, y2);
  var d3 = geoOrient(x1, y1, x2, y2, x3, y3);
  var d4 = geoOrient(x1, y1, x2, y2, x4, y4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }
  return Math.min(
    geoDistancePointSegment(x1, y1, x3, y3, x4, y4),
    geoDistancePointSegment(x2, y2, x3, y3, x4, y4),
    geoDistancePointSegment(x3, y3, x1, y1, x2, y2),
    geoDistancePointSegment(x4, y4, x1, y1, x2, y2));
}

// 焊盘直径（盘中孔要落在焊盘里）：有宽高就用较短的一边，否则用外接圆。
function geoLoosePadDia(p) {
  if (p && typeof p.width === 'number' && p.width > 0 && typeof p.height === 'number' && p.height > 0) {
    return Math.min(p.width, p.height);
  }
  return geoRadiusOf(p, 0.195) * 2;
}

/* ---------------- 紧焊盘（间距 ≤0.4 mm） ----------------
 * 间距 ≤0.4 mm 的焊盘放不下狗骨孔，只能做盘中孔；这些孔只能生成盲埋孔，写入前由用户确认。 */

var GEO_TIGHT_PITCH = 0.4;   // 紧焊盘阈值（mm）：到最近邻焊盘的中心距不超过它
var GEO_TIGHT_TOL = 0.005;   // 容差：0.4 mm 的封装读数会带浮点尾数

// 每颗焊盘到最近邻焊盘的中心距（只在 limit 以内才算）。
// 返回与 pads 等长的 [{ tight, pitch }]；pitch 只在 tight 时有值。
// 相邻格子（1 mm）里找：limit 远小于格子边长，不会漏掉。
function geoTightFlags(pads, limit) {
  var out = [];
  var cell = 1;
  var grid = {};
  var i;
  for (i = 0; i < pads.length; i++) {
    var k = Math.floor(pads[i].x / cell) + ',' + Math.floor(pads[i].y / cell);
    (grid[k] || (grid[k] = [])).push(i);
  }
  for (i = 0; i < pads.length; i++) {
    var p = pads[i];
    var cx = Math.floor(p.x / cell);
    var cy = Math.floor(p.y / cell);
    var best = Infinity;
    for (var ix = cx - 1; ix <= cx + 1; ix++) {
      for (var iy = cy - 1; iy <= cy + 1; iy++) {
        var list = grid[ix + ',' + iy];
        if (!list) { continue; }
        for (var j = 0; j < list.length; j++) {
          if (list[j] === i) { continue; }
          var dx = p.x - pads[list[j]].x;
          var dy = p.y - pads[list[j]].y;
          var d = Math.sqrt(dx * dx + dy * dy);
          if (d < best) { best = d; }
        }
      }
    }
    out.push({ tight: best <= limit, pitch: best <= limit ? best : null });
  }
  return out;
}

// 紧焊盘的盘中孔尺寸与状态：
//   ok  — 当前孔尺寸在这个间距下满足板厂规则（与用户的安全间距），用它；
//   min — 当前尺寸放不下，改用板厂最小孔；
//   over — 连最小孔也放不下（超出板厂极限），reason 写明是哪一条；仍然列出，由用户决定。
// overflow：孔盘大于焊盘（会溢出焊盘边缘）。
function geoTightVia(pitch, padDia, viaDia, viaDrill, rules, clearance) {
  var R = geoVipRules(rules);
  var E = GEO_GAP_EPS;
  var need = Math.max(typeof clearance === 'number' ? clearance : 0, R.bridge);
  function whyNot(vd, dr) {
    if (padDia < R.minPad - E) {
      return '焊盘 ' + geoMmText(padDia) + ' mm 低于板厂 BGA 焊盘下限 ' + geoMmText(R.minPad) + ' mm';
    }
    if (dr < R.minViaDrill - E || dr > R.maxViaDrill + E) {
      return '孔径 ' + geoMmText(dr) + ' mm 不在板厂盘中孔范围 ' + geoMmText(R.minViaDrill) + '–' + geoMmText(R.maxViaDrill) + ' mm';
    }
    if (vd < R.minViaPad - E) {
      return '孔盘 ' + geoMmText(vd) + ' mm 低于板厂最小孔盘 ' + geoMmText(R.minViaPad) + ' mm';
    }
    if ((vd - dr) / 2 < R.minRing - E) {
      return '环宽 ' + geoMmText((vd - dr) / 2) + ' mm 低于必须值 ' + geoMmText(R.minRing) + ' mm';
    }
    if (pitch - dr < R.minHoleGap - E) {
      return '孔边到孔边 ' + geoMmText(pitch - dr) + ' mm 低于板厂下限 ' + geoMmText(R.minHoleGap) + ' mm';
    }
    if (pitch - Math.max(padDia, vd) < R.bridge - E) {
      return '阻焊桥 ' + geoMmText(pitch - Math.max(padDia, vd)) + ' mm 低于板厂下限 ' + geoMmText(R.bridge) + ' mm';
    }
    if (pitch - vd < need - E) {
      return '孔盘间隙 ' + geoMmText(pitch - vd) + ' mm 小于 ' + geoMmText(need) + ' mm（安全间距 / 阻焊桥）';
    }
    if (pitch - vd / 2 - padDia / 2 < need - E) {
      return '孔盘到相邻焊盘 ' + geoMmText(pitch - vd / 2 - padDia / 2) + ' mm 小于 ' + geoMmText(need) + ' mm（安全间距 / 阻焊桥）';
    }
    return '';
  }
  var whyCur = whyNot(viaDia, viaDrill);
  if (!whyCur) {
    return { status: 'ok', diameter: viaDia, drill: viaDrill, reason: '', overflow: viaDia > padDia + E };
  }
  var whyMin = whyNot(R.minViaPad, R.minViaDrill);
  if (!whyMin) {
    return {
      status: 'min', diameter: R.minViaPad, drill: R.minViaDrill,
      reason: '当前孔 ' + geoMmText(viaDia) + ' / ' + geoMmText(viaDrill) + ' mm 放不下（' + whyCur + '），改用板厂最小孔',
      overflow: R.minViaPad > padDia + E
    };
  }
  return { status: 'over', diameter: R.minViaPad, drill: R.minViaDrill, reason: whyMin, overflow: R.minViaPad > padDia + E };
}

/* 逐球避让：不要求阵列。
 *   - 紧焊盘（到最近邻焊盘 ≤0.4 mm）：不做狗骨，只做盘中孔（孔在焊盘中心）。
 *   - 其余焊盘：只按所选方向找狗骨位置 —— 标准长度 → 逐档缩短（5% 一档，到孔盘刚好离开
 *     自己的焊盘）→ 加长；都放不下就记 no-spot（这颗球不写）。不换方向，不自动改盘中孔。
 * 放进去的图元按构造满足间距，所以返回的计划里除了 no-spot 不会有别的冲突。 */
function geoPlanLoose(pads, opts) {
  opts = opts || {};
  pads = pads || [];
  var isCenter = opts.direction === 'center';
  var pref = (!isCenter && GEO_DIRS[opts.direction]) ? opts.direction : 'ne';
  var dv = GEO_DIRS[pref];
  var step = (typeof opts.step === 'number' && isFinite(opts.step) && opts.step > 0) ? opts.step : 0.4;
  var viaDia = opts.viaDiameter || 0.4;
  var viaR = viaDia / 2;
  var viaDrill = (typeof opts.viaDrill === 'number' && isFinite(opts.viaDrill) && opts.viaDrill > 0) ? opts.viaDrill : 0.15;
  var halfTrack = (opts.trackWidth || 0.15) / 2;
  var clearance = opts.clearance || 0.15;
  var R = geoVipRules(opts.rules);
  var need = clearance - GEO_GAP_EPS;
  var needVip = Math.max(clearance, R.bridge) - GEO_GAP_EPS;   // 盘中孔：铜皮间隙不小于阻焊桥
  var holeNeed = R.minHoleGap - GEO_GAP_EPS;                    // 孔边到孔边（所有过孔之间）
  var skipPower = opts.skipPower !== false;
  var skipNC = opts.skipNC !== false;
  var cell = 1;   // 索引格子边长（mm）
  var tightLimit = (typeof opts.tightLimit === 'number' && opts.tightLimit > 0) ? opts.tightLimit : GEO_TIGHT_PITCH;
  var tightFlags = geoTightFlags(pads, tightLimit + GEO_TIGHT_TOL);

  function key(ix, iy) { return ix + ',' + iy; }
  function each(grid, x0, y0, x1, y1, fn) {
    var ix0 = Math.floor(x0 / cell);
    var ix1 = Math.floor(x1 / cell);
    var iy0 = Math.floor(y0 / cell);
    var iy1 = Math.floor(y1 / cell);
    for (var ix = ix0; ix <= ix1; ix++) {
      for (var iy = iy0; iy <= iy1; iy++) {
        var list = grid[key(ix, iy)];
        if (!list) { continue; }
        for (var k = 0; k < list.length; k++) { fn(list[k]); }
      }
    }
  }
  function sameNet(a, b) { return typeof a === 'string' && a !== '' && a === b; }

  // 焊盘按格子建索引（点：只进一格）。
  var padGrid = {};
  var maxPadR = 0;
  var i;
  for (i = 0; i < pads.length; i++) {
    var pr = geoRadiusOf(pads[i], 0.195);
    if (pr > maxPadR) { maxPadR = pr; }
    var pk = key(Math.floor(pads[i].x / cell), Math.floor(pads[i].y / cell));
    (padGrid[pk] || (padGrid[pk] = [])).push(i);
  }
  var viaGrid = {};     // 已放的孔（点）
  var trackGrid = {};   // 已放的线（线段：进它包围盒覆盖到的每一格）

  var items = [];
  var conflicts = [];
  var skipped = { power: 0, none: 0, deselected: 0 };
  var tightCount = 0;
  var tightOver = 0;

  // 这个位置放下去是否与一切都不冲突。
  //   copperNeed：孔盘与别的铜皮（焊盘 / 孔盘）的最小间隙；
  //   atCenter  ：孔在焊盘中心（盘中孔），不查"孔不能压在自己这颗焊盘上"；
  //   vr / vdr  ：这次要放的孔的半径与孔径（紧焊盘可能用比参数更小的孔）。
  function spotOk(p, vx, vy, hasTrace, copperNeed, atCenter, vr, vdr) {
    var pNet = p.net;
    var ok = true;
    // 孔、线 vs 其它焊盘（自己的焊盘与同网络的焊盘不算）
    var reach = Math.max(vr, hasTrace ? halfTrack : 0) + maxPadR + Math.max(clearance, R.bridge);
    each(padGrid, Math.min(p.x, vx) - reach, Math.min(p.y, vy) - reach,
      Math.max(p.x, vx) + reach, Math.max(p.y, vy) + reach, function (idx) {
      if (!ok) { return; }
      var op = pads[idx];
      if (op === p || sameNet(op.net, pNet)) { return; }
      var opR = geoRadiusOf(op, 0.195);
      var dx = vx - op.x;
      var dy = vy - op.y;
      if (Math.sqrt(dx * dx + dy * dy) - vr - opR < copperNeed) { ok = false; return; }
      if (hasTrace && geoDistancePointSegment(op.x, op.y, p.x, p.y, vx, vy) - opR - halfTrack < need) { ok = false; }
    });
    if (!ok) { return false; }
    if (!atCenter) {
      // 孔不能压在自己这颗焊盘上（孔环与焊盘之间留出间距）
      var ox = vx - p.x;
      var oy = vy - p.y;
      if (Math.sqrt(ox * ox + oy * oy) - vr - geoRadiusOf(p, 0.195) < need) { return false; }
    }
    // 孔 vs 已放的孔：铜皮间隙 + 孔边到孔边
    var rv = Math.max(2 * vr + Math.max(clearance, R.bridge), vdr + R.minHoleGap) + 0.01;
    each(viaGrid, vx - rv, vy - rv, vx + rv, vy + rv, function (ov) {
      if (!ok || sameNet(ov.net, pNet)) { return; }
      var dx = vx - ov.x;
      var dy = vy - ov.y;
      var d = Math.sqrt(dx * dx + dy * dy);
      var nd = ov.vip ? Math.max(copperNeed, needVip) : copperNeed;
      if (d - vr - ov.r < nd) { ok = false; return; }
      if (d - vdr < holeNeed) { ok = false; }
    });
    if (!ok) { return false; }
    if (!hasTrace) { return true; }
    var rt = vr + halfTrack + clearance;
    // 线 vs 已放的孔
    each(viaGrid, Math.min(p.x, vx) - rt, Math.min(p.y, vy) - rt,
      Math.max(p.x, vx) + rt, Math.max(p.y, vy) + rt, function (ov) {
      if (!ok || sameNet(ov.net, pNet)) { return; }
      var nd = ov.vip ? Math.max(need, needVip) : need;
      if (geoDistancePointSegment(ov.x, ov.y, p.x, p.y, vx, vy) - ov.r - halfTrack < nd) { ok = false; }
    });
    if (!ok) { return false; }
    // 孔 vs 已放的线
    each(trackGrid, vx - rt, vy - rt, vx + rt, vy + rt, function (ot) {
      if (!ok || sameNet(ot.net, pNet)) { return; }
      if (geoDistancePointSegment(vx, vy, ot.x1, ot.y1, ot.x2, ot.y2) - vr - ot.width / 2 < need) { ok = false; }
    });
    if (!ok) { return false; }
    // 线 vs 已放的线
    var rs = halfTrack * 2 + clearance;
    each(trackGrid, Math.min(p.x, vx) - rs, Math.min(p.y, vy) - rs,
      Math.max(p.x, vx) + rs, Math.max(p.y, vy) + rs, function (ot) {
      if (!ok || sameNet(ot.net, pNet)) { return; }
      if (geoDistanceSegmentSegment(p.x, p.y, vx, vy, ot.x1, ot.y1, ot.x2, ot.y2) - halfTrack - ot.width / 2 < need) { ok = false; }
    });
    return ok;
  }

  // 所选方向上的狗骨候选：标准长度 → 逐档缩短（到孔盘刚好离开自己的焊盘）→ 加长。
  function dogBoneSpot(p) {
    var mags = [1];
    var am = (geoRadiusOf(p, 0.195) + viaR + clearance) / Math.SQRT2;
    for (var m = 0.95; m * step >= am - 1e-9 && m > 0.05; m = Math.round((m - 0.05) * 100) / 100) { mags.push(m); }
    mags = mags.concat([1.15, 1.3, 1.5, 1.8]);
    for (var mi = 0; mi < mags.length; mi++) {
      var a = step * mags[mi];
      var cx = p.x + dv.x * a;
      var cy = p.y + dv.y * a;
      if (spotOk(p, cx, cy, true, need, false, viaR, viaDrill)) { return { x: cx, y: cy }; }
    }
    return null;
  }

  for (i = 0; i < pads.length; i++) {
    var p = pads[i];
    var cls = geoClassifyNet(p.net);
    var take;
    if (opts.allowedNets) {
      take = Object.prototype.hasOwnProperty.call(opts.allowedNets, p.net) && !!opts.allowedNets[p.net];
    } else if (cls === 'none') {
      take = !skipNC;
    } else if (cls === 'power' || cls === 'ground') {
      take = !skipPower;
    } else {
      take = true;
    }
    if (!take) {
      if (opts.allowedNets) { skipped.deselected++; }
      else if (cls === 'none') { skipped.none++; }
      else { skipped.power++; }
      continue;
    }

    var tf = tightFlags[i];
    var via;
    var trace = null;
    var asVip = false;
    var sel = null;
    if (isCenter || tf.tight) {
      // 盘中孔：紧焊盘按板厂规则定尺寸；其余（方向选了「盘中孔」）用当前尺寸。
      sel = tf.tight ? geoTightVia(tf.pitch, geoLoosePadDia(p), viaDia, viaDrill, opts.rules, clearance)
        : { status: 'ok', diameter: viaDia, drill: viaDrill, reason: '', overflow: false };
      var vr = sel.diameter / 2;
      if (!spotOk(p, p.x, p.y, false, tf.tight ? needVip : need, true, vr, sel.drill)) {
        conflicts.push({
          number: p.number, kind: 'no-spot', gap: null, required: clearance,
          detail: '焊盘中心放不下盘中孔（被相邻的孔或线挡住）'
        });
        continue;
      }
      via = { x: p.x, y: p.y, r: vr, net: p.net, vip: true };
      asVip = true;
    } else {
      var found = dogBoneSpot(p);
      if (!found) {
        conflicts.push({
          number: p.number, kind: 'no-spot', gap: null, required: clearance,
          detail: '所选方向放不下狗骨孔'
        });
        continue;
      }
      via = { x: found.x, y: found.y, r: viaR, net: p.net };
      trace = { x1: p.x, y1: p.y, x2: via.x, y2: via.y, width: opts.trackWidth || 0.15, net: p.net };
    }

    var item = { number: p.number, net: p.net, pad: { x: p.x, y: p.y }, via: via, trace: trace };
    if (asVip) { item.vip = true; }
    if (tf.tight) {
      item.tight = true;
      item.tightPitch = tf.pitch;
      item.tightVia = { diameter: sel.diameter, drill: sel.drill };
      item.tightStatus = sel.status;
      item.tightReason = sel.reason;
      item.tightOverflow = sel.overflow;
      tightCount++;
      if (sel.status === 'over') { tightOver++; }
    }
    items.push(item);
    var vk = key(Math.floor(via.x / cell), Math.floor(via.y / cell));
    (viaGrid[vk] || (viaGrid[vk] = [])).push(via);
    if (trace) {
      var tx0 = Math.floor(Math.min(trace.x1, trace.x2) / cell);
      var tx1 = Math.floor(Math.max(trace.x1, trace.x2) / cell);
      var ty0 = Math.floor(Math.min(trace.y1, trace.y2) / cell);
      var ty1 = Math.floor(Math.max(trace.y1, trace.y2) / cell);
      for (var tx = tx0; tx <= tx1; tx++) {
        for (var ty = ty0; ty <= ty1; ty++) {
          var tk = key(tx, ty);
          (trackGrid[tk] || (trackGrid[tk] = [])).push(trace);
        }
      }
    }
  }

  return {
    items: items, conflicts: conflicts, skipped: skipped, mode: 'loose',
    tightCount: tightCount, tightOver: tightOver
  };
}

// 规则阵列的紧焊盘计划（间距 ≤0.4 mm）：整片只做盘中孔，尺寸与状态由 geoTightVia 定。
function geoPlanTightArray(pads, opts, pitch) {
  var viaDia = opts.viaDiameter || 0.4;
  var viaDrill = (typeof opts.viaDrill === 'number' && isFinite(opts.viaDrill) && opts.viaDrill > 0) ? opts.viaDrill : 0.15;
  var clearance = opts.clearance || 0.15;
  var skipPower = opts.skipPower !== false;
  var skipNC = opts.skipNC !== false;
  var items = [];
  var skipped = { power: 0, none: 0, deselected: 0 };
  var tightCount = 0;
  var tightOver = 0;
  for (var i = 0; i < pads.length; i++) {
    var p = pads[i];
    var cls = geoClassifyNet(p.net);
    var take;
    if (opts.allowedNets) {
      take = Object.prototype.hasOwnProperty.call(opts.allowedNets, p.net) && !!opts.allowedNets[p.net];
    } else if (cls === 'none') {
      take = !skipNC;
    } else if (cls === 'power' || cls === 'ground') {
      take = !skipPower;
    } else {
      take = true;
    }
    if (!take) {
      if (opts.allowedNets) { skipped.deselected++; }
      else if (cls === 'none') { skipped.none++; }
      else { skipped.power++; }
      continue;
    }
    var sel = geoTightVia(pitch, geoLoosePadDia(p), viaDia, viaDrill, opts.rules, clearance);
    items.push({
      number: p.number, net: p.net, pad: { x: p.x, y: p.y },
      via: { x: p.x, y: p.y, r: sel.diameter / 2, net: p.net, vip: true },
      trace: null, vip: true,
      tight: true, tightPitch: pitch, tightVia: { diameter: sel.diameter, drill: sel.drill },
      tightStatus: sel.status, tightReason: sel.reason, tightOverflow: sel.overflow
    });
    tightCount++;
    if (sel.status === 'over') { tightOver++; }
  }
  return { items: items, conflicts: [], skipped: skipped, mode: 'array', tightCount: tightCount, tightOver: tightOver };
}

function geoPlan(pads, opts) {
  opts = opts || {};
  // 'center' 不是对角狗骨：孔心与焊盘同心、不画短线，必须在方向表之外单独判。
  var isCenter = opts.direction === 'center';
  var dir = GEO_DIRS[opts.direction || 'ne'] || GEO_DIRS.ne;
  // 矩形阵：opts.pitchX / opts.pitchY 分开给；没给就都按 opts.pitch 算（方阵）。
  var pitchX = (typeof opts.pitchX === 'number' && opts.pitchX > 0) ? opts.pitchX : (opts.pitch || 0.8);
  var pitchY = (typeof opts.pitchY === 'number' && opts.pitchY > 0) ? opts.pitchY : (opts.pitch || 0.8);
  var halfX = pitchX / 2;
  var halfY = pitchY / 2;
  // 间距 ≤0.4 mm：整片按紧焊盘处理（只做盘中孔）。
  var tightLimit = (typeof opts.tightLimit === 'number' && opts.tightLimit > 0) ? opts.tightLimit : GEO_TIGHT_PITCH;
  var pitchMin = Math.min(pitchX, pitchY);
  if (pitchMin <= tightLimit + GEO_TIGHT_TOL) { return geoPlanTightArray(pads, opts, pitchMin); }
  var viaR = (opts.viaDiameter || 0.4) / 2;
  var halfTrack = (opts.trackWidth || 0.15) / 2;
  var clearance = opts.clearance || 0.15;
  var skipPower = opts.skipPower !== false;
  var skipNC = opts.skipNC !== false;
  var obstacles = opts.obstacles || {};
  // BGA 自身的焊盘也是障碍物：每个球都要和相邻球比间距。
  // 但调用方可能把同一批焊盘对象又塞进 obstacles.pads，用恒等去重避免同一盘算两遍。
  var extPads = obstacles.pads || [];
  var obsPads = pads.slice();
  for (var ei = 0; ei < extPads.length; ei++) {
    if (pads.indexOf(extPads[ei]) < 0) { obsPads.push(extPads[ei]); }
  }
  var obsVias = obstacles.vias || [];
  var obsTracks = obstacles.tracks || [];

  var items = [];
  var conflicts = [];
  var skipped = { power: 0, none: 0, deselected: 0 };

  function pushConflict(item, kind, gap, detail) {
    conflicts.push({
      number: item.number,
      kind: kind,
      gap: gap,
      required: clearance,
      detail: detail
    });
  }

  for (var i = 0; i < pads.length; i++) {
    var p = pads[i];
    var cls = geoClassifyNet(p.net);
    var take;
    if (opts.allowedNets) {
      // UI 写的是 netSelection[net] = checkbox.checked，所以 map 里存在值为 false 的键。
      // 只判 hasOwnProperty 会把"显式取消勾选"当成选中；必须连值一起判。
      take = Object.prototype.hasOwnProperty.call(opts.allowedNets, p.net) && !!opts.allowedNets[p.net];
    } else if (cls === 'none') {
      take = !skipNC;
    } else if (cls === 'power' || cls === 'ground') {
      take = !skipPower;
    } else {
      take = true;
    }
    if (!take) {
      // allowedNets 模式下被过滤掉的球是"取消勾选"，不该混进电源/空网络统计
      if (opts.allowedNets) {
        skipped.deselected++;
      } else if (cls === 'none') {
        skipped.none++;
      } else {
        skipped.power++;
      }
      continue;
    }
    var via;
    var trace;
    if (isCenter) {
      // 盘中孔：孔就在焊盘中心，焊盘直接与孔铜相连，因此**没有**短线。
      // 刻意写 null 而不是零长线段：零长线段会真的被写到板上，还会在冲突检查里
      // 多算一次 trace-pad。
      via = { x: p.x, y: p.y, r: viaR, net: p.net };
      trace = null;
    } else {
      via = { x: p.x + dir.x * halfX, y: p.y + dir.y * halfY, r: viaR, net: p.net };
      trace = { x1: p.x, y1: p.y, x2: via.x, y2: via.y, width: opts.trackWidth || 0.15, net: p.net };
    }
    var item = { number: p.number, net: p.net, pad: { x: p.x, y: p.y }, via: via, trace: trace };
    items.push(item);

    var k;
    for (k = 0; k < obsPads.length; k++) {
      var op = obsPads[k];
      if (op === p) { continue; }
      // 空网络不算"同网"：EDA 层会把缺失的 net 归一化成 ''，若仍按 === 判同网，
      // 所有 NC 焊盘之间会互相静默放过，间距冲突被吞掉。三处守卫刻意各写一遍，互不共享。
      var padSameNet = typeof op.net === 'string' && op.net !== '' && op.net === p.net;
      if (padSameNet) { continue; }
      var opR = geoRadiusOf(op, 0.195);
      var g1 = geoGapCircles(via, op, opR);
      if (g1 < clearance - GEO_GAP_EPS) { pushConflict(item, 'via-pad', g1, 'via vs pad ' + (op.number || '')); }
      // 盘中孔没有短线（trace === null）：跳过 trace-pad，否则会拿 null 去取坐标。
      // via-pad 仍然照查 —— 上方 op === p 的恒等跳过与同网跳过已经放过"孔所在的那个焊盘"。
      if (trace) {
        var g2 = geoDistancePointSegment(op.x, op.y, trace.x1, trace.y1, trace.x2, trace.y2) - opR - halfTrack;
        if (g2 < clearance - GEO_GAP_EPS) { pushConflict(item, 'trace-pad', g2, 'trace vs pad ' + (op.number || '')); }
      }
    }
    for (k = 0; k < obsVias.length; k++) {
      var ov = obsVias[k];
      var ovSameNet = typeof ov.net === 'string' && ov.net !== '' && ov.net === p.net;
      if (ovSameNet) { continue; }
      var ovR = geoRadiusOf(ov, viaR);
      var g3 = geoGapCircles(via, ov, ovR);
      if (g3 < clearance - GEO_GAP_EPS) { pushConflict(item, 'via-via', g3, 'via vs via'); }
    }
    for (k = 0; k < obsTracks.length; k++) {
      var ot = obsTracks[k];
      var otSameNet = typeof ot.net === 'string' && ot.net !== '' && ot.net === p.net;
      if (otSameNet) { continue; }
      var g4 = geoDistancePointSegment(via.x, via.y, ot.x1, ot.y1, ot.x2, ot.y2) - viaR -
        (ot.width || opts.trackWidth || 0.15) / 2;
      if (g4 < clearance - GEO_GAP_EPS) { pushConflict(item, 'via-track', g4, 'via vs track'); }
    }
  }

  /* 计划级冲突：同一方向扇出时"计划图元之间"的间隙对所有球都一样，算一次即可。
   * 只查逐球检查覆盖不到的三对 —— 焊盘到孔盘、焊盘到线已由 via-pad / trace-pad 报，
   * 这里再报会重复。number 用 '*' 表示"全部"，kind 固定为 plan-gap。 */
  if (items.length) {
    var planShortfalls = [];
    if (isCenter) {
      var gapViaVia = Math.min(pitchX, pitchY) - (opts.viaDiameter || 0.4);
      if (gapViaVia < clearance - GEO_GAP_EPS) { planShortfalls.push({ pair: '相邻孔盘', gap: gapViaVia }); }
    } else {
      var fit = geoDogBoneFitRect(pitchX, pitchY, geoMinPadDia(pads, 0.195),
        opts.viaDiameter || 0.4, opts.trackWidth || 0.15, clearance);
      // fit 只在入参不是有限正数时为 null；items 非空时 pads 非空、geoMinPadDia 不会返回
      // null，所以这条分支当前不可达。写明这一点，是为了以后入参规则变化时不至于静默跳过。
      if (fit) {
        planShortfalls = fit.shortfalls.filter(function (s) {
          return s.key === 'viaToVia' || s.key === 'viaToTrack' || s.key === 'trackToTrack';
        });
      }
    }
    var planConflicts = [];
    for (var ps = 0; ps < planShortfalls.length; ps++) {
      planConflicts.push({
        number: '*',
        kind: 'plan-gap',
        gap: planShortfalls[ps].gap,
        required: clearance,
        detail: planShortfalls[ps].pair
      });
    }
    // 计划级冲突排在最前面：弹窗的冲突表只显示前 40 条，决定能否写入的那几条不能被截掉。
    conflicts = planConflicts.concat(conflicts);
  }

  return { items: items, conflicts: conflicts, skipped: skipped, tightCount: 0, tightOver: 0 };
}

/* ---------------- 真实外形：多边形路径与封装源文件 ---------------- */

// 圆弧（起点、终点、扫掠角，度）上的点：不含起点、含终点。
// 圆心在弦的中垂线上：d = (c/2) / tan(θ/2)，逆时针（θ > 0）时在弦的左侧。
function geoArcPoints(sx, sy, ex, ey, sweepDeg) {
  var th = sweepDeg * Math.PI / 180;
  var dx = ex - sx;
  var dy = ey - sy;
  var c = Math.sqrt(dx * dx + dy * dy);
  if (!(c > 0) || !isFinite(th) || Math.abs(Math.sin(th / 2)) < 1e-9) { return [[ex, ey]]; }
  var r = c / (2 * Math.sin(Math.abs(th) / 2));
  var d = (c / 2) / Math.tan(th / 2);
  var cx = (sx + ex) / 2 - (dy / c) * d;
  var cy = (sy + ey) / 2 + (dx / c) * d;
  var a0 = Math.atan2(sy - cy, sx - cx);
  var steps = Math.max(4, Math.ceil(Math.abs(th) / (Math.PI / 18)));   // 每 10° 一段
  var out = [];
  for (var k = 1; k < steps; k++) {
    var a = a0 + th * k / steps;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  out.push([ex, ey]);   // 终点用原值，不带浮点误差
  return out;
}

// 路径 -> 折线点。两种写法都认：板上焊盘的 ["POLYGON", [ … ]]，封装源文件里的 [x0, y0, "L", …]。
// "L" 后面跟若干个点（直到下一个命令）；"ARC" 后面是 扫掠角、终点。
function geoPolyPoints(path) {
  var out = [];
  if (!path || typeof path !== 'object') { return out; }
  var t = (path[0] === 'POLYGON' && Array.isArray(path[1])) ? path[1] : path;
  var n = t.length;
  // 起点：多数写法是 [x0, y0, "L", …]；也容忍前面多一个命令字 [cmd, x0, y0, …]。
  var cur;
  var i;
  if (typeof t[0] === 'number' && typeof t[1] === 'number') { cur = [t[0], t[1]]; i = 2; }
  else if (typeof t[1] === 'number' && typeof t[2] === 'number') { cur = [t[1], t[2]]; i = 3; }
  else { return out; }
  out.push(cur);
  while (i < n) {
    var cmd = t[i];
    if (cmd === 'L') {
      i++;
      while (i + 1 < n && typeof t[i] === 'number' && typeof t[i + 1] === 'number') {
        cur = [t[i], t[i + 1]];
        out.push(cur);
        i += 2;
      }
    } else if (cmd === 'ARC') {
      var ang = t[i + 1];
      var ex = t[i + 2];
      var ey = t[i + 3];
      if (typeof ang === 'number' && typeof ex === 'number' && typeof ey === 'number') {
        var arc = geoArcPoints(cur[0], cur[1], ex, ey, ang);
        for (var k = 0; k < arc.length; k++) { out.push(arc[k]); }
        cur = [ex, ey];
      }
      i += 4;
    } else {
      i++;
    }
  }
  return out;
}

function geoPolyBBox(pts) {
  var b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (var i = 0; i < (pts ? pts.length : 0); i++) {
    var x = pts[i][0];
    var y = pts[i][1];
    if (x < b.minX) { b.minX = x; }
    if (x > b.maxX) { b.maxX = x; }
    if (y < b.minY) { b.minY = y; }
    if (y > b.maxY) { b.maxY = y; }
  }
  return b;
}

/* 封装源文件 -> 外框图形（已换算到板坐标，mm）。
 * 记录格式：header||payload| ，记录之间是 "|" + 换行；payload 的字符串里可能有单个 "|"，
 * 所以按 "|\n" 切记录、头与体按第一个 "||" 切。
 * 只取顶层 / 底层丝印（层 3 / 4）与装配层（层 9 / 10）的 POLY（线条 / 圆弧）与 FILL（填充）。
 * 换算：板坐标 = 旋转(rotDeg)·封装坐标 + (cx, cy)，再乘 mmPerUnit。 */
function geoParseFootprintSource(src, cx, cy, rotDeg, mmPerUnit) {
  var out = { shapes: [], texts: [], records: 0, bad: 0, truncated: false };
  if (typeof src !== 'string' || !src) { return out; }
  var rad = (typeof rotDeg === 'number' && isFinite(rotDeg) ? rotDeg : 0) * Math.PI / 180;
  var cos = Math.cos(rad);
  var sin = Math.sin(rad);
  var k = (typeof mmPerUnit === 'number' && mmPerUnit > 0) ? mmPerUnit : 0.0254;
  var ox = (typeof cx === 'number' && isFinite(cx)) ? cx : 0;
  var oy = (typeof cy === 'number' && isFinite(cy)) ? cy : 0;
  function tf(p) { return [(p[0] * cos - p[1] * sin + ox) * k, (p[0] * sin + p[1] * cos + oy) * k]; }
  var recs = src.split(/\|\r?\n/);
  for (var i = 0; i < recs.length; i++) {
    var rec = recs[i];
    var j = rec.indexOf('||');
    if (j < 0) { continue; }
    var head;
    var body;
    try {
      head = JSON.parse(rec.slice(0, j));
      body = JSON.parse(rec.slice(j + 2).replace(/\|$/, ''));
    } catch (e) {
      out.bad++;
      continue;
    }
    if (!head || !body) { continue; }
    out.records++;
    var layer = body.layerId;
    if (layer !== 3 && layer !== 4 && layer !== 9 && layer !== 10) { continue; }
    if (head.type === 'POLY') {
      var pts = geoPolyPoints(body.path).map(tf);
      if (pts.length >= 2) {
        out.shapes.push({ kind: 'line', layer: layer, width: (typeof body.width === 'number' ? body.width : 0) * k, pts: pts });
      }
    } else if (head.type === 'FILL') {
      var contours = Array.isArray(body.path) ? body.path : [];
      for (var c = 0; c < contours.length; c++) {
        var cp = geoPolyPoints(contours[c]).map(tf);
        if (cp.length >= 3) { out.shapes.push({ kind: 'fill', layer: layer, width: 0, pts: cp }); }
      }
    } else if (head.type === 'STRING' && out.texts.length < 500) {
      // 丝印 / 装配层的文字：锚点换算到板坐标，角度 = 封装里的角度 + 器件旋转。
      var tp = tf([typeof body.x === 'number' ? body.x : 0, typeof body.y === 'number' ? body.y : 0]);
      out.texts.push({
        layer: layer,
        x: tp[0],
        y: tp[1],
        angle: (typeof body.angle === 'number' ? body.angle : 0) + (typeof rotDeg === 'number' && isFinite(rotDeg) ? rotDeg : 0),
        text: String(body.text === undefined || body.text === null ? '' : body.text),
        size: (typeof body.fontSize === 'number' ? body.fontSize : 0) * k,
        bold: !!body.bold,
        italic: !!body.italic,
        origin: body.origin || 'LEFT_BOTTOM',
        reverse: !!body.reverse,
        mirror: !!body.mirror,
        family: body.fontFamily || ''
      });
    }
    if (out.shapes.length >= 2000) { out.truncated = true; break; }
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GEO_DIRS: GEO_DIRS,
    geoClusters: geoClusters,
    geoMedianStep: geoMedianStep,
    geoDetectArray: geoDetectArray,
    geoClassifyNet: geoClassifyNet,
    geoDistancePointSegment: geoDistancePointSegment,
    geoRadiusOf: geoRadiusOf,
    geoViaFitsPad: geoViaFitsPad,
    geoDogBoneFit: geoDogBoneFit,
    geoDogBoneFitRect: geoDogBoneFitRect,
    geoRecommend: geoRecommend,
    GEO_VIP_RULES: GEO_VIP_RULES,
    geoVipLimits: geoVipLimits,
    geoVipCheck: geoVipCheck,
    geoVipEscapeNote: geoVipEscapeNote,
    geoRecommendVip: geoRecommendVip,
    geoMinPadDia: geoMinPadDia,
    geoMmText: geoMmText,
    geoRuleHoleCeiling: geoRuleHoleCeiling,
    geoRuleHoleConflict: geoRuleHoleConflict,
    geoFabNotes: geoFabNotes,
    geoApplyRecommend: geoApplyRecommend,
    geoMergeParams: geoMergeParams,
    geoFirstPlanGap: geoFirstPlanGap,
    geoPlan: geoPlan,
    geoLooseStep: geoLooseStep,
    GEO_TIGHT_PITCH: GEO_TIGHT_PITCH,
    GEO_TIGHT_TOL: GEO_TIGHT_TOL,
    geoTightFlags: geoTightFlags,
    geoTightVia: geoTightVia,
    geoDistanceSegmentSegment: geoDistanceSegmentSegment,
    geoPlanLoose: geoPlanLoose,
    geoArcPoints: geoArcPoints,
    geoPolyPoints: geoPolyPoints,
    geoPolyBBox: geoPolyBBox,
    geoParseFootprintSource: geoParseFootprintSource
  };
}
