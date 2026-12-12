'use strict';
/* eco-geom.js 单测：形状、距离、间隙、线段与矩形边界、空间哈希。
 * 运行：node test\eco-geom.test.js   （退出码 0 即通过）
 */
const assert = require('assert');
const { loadEco, plain } = require('./eco-harness.js');

const g = loadEco(['eco-geom.js']);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}
function near(a, b, label) {
  assert.ok(Math.abs(a - b) < 1e-9, (label || '') + ' expected ' + b + ', got ' + a);
}

console.log('形状与包围盒');

test('板图元转形状：线段按半宽成胶囊，过孔与圆形焊盘成圆，矩形焊盘成轴对齐矩形', () => {
  assert.deepStrictEqual(plain(g.ecoShapeOfSeg({ x1: 0, y1: 0, x2: 1, y2: 0, w: 0.2 })),
    { t: 's', x1: 0, y1: 0, x2: 1, y2: 0, r: 0.1 });
  assert.deepStrictEqual(plain(g.ecoShapeOfVia({ x: 1, y: 2, r: 0.2, drill: 0.1 })),
    { t: 'c', x: 1, y: 2, r: 0.2 });
  assert.deepStrictEqual(plain(g.ecoShapeOfPad({ x: 1, y: 2, r: 0.125, shape: 'circle' })),
    { t: 'c', x: 1, y: 2, r: 0.125 });
  assert.deepStrictEqual(plain(g.ecoShapeOfPad({ x: 1, y: 2, shape: 'rect', hw: 0.5, hh: 0.25, r: 0.5 })),
    { t: 'r', x: 1, y: 2, hw: 0.5, hh: 0.25 });
  assert.deepStrictEqual(plain(g.ecoShapeOfPour({ pts: [[0, 0], [2, 0], [2, 1], [0, 1]] })),
    { t: 'p', pts: [[0, 0], [2, 0], [2, 1], [0, 1]] });
});

test('ecoBBox：四种形状都给出最小包围盒', () => {
  assert.deepStrictEqual(plain(g.ecoBBox({ t: 'c', x: 1, y: 2, r: 0.5 })), { x0: 0.5, y0: 1.5, x1: 1.5, y1: 2.5 });
  assert.deepStrictEqual(plain(g.ecoBBox({ t: 's', x1: 2, y1: 0, x2: 0, y2: 1, r: 0.1 })),
    { x0: -0.1, y0: -0.1, x1: 2.1, y1: 1.1 });
  assert.deepStrictEqual(plain(g.ecoBBox({ t: 'r', x: 1, y: 2, hw: 0.5, hh: 0.25 })),
    { x0: 0.5, y0: 1.75, x1: 1.5, y1: 2.25 });
  assert.deepStrictEqual(plain(g.ecoBBox({ t: 'p', pts: [[0, 0], [2, 0], [1, 3]] })),
    { x0: 0, y0: 0, x1: 2, y1: 3 });
});

console.log('\n基础距离');

test('ecoDistPointSeg：垂足在段内、越过端点、退化成点', () => {
  near(g.ecoDistPointSeg(1, 2, 0, 0, 2, 0), 2);
  near(g.ecoDistPointSeg(4, 0, 0, 0, 2, 0), 2, '越过右端');
  near(g.ecoDistPointSeg(-1, 0, 0, 0, 2, 0), 1, '越过左端');
  near(g.ecoDistPointSeg(3, 4, 0, 0, 0, 0), 5, '零长线段');
});

test('ecoDistSegSeg：平行、相交、共线重叠、端点接触', () => {
  near(g.ecoDistSegSeg(0, 0, 2, 0, 0, 1, 2, 1), 1, '平行');
  near(g.ecoDistSegSeg(0, 0, 2, 2, 0, 2, 2, 0), 0, '相交');
  near(g.ecoDistSegSeg(0, 0, 2, 0, 1, 0, 3, 0), 0, '共线重叠');
  near(g.ecoDistSegSeg(0, 0, 2, 0, 2, 0, 2, 5), 0, '端点接触');
  near(g.ecoDistSegSeg(0, 0, 1, 0, 3, 0, 4, 0), 2, '共线不重叠');
  near(g.ecoDistSegSeg(0, 0, 1, 0, 1.5, 0, 1.5, 2), 0.5, 'T 形不接触');
});

test('ecoPointInPoly / ecoPointInRect：内、外、边界', () => {
  const sq = [[0, 0], [2, 0], [2, 2], [0, 2]];
  assert.strictEqual(g.ecoPointInPoly(1, 1, sq), true);
  assert.strictEqual(g.ecoPointInPoly(3, 1, sq), false);
  assert.strictEqual(g.ecoPointInPoly(0.5, -0.5, sq), false);
  // 恰在边界上的点在射线法里结果不确定，引擎不依赖它：边界上的间隙由"点到边距离 = 0"给出。
  assert.strictEqual(g.ecoPointInRect(1, 1, { x0: 0, y0: 0, x1: 2, y1: 2 }), true);
  assert.strictEqual(g.ecoPointInRect(2, 2, { x0: 0, y0: 0, x1: 2, y1: 2 }), true, '边界算内');
  assert.strictEqual(g.ecoPointInRect(2.01, 2, { x0: 0, y0: 0, x1: 2, y1: 2 }), false);
});

console.log('\n间隙');

test('ecoGap：圆-圆、胶囊-胶囊、圆-胶囊，重叠为负', () => {
  near(g.ecoGap({ t: 'c', x: 0, y: 0, r: 0.5 }, { t: 'c', x: 2, y: 0, r: 0.25 }), 1.25);
  near(g.ecoGap({ t: 'c', x: 0, y: 0, r: 0.5 }, { t: 'c', x: 0.6, y: 0, r: 0.25 }), -0.15, '重叠');
  near(g.ecoGap({ t: 's', x1: 0, y1: 0, x2: 2, y2: 0, r: 0.1 }, { t: 's', x1: 0, y1: 1, x2: 2, y2: 1, r: 0.1 }), 0.8);
  near(g.ecoGap({ t: 'c', x: 1, y: 0.5, r: 0.2 }, { t: 's', x1: 0, y1: 0, x2: 2, y2: 0, r: 0.1 }), 0.2);
});

test('ecoGap：圆-矩形（点在矩形内为负）、胶囊-矩形', () => {
  const rc = { t: 'r', x: 0, y: 0, hw: 1, hh: 0.5 };
  near(g.ecoGap({ t: 'c', x: 2, y: 0, r: 0.2 }, rc), 0.8);
  near(g.ecoGap({ t: 'c', x: 1.5, y: 0.5, r: 0.2 }, rc), 0.3, '斜对角');
  near(g.ecoGap({ t: 'c', x: 0.5, y: 0, r: 0.2 }, rc), -0.2, '圆心在矩形内');
  near(g.ecoGap({ t: 's', x1: -3, y1: 0, x2: 3, y2: 0, r: 0.1 }, rc), -0.1, '线段穿过矩形');
  near(g.ecoGap({ t: 's', x1: -3, y1: 1, x2: 3, y2: 1, r: 0.1 }, rc), 0.4);
});

test('ecoGap：圆-多边形（点在多边形内为负）、胶囊-多边形', () => {
  const poly = { t: 'p', pts: [[0, 0], [2, 0], [2, 2], [0, 2]] };
  near(g.ecoGap({ t: 'c', x: 3, y: 1, r: 0.2 }, poly), 0.8);
  near(g.ecoGap({ t: 'c', x: 1, y: 1, r: 0.2 }, poly), -0.2, '圆心在多边形内');
  near(g.ecoGap({ t: 's', x1: -1, y1: 1, x2: 3, y2: 1, r: 0.1 }, poly), -0.1, '线段穿过');
  near(g.ecoGap({ t: 's', x1: -1, y1: 3, x2: 3, y2: 3, r: 0.1 }, poly), 0.9);
});

test('ecoGap：矩形-矩形、矩形-多边形、多边形-多边形', () => {
  near(g.ecoGap({ t: 'r', x: 0, y: 0, hw: 1, hh: 1 }, { t: 'r', x: 3, y: 0, hw: 0.5, hh: 0.5 }), 1.5);
  near(g.ecoGap({ t: 'r', x: 0, y: 0, hw: 1, hh: 1 }, { t: 'r', x: 1.5, y: 1.5, hw: 1, hh: 1 }), 0, '角接触');
  const poly = { t: 'p', pts: [[5, 5], [7, 5], [7, 7], [5, 7]] };
  near(g.ecoGap({ t: 'r', x: 0, y: 0, hw: 1, hh: 1 }, poly), Math.sqrt(4 * 4 + 4 * 4));
  const poly2 = { t: 'p', pts: [[0, 0], [10, 0], [10, 10], [0, 10]] };
  near(g.ecoGap(poly, poly2), 0, '包含');
});

test('ecoGap 对所有形状组合对称', () => {
  const shapes = [
    { t: 'c', x: 0.3, y: 0.2, r: 0.25 },
    { t: 's', x1: -1, y1: 0.5, x2: 1.5, y2: 0.1, r: 0.1 },
    { t: 'r', x: 0.2, y: 0.1, hw: 0.6, hh: 0.3 },
    { t: 'p', pts: [[0, 0], [2, 0], [2.5, 1], [1, 1.6], [-0.5, 1]] }
  ];
  for (const a of shapes) {
    for (const b of shapes) {
      near(g.ecoGap(a, b), g.ecoGap(b, a), a.t + '-' + b.t);
    }
  }
});

console.log('\n线段与矩形边界');

test('ecoSegRectCross：两端都在外，穿过左右两条边', () => {
  const r = g.ecoSegRectCross(-1, 1, 3, 1, { x0: 0, y0: 0, x1: 2, y1: 2 });
  assert.deepStrictEqual(plain(r), { ts: [0.25, 0.75], inA: false, inB: false });
});

test('ecoSegRectCross：两端都在内 -> 没有交点', () => {
  const r = g.ecoSegRectCross(0.5, 0.5, 1.5, 1.5, { x0: 0, y0: 0, x1: 2, y1: 2 });
  assert.deepStrictEqual(plain(r), { ts: [], inA: true, inB: true });
});

test('ecoSegRectCross：一端在内 -> 一个交点', () => {
  const r = g.ecoSegRectCross(1, 1, 5, 1, { x0: 0, y0: 0, x1: 2, y1: 2 });
  assert.deepStrictEqual(plain(r), { ts: [0.25], inA: true, inB: false });
});

test('ecoSegRectCross：擦过角点 -> 交点去重；完全在外 -> 空', () => {
  const corner = g.ecoSegRectCross(-1, 1, 1, 3, { x0: 0, y0: 0, x1: 2, y1: 2 });
  assert.deepStrictEqual(plain(corner.ts), [0.5], '过 (0,2) 角点只算一次');
  const outside = g.ecoSegRectCross(-3, -3, -1, -1, { x0: 0, y0: 0, x1: 2, y1: 2 });
  assert.deepStrictEqual(plain(outside), { ts: [], inA: false, inB: false });
});

test('ecoSegRectCross：端点恰在边界上不算交点', () => {
  const r = g.ecoSegRectCross(2, 1, 4, 1, { x0: 0, y0: 0, x1: 2, y1: 2 });
  assert.deepStrictEqual(plain(r), { ts: [], inA: true, inB: false });
});

console.log('\n空间哈希');

test('ecoHashNew：插入、查询不漏不重、删除', () => {
  const h = g.ecoHashNew(1);
  h.insert('a', { t: 'c', x: 0.5, y: 0.5, r: 0.2 });
  h.insert('b', { t: 's', x1: 2.2, y1: 0, x2: 3.8, y2: 0, r: 0.1 });
  h.insert('c', { t: 'p', pts: [[-5, -5], [5, -5], [5, 5], [-5, 5]] });
  assert.strictEqual(h.size(), 3);
  assert.deepStrictEqual(plain(h.keys().sort()), ['a', 'b', 'c']);
  const hit = plain(h.query({ x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 }).map((e) => e.key).sort());
  assert.deepStrictEqual(hit, ['a', 'c'], '小圆与大多边形都命中');
  const far = plain(h.query({ x0: 20, y0: 20, x1: 21, y1: 21 }).map((e) => e.key));
  assert.deepStrictEqual(far, []);
  assert.strictEqual(h.remove('c'), true);
  assert.strictEqual(h.remove('c'), false);
  assert.deepStrictEqual(plain(h.query({ x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 }).map((e) => e.key)), ['a']);
  assert.strictEqual(h.get('b').shape.t, 's');
  assert.strictEqual(h.get('c'), null);
});

test('ecoHashNew：查询不漏（包围盒相交的都在结果里），且不多到超过一格（随机 300 个形状）', () => {
  const CELL = 0.7;
  const h = g.ecoHashNew(CELL);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const shapes = [];
  for (let i = 0; i < 300; i++) {
    const x = rnd() * 20 - 10, y = rnd() * 20 - 10, r = 0.05 + rnd() * 0.6;
    const s = { t: 'c', x: x, y: y, r: r };
    shapes.push(s);
    h.insert('k' + i, s);
  }
  const overlap = (a, b) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
  for (let q = 0; q < 40; q++) {
    const x = rnd() * 20 - 10, y = rnd() * 20 - 10, hw = 0.1 + rnd(), hh = 0.1 + rnd();
    const bb = { x0: x - hw, y0: y - hh, x1: x + hw, y1: y + hh };
    const got = plain(h.query(bb).map((e) => e.key));
    shapes.forEach((s, i) => {
      if (overlap(g.ecoBBox(s), bb)) { assert.ok(got.indexOf('k' + i) >= 0, 'query #' + q + ' 漏了 k' + i); }
    });
    // 哈希按格返回候选：多出来的只可能是与查询框相差不超过一格的形状，调用方再精确过滤。
    const pad = CELL + 1e-9;
    const grown = { x0: bb.x0 - pad, y0: bb.y0 - pad, x1: bb.x1 + pad, y1: bb.y1 + pad };
    got.forEach((k) => {
      const s = shapes[Number(k.slice(1))];
      assert.ok(overlap(g.ecoBBox(s), grown), 'query #' + q + ' 多返回了离得很远的 ' + k);
    });
  }
});

console.log('\n' + passed + ' passed');
