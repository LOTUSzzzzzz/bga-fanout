/* eco-route.js —— ECO 引擎的栅格路由（核心）。
 * 纯函数，不引用 eda；长度单位 mm；只用 ES5 写法。
 *
 * 思路：
 *   1. 把窗口切成步长 g 的栅格；每个障碍按"线宽/2 + 间距"膨胀后在格心做精确判定，
 *      得到屏蔽图（mask）。
 *   2. A* 在同一层上八方向搜索：斜走不许擦角；代价 = 步长 ×(1 + 贴边惩罚 + 偏离原路径惩罚) + 拐弯代价。
 *   3. 格点路径合并成折线后，对每一段做精确间距校验（格心判定不保守，斜走可能擦到障碍）；
 *      不通过就把那一段经过的格点屏蔽掉重搜，最多 5 次。
 *
 * 只做同层重布：换层与新打过孔不在 v1 范围（规格 §2.2）。
 */
'use strict';

var ECO_DIRS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, 1.4142135623730951], [1, -1, 1.4142135623730951],
  [-1, 1, 1.4142135623730951], [-1, -1, 1.4142135623730951]
];
var ECO_DIAG = 0.4142135623730951;   // 八方向启发式里的斜向系数 = √2 − 1
var ECO_PROX_W = 0.12;               // 每有一个被屏蔽的邻格，代价上浮 12%
var ECO_MAX_RETRY = 5;
var ECO_CLEAR_TOL = 1e-6;

/* ---------------- 栅格与屏蔽图 ---------------- */

// 窗口按步长 g 切出的格数（两端都落在格点上）。
function ecoGridDims(window, g) {
  return {
    nx: Math.floor((window.x1 - window.x0) / g + 1e-9) + 1,
    ny: Math.floor((window.y1 - window.y0) / g + 1e-9) + 1
  };
}

function ecoGridNew(window, g) {
  var dims = ecoGridDims(window, g);
  return { g: g, x0: window.x0, y0: window.y0, nx: dims.nx, ny: dims.ny, data: new Uint8Array(dims.nx * dims.ny) };
}

function ecoMaskClone(mask) {
  return { g: mask.g, x0: mask.x0, y0: mask.y0, nx: mask.nx, ny: mask.ny, data: new Uint8Array(mask.data) };
}

function ecoCellX(mask, ix) { return mask.x0 + ix * mask.g; }
function ecoCellY(mask, iy) { return mask.y0 + iy * mask.g; }

// 把一个形状膨胀 R 后盖到屏蔽图上：格心到形状骨架的距离 < R + 形状自身膨胀量 即屏蔽。
// 判据与 ecoGap 一致（blocked ⇔ ecoGap(形状, 半径 w/2 的圆) < clearance）。
function ecoStampShape(mask, s, R) {
  var bb = ecoBBox(s);
  var g = mask.g, nx = mask.nx, ny = mask.ny, data = mask.data;
  var ix0 = Math.max(0, Math.ceil((bb.x0 - R - mask.x0) / g));
  var ix1 = Math.min(nx - 1, Math.floor((bb.x1 + R - mask.x0) / g));
  var iy0 = Math.max(0, Math.ceil((bb.y0 - R - mask.y0) / g));
  var iy1 = Math.min(ny - 1, Math.floor((bb.y1 + R - mask.y0) / g));
  if (ix1 < ix0 || iy1 < iy0) { return; }
  var ix, iy, px, py, d, rr, i;
  if (s.t === 'c') {
    rr = (s.r + R) * (s.r + R);
    for (iy = iy0; iy <= iy1; iy++) {
      py = mask.y0 + iy * g - s.y;
      for (ix = ix0; ix <= ix1; ix++) {
        px = mask.x0 + ix * g - s.x;
        if (px * px + py * py < rr) { data[iy * nx + ix] = 1; }
      }
    }
    return;
  }
  if (s.t === 's') {
    rr = s.r + R;
    for (iy = iy0; iy <= iy1; iy++) {
      py = mask.y0 + iy * g;
      for (ix = ix0; ix <= ix1; ix++) {
        if (ecoDistPointSeg(mask.x0 + ix * g, py, s.x1, s.y1, s.x2, s.y2) < rr) { data[iy * nx + ix] = 1; }
      }
    }
    return;
  }
  if (s.t === 'r') {
    for (iy = iy0; iy <= iy1; iy++) {
      py = mask.y0 + iy * g;
      for (ix = ix0; ix <= ix1; ix++) {
        if (ecoDistPointRect(mask.x0 + ix * g, py, s) < R) { data[iy * nx + ix] = 1; }
      }
    }
    return;
  }
  // 多边形（铺铜）：先按每条边膨胀，再做扫描线把内部填上。
  var pts = s.pts;
  var n = pts.length;
  var j;
  for (i = 0, j = n - 1; i < n; j = i++) {
    ecoStampShape(mask, { t: 's', x1: pts[j][0], y1: pts[j][1], x2: pts[i][0], y2: pts[i][1], r: 0 }, R);
  }
  for (iy = iy0; iy <= iy1; iy++) {
    py = mask.y0 + iy * g;
    var xs = [];
    for (i = 0, j = n - 1; i < n; j = i++) {
      var yi = pts[i][1], yj = pts[j][1];
      if ((yi > py) !== (yj > py)) {
        xs.push(pts[i][0] + (py - yi) * (pts[j][0] - pts[i][0]) / (yj - yi));
      }
    }
    xs.sort(function (a, b) { return a - b; });
    for (i = 0; i + 1 < xs.length; i += 2) {
      var a = Math.max(ix0, Math.ceil((xs[i] - mask.x0) / g));
      var b = Math.min(ix1, Math.floor((xs[i + 1] - mask.x0) / g));
      for (ix = a; ix <= b; ix++) { data[iy * nx + ix] = 1; }
    }
  }
}

// obstacles: [{ shape, layers: [层 id] | null（所有层）, net, clearance? }]
// 逐个盖到屏蔽图上；只处理在该层上存在的障碍。
// 障碍自带更大的 clearance 时按它的来 —— 与 ecoVerifyDrc「两个网络各取自己的、取较大者」一致。
function ecoStampObstacles(mask, obstacles, layer, width, clearance) {
  for (var i = 0; i < obstacles.length; i++) {
    var ob = obstacles[i];
    if (ob.layers && ob.layers.indexOf(layer) < 0) { continue; }
    var clr = (typeof ob.clearance === 'number' && ob.clearance > clearance) ? ob.clearance : clearance;
    ecoStampShape(mask, ob.shape, width / 2 + clr - ECO_CLEAR_TOL);
  }
  return mask;
}

// 贴边惩罚：每个空格周围 3×3 里被屏蔽的格数（0..8）。
function ecoProxField(mask) {
  var nx = mask.nx, ny = mask.ny, data = mask.data;
  var out = new Uint8Array(nx * ny);
  for (var y = 0; y < ny; y++) {
    for (var x = 0; x < nx; x++) {
      var i = y * nx + x;
      if (data[i]) { out[i] = 8; continue; }
      var c = 0;
      for (var dy = -1; dy <= 1; dy++) {
        var yy = y + dy;
        if (yy < 0 || yy >= ny) { continue; }
        for (var dx = -1; dx <= 1; dx++) {
          var xx = x + dx;
          if (xx < 0 || xx >= nx || (dx === 0 && dy === 0)) { continue; }
          if (data[yy * nx + xx]) { c++; }
        }
      }
      out[i] = c;
    }
  }
  return out;
}

// 偏离原路径的惩罚（0..1）：离 hint 折线越远越接近 1，半径 radius 格以外恒为 1。
function ecoHintField(mask, hint, radius) {
  if (!hint || hint.length < 2) { return null; }
  var g = mask.g, nx = mask.nx, ny = mask.ny;
  var out = new Float32Array(nx * ny);
  var k, i;
  for (i = 0; i < out.length; i++) { out[i] = 1; }
  var reach = radius * g;
  for (k = 0; k + 1 < hint.length; k++) {
    var x1 = hint[k].x, y1 = hint[k].y, x2 = hint[k + 1].x, y2 = hint[k + 1].y;
    var ix0 = Math.max(0, Math.floor((Math.min(x1, x2) - reach - mask.x0) / g));
    var ix1 = Math.min(nx - 1, Math.ceil((Math.max(x1, x2) + reach - mask.x0) / g));
    var iy0 = Math.max(0, Math.floor((Math.min(y1, y2) - reach - mask.y0) / g));
    var iy1 = Math.min(ny - 1, Math.ceil((Math.max(y1, y2) + reach - mask.y0) / g));
    for (var y = iy0; y <= iy1; y++) {
      for (var x = ix0; x <= ix1; x++) {
        var d = ecoDistPointSeg(mask.x0 + x * g, mask.y0 + y * g, x1, y1, x2, y2);
        var pen = d / reach;
        if (pen > 1) { pen = 1; }
        if (pen < out[y * nx + x]) { out[y * nx + x] = pen; }
      }
    }
  }
  return out;
}

/* ---------------- 最小堆（A* 的 open 表） ---------------- */

function ecoHeapNew() { return { f: [], i: [], n: 0, topF: 0 }; }

function ecoHeapPush(h, f, i) {
  var n = h.n++;
  while (n > 0) {
    var p = (n - 1) >> 1;
    if (h.f[p] <= f) { break; }
    h.f[n] = h.f[p];
    h.i[n] = h.i[p];
    n = p;
  }
  h.f[n] = f;
  h.i[n] = i;
}

// 弹出堆顶的格点下标；它的 f 值留在 h.topF 里。
function ecoHeapPop(h) {
  var top = h.i[0];
  h.topF = h.f[0];
  var n = --h.n;
  if (n > 0) {
    var f = h.f[n], i = h.i[n];
    var k = 0;
    for (;;) {
      var c = 2 * k + 1;
      if (c >= n) { break; }
      if (c + 1 < n && h.f[c + 1] < h.f[c]) { c++; }
      if (h.f[c] >= f) { break; }
      h.f[k] = h.f[c];
      h.i[k] = h.i[c];
      k = c;
    }
    h.f[k] = f;
    h.i[k] = i;
  }
  h.f.length = h.n;
  h.i.length = h.n;
  return top;
}

/* ---------------- A* ---------------- */

// 搜索用的数组按栅格大小缓存，用"搜索序号"区分新旧，重复搜索不必重新分配。
var ecoSearch = { size: 0, g: null, par: null, stamp: null, dir: null, sid: 0 };

function ecoSearchArrays(size) {
  if (ecoSearch.size !== size) {
    ecoSearch.size = size;
    ecoSearch.g = new Float64Array(size);
    ecoSearch.par = new Int32Array(size);
    ecoSearch.stamp = new Uint32Array(size);
    ecoSearch.dir = new Int8Array(size);
    ecoSearch.sid = 0;
  }
  ecoSearch.sid++;
  return ecoSearch;
}

function ecoOctile(dx, dy) {
  return (dx > dy ? dx + ECO_DIAG * dy : dy + ECO_DIAG * dx);
}

// sources: 起点格点下标数组（多源）；dstCell: 终点格点下标。
// o.heuristicWeight：启发式权重（缺省 1 = 标准 A*）。大于 1 时展开的格点少得多，
// 代价是路径可能比最优长一点（上限 w 倍）—— 每段路径都有精确间距校验，这里只影响绕路的形状。
// 返回 { ok, path:[格点下标，从起点到终点], cost, expanded } 或 { ok:false, reason, expanded }。
function ecoAStar(mask, prox, hintPen, sources, dstCell, o) {
  var nx = mask.nx, ny = mask.ny, g = mask.g, data = mask.data;
  var S = ecoSearchArrays(nx * ny);
  var sid = S.sid, gArr = S.g, par = S.par, stamp = S.stamp, dirArr = S.dir;
  var heap = ecoHeapNew();
  var dstX = dstCell % nx, dstY = (dstCell - dstX) / nx;
  var bend = (o.bendCost === undefined) ? 0.1 : o.bendCost;
  var hintW = (o.hintWeight === undefined) ? 1 : o.hintWeight;
  var hW = (o.heuristicWeight === undefined) ? 1 : o.heuristicWeight;
  var maxExpand = o.maxExpand || 400000;
  var i, k;
  for (i = 0; i < sources.length; i++) {
    var s = sources[i];
    gArr[s] = 0;
    par[s] = -1;
    dirArr[s] = -1;
    stamp[s] = sid;
    var sx = s % nx, sy = (s - sx) / nx;
    ecoHeapPush(heap, hW * ecoOctile(Math.abs(sx - dstX), Math.abs(sy - dstY)) * g, s);
  }
  var expanded = 0;
  var found = false;
  while (heap.n > 0) {
    var cur = ecoHeapPop(heap);
    var cf = heap.topF;
    if (cur === dstCell) { found = true; break; }
    var cx = cur % nx, cy = (cur - cx) / nx;
    // 同一格点可能以更小的 g 重新入堆：旧的条目 f 偏大，直接跳过。
    if (cf > gArr[cur] + hW * ecoOctile(Math.abs(cx - dstX), Math.abs(cy - dstY)) * g + 1e-9) { continue; }
    expanded++;
    if (expanded > maxExpand) { return { ok: false, reason: 'max-expand', expanded: expanded }; }
    var cdir = dirArr[cur];
    for (k = 0; k < 8; k++) {
      var d = ECO_DIRS[k];
      var x2 = cx + d[0], y2 = cy + d[1];
      if (x2 < 0 || x2 >= nx || y2 < 0 || y2 >= ny) { continue; }
      var nb = y2 * nx + x2;
      if (data[nb]) { continue; }
      // 斜走不许擦角：两个正交邻格都必须是空的。
      if (d[0] !== 0 && d[1] !== 0 && (data[cy * nx + x2] || data[y2 * nx + cx])) { continue; }
      var step = d[2] * g * (1 + prox[nb] * ECO_PROX_W);
      if (hintPen) { step *= 1 + hintW * hintPen[nb]; }
      if (cdir >= 0 && cdir !== k) { step += bend; }
      var ng = gArr[cur] + step;
      if (stamp[nb] === sid && ng >= gArr[nb]) { continue; }
      stamp[nb] = sid;
      gArr[nb] = ng;
      par[nb] = cur;
      dirArr[nb] = k;
      ecoHeapPush(heap, ng + hW * ecoOctile(Math.abs(x2 - dstX), Math.abs(y2 - dstY)) * g, nb);
    }
  }
  if (!found) { return { ok: false, reason: 'no-path', expanded: expanded }; }
  var path = [];
  for (var c = dstCell; c !== -1; c = par[c]) { path.push(c); }
  path.reverse();
  return { ok: true, path: path, cost: gArr[dstCell], expanded: expanded };
}

// 从 sources 出发能不能走到 dstCell（与 A* 同一套邻接规则：八方向、斜走不擦角）。
// BFS 用类型化数组当队列，比带堆的 A* 快一个量级：证明"无路可走"不必让 A* 把整片区域搜完。
// 返回 { reachable, visited }。
var ecoBfs = { size: 0, queue: null };

function ecoReachable(mask, sources, dstCell) {
  var nx = mask.nx, ny = mask.ny, data = mask.data;
  var size = nx * ny;
  if (ecoBfs.size !== size) { ecoBfs.size = size; ecoBfs.queue = new Int32Array(size); }
  var queue = ecoBfs.queue;
  var S = ecoSearchArrays(size);
  var sid = S.sid, stamp = S.stamp;
  var head = 0, tail = 0;
  var i, k;
  for (i = 0; i < sources.length; i++) {
    if (stamp[sources[i]] === sid) { continue; }
    stamp[sources[i]] = sid;
    queue[tail++] = sources[i];
  }
  while (head < tail) {
    var cur = queue[head++];
    if (cur === dstCell) { return { reachable: true, visited: tail }; }
    var cx = cur % nx, cy = (cur - cx) / nx;
    for (k = 0; k < 8; k++) {
      var d = ECO_DIRS[k];
      var x2 = cx + d[0], y2 = cy + d[1];
      if (x2 < 0 || x2 >= nx || y2 < 0 || y2 >= ny) { continue; }
      var nb = y2 * nx + x2;
      if (data[nb] || stamp[nb] === sid) { continue; }
      if (d[0] !== 0 && d[1] !== 0 && (data[cy * nx + x2] || data[y2 * nx + cx])) { continue; }
      stamp[nb] = sid;
      queue[tail++] = nb;
    }
  }
  return { reachable: false, visited: tail };
}

/* ---------------- 端子、折线化与精确校验 ---------------- */

// 端子落到哪个格点：在端子半径（没有半径时 1 格）内找离中心最近的空格点。找不到返回 -1。
function ecoAnchorCell(mask, term) {
  var g = mask.g;
  var cx = Math.round((term.x - mask.x0) / g);
  var cy = Math.round((term.y - mask.y0) / g);
  var rad = Math.max(1, Math.ceil((term.r || 0) / g));
  var best = -1, bestD = Infinity;
  for (var y = cy - rad; y <= cy + rad; y++) {
    if (y < 0 || y >= mask.ny) { continue; }
    for (var x = cx - rad; x <= cx + rad; x++) {
      if (x < 0 || x >= mask.nx) { continue; }
      var i = y * mask.nx + x;
      if (mask.data[i]) { continue; }
      var dx = mask.x0 + x * g - term.x;
      var dy = mask.y0 + y * g - term.y;
      var dd = dx * dx + dy * dy;
      if (dd < bestD) { bestD = dd; best = i; }
    }
  }
  return best;
}

// 去掉共线的中间点（方向不变的直线上只留两端）。
function ecoSimplify(points) {
  var out = [];
  var n = points.length;
  var i;
  for (i = 0; i < n; i++) {
    if (i === 0 || i === n - 1) { out.push(points[i]); continue; }
    var ax = points[i - 1].x, ay = points[i - 1].y;
    var bx = points[i].x, by = points[i].y;
    var cx = points[i + 1].x, cy = points[i + 1].y;
    var cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    var dot = (bx - ax) * (cx - bx) + (by - ay) * (cy - by);
    if (Math.abs(cross) < 1e-12 && dot > 0) { continue; }
    out.push(points[i]);
  }
  return out;
}

function ecoSegsFromPoints(points, layer) {
  var segs = [];
  for (var i = 0; i + 1 < points.length; i++) {
    var a = points[i], b = points[i + 1];
    if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) { continue; }
    segs.push({ layer: layer, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }
  return segs;
}

function ecoSegLength(seg) {
  var dx = seg.x2 - seg.x1, dy = seg.y2 - seg.y1;
  return Math.sqrt(dx * dx + dy * dy);
}

// 精确校验：某一段与给定障碍的间隙是否都 ≥ 要求的间距。返回 true = 干净。
// candidates: [{ shape, layers, net, clearance? }]。net 为空字符串表示"不分网络"（全部都比）。
// 障碍自带更大的 clearance 时按它的来（与屏蔽图、ecoVerifyDrc 一致）。
function ecoSegClear(seg, width, clearance, layer, net, candidates) {
  var shape = { t: 's', x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2, r: width / 2 };
  var bb = ecoBBox(shape);
  for (var i = 0; i < candidates.length; i++) {
    var ob = candidates[i];
    if (ob.layers && ob.layers.indexOf(layer) < 0) { continue; }
    if (net && ob.net === net) { continue; }
    var need = (typeof ob.clearance === 'number' && ob.clearance > clearance) ? ob.clearance : clearance;
    var obb = ecoBBox(ob.shape);
    if (obb.x0 > bb.x1 + need || obb.x1 < bb.x0 - need ||
        obb.y0 > bb.y1 + need || obb.y1 < bb.y0 - need) { continue; }
    if (ecoGap(shape, ob.shape) < need - ECO_CLEAR_TOL) { return false; }
  }
  return true;
}

// 把一段线经过的格点屏蔽掉（校验失败后用它把这条路堵死，逼 A* 换道）。
// keep 里的格点（下标 -> true）不屏蔽：终点格一旦被屏蔽，A* 永远进不去，
// 重试必然以 no-path 收场；起点格同理不能堵。
function ecoBlockAlong(mask, seg, keep) {
  var len = ecoSegLength(seg);
  var steps = Math.max(1, Math.ceil(len / (mask.g / 2)));
  for (var i = 0; i <= steps; i++) {
    var t = i / steps;
    var x = Math.round((seg.x1 + (seg.x2 - seg.x1) * t - mask.x0) / mask.g);
    var y = Math.round((seg.y1 + (seg.y2 - seg.y1) * t - mask.y0) / mask.g);
    if (x < 0 || x >= mask.nx || y < 0 || y >= mask.ny) { continue; }
    var idx = y * mask.nx + x;
    if (keep && keep[idx]) { continue; }
    mask.data[idx] = 1;
  }
}

/* ---------------- 对外接口 ---------------- */

// 把障碍列表装进空间哈希；条目上带着 layers / net / clearance，精确校验时要靠它们。
// h.maxClearance：这些障碍里最大的自带间距（候选查询框要按它外扩，否则可能漏候选）。
function ecoHashOf(obstacles, cell) {
  var h = ecoHashNew(cell || 0.5);
  var maxClr = 0;
  for (var i = 0; i < obstacles.length; i++) {
    var e = h.insert('o' + i, obstacles[i].shape);
    e.layers = obstacles[i].layers;
    e.net = obstacles[i].net;
    e.clearance = obstacles[i].clearance;
    if (typeof e.clearance === 'number' && e.clearance > maxClr) { maxClr = e.clearance; }
  }
  h.maxClearance = maxClr;
  return h;
}

function ecoHashCandidates(hash, bb, out) {
  var list = hash.query(bb);
  for (var i = 0; i < list.length; i++) { out.push(list[i]); }
  return out;
}

// 公共部分：把 sources（端子数组）连到 dst。
//   o.fixed = { mask, hash }：固定障碍的屏蔽图与哈希（可选）。给了它，obstacles 就只算动态障碍；
//   不给，则 obstacles 是全部障碍，屏蔽图与哈希都在这里现建。
function ecoRouteCore(obstacles, sources, dst, o) {
  var width = o.width, clearance = o.clearance, layer = o.layer;
  // 同一网络自己的铜皮不算障碍：重布的走线可以贴着本网络的其它图元走。
  var mine = dst.net || '';
  var obs = [];
  var i;
  for (i = 0; i < obstacles.length; i++) {
    if (mine && obstacles[i].net === mine) { continue; }
    obs.push(obstacles[i]);
  }
  var mask, staticHash;
  if (o.fixed) {
    mask = ecoMaskClone(o.fixed.mask);
    staticHash = o.fixed.hash;
  } else {
    mask = ecoGridNew(o.window, o.grid);
    staticHash = ecoHashOf(obs, Math.max(0.5, 4 * o.grid));
  }
  ecoStampObstacles(mask, obs, layer, width, clearance);
  // 贴边场与 hint 场是 O(格数) 的一次性预处理：能复用就复用（固定屏蔽图的贴边场、
  // 同一个块内多次增量路由的 hint 场），否则现算。
  var prox = (o.fixed && o.fixed.prox) ? o.fixed.prox : ecoProxField(mask);
  var hintPen = o.hintField || ecoHintField(mask, o.hint, o.hintRadius || 12);
  var dstCell = ecoAnchorCell(mask, dst);
  if (dstCell < 0) { return { ok: false, reason: 'dst-blocked', segs: [], cells: [], cost: 0 }; }
  var srcCells = [];
  var srcByCell = {};
  for (i = 0; i < sources.length; i++) {
    var c = ecoAnchorCell(mask, sources[i]);
    if (c < 0) { return { ok: false, reason: 'src-blocked', segs: [], cells: [], cost: 0 }; }
    if (!srcByCell[c]) { srcByCell[c] = sources[i]; srcCells.push(c); }
  }
  var cand = [];
  var retries = 0;
  // 候选查询框按"最大的障碍间距"外扩；端点格不能被重试屏蔽掉。
  var maxClr = clearance;
  if (staticHash && typeof staticHash.maxClearance === 'number' && staticHash.maxClearance > maxClr) {
    maxClr = staticHash.maxClearance;
  }
  for (i = 0; i < obs.length; i++) {
    if (typeof obs[i].clearance === 'number' && obs[i].clearance > maxClr) { maxClr = obs[i].clearance; }
  }
  var keep = {};
  keep[dstCell] = true;
  for (i = 0; i < srcCells.length; i++) { keep[srcCells[i]] = true; }
  for (;;) {
    // 可达性预检：无路可走时直接收工，不让 A* 把整片区域搜完（密集板上那是几百毫秒一次）。
    // BFS 访问一个格点大约只要 A* 展开一次的四分之一，按 1/4 折算进"搜索量"。
    var reach = ecoReachable(mask, srcCells, dstCell);
    var bfsCost = Math.round(reach.visited / 4);
    if (!reach.reachable) {
      return { ok: false, reason: 'no-path', segs: [], cells: [], cost: 0, expanded: bfsCost };
    }
    var res = ecoAStar(mask, prox, hintPen, srcCells, dstCell, o);
    if (!res.ok) { return { ok: false, reason: res.reason, segs: [], cells: [], cost: 0, expanded: res.expanded + bfsCost }; }
    var pts = [];
    for (i = 0; i < res.path.length; i++) {
      var ix = res.path[i] % mask.nx, iy = (res.path[i] - ix) / mask.nx;
      pts.push({ x: ecoCellX(mask, ix), y: ecoCellY(mask, iy) });
    }
    // 起点换成该格点所属端子的精确坐标（多源时不能一律用 sources[0]）。
    var start = srcByCell[res.path[0]];
    if (start) { pts[0] = { x: start.x, y: start.y }; }
    pts.push({ x: dst.x, y: dst.y });
    var segs = ecoSegsFromPoints(ecoSimplify(pts), layer);
    var bad = -1;
    for (i = 0; i < segs.length && bad < 0; i++) {
      cand.length = 0;
      ecoHashCandidates(staticHash,
        ecoBBox({ t: 's', x1: segs[i].x1, y1: segs[i].y1, x2: segs[i].x2, y2: segs[i].y2, r: width / 2 + maxClr }),
        cand);
      for (var k = 0; k < obs.length; k++) { cand.push(obs[k]); }
      if (!ecoSegClear(segs[i], width, clearance, layer, dst.net || '', cand)) { bad = i; }
    }
    if (bad < 0) {
      return { ok: true, segs: segs, cells: res.path, cost: res.cost, expanded: res.expanded + bfsCost, retries: retries };
    }
    if (retries >= ECO_MAX_RETRY) { return { ok: false, reason: 'validate', segs: [], cells: [], cost: 0, bad: bad, expanded: res.expanded + bfsCost }; }
    ecoBlockAlong(mask, segs[bad], keep);
    retries++;
  }
}

// 单源：把 src 端子连到 dst 端子。
//   obstacles: [{ shape, layers, net }]（与 src.net 同网的会被忽略）
//   src / dst: { x, y, r, net }
//   o: { window, grid, layer, width, clearance, fixed?, hint?, maxExpand?, bendCost?, hintWeight? }
//   返回 { ok, segs:[{layer,x1,y1,x2,y2}], cells:[格点下标], cost } 或 { ok:false, reason }。
function ecoRoute(obstacles, src, dst, o) {
  return ecoRouteCore(obstacles, [src], dst, o);
}

// 多源：tree 是已连通的一组端子 / 路径节点（{x, y, r?, net}），把离 dst 最近的那个连过去。
function ecoRouteTree(obstacles, tree, dst, o) {
  return ecoRouteCore(obstacles, tree, dst, o);
}

if (typeof ECO_EXPORT === 'function') {
  ECO_EXPORT('route', {
    ecoGridDims: ecoGridDims,
    ecoGridNew: ecoGridNew,
    ecoMaskClone: ecoMaskClone,
    ecoStampShape: ecoStampShape,
    ecoStampObstacles: ecoStampObstacles,
    ecoProxField: ecoProxField,
    ecoHintField: ecoHintField,
    ecoHeapNew: ecoHeapNew,
    ecoHeapPush: ecoHeapPush,
    ecoHeapPop: ecoHeapPop,
    ecoAStar: ecoAStar,
    ecoReachable: ecoReachable,
    ecoAnchorCell: ecoAnchorCell,
    ecoSimplify: ecoSimplify,
    ecoSegsFromPoints: ecoSegsFromPoints,
    ecoSegLength: ecoSegLength,
    ecoSegClear: ecoSegClear,
    ecoBlockAlong: ecoBlockAlong,
    ecoHashOf: ecoHashOf,
    ecoRoute: ecoRoute,
    ecoRouteTree: ecoRouteTree
  });
}
