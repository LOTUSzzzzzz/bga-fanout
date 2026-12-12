/* eco-window.js —— ECO 引擎的窗口、切割与网络连通。
 * 纯函数，不引用 eda；所有长度单位 mm；只用 ES5 写法。
 * 依赖 eco-geom.js（打包后在同一作用域里）：形状、包围盒、间隙、线段与矩形求交、空间哈希。
 *
 * 顺序约定（测试与逐位比较靠它）：
 *   - 图元数组保持 board 里的出现顺序；端口按线段出现顺序，同一条线段内按切点参数升序；
 *   - 网络按传入的 nets / victimNets 顺序（去重）；
 *   - ecoNetGroups 的组号按 key 字典序从 0 起编号；
 *   - block 按它的第一个端子在"端口 → 焊盘 → 过孔"里的位置排序，块内端子同此顺序。
 *
 * 内部辅助函数与常量一律 ecoWin / ECO_WIN 前缀：几个 eco-*.js 会拼进同一个作用域，
 * 重名会被后加载的那份覆盖掉。
 */
'use strict';

var ECO_WIN_TOUCH_EPS = 1e-6;   // 接触容差：边缘间隙不超过它就算电气接触
var ECO_WIN_CELL = 1;           // 空间哈希格宽（mm）：与焊盘 / 过孔 / 线宽同量级，每格候选才少

/* ---------------- 窗口 ---------------- */

// 取整到 0.01 mm，方向向外（下界向下、上界向上）：窗口必须包住计划铜皮的包围盒，
// 向内取整在 margin 很小时会让边缘的孔 / 焊盘伸出窗口（越界检查误报）。
// Math.floor(-0.5) 得到 -0，逐位比较时 -0 与 0 不相等，统一成 0。
function ecoWinFloor2(v) {
  var r = Math.floor(v * 100) / 100;
  return r === 0 ? 0 : r;
}

function ecoWinCeil2(v) {
  var r = Math.ceil(v * 100) / 100;
  return r === 0 ? 0 : r;
}

function ecoWindowOf(shapes, margin) {
  if (!shapes || !shapes.length) { return null; }
  var m = margin || 0;
  var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (var i = 0; i < shapes.length; i++) {
    var bb = ecoBBox(shapes[i]);
    if (bb.x0 < x0) { x0 = bb.x0; }
    if (bb.y0 < y0) { y0 = bb.y0; }
    if (bb.x1 > x1) { x1 = bb.x1; }
    if (bb.y1 > y1) { y1 = bb.y1; }
  }
  return { x0: ecoWinFloor2(x0 - m), y0: ecoWinFloor2(y0 - m), x1: ecoWinCeil2(x1 + m), y1: ecoWinCeil2(y1 + m) };
}

/* ---------------- 分类 ---------------- */

// 包围盒与窗口的关系。带 1e-9 容差是因为 x - r 这类算式在边界上会有 1 ulp 的误差，
// 不带容差的话"恰好贴边"的图元会被误判成 crossing。
// 先判 inside 再判 outside：零尺寸的图元恰好落在边界上时两条同时成立，按"在窗口内"算，
// 与 ecoPointInRect（边界算内）保持一致。
function ecoWinClassifyBox(bb, w) {
  if (bb.x0 >= w.x0 - ECO_EPS && bb.x1 <= w.x1 + ECO_EPS &&
      bb.y0 >= w.y0 - ECO_EPS && bb.y1 <= w.y1 + ECO_EPS) {
    return 'inside';
  }
  if (bb.x1 <= w.x0 + ECO_EPS || bb.x0 >= w.x1 - ECO_EPS ||
      bb.y0 >= w.y1 - ECO_EPS || bb.y1 <= w.y0 + ECO_EPS) {
    return 'outside';
  }
  return 'crossing';
}

function ecoClassify(board, window) {
  var out = {};
  var pads = board.pads || [], vias = board.vias || [], segs = board.segs || [], pours = board.pours || [];
  var i;
  for (i = 0; i < pads.length; i++) { out['p' + pads[i].id] = ecoWinClassifyBox(ecoBBox(ecoShapeOfPad(pads[i])), window); }
  for (i = 0; i < vias.length; i++) { out['v' + vias[i].id] = ecoWinClassifyBox(ecoBBox(ecoShapeOfVia(vias[i])), window); }
  for (i = 0; i < segs.length; i++) { out['s' + segs[i].id] = ecoWinClassifyBox(ecoBBox(ecoShapeOfSeg(segs[i])), window); }
  for (i = 0; i < pours.length; i++) { out['g' + pours[i].id] = ecoWinClassifyBox(ecoBBox(ecoShapeOfPour(pours[i])), window); }
  return out;
}

/* ---------------- 切割 ---------------- */

// 切点所在窗口边的外法线。恰在角上时按 x 边界优先（先认左右，再认上下）。
function ecoWinEdgeNormal(px, py, w) {
  var dl = Math.abs(px - w.x0), dr = Math.abs(px - w.x1);
  var db = Math.abs(py - w.y0), dt = Math.abs(py - w.y1);
  if (dl <= ECO_EPS || dr <= ECO_EPS) { return dl <= dr ? [-1, 0] : [1, 0]; }
  if (db <= ECO_EPS || dt <= ECO_EPS) { return db <= dt ? [0, -1] : [0, 1]; }
  // 交点必在某条边上，走不到这里；保险起见取最近的一条边。
  var m = Math.min(dl, dr, db, dt);
  if (dl === m) { return [-1, 0]; }
  if (dr === m) { return [1, 0]; }
  if (db === m) { return [0, -1]; }
  return [0, 1];
}

// 把一条线段按窗口切开：窗口是凸的，一条直线在窗口里的部分至多一段，
// 所以"每段中点在窗口内 → drop，否则 → keep"就够了，不需要再判端点。
function ecoCutSeg(seg, window) {
  var cr = ecoSegRectCross(seg.x1, seg.y1, seg.x2, seg.y2, window);
  var ts = cr.ts;
  var n = ts.length;
  var dx = seg.x2 - seg.x1;
  var dy = seg.y2 - seg.y1;
  var keep = [], drop = [], ports = [];
  var i, ax, ay, bx, by;
  for (i = 0; i <= n; i++) {
    // 原端点直接取原值，只有切点才用参数算：窗口外的保留段要逐位不变。
    if (i === 0) { ax = seg.x1; ay = seg.y1; } else { ax = seg.x1 + ts[i - 1] * dx; ay = seg.y1 + ts[i - 1] * dy; }
    if (i === n) { bx = seg.x2; by = seg.y2; } else { bx = seg.x1 + ts[i] * dx; by = seg.y1 + ts[i] * dy; }
    var piece = { net: seg.net, layer: seg.layer, w: seg.w, x1: ax, y1: ay, x2: bx, y2: by };
    if (ecoPointInRect((ax + bx) / 2, (ay + by) / 2, window)) { drop.push(piece); } else { keep.push(piece); }
  }
  for (i = 0; i < n; i++) {
    var px = seg.x1 + ts[i] * dx;
    var py = seg.y1 + ts[i] * dy;
    var nrm = ecoWinEdgeNormal(px, py, window);
    ports.push({ x: px, y: py, nx: nrm[0], ny: nrm[1] });
  }
  return { keep: keep, drop: drop, ports: ports };
}

/* ---------------- 接触 ---------------- */

// 图元存在的层：null = 通孔（所有层），否则是层 id 数组。
function ecoWinLayersOf(layer) {
  return layer == null ? null : [layer];
}

function ecoWinLayersOverlap(la, lb) {
  if (la == null || lb == null) { return true; }
  for (var i = 0; i < la.length; i++) {
    for (var k = 0; k < lb.length; k++) {
      if (la[i] === lb[k]) { return true; }
    }
  }
  return false;
}

function ecoTouch(a, b, layersA, layersB) {
  if (!ecoWinLayersOverlap(layersA, layersB)) { return false; }
  return ecoGap(a, b) <= ECO_WIN_TOUCH_EPS;
}

/* ---------------- 接触并查集 ---------------- */

// 板图元 → { key, net, shape, layers }。key 形如 p1 / v3 / s7 / g2。
function ecoWinItemOf(kind, it) {
  if (kind === 'p') { return { key: 'p' + it.id, net: it.net, shape: ecoShapeOfPad(it), layers: ecoWinLayersOf(it.layer) }; }
  if (kind === 'v') { return { key: 'v' + it.id, net: it.net, shape: ecoShapeOfVia(it), layers: null }; }
  if (kind === 's') { return { key: 's' + it.id, net: it.net, shape: ecoShapeOfSeg(it), layers: ecoWinLayersOf(it.layer) }; }
  return { key: 'g' + it.id, net: it.net, shape: ecoShapeOfPour(it), layers: ecoWinLayersOf(it.layer) };
}

// 查一个形状的接触候选。查询框多留一个接触容差：间隙 ≤ 1e-6 的两个图元
// 包围盒可能刚好分在相邻两格，不留容差就会漏掉。
function ecoWinQuery(hash, shape) {
  var bb = ecoBBox(shape);
  return hash.query({
    x0: bb.x0 - ECO_WIN_TOUCH_EPS, y0: bb.y0 - ECO_WIN_TOUCH_EPS,
    x1: bb.x1 + ECO_WIN_TOUCH_EPS, y1: bb.y1 + ECO_WIN_TOUCH_EPS
  });
}

// 对 items（[{ net, shape, layers }]）按"同网、同层且接触"做并查集，返回每个 item 的根下标。
// 哈希里用下标当键：与板图元的 id 无关，查询去重也就不会因 id 重复而漏项。
function ecoWinUnionTouching(items) {
  var n = items.length;
  var parent = [];
  var i, k;
  for (i = 0; i < n; i++) { parent.push(i); }
  function find(x) {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  }
  var hash = ecoHashNew(ECO_WIN_CELL);
  for (i = 0; i < n; i++) { hash.insert(String(i), items[i].shape); }
  for (i = 0; i < n; i++) {
    var it = items[i];
    var cand = ecoWinQuery(hash, it.shape);
    for (k = 0; k < cand.length; k++) {
      var j = Number(cand[k].key);
      if (j === i || find(i) === find(j)) { continue; }
      var other = items[j];
      if (other.net !== it.net) { continue; }
      if (ecoTouch(it.shape, other.shape, it.layers, other.layers)) { parent[find(j)] = find(i); }
    }
  }
  var roots = [];
  for (i = 0; i < n; i++) { roots.push(find(i)); }
  return roots;
}

function ecoWinByKey(a, b) {
  return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
}

// 以网络名为键写结果。用 defineProperty 而不是直接赋值：网络名恰好是 '__proto__' 时，
// 直接赋值会改到原型上，结果里就少了一个网络。
function ecoWinSetProp(obj, key, val) {
  Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true });
}

function ecoNetGroups(board, nets) {
  var out = {};
  var want = Object.create(null);
  var order = [];
  var list = nets || [];
  var i, k;
  for (i = 0; i < list.length; i++) {
    var nm = list[i];
    if (nm === '' || nm == null || want[nm]) { continue; }   // ''（无网络）不处理
    want[nm] = true;
    order.push(nm);
  }
  // 一次扫全板按网络分桶，再把所有网络装进同一个哈希：
  // 只比同网图元，所以不用装全板，装 nets 里的图元结果一样。
  var buckets = Object.create(null);
  var all = [];
  for (i = 0; i < order.length; i++) { buckets[order[i]] = []; }
  var kinds = [['p', board.pads], ['v', board.vias], ['s', board.segs], ['g', board.pours]];
  for (k = 0; k < kinds.length; k++) {
    var arr = kinds[k][1] || [];
    for (i = 0; i < arr.length; i++) {
      if (!want[arr[i].net]) { continue; }
      var rec = ecoWinItemOf(kinds[k][0], arr[i]);
      rec.idx = all.length;
      all.push(rec);
      buckets[rec.net].push(rec);
    }
  }
  var roots = ecoWinUnionTouching(all);
  for (i = 0; i < order.length; i++) {
    var items = buckets[order[i]].slice().sort(ecoWinByKey);
    var ids = Object.create(null);
    var map = {};
    var next = 0;
    for (k = 0; k < items.length; k++) {
      var root = roots[items[k].idx];
      if (ids[root] === undefined) { ids[root] = next++; }
      map[items[k].key] = ids[root];
    }
    ecoWinSetProp(out, order[i], map);
  }
  return out;
}

/* ---------------- 窗口内连通图 ---------------- */

function ecoWinTerminalOfPad(pad) {
  return {
    kind: 'pad', x: pad.x, y: pad.y,
    r: pad.shape === 'rect' ? Math.min(pad.hw, pad.hh) : pad.r,
    layer: pad.layer == null ? null : pad.layer,
    net: pad.net, id: pad.id
  };
}

function ecoWinTerminalOfVia(via) {
  return { kind: 'via', x: via.x, y: via.y, r: via.r, layer: null, net: via.net, id: via.id };
}

function ecoWinTouchesAny(hash, items, shape, layers) {
  var cand = ecoWinQuery(hash, shape);
  for (var i = 0; i < cand.length; i++) {
    var other = items[Number(cand[i].key)];
    if (ecoTouch(shape, other.shape, layers, other.layers)) { return true; }
  }
  return false;
}

// 去重后升序；null（通孔没有层）不参与。
function ecoWinUniqueSorted(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] != null && out.indexOf(list[i]) < 0) { out.push(list[i]); }
  }
  out.sort(function (a, b) { return a - b; });
  return out;
}

// 一个牺牲者网络在窗口里的端子、被拆图元与要重新连通的块。
// prims = { pads: 该网络全部焊盘, vias: 窗口内（inside / crossing）的过孔, segs: 该网络全部线段 }。
function ecoWinGraphOfNet(net, prims, cls, window) {
  var ports = [], pads = [], vias = [], removedSegs = [], removedVias = [], cuts = [], lockedSegs = [];
  var padIn = [];
  var kept = [];
  var i, k;

  // 不会被拆的东西：该网络的任一焊盘 + 没被整条拆掉的线段（窗口外、跨窗口）。
  // 跨窗口线段按整条原形参与判定——窗口内的过孔碰到它被拆的那一段也算碰到它：
  // v1 路由不新打过孔，"端口 → 过孔 → 另一层端口"这种换层链一旦把过孔拆掉就接不回去。
  for (i = 0; i < prims.pads.length; i++) { kept.push(ecoWinItemOf('p', prims.pads[i])); }

  for (i = 0; i < prims.segs.length; i++) {
    var seg = prims.segs[i];
    var where = cls['s' + seg.id];
    // 锁定的线段（弧线 / 折线的离散段、用户锁定的走线）既不能拆也不能按窗口切：
    // 整条按"保留"处理并记进 lockedSegs，由编排层决定是否因此拒绝整个 ECO。
    if (seg.locked) {
      kept.push(ecoWinItemOf('s', seg));
      if (where !== 'outside') { lockedSegs.push(seg); }
      continue;
    }
    if (where === 'inside') { removedSegs.push(seg); continue; }
    kept.push(ecoWinItemOf('s', seg));
    if (where !== 'crossing') { continue; }
    var cut = ecoCutSeg(seg, window);
    cuts.push({ seg: seg, keep: cut.keep, drop: cut.drop, ports: cut.ports });
    for (k = 0; k < cut.ports.length; k++) {
      var cp = cut.ports[k];
      ports.push({ kind: 'port', x: cp.x, y: cp.y, r: seg.w / 2, layer: seg.layer, net: seg.net, segId: seg.id, nx: cp.nx, ny: cp.ny });
    }
  }

  // 窗口内（含 crossing）的焊盘都是端子：焊盘从不拆。
  for (i = 0; i < prims.pads.length; i++) {
    if (cls['p' + prims.pads[i].id] !== 'outside') {
      padIn.push(prims.pads[i]);
      pads.push(ecoWinTerminalOfPad(prims.pads[i]));
    }
  }

  // 过孔：伸到窗口外的（crossing）不能动，是端子；完全在窗口内的，
  // 只有碰到上面"不会被拆的东西"才是端子，否则跟着窗口内的线一起拆。
  var keptHash = ecoHashNew(ECO_WIN_CELL);
  for (i = 0; i < kept.length; i++) { keptHash.insert(String(i), kept[i].shape); }
  for (i = 0; i < prims.vias.length; i++) {
    var via = prims.vias[i];
    if (via.locked || cls['v' + via.id] === 'crossing' || ecoWinTouchesAny(keptHash, kept, ecoShapeOfVia(via), null)) {
      vias.push(ecoWinTerminalOfVia(via));
    } else {
      removedVias.push(via);
    }
  }

  // 端子 + 被拆图元 → 接触并查集。顺序：端口 → 焊盘 → 过孔 → 被拆线段 → drop 段 → 被拆过孔。
  var items = [];
  for (i = 0; i < ports.length; i++) {
    items.push({ net: net, shape: { t: 'c', x: ports[i].x, y: ports[i].y, r: ports[i].r }, layers: ecoWinLayersOf(ports[i].layer), term: ports[i], segLayer: null });
  }
  for (i = 0; i < pads.length; i++) {
    items.push({ net: net, shape: ecoShapeOfPad(padIn[i]), layers: ecoWinLayersOf(padIn[i].layer), term: pads[i], segLayer: null });
  }
  for (i = 0; i < vias.length; i++) {
    // 形状取自端子本身：vias 是"端子过孔"子集，与 prims.vias（全量）下标不对齐，
    // 用 prims.vias[i] 会把别的过孔的形状配到这个端子上（连通图与悬空判定都会错）。
    items.push({ net: net, shape: ecoShapeOfVia(vias[i]), layers: null, term: vias[i], segLayer: null });
  }
  for (i = 0; i < removedSegs.length; i++) {
    var rs = ecoWinItemOf('s', removedSegs[i]);
    rs.term = null;
    rs.segLayer = removedSegs[i].layer;
    items.push(rs);
  }
  for (i = 0; i < cuts.length; i++) {
    for (k = 0; k < cuts[i].drop.length; k++) {
      var dp = ecoWinItemOf('s', cuts[i].drop[k]);
      dp.term = null;
      dp.segLayer = cuts[i].drop[k].layer;
      items.push(dp);
    }
  }
  for (i = 0; i < removedVias.length; i++) {
    var rv = ecoWinItemOf('v', removedVias[i]);
    rv.term = null;
    rv.segLayer = null;
    items.push(rv);
  }

  // 每个含 ≥2 个端子的连通块要重新连成一棵树。
  var roots = ecoWinUnionTouching(items);
  var groups = Object.create(null);
  var order = [];
  for (i = 0; i < items.length; i++) {
    var grp = groups[roots[i]];
    if (!grp) {
      grp = groups[roots[i]] = { terminals: [], segLayers: [], termLayers: [], first: -1 };
      order.push(grp);
    }
    if (items[i].term) {
      if (grp.first < 0) { grp.first = i; }
      grp.terminals.push(items[i].term);
      grp.termLayers.push(items[i].term.layer);
    }
    if (items[i].segLayer != null) { grp.segLayers.push(items[i].segLayer); }
  }
  var found = [];
  for (i = 0; i < order.length; i++) {
    if (order[i].terminals.length < 2) { continue; }
    // 层：被拆线段原来的层 + 非通孔端子的层（重布不换层）。跨层的块由编排层报 multi-layer 拒绝：
    // 只按被拆线段的层判会漏掉"线在一层、端子在另一层"的块 —— 在一层上重布会拉出一条够不到端子的废线。
    var layers = ecoWinUniqueSorted(order[i].segLayers.concat(order[i].termLayers.filter(function (l) { return l != null; })));
    found.push({ terminals: order[i].terminals, layers: layers, first: order[i].first });
  }
  found.sort(function (a, b) { return a.first - b.first; });
  var blocks = [];
  for (i = 0; i < found.length; i++) { blocks.push({ terminals: found[i].terminals, layers: found[i].layers }); }

  // 悬空的被拆图元：所在连通块不足 2 个端子（没有第二个端子可接），重布不会管它们。
  // 编排层据此拒绝整个 ECO —— 悄悄删掉用户的一段悬空铜皮（测试点引线、调谐枝……）不可接受。
  var dangling = [];
  for (i = 0; i < items.length; i++) {
    if (items[i].term) { continue; }
    var dgrp = groups[roots[i]];
    if (dgrp && dgrp.terminals.length < 2) { dangling.push(items[i].key); }
  }

  return {
    ports: ports, pads: pads, vias: vias,
    removedSegs: removedSegs, removedVias: removedVias, cuts: cuts, blocks: blocks,
    lockedSegs: lockedSegs, dangling: dangling
  };
}

function ecoInsideGraph(board, window, victimNets) {
  var cls = ecoClassify(board, window);
  var pads = board.pads || [], vias = board.vias || [], segs = board.segs || [];
  var nets = [];
  var want = Object.create(null);
  var i;
  if (victimNets == null) {
    // 没给牺牲者网络（规格 §5.2 的两参写法）：取窗口里出现过的网络，按名字排序。
    for (i = 0; i < pads.length; i++) { if (cls['p' + pads[i].id] !== 'outside') { want[pads[i].net] = true; } }
    for (i = 0; i < vias.length; i++) { if (cls['v' + vias[i].id] !== 'outside') { want[vias[i].net] = true; } }
    for (i = 0; i < segs.length; i++) { if (cls['s' + segs[i].id] !== 'outside') { want[segs[i].net] = true; } }
    delete want[''];
    delete want.undefined;
    delete want.null;
    nets = Object.keys(want).sort();
  } else {
    for (i = 0; i < victimNets.length; i++) {
      var nm = victimNets[i];
      if (nm === '' || nm == null || want[nm]) { continue; }   // ''（无网络）不处理
      want[nm] = true;
      nets.push(nm);
    }
  }
  // 焊盘与线段取全网（过孔判端子要问"会不会拆到它头上"），过孔只取窗口内的。
  var byNet = Object.create(null);
  function bucket(nm) {
    if (!byNet[nm]) { byNet[nm] = { pads: [], vias: [], segs: [] }; }
    return byNet[nm];
  }
  for (i = 0; i < pads.length; i++) { if (want[pads[i].net]) { bucket(pads[i].net).pads.push(pads[i]); } }
  for (i = 0; i < vias.length; i++) { if (want[vias[i].net] && cls['v' + vias[i].id] !== 'outside') { bucket(vias[i].net).vias.push(vias[i]); } }
  for (i = 0; i < segs.length; i++) { if (want[segs[i].net]) { bucket(segs[i].net).segs.push(segs[i]); } }

  var out = {};
  for (i = 0; i < nets.length; i++) {
    ecoWinSetProp(out, nets[i], ecoWinGraphOfNet(nets[i], bucket(nets[i]), cls, window));
  }
  return out;
}

if (typeof ECO_EXPORT === 'function') {
  ECO_EXPORT('window', {
    ecoWindowOf: ecoWindowOf,
    ecoClassify: ecoClassify,
    ecoCutSeg: ecoCutSeg,
    ecoTouch: ecoTouch,
    ecoNetGroups: ecoNetGroups,
    ecoInsideGraph: ecoInsideGraph
  });
}
