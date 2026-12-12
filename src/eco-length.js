/* eco-length.js —— ECO 引擎的等长补偿（U 形绕行）。
 * 纯函数，不引用 eda；长度单位 mm；只用 ES5 写法。
 *
 * 思路：
 *   1. 等长组里以最长的网络为目标，短的用 U 形绕行（trombone）把长度补上去：
 *      在一段直线的中间向法线方向鼓出一个矩形，多出来的长度正好是两条竖边 2h。
 *   2. 绕行先试 +n 一侧、不行再试 −n 一侧；每一段都用 ecoSegClear 做精确间距校验，
 *      两侧都放不下就放弃这条线段——宁可把残差如实写进报告，也不输出违反间距的铜皮。
 *   3. 只改"本次新增"的线段：不在 newSegsByNet 里的网络一根手指都不碰。
 *
 * 线段对象：{ net, layer, w, x1, y1, x2, y2 }；长度用 ecoSegLength（来自 eco-route.js）。
 */
'use strict';

var ECO_BUMP_MARGIN = 0.2;   // 绕行两侧各留的最小直线长度（mm）：太贴着端点会和端子上的焊盘 / 过孔打架
var ECO_TUNE_ROUNDS = 3;     // 一个网络最多扫这么多轮

/* ---------------- 长度 ---------------- */

// 一个网络的总长。缺省（null / undefined）按空数组算，调用方漏建表时不至于直接崩。
function ecoNetLen(segs) {
  var total = 0;
  if (!segs) { return 0; }
  for (var i = 0; i < segs.length; i++) { total += ecoSegLength(segs[i]); }
  return total;
}

/* ---------------- U 形绕行 ---------------- */

// 绕行五段里的一段：net / layer / w 抄原线段；端点坐标原样使用、不重新计算，
// 这样首段起点与末段终点和原线段逐位相同，重布前后的连通关系不会因为舍入而断开。
function ecoTromboneSeg(seg, x1, y1, x2, y2) {
  return { net: seg.net, layer: seg.layer, w: seg.w, x1: x1, y1: y1, x2: x2, y2: y2 };
}

// 在 seg 的中段向 side（+1 = +n，−1 = −n）一侧鼓出高 h、宽 w2 的 U 形。
//   t = (L − w2) / 2：绕行前后各留 t 这么长的直线，五段折线的总长 = L + 2h。
// 五段全部通过间距校验才返回，否则返回 null。
function ecoTromboneSide(seg, o, w2, h, t, side) {
  var L = ecoSegLength(seg);
  var ux = (seg.x2 - seg.x1) / L;
  var uy = (seg.y2 - seg.y1) / L;
  var nx = -uy * side;     // 法向量 n = (−u.y, u.x)
  var ny = ux * side;
  var p1x = seg.x1 + ux * t, p1y = seg.y1 + uy * t;
  var p2x = p1x + nx * h, p2y = p1y + ny * h;
  var p3x = p2x + ux * w2, p3y = p2y + uy * w2;
  var p4x = p3x - nx * h, p4y = p3y - ny * h;
  var segs = [
    ecoTromboneSeg(seg, seg.x1, seg.y1, p1x, p1y),
    ecoTromboneSeg(seg, p1x, p1y, p2x, p2y),
    ecoTromboneSeg(seg, p2x, p2y, p3x, p3y),
    ecoTromboneSeg(seg, p3x, p3y, p4x, p4y),
    ecoTromboneSeg(seg, p4x, p4y, seg.x2, seg.y2)
  ];
  var cands = o.candidates || [];
  for (var i = 0; i < segs.length; i++) {
    if (!ecoSegClear(segs[i], seg.w, o.clearance, seg.layer, seg.net, cands)) { return null; }
  }
  return segs;
}

// 把一条直线段换成带一个 U 形绕行的五段折线，总长比原来多 extra（extra > 0）。
//   o: { clearance（必填）, bumpWidth?, margin?, candidates? }
//   返回 { ok: true, segs: [五段], added: extra } 或 { ok: false }。
function ecoTrombone(seg, extra, o) {
  // 没校验过间距的绕行宁可不要：参数不齐一律失败，免得把 NaN 坐标当成"干净"放出去
  // （ecoSegClear 遇到 NaN 比较会一律判为通过）。
  if (!seg || !o) { return { ok: false }; }
  if (!(typeof extra === 'number' && isFinite(extra) && extra > 0)) { return { ok: false }; }
  if (!(typeof o.clearance === 'number' && isFinite(o.clearance))) { return { ok: false }; }
  if (!(typeof seg.w === 'number' && isFinite(seg.w))) { return { ok: false }; }
  var w2 = o.bumpWidth || 2 * seg.w;
  if (!(typeof w2 === 'number' && isFinite(w2) && w2 > 0)) { return { ok: false }; }
  var margin = o.margin || ECO_BUMP_MARGIN;
  var L = ecoSegLength(seg);
  if (!(L > 0) || L < w2 + 2 * margin) { return { ok: false }; }
  var h = extra / 2;
  var t = (L - w2) / 2;
  var segs = ecoTromboneSide(seg, o, w2, h, t, 1);
  if (!segs) { segs = ecoTromboneSide(seg, o, w2, h, t, -1); }
  if (!segs) { return { ok: false }; }
  return { ok: true, segs: segs, added: extra };
}

/* ---------------- 等长组补偿 ---------------- */

// 网络名可能正好叫 "constructor" / "toString"：查表一律走 hasOwnProperty，别碰到原型链上的东西。
function ecoHasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

// 给一个网络补长度：在它的新段里从长到短逐条试 U 形绕行，每次都把"还差多少"作为 extra。
// 成功就把原线段在 arr 里原地换成返回的五段。返回实际补上的长度。
function ecoTuneNet(arr, need, tolerance, candidates, o) {
  var added = 0;
  for (var round = 0; round < ECO_TUNE_ROUNDS; round++) {
    var rest = need - added;
    if (!(rest > tolerance / 2)) { break; }
    // 一轮一份快照：每条线段在这一轮里只试一次；上一轮换出来的五段，下一轮也在候选里。
    var order = [];
    var i;
    for (i = 0; i < arr.length; i++) { order.push({ seg: arr[i], len: ecoSegLength(arr[i]) }); }
    order.sort(function (a, b) { return b.len - a.len; });
    var progressed = false;
    for (i = 0; i < order.length; i++) {
      rest = need - added;
      if (!(rest > tolerance / 2)) { break; }
      var res = ecoTrombone(order[i].seg, rest, {
        clearance: o.clearance, bumpWidth: o.bumpWidth, margin: o.margin, candidates: candidates
      });
      if (!res.ok) { continue; }
      var idx = arr.indexOf(order[i].seg);
      if (idx < 0) { continue; }
      arr.splice.apply(arr, [idx, 1].concat(res.segs));
      added += res.added;
      progressed = true;
    }
    if (!progressed) { break; }   // 这一轮一条都没补上，再扫一遍也是白扫
  }
  return added;
}

// 对等长组做补偿。
//   groups:       [{ name, nets: [网络名...], tolerance }]
//   segsByNet:    { [net]: [整板上该网络的全部线段（窗口外保留段 + 窗口内新段）] }
//   newSegsByNet: { [net]: [其中本次新增、可被改动的线段] }（原地修改；不在这里的网络不可动）
//   candByNet:    { [net]: [该网络重布时的障碍列表] }
//   o:            { clearance, bumpWidth?, margin? }
// 返回 { ok, groups: [{ name, target, tolerance, entries: [{ net, len, added, residual }] }], newSegsByNet }，
// 其中 newSegsByNet 就是传进来的那个对象。
function ecoTuneGroups(groups, segsByNet, newSegsByNet, candByNet, o) {
  var res = { ok: true, groups: [], newSegsByNet: newSegsByNet };
  var list = groups || [];
  var opts = o || {};
  // 同一个网络出现在多个组里时，后面的组要看到前面的组已经补上的长度；
  // segsByNet 是调用方给的快照（不会跟着新段数组变），所以补上的长度单独记在这里。
  var tuned = Object.create(null);
  for (var g = 0; g < list.length; g++) {
    var grp = list[g];
    var nets = grp.nets || [];
    var tol = grp.tolerance;
    var lens = [];
    var target = 0;
    var i;
    for (i = 0; i < nets.length; i++) {
      var net = nets[i];
      var len = ecoNetLen(ecoHasOwn(segsByNet, net) ? segsByNet[net] : null) +
        (ecoHasOwn(tuned, net) ? tuned[net] : 0);
      lens.push(len);
      if (len > target) { target = len; }
    }
    var entries = [];
    for (i = 0; i < nets.length; i++) {
      net = nets[i];
      var added = 0;
      // 只有"比目标短超过 tolerance"且本次有新段可改的网络才补偿；其余的一根手指都不碰。
      if (lens[i] < target - tol && ecoHasOwn(newSegsByNet, net) &&
          newSegsByNet[net] && newSegsByNet[net].length) {
        added = ecoTuneNet(newSegsByNet[net], target - lens[i], tol,
          ecoHasOwn(candByNet, net) ? candByNet[net] : null, opts);
      }
      tuned[net] = (ecoHasOwn(tuned, net) ? tuned[net] : 0) + added;
      var residual = target - lens[i] - added;
      entries.push({ net: net, len: lens[i], added: added, residual: residual });
      if (!(residual <= tol)) { res.ok = false; }
    }
    res.groups.push({ name: grp.name, target: target, tolerance: tol, entries: entries });
  }
  return res;
}

if (typeof ECO_EXPORT === 'function') {
  ECO_EXPORT('length', { ecoNetLen: ecoNetLen, ecoTrombone: ecoTrombone, ecoTuneGroups: ecoTuneGroups });
}
