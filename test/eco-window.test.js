'use strict';
/* eco-window.js 单测：窗口、分类、切割、接触、网络分组、窗口内连通图。
 * 运行：node test\eco-window.test.js   （退出码 0 即通过）
 */
const assert = require('assert');
const { loadEco, plain } = require('./eco-harness.js');

const w = loadEco(['eco-geom.js', 'eco-window.js']);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}
function near(a, b, label) {
  assert.ok(Math.abs(a - b) < 1e-9, (label || '') + ' expected ' + b + ', got ' + a);
}

/* ---------------- 合成板的小工具 ---------------- */

function board(o) {
  return {
    layers: o.layers || [1, 2],
    pads: o.pads || [], vias: o.vias || [], segs: o.segs || [], pours: o.pours || []
  };
}
function pad(id, x, y, net, layer, extra) {
  return Object.assign({ id: id, x: x, y: y, r: 0.25, net: net, comp: 'U1', layer: layer, shape: 'circle' }, extra || {});
}
function seg(id, net, layer, x1, y1, x2, y2, width) {
  return { id: id, net: net, layer: layer, x1: x1, y1: y1, x2: x2, y2: y2, w: width === undefined ? 0.2 : width };
}
function via(id, x, y, net, r) {
  return { id: id, x: x, y: y, r: r === undefined ? 0.3 : r, drill: 0.15, net: net };
}
function emptyGraph() {
  return { ports: [], pads: [], vias: [], removedSegs: [], removedVias: [], cuts: [], blocks: [], lockedSegs: [], dangling: [] };
}

const W = { x0: 0, y0: 0, x1: 2, y1: 2 };          // 分类与切割用例的窗口
const WIN = { x0: -1, y0: -1, x1: 1, y1: 1 };     // 连通图用例的窗口

console.log('窗口');

test('ecoWindowOf：包围盒外扩 margin，四个值取整到 0.01 mm 且方向向外', () => {
  const shapes = [
    { t: 'c', x: 1, y: 2, r: 0.5 },
    { t: 's', x1: 0, y1: 0, x2: 3, y2: 1, r: 0.1 },
    { t: 'r', x: 5, y: 5, hw: 0.25, hh: 0.5 }
  ];
  // 包围盒 x: -0.1..5.25，y: -0.1..5.5；外扩 0.3
  assert.deepStrictEqual(plain(w.ecoWindowOf(shapes, 0.3)), { x0: -0.4, y0: -0.4, x1: 5.55, y1: 5.8 });
  // 向外取整：0.124 的下界 -0.124 -> -0.13（向内取整会得到 -0.12，窗口比铜皮还小）
  assert.deepStrictEqual(plain(w.ecoWindowOf([{ t: 'c', x: 0, y: 0, r: 0.124 }], 0)), { x0: -0.13, y0: -0.13, x1: 0.13, y1: 0.13 });
  assert.deepStrictEqual(plain(w.ecoWindowOf([{ t: 'c', x: 0, y: 0, r: 0.124 }], 0.004)), { x0: -0.13, y0: -0.13, x1: 0.13, y1: 0.13 });
  assert.deepStrictEqual(plain(w.ecoWindowOf([{ t: 'p', pts: [[0, 0], [2, 0], [1, 3]] }], 1)), { x0: -1, y0: -1, x1: 3, y1: 4 });
  // 窗口必须包住计划铜皮：任意 margin 下窗口都不小于包围盒
  for (const margin of [0, 0.001, 0.004, 0.3, 3]) {
    const win = w.ecoWindowOf([{ t: 'c', x: 0.1234, y: -0.5678, r: 0.124 }], margin);
    assert.ok(win.x0 <= 0.1234 - 0.124 - margin + 1e-12 && win.x1 >= 0.1234 + 0.124 + margin - 1e-12, 'margin=' + margin);
    assert.ok(win.y0 <= -0.5678 - 0.124 - margin + 1e-12 && win.y1 >= -0.5678 + 0.124 + margin - 1e-12, 'margin=' + margin);
  }
});

test('ecoWindowOf：空数组返回 null；取整后落在 -0 的值归一成 0', () => {
  assert.strictEqual(w.ecoWindowOf([], 3), null);
  assert.strictEqual(w.ecoWindowOf(null, 3), null);
  const win = w.ecoWindowOf([{ t: 'c', x: -0, y: -0, r: 0 }], 0);
  assert.ok(Object.is(win.x0, 0) && Object.is(win.y0, 0) && Object.is(win.x1, 0) && Object.is(win.y1, 0),
    'x0=' + win.x0 + ' y0=' + win.y0);
});

console.log('\n分类');

test('ecoClassify：inside / outside / crossing 各一例（四种图元都覆盖）', () => {
  const b = board({
    pads: [pad('in', 1, 1, 'A', 1), pad('out', 5, 1, 'A', 1)],
    vias: [via('x', 0, 1, 'A', 0.25)],
    segs: [seg('in', 'A', 1, 0.5, 0.5, 1.5, 1.5), seg('out', 'A', 1, 4, 4, 6, 6), seg('x', 'A', 1, -1, 1.5, 3, 1.5)],
    pours: [
      { id: 'in', net: 'A', layer: 1, pts: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] },
      { id: 'out', net: 'A', layer: 1, pts: [[4, 4], [5, 4], [5, 5], [4, 5]] }
    ]
  });
  assert.deepStrictEqual(plain(w.ecoClassify(b, W)), {
    pin: 'inside', pout: 'outside', vx: 'crossing',
    sin: 'inside', sout: 'outside', sx: 'crossing',
    gin: 'inside', gout: 'outside'
  });
});

test('ecoClassify：恰好贴在边界上 —— 外侧贴边算 outside，内侧贴边算 inside', () => {
  const b = board({
    pads: [pad('out', 2.25, 1, 'A', 1), pad('in', 1.75, 1, 'A', 1)],          // r = 0.25
    vias: [via('out', 2.25, 0.5, 'A', 0.25), via('in', 1.75, 0.5, 'A', 0.25)],
    // stouch：中心线在 x = 2.1，半宽 0.1，包围盒左缘恰在 x = 2
    segs: [seg('touch', 'A', 1, 2.1, 0.5, 2.1, 1.5), seg('in', 'A', 1, 0.1, 1, 1.9, 1), seg('onedge', 'A', 1, 2, 0.5, 2, 1.5, 0)],
    pours: [{ id: 'touch', net: 'A', layer: 1, pts: [[2, 1.5], [3, 1.5], [3, 1.9], [2, 1.9]] }]
  });
  // sonedge 是零宽线段、恰在边界 x = 2 上：inside 与 outside 同时成立，先判 inside
  //（与"边界算窗口内"的 ecoPointInRect 一致）
  assert.deepStrictEqual(plain(w.ecoClassify(b, W)), {
    pout: 'outside', pin: 'inside', vout: 'outside', vin: 'inside',
    stouch: 'outside', sin: 'inside', sonedge: 'inside', gtouch: 'outside'
  });
});

console.log('\n切割');

test('ecoCutSeg：两端在外、穿过窗口 → 两段保留、一段拆掉、两个端口且法线朝外', () => {
  const r = plain(w.ecoCutSeg(seg('s', 'A', 1, -1, 1, 3, 1), W));
  assert.deepStrictEqual(r.keep, [
    { net: 'A', layer: 1, w: 0.2, x1: -1, y1: 1, x2: 0, y2: 1 },
    { net: 'A', layer: 1, w: 0.2, x1: 2, y1: 1, x2: 3, y2: 1 }
  ]);
  assert.deepStrictEqual(r.drop, [{ net: 'A', layer: 1, w: 0.2, x1: 0, y1: 1, x2: 2, y2: 1 }]);
  assert.deepStrictEqual(r.ports, [{ x: 0, y: 1, nx: -1, ny: 0 }, { x: 2, y: 1, nx: 1, ny: 0 }]);
});

test('ecoCutSeg：斜穿 → 左边界与上边界各一个端口，法线分别朝左、朝上', () => {
  const r = plain(w.ecoCutSeg(seg('s', 'A', 1, -1, 0, 3, 4), W));
  assert.deepStrictEqual(r.ports, [{ x: 0, y: 1, nx: -1, ny: 0 }, { x: 1, y: 2, nx: 0, ny: 1 }]);
  assert.deepStrictEqual(r.drop, [{ net: 'A', layer: 1, w: 0.2, x1: 0, y1: 1, x2: 1, y2: 2 }]);
  assert.deepStrictEqual(r.keep, [
    { net: 'A', layer: 1, w: 0.2, x1: -1, y1: 0, x2: 0, y2: 1 },
    { net: 'A', layer: 1, w: 0.2, x1: 1, y1: 2, x2: 3, y2: 4 }
  ]);
});

test('ecoCutSeg：保留段的原端点逐位不变，新端点（切点）用 x1 + t·(x2 − x1)', () => {
  const s = seg('s', 'A', 1, -0.7, 0.3, 2.9, 1.1);
  const cr = w.ecoSegRectCross(s.x1, s.y1, s.x2, s.y2, W);
  const r = w.ecoCutSeg(s, W);
  assert.strictEqual(r.keep[0].x1, s.x1);
  assert.strictEqual(r.keep[0].y1, s.y1);
  assert.strictEqual(r.keep[1].x2, s.x2);
  assert.strictEqual(r.keep[1].y2, s.y2);
  assert.strictEqual(r.keep[0].x2, s.x1 + cr.ts[0] * (s.x2 - s.x1));
  assert.strictEqual(r.keep[0].y2, s.y1 + cr.ts[0] * (s.y2 - s.y1));
  assert.strictEqual(r.drop[0].x1, s.x1 + cr.ts[0] * (s.x2 - s.x1));
  assert.strictEqual(r.drop[0].x2, s.x1 + cr.ts[1] * (s.x2 - s.x1));
  assert.strictEqual(r.ports[0].x, r.drop[0].x1);
  assert.strictEqual(r.ports[0].y, r.drop[0].y1);
  assert.strictEqual(r.ports[1].x, r.drop[0].x2);
  near(r.ports[0].x, 0);
  near(r.ports[1].x, 2);
});

test('ecoCutSeg：一端在内 → 一个端口，窗口内那一段拆掉', () => {
  const r = plain(w.ecoCutSeg(seg('s', 'A', 2, 1, 1, 5, 1), W));
  assert.deepStrictEqual(r.keep, [{ net: 'A', layer: 2, w: 0.2, x1: 2, y1: 1, x2: 5, y2: 1 }]);
  assert.deepStrictEqual(r.drop, [{ net: 'A', layer: 2, w: 0.2, x1: 1, y1: 1, x2: 2, y2: 1 }]);
  assert.deepStrictEqual(r.ports, [{ x: 2, y: 1, nx: 1, ny: 0 }]);
  // 竖着从下边界穿出去
  const v = plain(w.ecoCutSeg(seg('s', 'A', 1, 1, 1, 1, -3), W));
  assert.deepStrictEqual(v.ports, [{ x: 1, y: 0, nx: 0, ny: -1 }]);
  assert.deepStrictEqual(v.keep, [{ net: 'A', layer: 1, w: 0.2, x1: 1, y1: 0, x2: 1, y2: -3 }]);
  assert.deepStrictEqual(v.drop, [{ net: 'A', layer: 1, w: 0.2, x1: 1, y1: 1, x2: 1, y2: 0 }]);
});

test('ecoCutSeg：完全在内 → 整条拆掉；完全在外 → 整条保留、原坐标逐位不变', () => {
  const ri = plain(w.ecoCutSeg(seg('s', 'A', 1, 0.5, 0.5, 1.5, 1.5), W));
  assert.deepStrictEqual(ri, {
    keep: [],
    drop: [{ net: 'A', layer: 1, w: 0.2, x1: 0.5, y1: 0.5, x2: 1.5, y2: 1.5 }],
    ports: []
  });
  const outside = seg('s', 'A', 1, -3.3, -2.1, -1.7, -0.9);
  const ro = w.ecoCutSeg(outside, W);
  assert.deepStrictEqual(plain(ro), {
    keep: [{ net: 'A', layer: 1, w: 0.2, x1: -3.3, y1: -2.1, x2: -1.7, y2: -0.9 }],
    drop: [],
    ports: []
  });
  assert.strictEqual(ro.keep[0].x1, outside.x1);
  assert.strictEqual(ro.keep[0].y2, outside.y2);
});

test('ecoCutSeg：擦过角点 → 交点只算一次、法线按 x 边界、线段一点不拆', () => {
  const r = plain(w.ecoCutSeg(seg('s', 'A', 1, -1, 1, 1, 3), W));
  assert.deepStrictEqual(r.ports, [{ x: 0, y: 2, nx: -1, ny: 0 }]);
  assert.deepStrictEqual(r.drop, []);
  assert.deepStrictEqual(r.keep, [
    { net: 'A', layer: 1, w: 0.2, x1: -1, y1: 1, x2: 0, y2: 2 },
    { net: 'A', layer: 1, w: 0.2, x1: 0, y1: 2, x2: 1, y2: 3 }
  ]);
  // 贴着下边界走：边界算窗口内，中间那段拆掉；两个切点都在角上，法线取左右
  const e = plain(w.ecoCutSeg(seg('s', 'A', 1, -1, 0, 3, 0), W));
  assert.deepStrictEqual(e.ports, [{ x: 0, y: 0, nx: -1, ny: 0 }, { x: 2, y: 0, nx: 1, ny: 0 }]);
  assert.deepStrictEqual(e.drop, [{ net: 'A', layer: 1, w: 0.2, x1: 0, y1: 0, x2: 2, y2: 0 }]);
  assert.strictEqual(e.keep.length, 2);
});

test('ecoCutSeg：端点恰在边界上且整条在外 → 不切；包围盒蹭到窗口但中心线没进窗口 → 不切', () => {
  const onEdge = plain(w.ecoCutSeg(seg('s', 'A', 1, 2, 1, 4, 1), W));
  assert.deepStrictEqual(onEdge, {
    keep: [{ net: 'A', layer: 1, w: 0.2, x1: 2, y1: 1, x2: 4, y2: 1 }],
    drop: [],
    ports: []
  });
  const near = plain(w.ecoCutSeg(seg('s', 'A', 1, -1, 2.05, 3, 2.05), W));   // 中心线在上边界外 0.05
  assert.strictEqual(near.keep.length, 1);
  assert.deepStrictEqual(near.drop, []);
  assert.deepStrictEqual(near.ports, []);
});

console.log('\n接触');

const TRACE = { t: 's', x1: 0, y1: 0, x2: 2, y2: 0, r: 0.1 };
const RECT = { t: 'r', x: 0, y: 0, hw: 0.5, hh: 0.25 };

test('ecoTouch：同层且间隙 ≤ 1e-6 才算接触', () => {
  assert.strictEqual(w.ecoTouch({ t: 'c', x: 1, y: 0.2, r: 0.2 }, TRACE, [1], [1]), true, '压在走线上');
  assert.strictEqual(w.ecoTouch({ t: 'c', x: 1, y: 0.3, r: 0.2 }, TRACE, [1], [1]), true, '恰好贴边（间隙 0）');
  assert.strictEqual(w.ecoTouch({ t: 'c', x: 1, y: 0.3 + 2e-6, r: 0.2 }, TRACE, [1], [1]), false, '差 2e-6');
  assert.strictEqual(w.ecoTouch({ t: 'c', x: 1, y: 0.2, r: 0.2 }, TRACE, [1], [1, 2]), true, '走线在两层');
  assert.strictEqual(w.ecoTouch({ t: 'c', x: 1, y: 0.2, r: 0.2 }, TRACE, [1, 3], [2, 3]), true, '有一个公共层');
});

test('ecoTouch：没有公共层 → 不接触；通孔（null）与任意层接触', () => {
  const c = { t: 'c', x: 1, y: 0, r: 0.2 };
  assert.strictEqual(w.ecoTouch(c, TRACE, [1], [2]), false, '不同层');
  assert.strictEqual(w.ecoTouch(c, TRACE, [1], []), false, '空层数组');
  assert.strictEqual(w.ecoTouch(c, TRACE, null, [2]), true, 'a 是通孔');
  assert.strictEqual(w.ecoTouch(c, TRACE, [1], null), true, 'b 是通孔');
  assert.strictEqual(w.ecoTouch(c, TRACE, null, null), true);
});

test('ecoTouch：矩形焊盘与走线接触（端点压在焊盘边、离 0.05 mm）', () => {
  assert.strictEqual(w.ecoTouch(RECT, { t: 's', x1: 0.5, y1: 0, x2: 2, y2: 0, r: 0.1 }, [1], [1]), true, '端点压在边上');
  assert.strictEqual(w.ecoTouch(RECT, { t: 's', x1: 0, y1: 0.35, x2: 2, y2: 0.35, r: 0.1 }, [1], [1]), true, '间隙 0');
  assert.strictEqual(w.ecoTouch(RECT, { t: 's', x1: 0, y1: 0.4, x2: 2, y2: 0.4, r: 0.1 }, [1], [1]), false, '间隙 0.05');
  assert.strictEqual(w.ecoTouch(RECT, { t: 's', x1: 0, y1: 0.35, x2: 2, y2: 0.35, r: 0.1 }, [1], [2]), false, '不同层');
});

console.log('\n网络分组');

test('ecoNetGroups：一条走线 + 两个焊盘连成一组', () => {
  const b = board({ pads: [pad('1', 0, 0, 'A', 1), pad('2', 2, 0, 'A', 1)], segs: [seg('1', 'A', 1, 0, 0, 2, 0)] });
  assert.deepStrictEqual(plain(w.ecoNetGroups(b, ['A'])), { A: { p1: 0, p2: 0, s1: 0 } });
});

test('ecoNetGroups：两个不相连的同网络焊盘是两组', () => {
  const b = board({ pads: [pad('1', 0, 0, 'A', 1), pad('2', 5, 0, 'A', 1)] });
  assert.deepStrictEqual(plain(w.ecoNetGroups(b, ['A'])), { A: { p1: 0, p2: 1 } });
});

test('ecoNetGroups：不同层的两条线端点重合也不连通；经过孔换层后连通', () => {
  const b = board({ segs: [seg('1', 'A', 1, 0, 0, 1, 0), seg('2', 'A', 2, 1, 0, 2, 0)] });
  assert.deepStrictEqual(plain(w.ecoNetGroups(b, ['A'])), { A: { s1: 0, s2: 1 } });
  b.vias.push(via('1', 1, 0, 'A'));
  assert.deepStrictEqual(plain(w.ecoNetGroups(b, ['A'])), { A: { s1: 0, s2: 0, v1: 0 } });
  // 通孔焊盘（layer: null）同样把两层连起来；SMD 焊盘只在自己那层
  const thru = board({ pads: [pad('1', 1, 0, 'A', null)], segs: [seg('1', 'A', 1, 0, 0, 1, 0), seg('2', 'A', 2, 1, 0, 2, 0)] });
  assert.deepStrictEqual(plain(w.ecoNetGroups(thru, ['A'])), { A: { p1: 0, s1: 0, s2: 0 } });
  const smd = board({ pads: [pad('1', 1, 0, 'A', 1)], segs: [seg('1', 'A', 1, 0, 0, 1, 0), seg('2', 'A', 2, 1, 0, 2, 0)] });
  assert.deepStrictEqual(plain(w.ecoNetGroups(smd, ['A'])), { A: { p1: 0, s1: 0, s2: 1 } });
});

test('ecoNetGroups：铺铜与同网络走线接触算连通；异层铺铜不算', () => {
  const pour = { id: '1', net: 'A', layer: 1, pts: [[0, 0], [2, 0], [2, 2], [0, 2]] };
  const b = board({
    pours: [pour],
    segs: [seg('1', 'A', 1, 3, 1, 5, 1), seg('2', 'A', 1, 1, 1, 3, 1), seg('3', 'A', 1, 3, 1.5, 5, 1.5)]
  });
  // s2 穿过铺铜右边界，s1 接在 s2 的端点上；s3 悬空
  assert.deepStrictEqual(plain(w.ecoNetGroups(b, ['A'])), { A: { g1: 0, s1: 0, s2: 0, s3: 1 } });
  const c = board({ pours: [Object.assign({}, pour, { layer: 2 })], segs: [seg('1', 'A', 1, 1, 1, 3, 1)] });
  assert.deepStrictEqual(plain(w.ecoNetGroups(c, ['A'])), { A: { g1: 0, s1: 1 } });
});

test('ecoNetGroups：组号按 key 字典序从 0 递增（与 board 里的出现顺序无关）', () => {
  const b = board({
    segs: [seg('2', 'A', 1, 5, 5, 8, 5), seg('1', 'A', 1, 0, 0, 3, 0)],
    pads: [pad('2', 0, 0, 'A', 1), pad('1', 8, 5, 'A', 1), pad('10', 3, 0, 'A', 1)],
    vias: [via('1', 5, 5, 'A')]
  });
  const g = plain(w.ecoNetGroups(b, ['A']));
  // 字典序 p1 < p10 < p2 < s1 < s2 < v1：{p1, s2, v1} 先出现 -> 0，{p10, p2, s1} -> 1
  assert.deepStrictEqual(g, { A: { p1: 0, p10: 1, p2: 1, s1: 1, s2: 0, v1: 0 } });
  assert.deepStrictEqual(Object.keys(g.A), ['p1', 'p10', 'p2', 's1', 's2', 'v1']);
});

test('ecoNetGroups：只给 nets 里的网络；无网络（\'\'）不处理；异网图元贴在一起也不合并', () => {
  const b = board({
    pads: [pad('1', 0, 0, 'A', 1), pad('2', 0, 0, 'B', 1), pad('3', 1, 0, '', 1)],
    segs: [seg('1', 'B', 1, 0, 0, 2, 0)]
  });
  const g = plain(w.ecoNetGroups(b, ['B', '', 'A', 'B']));
  assert.deepStrictEqual(Object.keys(g), ['B', 'A']);
  assert.deepStrictEqual(g, { B: { p2: 0, s1: 0 }, A: { p1: 0 } });
  assert.deepStrictEqual(plain(w.ecoNetGroups(b, ['NOPE'])), { NOPE: {} });
});

test('ecoNetGroups：上千个图元的网络一次分完（哈希候选 + 精确判定）', () => {
  const pads = [], segs = [];
  const N = 40;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      pads.push(pad(r + '_' + c, c * 0.8, r * 0.8, 'GND', 1, { r: 0.2 }));
      if (c + 1 < N) { segs.push(seg('h' + r + '_' + c, 'GND', 1, c * 0.8, r * 0.8, (c + 1) * 0.8, r * 0.8, 0.15)); }
    }
    segs.push(seg('v' + r, 'GND', 1, 0, r * 0.8, 0, (r + 1) * 0.8, 0.15));   // 把相邻两行串起来
  }
  segs.push(seg('stub1', 'GND', 1, 100, 100, 101, 100));
  segs.push(seg('stub2', 'GND', 1, 101, 100, 102, 100));
  const g = w.ecoNetGroups(board({ pads: pads, segs: segs }), ['GND']);
  assert.strictEqual(Object.keys(g.GND).length, pads.length + segs.length);
  assert.strictEqual(g.GND.p0_0, 0);
  assert.strictEqual(g.GND.p39_39, 0);
  assert.strictEqual(g.GND.sstub1, 1);   // key = 's' + seg.id
  assert.strictEqual(g.GND.sstub2, 1);
});

console.log('\n窗口内连通图');

test('ecoInsideGraph：一条一端在窗口内的跨窗口走线 → 一个端口、一条 cut，块里只有 1 个端子（不成块）', () => {
  const s = seg('1', 'A', 1, -2, 0, 0.5, 0);
  const g = plain(w.ecoInsideGraph(board({ segs: [s] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.ports, [{ kind: 'port', x: -1, y: 0, r: 0.1, layer: 1, net: 'A', segId: '1', nx: -1, ny: 0 }]);
  assert.deepStrictEqual(g.cuts, [{
    seg: s,
    keep: [{ net: 'A', layer: 1, w: 0.2, x1: -2, y1: 0, x2: -1, y2: 0 }],
    drop: [{ net: 'A', layer: 1, w: 0.2, x1: -1, y1: 0, x2: 0.5, y2: 0 }],
    ports: [{ x: -1, y: 0, nx: -1, ny: 0 }]
  }]);
  assert.deepStrictEqual(g.pads, []);
  assert.deepStrictEqual(g.vias, []);
  assert.deepStrictEqual(g.removedSegs, []);
  assert.deepStrictEqual(g.removedVias, []);
  assert.deepStrictEqual(g.blocks, []);
});

test('ecoInsideGraph：两端都在外的跨窗口走线 → 两个端口、一个含两个端子的块', () => {
  const g = plain(w.ecoInsideGraph(board({ segs: [seg('1', 'A', 1, -2, 0, 2, 0)] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.ports.map((p) => [p.x, p.nx, p.ny]), [[-1, -1, 0], [1, 1, 0]]);
  assert.strictEqual(g.cuts.length, 1);
  assert.strictEqual(g.cuts[0].keep.length, 2);
  assert.strictEqual(g.cuts[0].drop.length, 1);
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].terminals, g.ports);
  assert.deepStrictEqual(g.blocks[0].layers, [1]);
});

test('ecoInsideGraph：端口 → 过孔 → 内层跨窗口走线：过孔是端子，两个端口一个块', () => {
  const b = board({
    segs: [seg('top', 'A', 1, -2, 0, 0, 0), seg('in', 'A', 2, 0, 0, 2, 0)],
    vias: [via('1', 0, 0, 'A')]
  });
  const g = plain(w.ecoInsideGraph(b, WIN, ['A'])).A;
  assert.deepStrictEqual(g.ports, [
    { kind: 'port', x: -1, y: 0, r: 0.1, layer: 1, net: 'A', segId: 'top', nx: -1, ny: 0 },
    { kind: 'port', x: 1, y: 0, r: 0.1, layer: 2, net: 'A', segId: 'in', nx: 1, ny: 0 }
  ]);
  assert.deepStrictEqual(g.vias, [{ kind: 'via', x: 0, y: 0, r: 0.3, layer: null, net: 'A', id: '1' }]);
  assert.deepStrictEqual(g.removedVias, []);
  assert.strictEqual(g.cuts.length, 2);
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].terminals, [g.ports[0], g.ports[1], g.vias[0]]);
  assert.deepStrictEqual(g.blocks[0].layers, [1, 2]);
});

test('ecoInsideGraph：窗口内孤立的一段线 → 被拆，不成块', () => {
  const s = seg('1', 'A', 1, -0.5, -0.5, 0.5, 0.5);
  const g = plain(w.ecoInsideGraph(board({ segs: [s] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.removedSegs, [s]);
  assert.deepStrictEqual(g.cuts, []);
  assert.deepStrictEqual(g.blocks, []);
});

test('ecoInsideGraph：同网络的两个焊盘被一条窗口内线段连着 → 一个含两个焊盘的块', () => {
  const p1 = pad('1', -0.5, 0, 'A', 1);
  const p2 = pad('2', 0.5, 0, 'A', 1, { shape: 'rect', hw: 0.3, hh: 0.15 });
  const s = seg('1', 'A', 1, -0.5, 0, 0.5, 0);
  const g = plain(w.ecoInsideGraph(board({ pads: [p1, p2], segs: [s] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.pads, [
    { kind: 'pad', x: -0.5, y: 0, r: 0.25, layer: 1, net: 'A', id: '1' },
    { kind: 'pad', x: 0.5, y: 0, r: 0.15, layer: 1, net: 'A', id: '2' }
  ]);
  assert.deepStrictEqual(g.removedSegs, [s]);
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].terminals, [g.pads[0], g.pads[1]]);
  assert.deepStrictEqual(g.blocks[0].layers, [1]);
});

test('ecoInsideGraph：与保留段接触的过孔是端子；不接触的过孔进 removedVias；跨窗口的过孔是端子', () => {
  const s = seg('1', 'A', 1, -2, 0, -0.5, 0);     // 切点 (-1, 0)；保留段到 (-1, 0) 为止
  const vKeep = via('keep', -0.8, 0, 'A', 0.2);   // 压在保留段的端帽上（x: -1.0..-0.6，仍在窗口内）
  const vFree = via('free', 0.5, 0.5, 'A', 0.2);   // 谁也不碰
  const vEdge = via('edge', 1, -0.5, 'A', 0.2);    // x: 0.8..1.2，伸到窗口外
  const g = plain(w.ecoInsideGraph(board({ segs: [s], vias: [vKeep, vFree, vEdge] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.vias, [
    { kind: 'via', x: -0.8, y: 0, r: 0.2, layer: null, net: 'A', id: 'keep' },
    { kind: 'via', x: 1, y: -0.5, r: 0.2, layer: null, net: 'A', id: 'edge' }
  ]);
  assert.deepStrictEqual(g.removedVias, [vFree]);
  // 端口与 keep 过孔之间原本靠被拆的那一段连着：它们要重新连成一个块；edge 过孔自成一块（1 个端子）
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].terminals, [g.ports[0], g.vias[0]]);
  assert.deepStrictEqual(g.blocks[0].layers, [1]);
});

test('ecoInsideGraph：被拆的过孔不算端子，但仍然把块里的端子连在一起', () => {
  // 焊盘 p1 -- s1 -- 过孔 v -- s2 -- 焊盘 p2，全在窗口内；过孔只碰到两条都会被拆的线
  const b = board({
    pads: [pad('1', -0.6, 0, 'A', 1), pad('2', 0.6, 0, 'A', 1)],
    segs: [seg('1', 'A', 1, -0.6, 0, 0, 0), seg('2', 'A', 1, 0, 0, 0.6, 0)],
    vias: [via('1', 0, 0, 'A', 0.2)]
  });
  const g = plain(w.ecoInsideGraph(b, WIN, ['A'])).A;
  assert.deepStrictEqual(g.vias, []);
  assert.deepStrictEqual(g.removedVias.map((v) => v.id), ['1']);
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].terminals.map((t) => t.kind), ['pad', 'pad']);
  assert.deepStrictEqual(g.blocks[0].layers, [1]);
});

test('ecoInsideGraph：锁定的线段不拆也不切，进 lockedSegs；碰到它的过孔是端子', () => {
  const s = seg('1', 'A', 1, -2, 0, 2, 0);            // 跨窗口
  s.locked = true;
  const inside = seg('2', 'A', 1, -0.5, 0, 0.5, 0);   // 整段在窗口内
  inside.locked = true;
  const free = seg('3', 'A', 1, 0.5, 0.5, 0.9, 0.5);  // 窗口内、会被拆
  const v = via('1', -0.5, 0, 'A', 0.2);              // 只碰锁定线段
  const g = plain(w.ecoInsideGraph(board({ segs: [s, inside, free], vias: [v] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.lockedSegs.map((x) => x.id), ['1', '2']);
  assert.deepStrictEqual(g.removedSegs.map((x) => x.id), ['3']);
  assert.deepStrictEqual(g.cuts, []);
  assert.deepStrictEqual(g.ports, []);
  assert.deepStrictEqual(g.vias.map((x) => x.id), ['1']);
});

test('ecoInsideGraph：不足 2 个端子的被拆图元进 dangling（编排层据此拒绝）', () => {
  const cross = seg('1', 'A', 1, -2, 0, 2, 0);            // 两个端口 -> 一个块
  const stub = seg('2', 'A', 1, 0.5, 0.5, 0.9, 0.5);       // 窗口内、谁也不碰
  const hanging = seg('3', 'A', 1, -0.5, -0.5, 0.5, -0.5); // 挂在过孔上，过孔只碰它
  const v = via('1', 0.5, -0.5, 'A', 0.2);
  const g = plain(w.ecoInsideGraph(board({ segs: [cross, stub, hanging], vias: [v] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.dangling.slice().sort(), ['s2', 's3', 'v1']);
  assert.strictEqual(g.blocks.length, 1, '只有跨窗口那条线成块');
  // 正常网络没有悬空图元
  const ok = plain(w.ecoInsideGraph(board({ segs: [cross] }), WIN, ['A'])).A;
  assert.deepStrictEqual(ok.dangling, []);
});

test('ecoInsideGraph：被拆过孔与端子过孔混排时，悬空判定不受板上顺序影响（形状取自端子本身）', () => {
  const s = seg('s', 'A', 1, -0.9, -0.9, 0.7, 0.5);          // 窗口内
  const vR = via('vR', 0.7, 0.5, 'A', 0.2);                   // 只碰 s -> 被拆
  const vT1 = via('vT1', -0.9, -0.9, 'A', 0.2);               // 伸到窗口外 -> 端子，碰 s
  const vT2 = via('vT2', 1.15, 1.15, 'A', 0.2);               // 伸到窗口外 -> 端子，谁也不碰
  for (const order of [[vR, vT1, vT2], [vT1, vT2, vR], [vT2, vR, vT1]]) {
    const g = plain(w.ecoInsideGraph(board({ segs: [s], vias: order }), WIN, ['A'])).A;
    assert.deepStrictEqual(g.dangling.slice().sort(), ['ss', 'vvR'], 'order ' + order.map((v) => v.id).join(','));
    assert.deepStrictEqual(g.vias.map((v) => v.id).sort(), ['vT1', 'vT2']);
    assert.strictEqual(g.blocks.length, 0, '两个互不相连的端子不成块');
  }
});

test('ecoInsideGraph：块的层 = 被拆线段的层 ∪ 非通孔端子的层', () => {
  const port = seg('1', 'A', 1, -2, 0, 0, 0);       // 跨窗口：端口 (-1, 0)，被拆段在顶层
  const v = via('1', 0, 0, 'A', 0.2);               // 通孔端子
  const p2 = pad('2', 0.2, 0, 'A', 2);              // 底层贴片焊盘，贴着过孔
  const g = plain(w.ecoInsideGraph(board({ segs: [port], vias: [v], pads: [p2] }), WIN, ['A'])).A;
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].layers, [1, 2], '顶层线 + 底层焊盘：跨层');
  // 只有通孔端子时层不变
  const thru = pad('3', 0.2, 0, 'A', null);
  const g2 = plain(w.ecoInsideGraph(board({ segs: [port], vias: [v], pads: [thru] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g2.blocks[0].layers, [1]);
});

test('ecoInsideGraph：锁定的过孔是端子；窗口外的锁定线段不进 lockedSegs', () => {
  const far = seg('1', 'A', 1, 5, 5, 6, 5);
  far.locked = true;
  const v = via('1', 0.5, 0.5, 'A', 0.2);
  v.locked = true;
  const g = plain(w.ecoInsideGraph(board({ segs: [far], vias: [v] }), WIN, ['A'])).A;
  assert.deepStrictEqual(g.lockedSegs, []);
  assert.deepStrictEqual(g.vias.map((x) => x.id), ['1']);
  assert.deepStrictEqual(g.removedVias, []);
});

test('ecoInsideGraph：端子层 —— 通孔焊盘为 null；没有被拆线段的块 layers 取端子层', () => {
  // 两个通孔焊盘直接叠在一起（没有线段）：一个块，layers 为空（通孔没有层）
  const thru = board({ pads: [pad('1', 0, 0, 'A', null), pad('2', 0.2, 0, 'A', null, { shape: 'rect', hw: 0.3, hh: 0.2 })] });
  const g = plain(w.ecoInsideGraph(thru, WIN, ['A'])).A;
  assert.deepStrictEqual(g.pads, [
    { kind: 'pad', x: 0, y: 0, r: 0.25, layer: null, net: 'A', id: '1' },
    { kind: 'pad', x: 0.2, y: 0, r: 0.2, layer: null, net: 'A', id: '2' }
  ]);
  assert.strictEqual(g.blocks.length, 1);
  assert.deepStrictEqual(g.blocks[0].terminals, g.pads);
  assert.deepStrictEqual(g.blocks[0].layers, []);
  // 通孔焊盘 + 第 2 层的 SMD 焊盘直接接触：layers = [2]
  const mixed = board({ pads: [pad('1', 0, 0, 'A', null), pad('2', 0.2, 0, 'A', 2)] });
  assert.deepStrictEqual(plain(w.ecoInsideGraph(mixed, WIN, ['A'])).A.blocks[0].layers, [2]);
});

test('ecoInsideGraph：跨窗口的焊盘也是端子；两个互不相连的块按第一个端子排序', () => {
  const b = board({
    pads: [pad('edge', 1, 0.5, 'A', 1, { r: 0.2 }), pad('2', 0.6, -0.5, 'A', 1)],
    segs: [seg('r', 'A', 1, 2, -0.5, 0.6, -0.5), seg('l', 'A', 1, -2, 0.5, -0.6, 0.5)],
    vias: [via('1', -0.6, 0.5, 'A', 0.2)]
  });
  const g = plain(w.ecoInsideGraph(b, WIN, ['A'])).A;
  assert.deepStrictEqual(g.pads.map((p) => p.id), ['edge', '2']);
  assert.deepStrictEqual(g.ports.map((p) => p.segId), ['r', 'l']);
  assert.deepStrictEqual(g.vias.map((v) => v.id), ['1']);
  assert.strictEqual(g.blocks.length, 2);
  // 块 0：端口 r（右侧，x = 1）与焊盘 2；块 1：端口 l（x = -1）与过孔 1
  assert.deepStrictEqual(g.blocks[0].terminals.map((t) => t.kind + ':' + (t.id || t.segId)), ['port:r', 'pad:2']);
  assert.deepStrictEqual(g.blocks[1].terminals.map((t) => t.kind + ':' + (t.id || t.segId)), ['port:l', 'via:1']);
  assert.deepStrictEqual(g.blocks[0].layers, [1]);
  assert.deepStrictEqual(g.blocks[1].layers, [1]);
});

test('ecoInsideGraph：只处理 victimNets；窗口外的同网络图元不出现；不在窗口里的牺牲者网络得到空结构', () => {
  const b = board({
    pads: [pad('1', 0, 0, 'B', 1), pad('2', 5, 0, 'A', 1)],
    segs: [seg('1', 'A', 1, 3, 0, 6, 0), seg('2', 'B', 1, -2, 0, 2, 0)]
  });
  const g = plain(w.ecoInsideGraph(b, WIN, ['B', 'C', 'B']));
  assert.deepStrictEqual(Object.keys(g), ['B', 'C']);
  assert.deepStrictEqual(g.C, emptyGraph());
  assert.deepStrictEqual(g.B.pads.map((p) => p.id), ['1']);
  assert.strictEqual(g.B.ports.length, 2);
  assert.strictEqual(g.B.blocks.length, 1);
  // 省略 victimNets：取窗口里出现过的网络（A 只在窗口外，不出现）
  assert.deepStrictEqual(Object.keys(plain(w.ecoInsideGraph(b, WIN))), ['B']);
});

test('ecoInsideGraph：同样的输入两次结果逐位相同', () => {
  const b = board({
    pads: [pad('1', -0.5, 0, 'A', 1), pad('2', 0.5, 0.5, 'A', 2)],
    segs: [seg('1', 'A', 1, -2, 0, -0.5, 0), seg('2', 'A', 2, 0.5, 0.5, 2, 0.5)],
    vias: [via('1', 0, 0.25, 'A', 0.2)]
  });
  assert.deepStrictEqual(plain(w.ecoInsideGraph(b, WIN, ['A'])), plain(w.ecoInsideGraph(b, WIN, ['A'])));
});

console.log('\n' + passed + ' passed');
