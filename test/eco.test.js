'use strict';
/* eco.js（编排）单测：合成板上的端到端 ECO + 随机种子的性质测试。
 * 运行：node test\eco.test.js   （退出码 0 即通过）
 *
 * "独立校验"用本文件自己写的几何（点到线段、线段到线段、多边形）重算间距与连通，
 * 不调用引擎的 ecoGap / ecoShapeOf* —— 否则引擎的判据写错时两边会一起错。
 * 改动后的板也由本文件按 removed / added 独立重建，不调用 ecoApplyChanges。
 */
const assert = require('assert');
const { loadEco, plain } = require('./eco-harness.js');

const eco = loadEco();

/* ---------------- 合成板 ---------------- */

// n×n 的 BGA（原点角在 (0,0)，向右向上排），狗骨扇出：孔在 (x + p/2, y + p/2)。
function makeFanout(n, cfg) {
  cfg = cfg || {};
  const pitch = cfg.pitch || 0.8;
  const padDia = cfg.padDia || 0.4;
  const viaPad = cfg.viaPad || 0.4;
  const viaDrill = cfg.viaDrill || 0.2;
  const w = cfg.w || 0.1;
  const netOf = cfg.netOf || function (r, c) { return 'SIG_' + r + '_' + c; };
  const skip = cfg.skip || function () { return false; };
  const pads = [];
  const items = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x = c * pitch, y = r * pitch, net = netOf(r, c);
      pads.push({ id: 'np' + r + '_' + c, x: x, y: y, r: padDia / 2, net: net, comp: 'U1', layer: 1, shape: 'circle' });
      if (skip(r, c)) { continue; }
      items.push({
        padNumber: 'A' + r + c, net: net,
        via: { x: x + pitch / 2, y: y + pitch / 2, r: viaPad / 2, drill: viaDrill },
        trace: { x1: x, y1: y, x2: x + pitch / 2, y2: y + pitch / 2, w: w }
      });
    }
  }
  return { componentId: 'U1', pads: pads, items: items };
}

function makeBoard(fanout) {
  return { layers: [1, 2], pads: fanout.pads.slice(), vias: [], segs: [], pours: [] };
}

// 一条横向总线：两端各一个焊盘（在窗口外），中间一条贯穿窗口的线段。
function addBusH(board, net, y, x0, x1, w) {
  board.pads.push({ id: 'bh' + net + '_a', x: x0, y: y, r: 0.1, net: net, comp: 'J' + net, layer: 1, shape: 'circle' });
  board.pads.push({ id: 'bh' + net + '_b', x: x1, y: y, r: 0.1, net: net, comp: 'J' + net, layer: 1, shape: 'circle' });
  board.segs.push({ id: 'bs' + net, net: net, layer: 1, w: w || 0.1, x1: x0, y1: y, x2: x1, y2: y });
}
// 一条纵向总线。
function addBusV(board, net, x, y0, y1, w) {
  board.pads.push({ id: 'bv' + net + '_a', x: x, y: y0, r: 0.1, net: net, comp: 'J' + net, layer: 1, shape: 'circle' });
  board.pads.push({ id: 'bv' + net + '_b', x: x, y: y1, r: 0.1, net: net, comp: 'J' + net, layer: 1, shape: 'circle' });
  board.segs.push({ id: 'bs' + net, net: net, layer: 1, w: w || 0.1, x1: x, y1: y0, x2: x, y2: y1 });
}

const RULES = { clearance: 0.1, trackWidth: 0.1 };
const OPTS = { margin: 3, rules: RULES, grid: 0.05 };

/* ---------------- 独立的几何（不调用引擎） ---------------- */

function ptSeg(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1, vy = y2 - y1;
  const l2 = vx * vx + vy * vy;
  let t = l2 === 0 ? 0 : ((px - x1) * vx + (py - y1) * vy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}
function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}
function segsCross(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  const d1 = orient(bx1, by1, bx2, by2, ax1, ay1), d2 = orient(bx1, by1, bx2, by2, ax2, ay2);
  const d3 = orient(ax1, ay1, ax2, ay2, bx1, by1), d4 = orient(ax1, ay1, ax2, ay2, bx2, by2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
function segSeg(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  if (segsCross(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2)) { return 0; }
  return Math.min(
    ptSeg(ax1, ay1, bx1, by1, bx2, by2), ptSeg(ax2, ay2, bx1, by1, bx2, by2),
    ptSeg(bx1, by1, ax1, ay1, ax2, ay2), ptSeg(bx2, by2, ax1, ay1, ax2, ay2));
}
function ptPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) { inside = !inside; }
  }
  return inside;
}
function polyEdges(pts) {
  const e = [];
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { e.push([pts[j][0], pts[j][1], pts[i][0], pts[i][1]]); }
  return e;
}
function rectCorners(rc) {
  return [[rc.x - rc.hw, rc.y - rc.hh], [rc.x + rc.hw, rc.y - rc.hh], [rc.x + rc.hw, rc.y + rc.hh], [rc.x - rc.hw, rc.y + rc.hh]];
}
function minSegEdges(x1, y1, x2, y2, edges) {
  let best = Infinity;
  edges.forEach((e) => { const d = segSeg(x1, y1, x2, y2, e[0], e[1], e[2], e[3]); if (d < best) { best = d; } });
  return best;
}

// 板图元 -> 统一形状：circle / seg（胶囊）/ rect / poly
function prim(p) {
  if (p.pts) { return { kind: 'poly', pts: p.pts, r: 0, layer: p.layer, net: p.net }; }
  if (p.w !== undefined) { return { kind: 'seg', x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, r: p.w / 2, layer: p.layer, net: p.net }; }
  if (p.hw !== undefined) { return { kind: 'rect', x: p.x, y: p.y, hw: p.hw, hh: p.hh, r: 0, layer: p.layer, net: p.net }; }
  return { kind: 'circle', x: p.x, y: p.y, r: p.r, layer: (p.layer === undefined ? null : p.layer), net: p.net };
}
function bboxOf(s) {
  if (s.kind === 'circle') { return { x0: s.x - s.r, y0: s.y - s.r, x1: s.x + s.r, y1: s.y + s.r }; }
  if (s.kind === 'seg') {
    return { x0: Math.min(s.x1, s.x2) - s.r, y0: Math.min(s.y1, s.y2) - s.r, x1: Math.max(s.x1, s.x2) + s.r, y1: Math.max(s.y1, s.y2) + s.r };
  }
  if (s.kind === 'rect') { return { x0: s.x - s.hw, y0: s.y - s.hh, x1: s.x + s.hw, y1: s.y + s.hh }; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  s.pts.forEach((p) => { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); });
  return { x0: x0, y0: y0, x1: x1, y1: y1 };
}
// 骨架之间的距离（不减半径）
function skeleton(a, b) {
  const ka = a.kind, kb = b.kind;
  if (ka === 'circle' && kb === 'circle') { return Math.hypot(a.x - b.x, a.y - b.y); }
  if (ka === 'circle' && kb === 'seg') { return ptSeg(a.x, a.y, b.x1, b.y1, b.x2, b.y2); }
  if (ka === 'seg' && kb === 'circle') { return ptSeg(b.x, b.y, a.x1, a.y1, a.x2, a.y2); }
  if (ka === 'circle' && kb === 'rect') {
    return Math.hypot(Math.max(Math.abs(a.x - b.x) - b.hw, 0), Math.max(Math.abs(a.y - b.y) - b.hh, 0));
  }
  if (ka === 'rect' && kb === 'circle') { return skeleton(b, a); }
  if (ka === 'circle' && kb === 'poly') {
    if (ptPoly(a.x, a.y, b.pts)) { return 0; }
    return minSegEdges(a.x, a.y, a.x, a.y, polyEdges(b.pts));
  }
  if (ka === 'poly' && kb === 'circle') { return skeleton(b, a); }
  if (ka === 'seg' && kb === 'seg') { return segSeg(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2); }
  if (ka === 'seg' && kb === 'rect') {
    const c = rectCorners(b);
    if (ptSegIn(a.x1, a.y1, b) || ptSegIn(a.x2, a.y2, b)) { return 0; }
    return minSegEdges(a.x1, a.y1, a.x2, a.y2, [0, 1, 2, 3].map((i) => [c[i][0], c[i][1], c[(i + 1) % 4][0], c[(i + 1) % 4][1]]));
  }
  if (ka === 'rect' && kb === 'seg') { return skeleton(b, a); }
  if (ka === 'seg' && kb === 'poly') {
    if (ptPoly(a.x1, a.y1, b.pts) || ptPoly(a.x2, a.y2, b.pts)) { return 0; }
    return minSegEdges(a.x1, a.y1, a.x2, a.y2, polyEdges(b.pts));
  }
  if (ka === 'poly' && kb === 'seg') { return skeleton(b, a); }
  if (ka === 'rect' && kb === 'rect') {
    return Math.hypot(Math.max(Math.abs(a.x - b.x) - a.hw - b.hw, 0), Math.max(Math.abs(a.y - b.y) - a.hh - b.hh, 0));
  }
  if (ka === 'rect' && kb === 'poly') {
    const c = rectCorners(a);
    if (c.some((p) => ptPoly(p[0], p[1], b.pts)) || b.pts.some((p) => ptSegIn(p[0], p[1], a))) { return 0; }
    const re = [0, 1, 2, 3].map((i) => [c[i][0], c[i][1], c[(i + 1) % 4][0], c[(i + 1) % 4][1]]);
    let best = Infinity;
    re.forEach((e) => { const d = minSegEdges(e[0], e[1], e[2], e[3], polyEdges(b.pts)); if (d < best) { best = d; } });
    return best;
  }
  if (ka === 'poly' && kb === 'rect') { return skeleton(b, a); }
  // poly-poly
  if (a.pts.some((p) => ptPoly(p[0], p[1], b.pts)) || b.pts.some((p) => ptPoly(p[0], p[1], a.pts))) { return 0; }
  let best = Infinity;
  polyEdges(a.pts).forEach((e) => { const d = minSegEdges(e[0], e[1], e[2], e[3], polyEdges(b.pts)); if (d < best) { best = d; } });
  return best;
}
function ptSegIn(px, py, rc) {
  return px >= rc.x - rc.hw && px <= rc.x + rc.hw && py >= rc.y - rc.hh && py <= rc.y + rc.hh;
}
function gapOf(a, b) { return skeleton(a, b) - a.r - b.r; }
function shareLayer(a, b) {
  if (a.layer === null || b.layer === null || a.layer === undefined || b.layer === undefined) { return true; }
  return a.layer === b.layer;
}

/* ---------------- 独立的校验 ---------------- */

function primsOf(board, extraPads) {
  const out = [];
  board.pads.forEach((p) => out.push(Object.assign(prim(p), { key: 'p' + p.id, isPad: true })));
  board.vias.forEach((v) => out.push(Object.assign(prim(v), { key: 'v' + v.id })));
  board.segs.forEach((s) => out.push(Object.assign(prim(s), { key: 's' + s.id })));
  board.pours.forEach((g) => out.push(Object.assign(prim(g), { key: 'g' + g.id })));
  (extraPads || []).forEach((p) => out.push(Object.assign(prim(p), { key: 'fp' + p.id, isPad: true })));
  return out;
}

// 暴力两两比较：所有异网、同层的铜皮对，间隙都要 ≥ clearance。返回违例数。
// skipPours：铺铜不拆、与铺铜的违例只报告（见 ecoRun），独立校验里同样不计入。
function bruteDrc(board, clearance, skipPours, extraPads) {
  const list = primsOf(board, extraPads);
  let bad = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.net === b.net) { continue; }
      if (skipPours && (a.key[0] === 'g' || b.key[0] === 'g')) { continue; }
      if (!shareLayer(a, b)) { continue; }
      if (gapOf(a, b) < clearance - 1e-6) { bad++; }
    }
  }
  return bad;
}

// 暴力连通：同网络的焊盘之间是否由相互接触的图元连成一片（只看线段 / 过孔 / 焊盘，不看铺铜）。
function bruteConnected(board, net) {
  const list = primsOf(board).filter((s) => s.net === net && s.key[0] !== 'g');
  const n = list.length;
  const parent = list.map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = list[i], b = list[j];
      if (!shareLayer(a, b)) { continue; }
      if (gapOf(a, b) <= 1e-6) { parent[find(i)] = find(j); }
    }
  }
  const pads = [];
  list.forEach((s, i) => { if (s.isPad) { pads.push(find(i)); } });
  return pads.length > 0 && pads.every((g) => g === pads[0]);
}

// 按 removed / added 独立重建改动后的板（不调用 ecoApplyChanges）。
function afterBoard(board, res) {
  const out = { layers: board.layers, pads: board.pads.slice(), vias: [], segs: [], pours: board.pours.slice() };
  const removedSeg = new Set(), cut = {}, removedVia = new Set();
  res.removed.forEach((r) => {
    if (r.kind === 'seg') { if (r.keep && r.keep.length) { cut[r.id] = r; } else { removedSeg.add(r.id); } }
    else { removedVia.add(r.id); }
  });
  board.vias.forEach((v) => { if (!removedVia.has(v.id)) { out.vias.push(v); } });
  board.segs.forEach((s) => {
    if (cut[s.id]) {
      cut[s.id].keep.forEach((kp, j) => out.segs.push({ id: s.id + '#' + j, net: s.net, layer: s.layer, w: s.w, x1: kp.x1, y1: kp.y1, x2: kp.x2, y2: kp.y2 }));
      return;
    }
    if (!removedSeg.has(s.id)) { out.segs.push(s); }
  });
  let n = 0;
  res.added.forEach((a) => {
    if (a.kind === 'seg') { out.segs.push({ id: 'x' + (n++), net: a.net, layer: a.layer, w: a.w, x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 }); }
    else { out.vias.push({ id: 'x' + (n++), net: a.net, x: a.x, y: a.y, r: a.r, drill: a.drill }); }
  });
  return out;
}

// 窗口外（含跨窗口线段的保留段）逐位不变 —— 独立重算一遍。
function assertOutsideUntouched(board, after, res, window, label) {
  const inWin = (bb) => bb.x0 >= window.x0 - 1e-9 && bb.x1 <= window.x1 + 1e-9 && bb.y0 >= window.y0 - 1e-9 && bb.y1 <= window.y1 + 1e-9;
  const removedSeg = new Set(), cut = {}, removedVia = new Set();
  res.removed.forEach((r) => {
    if (r.kind === 'seg') { if (r.keep && r.keep.length) { cut[r.id] = r; } else { removedSeg.add(r.id); } }
    else { removedVia.add(r.id); }
  });
  board.segs.forEach((s) => {
    if (inWin(bboxOf(prim(s)))) { return; }
    if (cut[s.id]) {
      cut[s.id].keep.forEach((kp) => {
        const hit = after.segs.some((a) => a.net === s.net && a.layer === s.layer && a.w === s.w &&
          a.x1 === kp.x1 && a.y1 === kp.y1 && a.x2 === kp.x2 && a.y2 === kp.y2);
        assert.ok(hit, label + ' 保留段丢了 ' + s.id);
      });
      return;
    }
    assert.ok(!removedSeg.has(s.id), label + ' 窗口外的线被拆 ' + s.id);
    const a = after.segs.find((x) => x.id === s.id);
    assert.ok(a && a.x1 === s.x1 && a.y1 === s.y1 && a.x2 === s.x2 && a.y2 === s.y2 && a.w === s.w &&
      a.layer === s.layer && a.net === s.net, label + ' 窗口外的线变了 ' + s.id);
  });
  board.vias.forEach((v) => {
    if (inWin(bboxOf(prim(v)))) { return; }
    assert.ok(!removedVia.has(v.id), label + ' 窗口外的孔被拆 ' + v.id);
    const a = after.vias.find((x) => x.id === v.id);
    assert.ok(a && a.x === v.x && a.y === v.y && a.r === v.r && a.drill === v.drill && a.net === v.net, label + ' 窗口外的孔变了 ' + v.id);
  });
  board.pads.forEach((p) => {
    const a = after.pads.find((x) => x.id === p.id);
    assert.ok(a && a.x === p.x && a.y === p.y && a.r === p.r && a.net === p.net, label + ' 焊盘变了 ' + p.id);
  });
  board.pours.forEach((g) => {
    const a = after.pours.find((x) => x.id === g.id);
    assert.ok(a && JSON.stringify(a.pts) === JSON.stringify(g.pts) && a.layer === g.layer && a.net === g.net, label + ' 铺铜变了 ' + g.id);
  });
}

function assertInvariants(board, fanout, res, label) {
  assert.strictEqual(res.ok, true, label + ' 应成功，实际 reason=' + res.reason +
    ' unroutable=' + JSON.stringify(plain(res.unroutable || [])) + ' drc=' + JSON.stringify(plain(res.drc.slice(0, 3))));
  assert.strictEqual(res.drc.length, 0, label + ' drc');
  assert.deepStrictEqual(plain(res.broken), [], label + ' broken');
  assert.strictEqual(res.outside.changed, 0, label + ' outside ' + JSON.stringify(plain(res.outside.details)));
  assert.deepStrictEqual(plain(res.contain), [], label + ' contain');
  const after = afterBoard(board, res);
  assertOutsideUntouched(board, after, res, res.window, label);
  // 新器件的焊盘也是真实铜皮：一起参与独立 DRC
  assert.strictEqual(bruteDrc(after, RULES.clearance, true, fanout.pads), 0, label + ' 独立 DRC');
  res.victims.forEach((net) => {
    assert.strictEqual(bruteConnected(after, net), true, label + ' 独立连通 ' + net);
  });
  // 重布出来的新线段必须连铺铜也绕开（铺铜只有"新器件焊盘 / 扇出铜皮"可以压到）
  const rerouted = after.segs.filter((s) => res.victims.indexOf(s.net) >= 0 && String(s.id)[0] === 'x');
  rerouted.forEach((s) => {
    after.board = after;
    after.pours.forEach((g) => {
      if (g.net === s.net || g.layer !== s.layer) { return; }
      const gap = gapOf(prim(s), prim(g));
      assert.ok(gap >= RULES.clearance - 1e-6, label + ' 重布线段压到铺铜 ' + g.id + ' gap=' + gap);
    });
  });
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

console.log('端到端');

test('空板：只加扇出，没有任何东西被拆', () => {
  const fanout = makeFanout(3);
  const board = makeBoard(fanout);
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '空板');
  assert.deepStrictEqual(plain(res.victims), []);
  assert.deepStrictEqual(plain(res.removed), []);
  assert.strictEqual(res.added.filter((a) => a.kind === 'via').length, 9);
  assert.strictEqual(res.added.filter((a) => a.kind === 'seg').length, 9);
  // 窗口 = 新器件焊盘 ∪ 计划孔 / 短线的包围盒外扩 3mm，向外取整到 0.01：
  // 左下角焊盘半径 0.2 -> -0.2 - 3 = -3.2；右上角孔心 1.6 + 0.4 = 2.0，半径 0.2 -> 2.2 + 3 = 5.2。
  assert.strictEqual(res.window.x0, -3.2);
  assert.strictEqual(res.window.x1, 5.2);
  assert.strictEqual(res.window.y0, -3.2);
  assert.strictEqual(res.window.y1, 5.2);
});

test('两条穿窗总线压在孔排上：只拆这两条，窗口外逐位不变，窗口内重布后无违例', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  addBusH(board, 'BUS_1', 2.0, -5, 8);
  // 窗口外再放一条不相干的线：它必须一个字节都不变
  board.segs.push({ id: 'far', net: 'FAR', layer: 1, w: 0.1, x1: -8, y1: -6, x2: 8, y2: -6 });
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '两条总线');
  assert.deepStrictEqual(plain(res.victims), ['BUS_0', 'BUS_1']);
  assert.strictEqual(res.removed.length, 2);
  res.removed.forEach((r) => {
    assert.strictEqual(r.kind, 'seg');
    assert.strictEqual(r.keep.length, 2, '两端都在窗口外：保留两段');
  });
  assert.ok(res.stats.movedLen > 6, 'movedLen=' + res.stats.movedLen);
  assert.strictEqual(res.stats.rippedNets, 2);
});

test('受保护的网络：一条都不改，直接报 protected-net', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'CLK', 0.4, -5, 8);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, { perNet: { CLK: { protected: true } } }));
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'protected-net');
  assert.deepStrictEqual(plain(res.removed), []);
  assert.deepStrictEqual(plain(res.added), []);
});

test('无网络的铜皮压到计划铜皮：no-net（既不能拆，也不知道该连到哪）', () => {
  const fanout = makeFanout(4);
  const a = makeBoard(fanout);
  a.segs.push({ id: 'free', net: '', layer: 1, w: 0.1, x1: -5, y1: 0.4, x2: 8, y2: 0.4 });
  const ra = eco.ecoRun(a, fanout, OPTS);
  assert.strictEqual(ra.ok, false);
  assert.strictEqual(ra.reason, 'no-net');
  assert.deepStrictEqual(plain(ra.victims), []);
  assert.deepStrictEqual(plain(ra.removed), []);
  assert.deepStrictEqual(plain(ra.added), []);

  // 网络字段干脆没给（undefined / null）也一样
  const b = makeBoard(fanout);
  b.vias.push({ id: 'v', x: 0.4, y: 0.4, r: 0.2, drill: 0.1 });
  const rb = eco.ecoRun(b, fanout, OPTS);
  assert.strictEqual(rb.ok, false);
  assert.strictEqual(rb.reason, 'no-net');
  const c = makeBoard(fanout);
  c.segs.push({ id: 's', net: null, layer: 1, w: 0.1, x1: -5, y1: 0.4, x2: 8, y2: 0.4 });
  const rc = eco.ecoRun(c, fanout, OPTS);
  assert.strictEqual(rc.ok, false);
  assert.strictEqual(rc.reason, 'no-net');
});

test('网络名恰好是 toString / __proto__ / constructor：照常重布，不崩', () => {
  for (const name of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
    const fanout = makeFanout(4);
    const board = makeBoard(fanout);
    addBusH(board, name, 0.4, -5, 8);
    const res = eco.ecoRun(board, fanout, OPTS);
    assertInvariants(board, fanout, res, '网络名 ' + name);
    assert.deepStrictEqual(plain(res.victims), [name]);
  }
});

test('0.5mm 阵列：穿阵总线从阵列外围绕行，四条不变量成立', () => {
  const fanout = makeFanout(4, { pitch: 0.5, padDia: 0.25, viaPad: 0.25, viaDrill: 0.15 });
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.25, -4, 6);
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '0.5mm 绕行');
  const ys = res.added.filter((a) => a.kind === 'seg' && a.net === 'BUS_0')
    .map((a) => [a.y1, a.y2]).reduce((all, y) => all.concat(y), []);
  assert.ok(Math.min.apply(null, ys) < 0, '总线应从阵列下方绕过，实际最低 y=' + Math.min.apply(null, ys));
});

test('窗口里确实没有通道（margin 取 0，阵列贴着窗口边）：unroutable，不带任何改动', () => {
  // 0.5mm pitch + 0.25 盘 + 0.1 线宽 / 0.1 间距：孔排之间只剩 0.25mm，过不去 0.3mm；
  // 窗口又紧贴阵列，阵列外侧也没有空间。
  const fanout = makeFanout(4, { pitch: 0.5, padDia: 0.25, viaPad: 0.25, viaDrill: 0.15 });
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.25, -4, 6);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, { margin: 0 }));
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'unroutable');
  assert.ok(Array.isArray(res.unroutable) && res.unroutable.length >= 1);
  assert.deepStrictEqual(plain(res.removed), []);
  assert.deepStrictEqual(plain(res.added), []);
});

test('计划本身就有冲突（两个异网孔叠在一起）：plan-conflict', () => {
  const fanout = makeFanout(2);
  fanout.items[0].via = { x: fanout.items[1].via.x, y: fanout.items[1].via.y, r: 0.2, drill: 0.1 };
  const board = makeBoard(fanout);
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'plan-conflict');
});

test('铺铜：新铜皮压到异网铺铜上只报告；重布的线绕开铺铜', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  // 一块 PGND 铺铜盖住 (0.4, 0.4) 这颗 SIG_0_0 的孔；与总线不相交
  board.pours.push({ id: 'pour1', net: 'PGND', layer: 1, pts: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] });
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '铺铜');
  assert.strictEqual(res.pourTouch.length, 1);
  assert.strictEqual(res.pourTouch[0].pourId, 'pour1');
  assert.ok(res.pourTouch[0].hits >= 1);
});

test('铺铜有自己的更大间距（perNet）：重布线段按较大者绕开', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  // 铺铜下缘 y=3.45：从阵列上方绕行的走线离它只有 0.25mm（默认间距够，0.3 不够）
  board.pours.push({ id: 'pour1', net: 'PGND', layer: 1, pts: [[-2, 3.45], [6, 3.45], [6, 5.5], [-2, 5.5]] });
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, { perNet: { PGND: { clearance: 0.3 } } }));
  assertInvariants(board, fanout, res, '铺铜 0.3');
  const after = afterBoard(board, res);
  const rerouted = after.segs.filter((s) => s.net === 'BUS_0' && String(s.id)[0] === 'x');
  assert.ok(rerouted.length > 0);
  rerouted.forEach((s) => {
    const gap = gapOf(prim(s), prim(board.pours[0]));
    assert.ok(gap >= 0.3 - 1e-6, '重布线段离铺铜 ' + gap + ' < 0.3');
  });
});

test('板上原有的间距违例（与这次 ECO 无关）不让 ECO 判失败', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  // 两条与扇出无关的走线在窗口内交叉：改动前就违例
  board.segs.push({ id: 'x1', net: 'X', layer: 1, w: 0.1, x1: -1, y1: 4.5, x2: 6, y2: 4.5 });
  board.segs.push({ id: 'y1', net: 'Y', layer: 1, w: 0.1, x1: 2, y1: 3.8, x2: 2, y2: 5.2 });
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, true, 'reason=' + res.reason + ' drc=' + JSON.stringify(plain(res.drc)));
  assert.strictEqual(res.drc.length, 0);
});

test('等长组：重布后两条总线长度差超过容差 -> 短的那条被补到容差内', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  addBusH(board, 'BUS_1', 2.0, -5, 8);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, {
    matchGroups: [{ name: 'BUS', nets: ['BUS_0', 'BUS_1'], tolerance: 0.2 }]
  }));
  assertInvariants(board, fanout, res, '等长组');
  assert.strictEqual(res.length.groups.length, 1);
  const g = res.length.groups[0];
  assert.strictEqual(g.name, 'BUS');
  g.entries.forEach((e) => {
    assert.ok(e.residual <= 0.2 + 1e-9, e.net + ' residual=' + e.residual);
  });
  assert.ok(g.entries.some((e) => e.added > 0), '至少一条被补长');
});

test('等长组：本来就齐 -> 一条线段都不补', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  addBusH(board, 'BUS_1', 2.0, -5, 8);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, {
    matchGroups: [{ name: 'BUS', nets: ['BUS_0', 'BUS_1'], tolerance: 50 }]
  }));
  assert.strictEqual(res.ok, true);
  res.length.groups[0].entries.forEach((e) => assert.strictEqual(e.added, 0));
});

test('等长组只含一部分牺牲者：组外牺牲者的重布线段必须原样保留', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  addBusH(board, 'BUS_1', 2.0, -5, 8);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, {
    matchGroups: [{ name: 'ONLY0', nets: ['BUS_0'], tolerance: 0.2 }]
  }));
  assertInvariants(board, fanout, res, '组外牺牲者');
  const bus1 = res.added.filter((a) => a.kind === 'seg' && a.net === 'BUS_1');
  assert.ok(bus1.length >= 2, 'BUS_1 的重布线段丢了：' + bus1.length);
});

test('只报新造成的违例：保留段（#）按原线段的 key 查改动前；计划铜皮压铺铜豁免、重布线段压铺铜判失败', () => {
  const before = [
    { a: 'p1', b: 'sbus', layer: 1, gap: 0.05, required: 0.1 },
    { a: 'p2', b: 'sbus', layer: 1, gap: 0.05, required: 0.1 }
  ];
  const after = [
    { a: 'p1', b: 'sbus#1', layer: 1, gap: 0.05, required: 0.1 },    // 原有：保留段 vs 既有焊盘
    { a: 'p2', b: 'sbus#0', layer: 1, gap: 0.05, required: 0.1 },    // 原有：另一段保留段 vs 既有焊盘
    { a: 'vfv3', b: 'sbus#1', layer: 1, gap: 0.05, required: 0.1 },  // 新孔 vs 保留段：改动前没有
    { a: 'g1', b: 'vfv2', layer: 1, gap: -0.1, required: 0.1 },      // 计划孔压铺铜：豁免（pourTouch）
    { a: 'g1', b: 'sn1', layer: 1, gap: 0.05, required: 0.1 }        // 重布线段压铺铜：判失败
  ];
  const out = eco.ecoFilterNewDrc(after, before);
  assert.deepStrictEqual(plain(out.map((d) => d.a + '|' + d.b)), ['vfv3|sbus#1', 'g1|sn1']);
});

test('牺牲者网络的端子在另一层（底层贴片焊盘经通孔接到顶层线）：multi-layer', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  board.pads.push({ id: 'pa', x: -5, y: 0.4, r: 0.1, net: 'XL', comp: 'J', layer: 1, shape: 'circle' });
  board.pads.push({ id: 'p2', x: 0.2, y: 0.4, r: 0.1, net: 'XL', comp: 'J', layer: 2, shape: 'circle' });
  board.segs.push({ id: 'a', net: 'XL', layer: 1, w: 0.1, x1: -5, y1: 0.4, x2: 0, y2: 0.4 });
  board.vias.push({ id: 'v', x: 0, y: 0.4, r: 0.2, drill: 0.1, net: 'XL' });
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'multi-layer');
  assert.deepStrictEqual(plain(res.multiLayerNets), ['XL']);
  assert.deepStrictEqual(plain(res.removed), []);
});

test('跨层换线的牺牲者（窗口内被拆线段在多层）：multi-layer，不带任何改动', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  // 端口（顶层）→ 窗口内过孔 → 端口（内层）：v1 不换层、不新打过孔，只在一层重布接不回另一层
  board.pads.push({ id: 'pa', x: -5, y: 0.4, r: 0.1, net: 'ML', comp: 'J', layer: 1, shape: 'circle' });
  board.pads.push({ id: 'pb', x: 8, y: 0.4, r: 0.1, net: 'ML', comp: 'J', layer: 2, shape: 'circle' });
  board.segs.push({ id: 'a', net: 'ML', layer: 1, w: 0.1, x1: -5, y1: 0.4, x2: 0.4, y2: 0.4 });
  board.segs.push({ id: 'b', net: 'ML', layer: 2, w: 0.1, x1: 0.4, y1: 0.4, x2: 8, y2: 0.4 });
  board.vias.push({ id: 'v', x: 0.4, y: 0.4, r: 0.2, drill: 0.1, net: 'ML' });
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'multi-layer');
  assert.deepStrictEqual(plain(res.multiLayerNets), ['ML']);
  assert.deepStrictEqual(plain(res.removed), []);
  assert.deepStrictEqual(plain(res.added), []);
});

test('牺牲者网络在窗口里有悬空的铜皮（不足 2 个端子）：dangling，不带任何改动', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  board.segs.push({ id: 'stub', net: 'BUS_0', layer: 1, w: 0.1, x1: 3.0, y1: 3.3, x2: 3.6, y2: 3.3 });
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'dangling');
  assert.deepStrictEqual(plain(res.danglingNets), ['BUS_0']);
  assert.deepStrictEqual(plain(res.removed), []);
  assert.deepStrictEqual(plain(res.added), []);
});

test('三个端口 + 一个过孔的星形网络：重布成一棵树，连通不变', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  const pads = [[-5, 0.4], [8, 0.4], [-0.4, 8]];
  pads.forEach((p, i) => board.pads.push({ id: 'sp' + i, x: p[0], y: p[1], r: 0.1, net: 'STAR', comp: 'J', layer: 1, shape: 'circle' }));
  // 汇合点在阵列左侧（-0.4, 0.4）：离最近的孔 / 焊盘 0.15mm 以上，端子本身不被压住；
  // 右边那条线横穿孔排，所以这个网络是牺牲者。
  board.segs.push({ id: 's1', net: 'STAR', layer: 1, w: 0.1, x1: -5, y1: 0.4, x2: -0.4, y2: 0.4 });
  board.segs.push({ id: 's2', net: 'STAR', layer: 1, w: 0.1, x1: 8, y1: 0.4, x2: -0.4, y2: 0.4 });
  board.segs.push({ id: 's3', net: 'STAR', layer: 1, w: 0.1, x1: -0.4, y1: 8, x2: -0.4, y2: 0.4 });
  board.vias.push({ id: 'sv', x: -0.4, y: 0.4, r: 0.2, drill: 0.1, net: 'STAR' });
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '星形');
  assert.deepStrictEqual(plain(res.victims), ['STAR']);
  assert.strictEqual(res.removed.length, 3, '三条跨窗口线各拆一段');
});

test('窗口内只碰被拆线段的过孔：跟着被拆，重布后网络仍连通', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  board.pads.push({ id: 'P1', x: -0.6, y: 0.4, r: 0.1, net: 'NV', comp: 'J', layer: 1, shape: 'circle' });
  board.pads.push({ id: 'P2', x: 0.3, y: 3.4, r: 0.1, net: 'NV', comp: 'J', layer: 1, shape: 'circle' });
  board.segs.push({ id: 'a', net: 'NV', layer: 1, w: 0.1, x1: -0.6, y1: 0.4, x2: 0.3, y2: 0.4 });
  board.segs.push({ id: 'b', net: 'NV', layer: 1, w: 0.1, x1: 0.3, y1: 0.4, x2: 0.3, y2: 3.4 });
  board.vias.push({ id: 'vN', x: 0.3, y: 0.4, r: 0.15, drill: 0.1, net: 'NV' });
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '拆孔');
  assert.deepStrictEqual(plain(res.victims), ['NV']);
  assert.ok(res.removed.some((r) => r.kind === 'via' && r.id === 'vN'), '过孔应被拆');
  assert.strictEqual(res.stats.removedVias, 1);
  assert.strictEqual(res.stats.removedSegs, 2);
});

test('牺牲者网络在窗口里有锁定的线段（弧线 / 折线 / 锁定走线）：locked，不带任何改动', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  // 同网络另一条跨窗口的线，标成锁定：它自己没压到计划铜皮（y=3.4 在孔列上方），
  // 但它不能按窗口切，重布无法保证接回去
  board.segs.push({ id: 'locked1', net: 'BUS_0', layer: 1, w: 0.1, x1: -5, y1: 3.4, x2: 8, y2: 3.4, locked: true });
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'locked');
  assert.deepStrictEqual(plain(res.lockedNets), ['BUS_0']);
  assert.deepStrictEqual(plain(res.removed), []);
  assert.deepStrictEqual(plain(res.added), []);
});

test('计划铜皮压到锁定的多边形（填充 / 禁布区）：locked', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  board.pours.push({ id: 'fill1', net: 'PGND', layer: 1, locked: true,
    pts: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] });
  const res = eco.ecoRun(board, fanout, OPTS);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'locked');
  assert.deepStrictEqual(plain(res.removed), []);
});

test('与计划无关的锁定线段不影响 ECO', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  board.segs.push({ id: 'locked1', net: 'CLK', layer: 1, w: 0.1, x1: -5, y1: 3.4, x2: 8, y2: 3.4, locked: true });
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, '无关锁定线');
  assert.deepStrictEqual(plain(res.victims), ['BUS_0']);
});

test('包围盒跨窗口但中心线没进窗口的牺牲者线段：不进 removed', () => {
  const fanout = makeFanout(3);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  // 同网络的另一条：包围盒与窗口重叠，但中心线从窗口右上角外侧擦过（x + y = 11）
  board.segs.push({ id: 'bsX', net: 'BUS_0', layer: 1, w: 0.1, x1: -4, y1: 15, x2: 15, y2: -4 });
  const res = eco.ecoRun(board, fanout, OPTS);
  assertInvariants(board, fanout, res, 'bbox 跨窗口');
  assert.deepStrictEqual(plain(res.removed.map((r) => r.id)), ['bsBUS_0']);
});

test('多次运行结果一致（确定性）', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  addBusH(board, 'BUS_1', 1.2, -5, 8);
  addBusV(board, 'BUS_2', 0.4, -5, 8);
  const a = eco.ecoRun(board, fanout, OPTS);
  const b = eco.ecoRun(board, fanout, OPTS);
  assert.deepStrictEqual(plain(a), plain(b));
});

test('搜索预算用尽：budget，不带任何改动', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, { maxExpandTotal: 1 }));
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'budget');
  assert.ok(Array.isArray(res.unroutable) && res.unroutable.length >= 1);
  assert.strictEqual(res.unroutable[0].reason, 'budget');
  assert.deepStrictEqual(plain(res.removed), []);
  assert.deepStrictEqual(plain(res.added), []);
});

test('窗口过大时自动放粗栅格（格数上限保护），结果仍然通过校验', () => {
  const fanout = makeFanout(4);
  const board = makeBoard(fanout);
  addBusH(board, 'BUS_0', 0.4, -5, 8);
  const res = eco.ecoRun(board, fanout, Object.assign({}, OPTS, { margin: 12, grid: 0.01 }));
  assertInvariants(board, fanout, res, '粗栅格');
  assert.ok(res.grid > 0.01, 'grid=' + res.grid);
});

console.log('\n性质测试（随机种子）');

function rng(seed) {
  let s = seed;
  return function () { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

test('60 个随机板：ok 时全部不变量成立；不 ok 时 reason 有值且不带改动', () => {
  const reasons = {};
  let okCount = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const rnd = rng(seed * 7919);
    const n = 3 + Math.floor(rnd() * 3);            // 3..5
    const fanout = makeFanout(n);
    const board = makeBoard(fanout);
    const span = (n - 1) * 0.8;
    const buses = Math.floor(rnd() * 4);
    for (let b = 0; b < buses; b++) {
      const row = Math.floor(rnd() * n);
      if (rnd() < 0.5) { addBusH(board, 'BUS_' + b, row * 0.8 + 0.4, -5, span + 6); }
      else { addBusV(board, 'BUS_' + b, row * 0.8 + 0.4, -5, span + 6); }
    }
    if (rnd() < 0.4) {
      const x = rnd() * span, y = rnd() * span;
      board.pours.push({ id: 'p' + seed, net: 'PGND', layer: 1, pts: [[x, y], [x + 0.3, y], [x + 0.3, y + 0.3], [x, y + 0.3]] });
    }
    if (rnd() < 0.3) {
      // 一条与阵列无关、但穿过窗口的锁定走线（不在任何牺牲者网络里）
      board.segs.push({ id: 'lk' + seed, net: 'CLK', layer: 1, w: 0.1, x1: -5, y1: span + 1.2, x2: span + 6, y2: span + 1.2, locked: true });
    }
    if (rnd() < 0.3) {
      // 无网络的自由走线压在孔排上
      board.segs.push({ id: 'free' + seed, net: '', layer: 1, w: 0.1, x1: -5, y1: 0.4, x2: span + 6, y2: 0.4 });
    }
    const res = eco.ecoRun(board, fanout, OPTS);
    const label = 'seed ' + seed;
    if (res.ok) {
      okCount++;
      assertInvariants(board, fanout, res, label);
    } else {
      assert.ok(typeof res.reason === 'string' && res.reason.length > 0, label + ' 没有 reason');
      reasons[res.reason] = (reasons[res.reason] || 0) + 1;
      // 早退（冲突 / 锁定 / 无网络 / 悬空 / 跨层 / 重布不出路）不带任何改动
      assert.deepStrictEqual(plain(res.removed), [], label + ' 失败却带了 removed');
      assert.deepStrictEqual(plain(res.added), [], label + ' 失败却带了 added');
    }
  }
  // 失败原因不止一种（无网络 / 重布不出路 / 锁定……），说明随机板确实覆盖到了不同分支
  assert.ok(Object.keys(reasons).length >= 2, '失败原因只有一种：' + JSON.stringify(reasons));
  assert.ok(okCount >= 20, '60 个随机板里至少 20 个应能重布成功，实际 ' + okCount + ' ' + JSON.stringify(reasons));
});

console.log('\n' + passed + ' passed');
