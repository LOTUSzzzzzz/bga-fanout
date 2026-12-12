/* eco-geom.js —— ECO 引擎的形状与距离几何。
 * 纯函数，不引用 eda；所有长度单位 mm；只用 ES5 写法。
 *
 * 形状（纯对象）：
 *   { t: 'c', x, y, r }              圆
 *   { t: 's', x1, y1, x2, y2, r }    胶囊（线段 + 半径）
 *   { t: 'r', x, y, hw, hh }         轴对齐矩形（半宽、半高）
 *   { t: 'p', pts: [[x, y], ...] }   简单多边形（不重复首点）
 *
 * 约定：ecoDist 是"骨架"之间的距离（圆心到线段、线段到线段……），
 * ecoGap 再减掉各自的膨胀量（圆与胶囊的半径），得到边缘到边缘的间隙；重叠为负。
 */
'use strict';

var ECO_EPS = 1e-9;

/* ---------------- 板图元 → 形状 ---------------- */

function ecoShapeOfSeg(seg) {
  return { t: 's', x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2, r: (seg.w || 0) / 2 };
}

function ecoShapeOfVia(via) {
  return { t: 'c', x: via.x, y: via.y, r: via.r };
}

function ecoShapeOfPad(pad) {
  if (pad.shape === 'rect') { return { t: 'r', x: pad.x, y: pad.y, hw: pad.hw, hh: pad.hh }; }
  return { t: 'c', x: pad.x, y: pad.y, r: pad.r };
}

function ecoShapeOfPour(pour) {
  return { t: 'p', pts: pour.pts };
}

function ecoBBox(s) {
  if (s.t === 'c') { return { x0: s.x - s.r, y0: s.y - s.r, x1: s.x + s.r, y1: s.y + s.r }; }
  if (s.t === 's') {
    return {
      x0: Math.min(s.x1, s.x2) - s.r, y0: Math.min(s.y1, s.y2) - s.r,
      x1: Math.max(s.x1, s.x2) + s.r, y1: Math.max(s.y1, s.y2) + s.r
    };
  }
  if (s.t === 'r') { return { x0: s.x - s.hw, y0: s.y - s.hh, x1: s.x + s.hw, y1: s.y + s.hh }; }
  var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (var i = 0; i < s.pts.length; i++) {
    var px = s.pts[i][0];
    var py = s.pts[i][1];
    if (px < x0) { x0 = px; }
    if (px > x1) { x1 = px; }
    if (py < y0) { y0 = py; }
    if (py > y1) { y1 = py; }
  }
  return { x0: x0, y0: y0, x1: x1, y1: y1 };
}

/* ---------------- 基础距离 ---------------- */

function ecoDistPointSeg(px, py, x1, y1, x2, y2) {
  var vx = x2 - x1;
  var vy = y2 - y1;
  var len2 = vx * vx + vy * vy;
  var t = len2 === 0 ? 0 : ((px - x1) * vx + (py - y1) * vy) / len2;
  if (t < 0) { t = 0; } else if (t > 1) { t = 1; }
  var dx = px - (x1 + t * vx);
  var dy = py - (y1 + t * vy);
  return Math.sqrt(dx * dx + dy * dy);
}

function ecoOrient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

// 严格相交（共享端点、共线不算）。共线与端点接触由"端点到线段距离"覆盖。
function ecoSegsIntersect(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  var d1 = ecoOrient(bx1, by1, bx2, by2, ax1, ay1);
  var d2 = ecoOrient(bx1, by1, bx2, by2, ax2, ay2);
  var d3 = ecoOrient(ax1, ay1, ax2, ay2, bx1, by1);
  var d4 = ecoOrient(ax1, ay1, ax2, ay2, bx2, by2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function ecoDistSegSeg(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  if (ecoSegsIntersect(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2)) { return 0; }
  return Math.min(
    ecoDistPointSeg(ax1, ay1, bx1, by1, bx2, by2),
    ecoDistPointSeg(ax2, ay2, bx1, by1, bx2, by2),
    ecoDistPointSeg(bx1, by1, ax1, ay1, ax2, ay2),
    ecoDistPointSeg(bx2, by2, ax1, ay1, ax2, ay2)
  );
}

function ecoPointInPoly(px, py, pts) {
  var inside = false;
  for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    var xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) { inside = !inside; }
  }
  return inside;
}

function ecoPointInRect(px, py, rc) {
  return px >= rc.x0 && px <= rc.x1 && py >= rc.y0 && py <= rc.y1;
}

// 点到矩形：点在矩形内为 0。
function ecoDistPointRect(px, py, rc) {
  var dx = Math.max(Math.abs(px - rc.x) - rc.hw, 0);
  var dy = Math.max(Math.abs(py - rc.y) - rc.hh, 0);
  return Math.sqrt(dx * dx + dy * dy);
}

function ecoDistPointPoly(px, py, pts) {
  if (ecoPointInPoly(px, py, pts)) { return 0; }
  var best = Infinity;
  for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    var d = ecoDistPointSeg(px, py, pts[j][0], pts[j][1], pts[i][0], pts[i][1]);
    if (d < best) { best = d; }
  }
  return best;
}

function ecoRectCorners(rc) {
  return [
    [rc.x - rc.hw, rc.y - rc.hh], [rc.x + rc.hw, rc.y - rc.hh],
    [rc.x + rc.hw, rc.y + rc.hh], [rc.x - rc.hw, rc.y + rc.hh]
  ];
}

function ecoPolyEdges(pts) {
  var out = [];
  for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    out.push([pts[j][0], pts[j][1], pts[i][0], pts[i][1]]);
  }
  return out;
}

function ecoDistSegRect(x1, y1, x2, y2, rc) {
  var c = ecoRectCorners(rc);
  if (ecoPointInRect(x1, y1, rc) || ecoPointInRect(x2, y2, rc)) { return 0; }
  var best = Infinity;
  for (var i = 0; i < 4; i++) {
    var a = c[i];
    var b = c[(i + 1) % 4];
    var d = ecoDistSegSeg(x1, y1, x2, y2, a[0], a[1], b[0], b[1]);
    if (d === 0) { return 0; }
    if (d < best) { best = d; }
  }
  return best;
}

function ecoDistSegPoly(x1, y1, x2, y2, pts) {
  if (ecoPointInPoly(x1, y1, pts) || ecoPointInPoly(x2, y2, pts)) { return 0; }
  var edges = ecoPolyEdges(pts);
  var best = Infinity;
  for (var i = 0; i < edges.length; i++) {
    var e = edges[i];
    var d = ecoDistSegSeg(x1, y1, x2, y2, e[0], e[1], e[2], e[3]);
    if (d === 0) { return 0; }
    if (d < best) { best = d; }
  }
  return best;
}

function ecoDistRectRect(a, b) {
  var dx = Math.max(Math.abs(a.x - b.x) - (a.hw + b.hw), 0);
  var dy = Math.max(Math.abs(a.y - b.y) - (a.hh + b.hh), 0);
  return Math.sqrt(dx * dx + dy * dy);
}

function ecoDistRectPoly(rc, pts) {
  var c = ecoRectCorners(rc);
  var i;
  for (i = 0; i < 4; i++) {
    if (ecoPointInPoly(c[i][0], c[i][1], pts)) { return 0; }
  }
  for (i = 0; i < pts.length; i++) {
    if (ecoPointInRect(pts[i][0], pts[i][1], rc)) { return 0; }
  }
  var edges = ecoPolyEdges(pts);
  var best = Infinity;
  for (i = 0; i < 4; i++) {
    var a = c[i];
    var b = c[(i + 1) % 4];
    for (var k = 0; k < edges.length; k++) {
      var e = edges[k];
      var d = ecoDistSegSeg(a[0], a[1], b[0], b[1], e[0], e[1], e[2], e[3]);
      if (d === 0) { return 0; }
      if (d < best) { best = d; }
    }
  }
  return best;
}

function ecoDistPolyPoly(pa, pb) {
  var i;
  for (i = 0; i < pa.length; i++) {
    if (ecoPointInPoly(pa[i][0], pa[i][1], pb)) { return 0; }
  }
  for (i = 0; i < pb.length; i++) {
    if (ecoPointInPoly(pb[i][0], pb[i][1], pa)) { return 0; }
  }
  var ea = ecoPolyEdges(pa);
  var eb = ecoPolyEdges(pb);
  var best = Infinity;
  for (i = 0; i < ea.length; i++) {
    for (var k = 0; k < eb.length; k++) {
      var d = ecoDistSegSeg(ea[i][0], ea[i][1], ea[i][2], ea[i][3], eb[k][0], eb[k][1], eb[k][2], eb[k][3]);
      if (d === 0) { return 0; }
      if (d < best) { best = d; }
    }
  }
  return best;
}

/* ---------------- 骨架距离与间隙 ---------------- */

function ecoInflate(s) {
  return (s.t === 'c' || s.t === 's') ? s.r : 0;
}

// 形状的"简单程度"：圆 < 胶囊 < 矩形 < 多边形。比较前把简单的一方换到左边，
// 下面就只需要写 c-c / c-s / c-r / c-p / s-s / s-r / s-p / r-r / r-p / p-p 十种组合。
var ECO_RANK = { c: 0, s: 1, r: 2, p: 3 };

function ecoDist(a, b) {
  if (ECO_RANK[a.t] > ECO_RANK[b.t]) { return ecoDist(b, a); }
  if (a.t === 'c' && b.t === 'c') {
    var dx = a.x - b.x;
    var dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }
  if (a.t === 'c' && b.t === 's') { return ecoDistPointSeg(a.x, a.y, b.x1, b.y1, b.x2, b.y2); }
  if (a.t === 'c' && b.t === 'r') { return ecoDistPointRect(a.x, a.y, b); }
  if (a.t === 'c' && b.t === 'p') { return ecoDistPointPoly(a.x, a.y, b.pts); }
  if (a.t === 's' && b.t === 's') { return ecoDistSegSeg(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2); }
  if (a.t === 's' && b.t === 'r') { return ecoDistSegRect(a.x1, a.y1, a.x2, a.y2, b); }
  if (a.t === 's' && b.t === 'p') { return ecoDistSegPoly(a.x1, a.y1, a.x2, a.y2, b.pts); }
  if (a.t === 'r' && b.t === 'r') { return ecoDistRectRect(a, b); }
  if (a.t === 'r' && b.t === 'p') { return ecoDistRectPoly(a, b.pts); }
  return ecoDistPolyPoly(a.pts, b.pts);
}

// 边缘到边缘的间隙；重叠为负。
function ecoGap(a, b) {
  return ecoDist(a, b) - ecoInflate(a) - ecoInflate(b);
}

/* ---------------- 线段与矩形边界 ---------------- */

// 线段与矩形四条边界线的交点参数（升序、去重），以及两端是否在矩形内。
// 端点恰在边界上时不算交点（用 inA / inB 表达）。
function ecoSegRectCross(x1, y1, x2, y2, rc) {
  var dx = x2 - x1;
  var dy = y2 - y1;
  var cand = [];
  if (dx !== 0) { cand.push((rc.x0 - x1) / dx); cand.push((rc.x1 - x1) / dx); }
  if (dy !== 0) { cand.push((rc.y0 - y1) / dy); cand.push((rc.y1 - y1) / dy); }
  var ts = [];
  for (var i = 0; i < cand.length; i++) {
    var t = cand[i];
    if (!(t > ECO_EPS && t < 1 - ECO_EPS)) { continue; }
    var px = x1 + t * dx;
    var py = y1 + t * dy;
    if (px < rc.x0 - ECO_EPS || px > rc.x1 + ECO_EPS || py < rc.y0 - ECO_EPS || py > rc.y1 + ECO_EPS) { continue; }
    ts.push(t);
  }
  ts.sort(function (a, b) { return a - b; });
  var out = [];
  for (var k = 0; k < ts.length; k++) {
    if (!out.length || ts[k] - out[out.length - 1] > 1e-9) { out.push(ts[k]); }
  }
  return { ts: out, inA: ecoPointInRect(x1, y1, rc), inB: ecoPointInRect(x2, y2, rc) };
}

/* ---------------- 空间哈希 ---------------- */

function ecoHashNew(cell) {
  var map = {};
  var all = {};
  var count = 0;
  function keyOf(ix, iy) { return ix + ',' + iy; }
  function insert(key, shape) {
    var bb = ecoBBox(shape);
    var e = { key: key, shape: shape, bb: bb };
    all[key] = e;
    count++;
    var ix0 = Math.floor(bb.x0 / cell), ix1 = Math.floor(bb.x1 / cell);
    var iy0 = Math.floor(bb.y0 / cell), iy1 = Math.floor(bb.y1 / cell);
    for (var ix = ix0; ix <= ix1; ix++) {
      for (var iy = iy0; iy <= iy1; iy++) {
        var k = keyOf(ix, iy);
        if (!map[k]) { map[k] = []; }
        map[k].push(e);
      }
    }
    return e;
  }
  function remove(key) {
    var e = all[key];
    if (!e) { return false; }
    delete all[key];
    count--;
    var ix0 = Math.floor(e.bb.x0 / cell), ix1 = Math.floor(e.bb.x1 / cell);
    var iy0 = Math.floor(e.bb.y0 / cell), iy1 = Math.floor(e.bb.y1 / cell);
    for (var ix = ix0; ix <= ix1; ix++) {
      for (var iy = iy0; iy <= iy1; iy++) {
        var k = keyOf(ix, iy);
        var list = map[k];
        if (!list) { continue; }
        for (var i = list.length - 1; i >= 0; i--) {
          if (list[i].key === key) { list.splice(i, 1); }
        }
        if (!list.length) { delete map[k]; }
      }
    }
    return true;
  }
  function query(bb) {
    var seen = {};
    var out = [];
    var ix0 = Math.floor(bb.x0 / cell), ix1 = Math.floor(bb.x1 / cell);
    var iy0 = Math.floor(bb.y0 / cell), iy1 = Math.floor(bb.y1 / cell);
    for (var ix = ix0; ix <= ix1; ix++) {
      for (var iy = iy0; iy <= iy1; iy++) {
        var list = map[keyOf(ix, iy)];
        if (!list) { continue; }
        for (var i = 0; i < list.length; i++) {
          var e = list[i];
          if (seen[e.key]) { continue; }
          seen[e.key] = true;
          out.push(e);
        }
      }
    }
    return out;
  }
  function get(key) { return all[key] || null; }
  function keys() { return Object.keys(all); }
  function size() { return count; }
  return { insert: insert, remove: remove, query: query, get: get, keys: keys, size: size };
}

if (typeof ECO_EXPORT === 'function') {
  ECO_EXPORT('geom', {
    ecoShapeOfSeg: ecoShapeOfSeg,
    ecoShapeOfVia: ecoShapeOfVia,
    ecoShapeOfPad: ecoShapeOfPad,
    ecoShapeOfPour: ecoShapeOfPour,
    ecoBBox: ecoBBox,
    ecoDistPointSeg: ecoDistPointSeg,
    ecoSegsIntersect: ecoSegsIntersect,
    ecoDistSegSeg: ecoDistSegSeg,
    ecoPointInPoly: ecoPointInPoly,
    ecoPointInRect: ecoPointInRect,
    ecoDistPointRect: ecoDistPointRect,
    ecoDistPointPoly: ecoDistPointPoly,
    ecoDistSegRect: ecoDistSegRect,
    ecoDistSegPoly: ecoDistSegPoly,
    ecoDistRectRect: ecoDistRectRect,
    ecoDistRectPoly: ecoDistRectPoly,
    ecoDistPolyPoly: ecoDistPolyPoly,
    ecoDist: ecoDist,
    ecoGap: ecoGap,
    ecoSegRectCross: ecoSegRectCross,
    ecoHashNew: ecoHashNew
  });
}
