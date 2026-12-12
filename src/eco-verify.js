/* eco-verify.js —— ECO 引擎的校验：窗口内间距、窗口外零改动、连通性、新增图元不越界。
 * 纯函数，不引用 eda；长度单位 mm；只用 ES5 写法。
 *
 * 四个函数都是"证伪"用的：返回空数组（或 changed = 0）即通过。
 * 窗口判定（按图元包围盒，容差 1e-9）：
 *   窗口内 = 包围盒完全落在 window 里；窗口外 = 包围盒与 window 没有重叠；其余是跨窗口。
 *   例外：ecoVerifyContainment 对线段只看中心线（见该函数）。
 * 间距用 ecoGap（边缘到边缘，重叠为负）与 required 比较，容差 1e-6。
 */
'use strict';

var ECO_VERIFY_TOL = 1e-9;         // 窗口判定的容差
var ECO_VERIFY_CLEAR_TOL = 1e-6;   // 间距比较的容差：刚好等于要求的不算违例
var ECO_VERIFY_MIN_CELL = 0.5;     // 空间哈希的最小格边长
var ECO_VERIFY_MAX_CELLS = 4096;   // 单个图元最多登记多少格，超过就改走"大图元"表
var ECO_VERIFY_NO_GROUP = {};      // 查不到组号时的占位：它与任何值都不算同组

// 逐位比较（===）用的字段表。铺铜另外比 pts 的每个坐标。
var ECO_VERIFY_FIELDS = {
  pad: ['x', 'y', 'r', 'shape', 'hw', 'hh', 'layer', 'net'],
  via: ['x', 'y', 'r', 'drill', 'net'],
  seg: ['x1', 'y1', 'x2', 'y2', 'w', 'layer', 'net']
};
var ECO_VERIFY_PREFIX = { pad: 'p', via: 'v', seg: 's', pour: 'g' };
var ECO_VERIFY_KINDS = ['pad', 'via', 'seg', 'pour'];

/* ---------------- 公共小工具 ---------------- */

function ecoVerifyOwn(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

// 包围盒完全落在窗口内。
function ecoVerifyBBoxInside(bb, win) {
  return bb.x0 >= win.x0 - ECO_VERIFY_TOL && bb.x1 <= win.x1 + ECO_VERIFY_TOL &&
    bb.y0 >= win.y0 - ECO_VERIFY_TOL && bb.y1 <= win.y1 + ECO_VERIFY_TOL;
}

// 包围盒与窗口有重叠（窗口内 + 跨窗口）。
function ecoVerifyBBoxOverlaps(bb, win) {
  return bb.x0 <= win.x1 + ECO_VERIFY_TOL && bb.x1 >= win.x0 - ECO_VERIFY_TOL &&
    bb.y0 <= win.y1 + ECO_VERIFY_TOL && bb.y1 >= win.y0 - ECO_VERIFY_TOL;
}

// kind + id 的索引键。带上 typeof，数字 7 与字符串 '7' 不会互相误认。
function ecoVerifyTag(kind, id) {
  return kind + '|' + typeof id + '|' + id;
}

// 图元 key：'p' + pad.id / 'v' + via.id / 's' + seg.id / 'g' + pour.id。
function ecoVerifyKeyOf(kind, p) {
  return ECO_VERIFY_PREFIX[kind] + p.id;
}

function ecoVerifyNetOf(p) {
  return (p.net === undefined || p.net === null) ? '' : p.net;
}

function ecoVerifyShapeOf(kind, p) {
  if (kind === 'pad') { return ecoShapeOfPad(p); }
  if (kind === 'via') { return ecoShapeOfVia(p); }
  if (kind === 'seg') { return ecoShapeOfSeg(p); }
  return ecoShapeOfPour(p);
}

// 图元占哪些层：null = 所有层（过孔、通孔焊盘），否则是它所在的那一层。
function ecoVerifyLayerOf(kind, p) {
  if (kind === 'via') { return null; }
  // 焊盘没写 layer 时按通孔处理：宁可多比几对，也不漏掉违例。
  if (kind === 'pad') { return (p.layer === null || p.layer === undefined) ? null : p.layer; }
  return p.layer;
}

function ecoVerifyList(board, kind) {
  var list = board ? board[kind + 's'] : null;
  return (list && typeof list.length === 'number') ? list : [];
}

// 把板上四类图元摊平成一张表，顺序固定为 pad → via → seg → pour，输出因此可复现。
function ecoVerifyPrims(board) {
  var out = [];
  for (var k = 0; k < ECO_VERIFY_KINDS.length; k++) {
    var kind = ECO_VERIFY_KINDS[k];
    var list = ecoVerifyList(board, kind);
    for (var i = 0; i < list.length; i++) {
      var shape = ecoVerifyShapeOf(kind, list[i]);
      out.push({
        kind: kind,
        key: ecoVerifyKeyOf(kind, list[i]),
        net: ecoVerifyNetOf(list[i]),
        layer: ecoVerifyLayerOf(kind, list[i]),
        shape: shape,
        bb: ecoBBox(shape)
      });
    }
  }
  return out;
}

/* ---------------- 1. 窗口内间距 ---------------- */

// 某个网络要求的间距：perNet 里有就用它，没有就用全局 rules；都没有按 0。
function ecoVerifyClearanceOf(net, rules, perNet) {
  var pn = ecoVerifyOwn(perNet, net) ? perNet[net] : null;
  if (pn && typeof pn.clearance === 'number') { return pn.clearance; }
  if (rules && typeof rules.clearance === 'number') { return rules.clearance; }
  return 0;
}

// 任何一对图元可能要求的最大间距。找候选时按它把包围盒外扩，
// 才不会漏掉"刚好卡在间距上"的图元；取大不取小只会多几个候选，不会多报违例。
function ecoVerifyMaxClearance(rules, perNet) {
  var best = (rules && typeof rules.clearance === 'number') ? rules.clearance : 0;
  for (var k in perNet) {
    if (!ecoVerifyOwn(perNet, k) || !perNet[k]) { continue; }
    var c = perNet[k].clearance;
    if (typeof c === 'number' && c > best) { best = c; }
  }
  return best > 0 ? best : 0;
}

// 异网才比间距；无网络（''）的铜皮与任何图元都算异网，包括另一块无网络铜皮。
function ecoVerifyDiffNet(na, nb) {
  return na === '' || na !== nb;
}

// 两个图元要有公共层：null（所有层）与任何一层都有公共层。
function ecoVerifySameLayer(la, lb) {
  return la === null || lb === null || la === lb;
}

// 违例记在哪一层：有一方是单层图元就报它的层；两个都是通孔时报最小的信号层，
// board.layers 为空时报 null（意为所有层）。
function ecoVerifyReportLayer(la, lb, layers) {
  if (la !== null) { return la; }
  if (lb !== null) { return lb; }
  var best = null;
  for (var i = 0; i < layers.length; i++) {
    var id = layers[i];
    if (typeof id === 'number' && (best === null || id < best)) { best = id; }
  }
  return best;
}

// 一对图元是否违例；是则返回违例记录，否则返回 null。
function ecoVerifyPair(a, b, rules, perNet, layers) {
  if (!ecoVerifyDiffNet(a.net, b.net) || !ecoVerifySameLayer(a.layer, b.layer)) { return null; }
  var required = Math.max(ecoVerifyClearanceOf(a.net, rules, perNet), ecoVerifyClearanceOf(b.net, rules, perNet));
  var gap = ecoGap(a.shape, b.shape);
  if (!(gap < required - ECO_VERIFY_CLEAR_TOL)) { return null; }
  var ka = a.key;
  var kb = b.key;
  if (kb < ka) { var t = ka; ka = kb; kb = t; }     // key 字典序小的在前
  return { a: ka, b: kb, layer: ecoVerifyReportLayer(a.layer, b.layer, layers), gap: gap, required: required };
}

// 图元包围盒会占多少个哈希格（分格方式与 ecoHashNew 一致）。
function ecoVerifyCellCount(bb, cell) {
  var nx = Math.floor(bb.x1 / cell) - Math.floor(bb.x0 / cell) + 1;
  var ny = Math.floor(bb.y1 / cell) - Math.floor(bb.y0 / cell) + 1;
  return nx * ny;
}

function ecoVerifyDrc(board, window, rules, perNet) {
  var all = ecoVerifyPrims(board);
  var prims = [];
  var i, j, p, q, hit;
  for (i = 0; i < all.length; i++) {
    // 只查与窗口有重叠的图元；完全在窗口外的间距问题不是本次 ECO 的事。
    if (ecoVerifyBBoxOverlaps(all[i].bb, window)) { prims.push(all[i]); }
  }

  // 空间哈希只建一次：格边长跟着最大间距走，查询时把包围盒外扩 reach 找候选。
  var reach = ecoVerifyMaxClearance(rules, perNet);
  var cell = Math.max(ECO_VERIFY_MIN_CELL, reach * 4);
  var hash = ecoHashNew(cell);
  var byHandle = {};
  var bigs = [];
  for (i = 0; i < prims.length; i++) {
    p = prims[i];
    p.index = i;
    // 哈希里用内部句柄而不是 key：即使 id 重复，两个图元也不会互相顶掉。
    p.handle = '#' + i;
    byHandle[p.handle] = p;
    // 整板铺铜这类大图元会占满成千上万格，登记进哈希反而更慢，放进"大图元"表逐个比。
    if (ecoVerifyCellCount(p.bb, cell) > ECO_VERIFY_MAX_CELLS) { bigs.push(p); }
    else { hash.insert(p.handle, p.shape); }
  }

  var layers = (board && board.layers && typeof board.layers.length === 'number') ? board.layers : [];
  var out = [];
  for (i = 0; i < prims.length; i++) {
    p = prims[i];
    var grown = {
      x0: p.bb.x0 - reach - ECO_VERIFY_TOL, y0: p.bb.y0 - reach - ECO_VERIFY_TOL,
      x1: p.bb.x1 + reach + ECO_VERIFY_TOL, y1: p.bb.y1 + reach + ECO_VERIFY_TOL
    };
    // 每一对只在"小下标查大下标"时判定一次，所以不会重复报。
    var cands = hash.query(grown);
    for (j = 0; j < cands.length; j++) {
      q = byHandle[cands[j].key];
      if (q.index <= i || !ecoVerifyBBoxOverlaps(q.bb, grown)) { continue; }
      hit = ecoVerifyPair(p, q, rules, perNet, layers);
      if (hit) { out.push(hit); }
    }
    for (j = 0; j < bigs.length; j++) {
      q = bigs[j];
      if (q.index <= i || !ecoVerifyBBoxOverlaps(q.bb, grown)) { continue; }
      hit = ecoVerifyPair(p, q, rules, perNet, layers);
      if (hit) { out.push(hit); }
    }
  }
  // 按 key 排序：同样的输入永远得到同样的顺序，调用方好比对、测试好写。
  out.sort(function (x, y) {
    if (x.a !== y.a) { return x.a < y.a ? -1 : 1; }
    if (x.b !== y.b) { return x.b < y.b ? -1 : 1; }
    return 0;
  });
  return out;
}

/* ---------------- 2. 窗口外零改动 ---------------- */

// 同 kind + id 的图元索引；重复时取第一个。
function ecoVerifyIndex(list, kindOf, idOf) {
  var idx = {};
  for (var i = 0; i < list.length; i++) {
    var tag = ecoVerifyTag(kindOf(list[i]), idOf(list[i]));
    if (!ecoVerifyOwn(idx, tag)) { idx[tag] = list[i]; }
  }
  return idx;
}

// 保留段必须在 after.segs 里逐位存在：net / layer / w 相同，四个端点坐标 ===。
// net / layer / w 取自 before 里那条线段——removed 项可以不写这几个字段。
function ecoVerifyHasSeg(segs, net, layer, w, k) {
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i];
    if (s.net === net && s.layer === layer && s.w === w &&
        s.x1 === k.x1 && s.y1 === k.y1 && s.x2 === k.x2 && s.y2 === k.y2) {
      return true;
    }
  }
  return false;
}

// 铺铜顶点逐位比较：个数、顺序、每个坐标都要 ===。
function ecoVerifySamePts(pa, pb) {
  var paOk = pa && typeof pa.length === 'number';
  var pbOk = pb && typeof pb.length === 'number';
  if (!paOk || !pbOk) { return pa === pb; }
  if (pa.length !== pb.length) { return false; }
  for (var i = 0; i < pa.length; i++) {
    var a = pa[i];
    var b = pb[i];
    if (!a || !b) {
      if (a !== b) { return false; }
      continue;
    }
    if (a[0] !== b[0] || a[1] !== b[1]) { return false; }
  }
  return true;
}

// 两个同 kind 的图元几何字段是否逐位相等（===）。
function ecoVerifySameGeom(kind, p, q) {
  if (kind === 'pour') {
    return p.layer === q.layer && p.net === q.net && ecoVerifySamePts(p.pts, q.pts);
  }
  var fields = ECO_VERIFY_FIELDS[kind];
  for (var i = 0; i < fields.length; i++) {
    if (p[fields[i]] !== q[fields[i]]) { return false; }
  }
  return true;
}

function ecoOutsideDiff(before, after, window, removed) {
  var details = [];
  var removedIdx = ecoVerifyIndex(removed || [], function (r) { return r.kind; }, function (r) { return r.id; });
  var afterSegs = ecoVerifyList(after, 'seg');
  for (var k = 0; k < ECO_VERIFY_KINDS.length; k++) {
    var kind = ECO_VERIFY_KINDS[k];
    var bl = ecoVerifyList(before, kind);
    var afterIdx = ecoVerifyIndex(ecoVerifyList(after, kind), function () { return kind; }, function (a) { return a.id; });
    for (var i = 0; i < bl.length; i++) {
      var b = bl[i];
      // 窗口内的图元本来就允许改；这里只管窗口外与跨窗口的。
      if (ecoVerifyBBoxInside(ecoBBox(ecoVerifyShapeOf(kind, b)), window)) { continue; }
      var key = ecoVerifyKeyOf(kind, b);
      var tag = ecoVerifyTag(kind, b.id);
      var rm = ecoVerifyOwn(removedIdx, tag) ? removedIdx[tag] : null;
      if (rm) {
        var keep = rm.keep;
        if (!keep || !keep.length) {
          // 窗口外的图元被整个拆掉了：没有保留段可以拿来对。
          details.push({ key: key, why: 'removed-outside' });
          continue;
        }
        // 跨窗口线段只拆了窗口内那一段：每个保留段都要在 after 里逐位存在。
        for (var j = 0; j < keep.length; j++) {
          if (!ecoVerifyHasSeg(afterSegs, b.net, b.layer, b.w, keep[j])) {
            details.push({ key: key, why: 'keep-missing' });
          }
        }
        continue;
      }
      var a = ecoVerifyOwn(afterIdx, tag) ? afterIdx[tag] : null;
      if (!a) { details.push({ key: key, why: 'missing' }); }
      else if (!ecoVerifySameGeom(kind, b, a)) { details.push({ key: key, why: 'changed' }); }
    }
  }
  return { changed: details.length, details: details };
}

/* ---------------- 3. 连通性 ---------------- */

// 焊盘在某个网络里的组号；查不到（或为 null）时返回占位，与任何值都不算同组。
function ecoVerifyGroupOf(map, pad) {
  var key = 'p' + pad.id;
  if (!map || !ecoVerifyOwn(map, key)) { return ECO_VERIFY_NO_GROUP; }
  var g = map[key];
  return (g === null || g === undefined) ? ECO_VERIFY_NO_GROUP : g;
}

function ecoVerifySameGroup(x, y) {
  return x !== ECO_VERIFY_NO_GROUP && x === y;
}

// 该网络在 before 里的焊盘中，after 里仍有（按 id）的那些；保持 before 的顺序。
function ecoVerifyCommonPads(bp, ap, net) {
  var ids = {};
  var i;
  for (i = 0; i < ap.length; i++) { ids[ecoVerifyTag('pad', ap[i].id)] = true; }
  var out = [];
  for (i = 0; i < bp.length; i++) {
    if (ecoVerifyNetOf(bp[i]) === net && ecoVerifyOwn(ids, ecoVerifyTag('pad', bp[i].id))) { out.push(bp[i]); }
  }
  return out;
}

function ecoVerifyConnectivity(before, after, nets, groupsFn) {
  var out = [];
  if (!nets || !nets.length) { return out; }
  var gb = groupsFn(before, nets) || {};
  var ga = groupsFn(after, nets) || {};
  var bp = ecoVerifyList(before, 'pad');
  var ap = ecoVerifyList(after, 'pad');
  var i, j;
  for (var n = 0; n < nets.length; n++) {
    var net = nets[n];
    var mg = ecoVerifyOwn(gb, net) ? gb[net] : null;
    var ma = ecoVerifyOwn(ga, net) ? ga[net] : null;
    var common = ecoVerifyCommonPads(bp, ap, net);
    var cnt = common.length;
    var beforeGrp = [];
    var afterGrp = [];
    var broken = [];
    for (i = 0; i < cnt; i++) {
      beforeGrp.push(ecoVerifyGroupOf(mg, common[i]));
      afterGrp.push(ecoVerifyGroupOf(ma, common[i]));
      broken.push(false);
    }
    var any = false;
    for (i = 0; i < cnt; i++) {
      for (j = i + 1; j < cnt; j++) {
        // 改动前同组 ⇒ 改动后必须仍同组。
        if (ecoVerifySameGroup(beforeGrp[i], beforeGrp[j]) && !ecoVerifySameGroup(afterGrp[i], afterGrp[j])) {
          broken[i] = true;
          broken[j] = true;
          any = true;
        }
      }
    }
    if (!any) { continue; }
    var pads = [];
    for (i = 0; i < cnt; i++) {
      if (broken[i]) { pads.push(common[i].id); }
    }
    out.push({ net: net, pads: pads });
  }
  return out;
}

/* ---------------- 4. 新增图元不越界 ---------------- */

// 新增图元是线段还是过孔：有 kind 就信 kind，没有就按形状认（有端点的是线段）。
function ecoVerifyKindOf(p) {
  if (p.kind === 'seg' || p.kind === 'via' || p.kind === 'pad' || p.kind === 'pour') { return p.kind; }
  return (typeof p.x1 === 'number' || typeof p.x2 === 'number') ? 'seg' : 'via';
}

// 点是否落在窗口内（容差 1e-9）。
function ecoVerifyPointInWindow(x, y, win) {
  return x >= win.x0 - ECO_VERIFY_TOL && x <= win.x1 + ECO_VERIFY_TOL &&
    y >= win.y0 - ECO_VERIFY_TOL && y <= win.y1 + ECO_VERIFY_TOL;
}

function ecoVerifyContainment(added, window) {
  var out = [];
  var list = added || [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    var kind = ecoVerifyKindOf(p);
    var inside;
    if (kind === 'seg') {
      // 线段只看中心线，不看线宽：重布的线段从窗口边界上的端口出发去接窗口外的保留段，
      // 端口处半个线宽天然伸在窗口外；按含线宽的包围盒判，会把这些线段全误判成越界。
      inside = ecoVerifyPointInWindow(p.x1, p.y1, window) && ecoVerifyPointInWindow(p.x2, p.y2, window);
    } else {
      // 过孔按半径：x±r、y±r 都要在窗口内。
      inside = ecoVerifyBBoxInside(ecoBBox(ecoVerifyShapeOf(kind, p)), window);
    }
    if (!inside) { out.push(ecoVerifyKeyOf(kind, p)); }
  }
  return out;
}

if (typeof ECO_EXPORT === 'function') {
  ECO_EXPORT('verify', {
    ecoVerifyDrc: ecoVerifyDrc,
    ecoOutsideDiff: ecoOutsideDiff,
    ecoVerifyConnectivity: ecoVerifyConnectivity,
    ecoVerifyContainment: ecoVerifyContainment
  });
}
