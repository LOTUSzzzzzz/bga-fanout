'use strict';
/* eco-verify.js 单测：窗口内间距、窗口外零改动、连通性、新增图元不越界。
 * 运行：node test\eco-verify.test.js   （退出码 0 即通过）
 */
const assert = require('assert');
const { loadEco, plain } = require('./eco-harness.js');

const v = loadEco(['eco-geom.js', 'eco-verify.js']);

const WIN = { x0: 0, y0: 0, x1: 10, y1: 10 };
const RULES = { clearance: 0.15 };

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}
function near(a, b, label) {
  assert.ok(Math.abs(a - b) < 1e-9, (label || '') + ' expected ' + b + ', got ' + a);
}

function board(extra) {
  return Object.assign({ layers: [1, 2], pads: [], vias: [], segs: [], pours: [] }, extra || {});
}
function seg(id, net, layer, x1, y1, x2, y2, w) {
  return { id: id, net: net, layer: layer, x1: x1, y1: y1, x2: x2, y2: y2, w: w === undefined ? 0.1 : w };
}
function via(id, net, x, y, r) {
  return { id: id, net: net, x: x, y: y, r: r === undefined ? 0.15 : r, drill: 0.1 };
}
function pad(id, net, layer, x, y, extra) {
  return Object.assign({ id: id, net: net, comp: 'U1', layer: layer, x: x, y: y, r: 0.15, shape: 'circle' }, extra || {});
}
function pour(id, net, layer, pts) {
  return { id: id, net: net, layer: layer, pts: pts };
}
function clone(o) {
  return JSON.parse(JSON.stringify(o));
}
function pairs(list) {
  return plain(list.map(function (x) { return x.a + '|' + x.b; }));
}

// 一条违例：key、layer、required 必须严格相等，gap 允许浮点误差。
function assertViolation(list, a, b, layer, gap, required) {
  assert.strictEqual(list.length, 1, '应当只有一条违例，实际 ' + JSON.stringify(plain(list)));
  assert.strictEqual(list[0].a, a);
  assert.strictEqual(list[0].b, b);
  assert.strictEqual(list[0].layer, layer);
  assert.strictEqual(list[0].required, required);
  near(list[0].gap, gap, a + '/' + b + ' gap');
}

/* ---------------- 窗口内间距 ---------------- */

console.log('窗口内间距（ecoVerifyDrc）');

test('窗口内两条异网线段间距不足 -> 一条违例（key / layer / gap / required 都对）', () => {
  // 骨架相距 0.375，线宽 0.25 -> 边缘间隙 0.125 < 0.15
  const b = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 1, 2, 2.375, 8, 2.375, 0.25)] });
  assertViolation(v.ecoVerifyDrc(b, WIN, RULES, {}), 's1', 's2', 1, 0.125, 0.15);
});

test('间距够 -> []；恰好等于要求也不算违例（1e-6 容差）', () => {
  const ok = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 1, 2, 2.5, 8, 2.5, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(ok, WIN, RULES, {})), [], '间隙 0.25');
  const exact = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 1, 2, 2.375, 8, 2.375, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(exact, WIN, { clearance: 0.125 }, {})), [], '间隙 0.125 = 要求');
  assert.strictEqual(v.ecoVerifyDrc(exact, WIN, { clearance: 0.126 }, {}).length, 1, '要求再大一点就违例');
});

test('同网 -> []', () => {
  const b = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'A', 1, 2, 2.375, 8, 2.375, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(b, WIN, RULES, {})), []);
});

test('两条线在不同层 -> []', () => {
  const b = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 2, 2, 2.375, 8, 2.375, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(b, WIN, RULES, {})), []);
});

test('过孔与线段 -> 能查出；过孔是通孔，违例记在线段所在的那一层', () => {
  // 圆心到线段骨架 0.375，减去过孔半径 0.15 与线半宽 0.125 -> 0.1
  const b = board({ vias: [via('7', 'B', 5, 2.375)], segs: [seg('1', 'A', 2, 2, 2, 8, 2, 0.25)] });
  assertViolation(v.ecoVerifyDrc(b, WIN, RULES, {}), 's1', 'v7', 2, 0.1, 0.15);
  // 过孔压在线段上：间隙为负
  const on = board({ vias: [via('7', 'B', 5, 2)], segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25)] });
  assertViolation(v.ecoVerifyDrc(on, WIN, RULES, {}), 's1', 'v7', 1, -0.275, 0.15);
  // 同网过孔不算
  const same = board({ vias: [via('7', 'A', 5, 2.375)], segs: [seg('1', 'A', 2, 2, 2, 8, 2, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(same, WIN, RULES, {})), []);
});

test('两个通孔之间（过孔-过孔、过孔-通孔焊盘）-> 报最小的信号层', () => {
  const b = board({
    layers: [1, 2],
    vias: [via('1', 'A', 5, 5), via('2', 'B', 5, 5.2)],
    pads: [pad('3', 'C', null, 5, 5.4)]
  });
  // v1-v2 与 v2-p3 间隙 −0.1；v1-p3 间隙 0.1
  const r = v.ecoVerifyDrc(b, WIN, RULES, {});
  assert.deepStrictEqual(pairs(r), ['p3|v1', 'p3|v2', 'v1|v2']);
  r.forEach(function (x) {
    assert.strictEqual(x.layer, 1);
    assert.strictEqual(x.required, 0.15);
  });
  near(r[0].gap, 0.1);
  near(r[1].gap, -0.1);
  near(r[2].gap, -0.1);
  // 没有层表时 layer 报 null（意为所有层）
  const noLayers = board({ layers: [], vias: [via('1', 'A', 5, 5), via('2', 'B', 5, 5.2)] });
  assert.strictEqual(v.ecoVerifyDrc(noLayers, WIN, RULES, {})[0].layer, null);
});

test('铺铜与异网线段重叠 -> 能查出（间隙为负）；同网铺铜、异层铺铜不算', () => {
  const sq = [[3, 1], [7, 1], [7, 3], [3, 3]];
  const b = board({ segs: [seg('1', 'A', 1, 5, 0.5, 5, 3.5, 0.25)], pours: [pour('4', 'GND', 1, sq)] });
  assertViolation(v.ecoVerifyDrc(b, WIN, RULES, {}), 'g4', 's1', 1, -0.125, 0.15);
  const same = board({ segs: [seg('1', 'GND', 1, 5, 0.5, 5, 3.5, 0.25)], pours: [pour('4', 'GND', 1, sq)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(same, WIN, RULES, {})), []);
  const otherLayer = board({ segs: [seg('1', 'A', 1, 5, 0.5, 5, 3.5, 0.25)], pours: [pour('4', 'GND', 2, sq)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(otherLayer, WIN, RULES, {})), []);
  // 线段从铺铜旁边擦过：按到多边形边界的距离算
  const beside = board({ segs: [seg('1', 'A', 1, 2, 3.25, 8, 3.25, 0.25)], pours: [pour('4', 'GND', 1, sq)] });
  assertViolation(v.ecoVerifyDrc(beside, WIN, RULES, {}), 'g4', 's1', 1, 0.125, 0.15);
});

test('矩形焊盘与线段 -> 按矩形的边算间距；SMD 焊盘只看自己那一层，通孔焊盘看所有层', () => {
  // 矩形上沿 y = 5.25，线段骨架 y = 5.375 -> 骨架距离 0.125，间隙 0.125 − 0.1 = 0.025
  const rect = { shape: 'rect', hw: 0.5, hh: 0.25 };
  const b = board({ pads: [pad('1', 'B', 1, 5, 5, rect)], segs: [seg('2', 'A', 1, 2, 5.375, 8, 5.375, 0.2)] });
  assertViolation(v.ecoVerifyDrc(b, WIN, RULES, {}), 'p1', 's2', 1, 0.025, 0.15);
  const otherLayer = board({ pads: [pad('1', 'B', 2, 5, 5, rect)], segs: [seg('2', 'A', 1, 2, 5.375, 8, 5.375, 0.2)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(otherLayer, WIN, RULES, {})), []);
  const thru = board({ pads: [pad('1', 'B', null, 5, 5, rect)], segs: [seg('2', 'A', 2, 2, 5.375, 8, 5.375, 0.2)] });
  assertViolation(v.ecoVerifyDrc(thru, WIN, RULES, {}), 'p1', 's2', 2, 0.025, 0.15);
  // 圆形焊盘同理
  const round = board({ pads: [pad('1', 'B', 1, 5, 5)], segs: [seg('2', 'A', 1, 2, 5.375, 8, 5.375, 0.2)] });
  assertViolation(v.ecoVerifyDrc(round, WIN, RULES, {}), 'p1', 's2', 1, 0.125, 0.15);
});

test('完全在窗口外的违例不报；跨窗口的图元要参与比较', () => {
  const far = board({ segs: [seg('1', 'A', 1, 20, 2, 28, 2, 0.25), seg('2', 'B', 1, 20, 2.375, 28, 2.375, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(far, WIN, RULES, {})), [], '两条都在窗口外');
  // s1 贴右边界（包围盒右沿正好 10），s2 整个在窗口外但与 s1 只隔 0.005
  const nearOutside = board({ segs: [seg('1', 'A', 1, 9.875, 2, 9.875, 8, 0.25), seg('2', 'B', 1, 10.13, 2, 10.13, 8, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(nearOutside, WIN, RULES, {})), [], '窗口外那条不参与');
  const crossing = board({ segs: [seg('1', 'A', 1, 9.875, 2, 9.875, 8, 0.25), seg('2', 'B', 1, 9.99, 2, 9.99, 8, 0.25)] });
  assertViolation(v.ecoVerifyDrc(crossing, WIN, RULES, {}), 's1', 's2', 1, -0.135, 0.15);
  // 窗口内的焊盘与跨窗口的过孔：圆心相距 0.25，两个半径各 0.15 -> 间隙 −0.05
  const mixed = board({ pads: [pad('1', 'A', 1, 9.8, 5)], vias: [via('2', 'B', 10.05, 5)] });
  assertViolation(v.ecoVerifyDrc(mixed, WIN, RULES, {}), 'p1', 'v2', 1, -0.05, 0.15);
});

test('perNet 的间距覆盖：各取自己的、取较大者；都没有才用 rules', () => {
  const gap025 = () => board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 1, 2, 2.5, 8, 2.5, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(gap025(), WIN, { clearance: 0.15 }, {})), [], '只有 rules：0.25 ≥ 0.15');
  assertViolation(v.ecoVerifyDrc(gap025(), WIN, { clearance: 0.15 }, { B: { clearance: 0.5 } }), 's1', 's2', 1, 0.25, 0.5);
  assertViolation(v.ecoVerifyDrc(gap025(), WIN, { clearance: 0.15 }, { A: { clearance: 0.2 }, B: { clearance: 0.3 } }), 's1', 's2', 1, 0.25, 0.3);
  assertViolation(v.ecoVerifyDrc(gap025(), WIN, { clearance: 0.15 }, { A: { clearance: 0.3 } }), 's1', 's2', 1, 0.25, 0.3);
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(gap025(), WIN, { clearance: 0.15 }, { A: { clearance: 0.1 } })), [],
    '一个网络覆盖成 0.1 不能把另一个网络的 0.15 拉低');
  // 两个网络都覆盖成 0.1：间隙 0.125 够；只有 rules（0.15）时不够
  const gap0125 = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 1, 2, 2.375, 8, 2.375, 0.25)] });
  assertViolation(v.ecoVerifyDrc(gap0125, WIN, { clearance: 0.15 }, {}), 's1', 's2', 1, 0.125, 0.15);
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(gap0125, WIN, { clearance: 0.15 }, { A: { clearance: 0.1 }, B: { clearance: 0.1 } })), []);
  // perNet 里没有 clearance 字段的网络等同没有覆盖
  const noField = board({ segs: [seg('1', 'A', 1, 2, 2, 8, 2, 0.25), seg('2', 'B', 1, 2, 2.5, 8, 2.5, 0.25)] });
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(noField, WIN, { clearance: 0.15 }, { A: { width: 0.25 }, B: {} })), []);
});

test('无网络（net = ""）的图元与任何图元都算异网', () => {
  const b = board({ segs: [
    seg('1', 'A', 1, 2, 2, 8, 2, 0.25),
    seg('2', '', 1, 2, 2.375, 8, 2.375, 0.25),
    seg('3', '', 1, 2, 2.75, 8, 2.75, 0.25)
  ] });
  assert.deepStrictEqual(pairs(v.ecoVerifyDrc(b, WIN, RULES, {})), ['s1|s2', 's2|s3']);
  // 两块无网络铜皮之间也要保持间距
  const two = board({ vias: [via('1', '', 5, 5), via('2', '', 5, 5.2)] });
  assertViolation(v.ecoVerifyDrc(two, WIN, RULES, {}), 'v1', 'v2', 1, -0.1, 0.15);
});

test('每一对只报一次，key 字典序小的在前（按字符串比，不按数字）', () => {
  const b = board({
    pads: [pad('2', 'C', 1, 5, 5)],
    vias: [via('9', 'B', 5.2, 5)],
    segs: [seg('10', 'A', 1, 5, 5.2, 5, 5.8, 0.2)]
  });
  assert.deepStrictEqual(pairs(v.ecoVerifyDrc(b, WIN, RULES, {})), ['p2|s10', 'p2|v9', 's10|v9']);
  const two = board({ segs: [seg('2', 'A', 1, 2, 2, 8, 2, 0.25), seg('10', 'B', 1, 2, 2.375, 8, 2.375, 0.25)] });
  assertViolation(v.ecoVerifyDrc(two, WIN, RULES, {}), 's10', 's2', 1, 0.125, 0.15);
});

test('空板、没有 perNet / rules 也不抛错', () => {
  assert.deepStrictEqual(plain(v.ecoVerifyDrc(board(), WIN, RULES, {})), []);
  assert.deepStrictEqual(plain(v.ecoVerifyDrc({}, WIN, RULES, null)), []);
  const b = board({ vias: [via('1', 'A', 5, 5), via('2', 'B', 5, 5.1)] });
  assert.strictEqual(v.ecoVerifyDrc(b, WIN, undefined, undefined).length, 1, '没有规则时只有真正重叠才算');
});

function lcg(seed) {
  let s = seed;
  return function () { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}
function overlaps(bb, win) {
  const T = 1e-9;
  return bb.x0 <= win.x1 + T && bb.x1 >= win.x0 - T && bb.y0 <= win.y1 + T && bb.y1 >= win.y0 - T;
}
// 逐对暴力比较的参照实现（不走哈希），顺序与引擎一致：pad → via → seg → pour。
function bruteDrc(b, win, rules, perNet) {
  const prims = [];
  const add = function (key, net, layer, shape) {
    if (overlaps(v.ecoBBox(shape), win)) { prims.push({ key: key, net: net, layer: layer, shape: shape }); }
  };
  b.pads.forEach(function (p) { add('p' + p.id, p.net, p.layer === null ? null : p.layer, v.ecoShapeOfPad(p)); });
  b.vias.forEach(function (p) { add('v' + p.id, p.net, null, v.ecoShapeOfVia(p)); });
  b.segs.forEach(function (p) { add('s' + p.id, p.net, p.layer, v.ecoShapeOfSeg(p)); });
  b.pours.forEach(function (p) { add('g' + p.id, p.net, p.layer, v.ecoShapeOfPour(p)); });
  const clear = function (net) {
    return (perNet[net] && typeof perNet[net].clearance === 'number') ? perNet[net].clearance : rules.clearance;
  };
  const out = [];
  for (let i = 0; i < prims.length; i++) {
    for (let j = i + 1; j < prims.length; j++) {
      const a = prims[i];
      const c = prims[j];
      if (!(a.net === '' || a.net !== c.net)) { continue; }
      if (!(a.layer === null || c.layer === null || a.layer === c.layer)) { continue; }
      const required = Math.max(clear(a.net), clear(c.net));
      const gap = v.ecoGap(a.shape, c.shape);
      if (!(gap < required - 1e-6)) { continue; }
      const layer = a.layer !== null ? a.layer : (c.layer !== null ? c.layer : Math.min.apply(null, b.layers));
      out.push({ a: a.key < c.key ? a.key : c.key, b: a.key < c.key ? c.key : a.key, layer: layer, gap: gap, required: required });
    }
  }
  out.sort(function (x, y) {
    return x.a !== y.a ? (x.a < y.a ? -1 : 1) : (x.b !== y.b ? (x.b < y.b ? -1 : 1) : 0);
  });
  return out;
}
function randomBoard(seed, n) {
  const rnd = lcg(seed);
  const nets = ['A', 'B', 'C', ''];
  const b = board({ layers: [1, 2, 3] });
  for (let i = 0; i < n; i++) {
    const x = rnd() * 14 - 2;
    const y = rnd() * 14 - 2;
    const net = nets[Math.floor(rnd() * nets.length)];
    const layer = 1 + Math.floor(rnd() * 3);
    const t = Math.floor(rnd() * 5);
    if (t === 0) {
      b.pads.push(pad(i, net, rnd() < 0.3 ? null : layer, x, y, { r: 0.1 + rnd() * 0.3 }));
    } else if (t === 1) {
      b.pads.push(pad(i, net, rnd() < 0.3 ? null : layer, x, y, { shape: 'rect', hw: 0.1 + rnd() * 0.4, hh: 0.1 + rnd() * 0.3 }));
    } else if (t === 2) {
      b.vias.push(via(i, net, x, y, 0.1 + rnd() * 0.25));
    } else if (t === 3) {
      b.segs.push(seg(i, net, layer, x, y, x + rnd() * 3 - 1.5, y + rnd() * 3 - 1.5, 0.1 + rnd() * 0.2));
    } else {
      const pts = [];
      const cnt = 4 + Math.floor(rnd() * 3);
      for (let k = 0; k < cnt; k++) {
        const ang = (k / cnt) * Math.PI * 2;
        const rad = 0.3 + rnd() * 1.2;
        pts.push([x + Math.cos(ang) * rad, y + Math.sin(ang) * rad]);
      }
      b.pours.push(pour(i, net, layer, pts));
    }
  }
  return b;
}

test('空间哈希不漏不重：随机板（含整板铺铜）上与逐对暴力比较的结果一致', () => {
  const cases = [
    { rules: { clearance: 0.2 }, perNet: { A: { clearance: 0.3 }, B: { clearance: 0.12 } } },
    { rules: { clearance: 0 }, perNet: {} },
    { rules: { clearance: 0.6 }, perNet: { C: { clearance: 0.8 } } }
  ];
  let total = 0;
  [20261212, 7, 99].forEach(function (seed) {
    const b = randomBoard(seed, 160);
    // 一块整板铺铜：按格边长 1.2 要占一万格，走"大图元"表；按 3.2 只占一千多格，走哈希。
    b.pours.push(pour('big', 'GND', 1, [[-60, -60], [60, -60], [60, 60], [-60, 60]]));
    cases.forEach(function (c) {
      const got = plain(v.ecoVerifyDrc(b, WIN, c.rules, c.perNet));
      const want = plain(bruteDrc(b, WIN, c.rules, c.perNet));
      const tag = 'seed ' + seed + ' clearance ' + c.rules.clearance;
      assert.strictEqual(got.length, want.length, tag + '：违例条数不一致');
      got.forEach(function (g, i) {
        const w = want[i];
        assert.strictEqual(g.a, w.a, tag);
        assert.strictEqual(g.b, w.b, tag);
        assert.strictEqual(g.layer, w.layer, tag);
        assert.strictEqual(g.required, w.required, tag);
        near(g.gap, w.gap, tag + ' ' + g.a + '/' + g.b);
      });
      total += got.length;
    });
  });
  assert.ok(total > 100, '样例本身要有足够多的违例，实际 ' + total);
});

/* ---------------- 窗口外零改动 ---------------- */

console.log('\n窗口外零改动（ecoOutsideDiff）');

function beforeBoard() {
  return board({
    pads: [
      pad('1', 'A', 1, 20, 5),                                   // 窗口外
      pad('2', 'B', 1, 5, 5),                                    // 窗口内
      pad('3', 'C', null, 22, 5, { shape: 'rect', hw: 0.5, hh: 0.25 })
    ],
    vias: [via('1', 'A', 21, 5), via('2', 'B', 5, 5)],
    segs: [
      seg('1', 'A', 1, 20, 2, 25, 2, 0.2),                       // 窗口外
      seg('2', 'B', 1, 2, 2, 8, 2, 0.2),                         // 窗口内
      seg('3', 'C', 2, -5, 5, 15, 5, 0.2)                        // 跨窗口
    ],
    pours: [
      pour('1', 'GND', 1, [[20, 20], [25, 20], [25, 25], [20, 25]]),
      pour('2', 'GND', 2, [[2, 2], [8, 2], [8, 8], [2, 8]])
    ]
  });
}
const CUT_S3 = [{ kind: 'seg', id: '3', net: 'C', layer: 2, w: 0.2, x1: -5, y1: 5, x2: 15, y2: 5,
  keep: [{ x1: -5, y1: 5, x2: 0, y2: 5 }, { x1: 10, y1: 5, x2: 15, y2: 5 }] }];
// after：s3 换成两段保留段 + 一段窗口内的新线（id 都是新的）。
function afterCut(first, second) {
  const a = clone(beforeBoard());
  a.segs = a.segs.filter(function (s) { return s.id !== '3'; }).concat([
    first || seg('n1', 'C', 2, -5, 5, 0, 5, 0.2),
    second || seg('n2', 'C', 2, 10, 5, 15, 5, 0.2),
    seg('n3', 'C', 2, 0, 5, 10, 5, 0.2)
  ]);
  return a;
}

test('窗口外图元原样 -> changed: 0', () => {
  const b = beforeBoard();
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, clone(b), WIN, [])), { changed: 0, details: [] });
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, clone(b), WIN, null)), { changed: 0, details: [] });
});

test('把窗口外一条线挪了 0.001 -> changed: 1，why: changed', () => {
  const b = beforeBoard();
  const a = clone(b);
  a.segs[0].y2 = 2.001;
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])), { changed: 1, details: [{ key: 's1', why: 'changed' }] });
});

test('删掉窗口外一个过孔 -> why: missing', () => {
  const b = beforeBoard();
  const a = clone(b);
  a.vias.splice(0, 1);
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])), { changed: 1, details: [{ key: 'v1', why: 'missing' }] });
});

test('跨窗口线段被切，保留段在 after 里逐位存在 -> 不记', () => {
  const b = beforeBoard();
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, afterCut(), WIN, CUT_S3)), { changed: 0, details: [] });
  // removed 项不写 layer / w 也行：net / layer / w 取自 before 里那条线段
  const bare = [{ kind: 'seg', id: '3', net: 'C', keep: CUT_S3[0].keep }];
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, afterCut(), WIN, bare)), { changed: 0, details: [] });
  // 保留段换了 id 不影响
  const renamed = afterCut(seg('x1', 'C', 2, -5, 5, 0, 5, 0.2), seg('x2', 'C', 2, 10, 5, 15, 5, 0.2));
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, renamed, WIN, CUT_S3)), { changed: 0, details: [] });
});

test('保留段端点被改了 -> why: keep-missing', () => {
  const b = beforeBoard();
  const moved = afterCut(seg('n1', 'C', 2, -5, 5, 0.001, 5, 0.2));
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, moved, WIN, CUT_S3)), { changed: 1, details: [{ key: 's3', why: 'keep-missing' }] });
  // 线宽、网络、层不同，或那一段整个没了：同样算找不到
  const wider = afterCut(seg('n1', 'C', 2, -5, 5, 0, 5, 0.21));
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, wider, WIN, CUT_S3)), { changed: 1, details: [{ key: 's3', why: 'keep-missing' }] });
  const otherNet = afterCut(seg('n1', 'D', 2, -5, 5, 0, 5, 0.2));
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, otherNet, WIN, CUT_S3)), { changed: 1, details: [{ key: 's3', why: 'keep-missing' }] });
  const otherLayer = afterCut(seg('n1', 'C', 1, -5, 5, 0, 5, 0.2));
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, otherLayer, WIN, CUT_S3)), { changed: 1, details: [{ key: 's3', why: 'keep-missing' }] });
  const gone = afterCut(null, null);
  gone.segs = gone.segs.filter(function (s) { return s.id !== 'n2'; });
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, gone, WIN, CUT_S3)), { changed: 1, details: [{ key: 's3', why: 'keep-missing' }] });
  // 两段保留段都没了：每缺一段记一条
  const none = afterCut();
  none.segs = none.segs.filter(function (s) { return s.id !== 'n1' && s.id !== 'n2'; });
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, none, WIN, CUT_S3)),
    { changed: 2, details: [{ key: 's3', why: 'keep-missing' }, { key: 's3', why: 'keep-missing' }] });
});

test('窗口内图元被改、被删都不记', () => {
  const b = beforeBoard();
  const a = clone(b);
  a.segs[1].x2 = 7;                  // 窗口内的线挪了
  a.vias.splice(1, 1);               // 窗口内的过孔删了
  a.pads[1].x = 6;                   // 窗口内的焊盘挪了
  a.pours[1].pts[0][0] = 1;          // 窗口内的铺铜改了
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])), { changed: 0, details: [] });
  // 窗口内图元出现在 removed 里也不算
  const removed = [{ kind: 'seg', id: '2', net: 'B', keep: null }, { kind: 'via', id: '2', net: 'B' }];
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, removed)), { changed: 0, details: [] });
});

test('窗口外图元被整个拆掉（removed 里没有 keep）-> why: removed-outside', () => {
  const b = beforeBoard();
  const a = clone(b);
  a.segs = a.segs.filter(function (s) { return s.id !== '1'; });
  const removed = [{ kind: 'seg', id: '1', net: 'A', layer: 1, w: 0.2, x1: 20, y1: 2, x2: 25, y2: 2, keep: null }];
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, removed)), { changed: 1, details: [{ key: 's1', why: 'removed-outside' }] });
  // 跨窗口线段没有 keep、窗口外过孔被拆：同样不行
  const c = clone(b);
  c.segs = c.segs.filter(function (s) { return s.id !== '3'; });
  c.vias.splice(0, 1);
  const removed2 = [{ kind: 'seg', id: '3', net: 'C', keep: [] }, { kind: 'via', id: '1', net: 'A' }];
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, c, WIN, removed2)),
    { changed: 2, details: [{ key: 'v1', why: 'removed-outside' }, { key: 's3', why: 'removed-outside' }] });
});

test('窗口外焊盘 / 过孔 / 铺铜逐位比较：字段不同 -> changed，缺了 -> missing', () => {
  const b = beforeBoard();
  const a = clone(b);
  a.pads[0].r = 0.16;                 // p1 半径
  a.pads[2].hh = 0.26;                // p3 矩形半高
  a.vias[0].drill = 0.11;             // v1 钻孔
  a.pours[0].pts[2][1] = 25.001;      // g1 铺铜某个顶点的 y
  a.pours[0].layer = 2;
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])), {
    changed: 4,
    details: [{ key: 'p1', why: 'changed' }, { key: 'p3', why: 'changed' }, { key: 'v1', why: 'changed' }, { key: 'g1', why: 'changed' }]
  });
  // 铺铜顶点个数或顺序不同
  const fewer = clone(b);
  fewer.pours[0].pts.pop();
  const swapped = clone(b);
  const t = swapped.pours[0].pts[0];
  swapped.pours[0].pts[0] = swapped.pours[0].pts[1];
  swapped.pours[0].pts[1] = t;
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, fewer, WIN, [])), { changed: 1, details: [{ key: 'g1', why: 'changed' }] });
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, swapped, WIN, [])), { changed: 1, details: [{ key: 'g1', why: 'changed' }] });
  // 缺了
  const gone = clone(b);
  gone.pads.splice(0, 1);
  gone.vias.splice(0, 1);
  gone.pours.splice(0, 1);
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, gone, WIN, [])), {
    changed: 3,
    details: [{ key: 'p1', why: 'missing' }, { key: 'v1', why: 'missing' }, { key: 'g1', why: 'missing' }]
  });
});

test('after 里多出来的图元不算违例；网络变了算 changed', () => {
  const b = beforeBoard();
  const a = clone(b);
  a.segs.push(seg('n9', 'A', 1, 30, 2, 35, 2, 0.2));
  a.vias.push(via('n9', 'A', 40, 5));
  a.pads.push(pad('n9', 'A', 1, 41, 5));
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])), { changed: 0, details: [] });
  a.segs[0].net = 'Z';
  a.pads[0].layer = 2;
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])),
    { changed: 2, details: [{ key: 'p1', why: 'changed' }, { key: 's1', why: 'changed' }] });
});

test('窗口边界判定：贴边算窗口内；越界 1e-9 以内仍算内；再多就是跨窗口', () => {
  const b = board({ segs: [
    seg('1', 'A', 1, 2, 5, 9.875, 5, 0.25),                  // 包围盒右沿正好 10：窗口内
    seg('2', 'B', 1, 2, 7, 9.875 + 1e-8, 7, 0.25),           // 越过 1e-8：跨窗口
    seg('3', 'C', 1, 10.1250001, 9, 12, 9, 0.25)             // 包围盒左沿 10.0000001：窗口外
  ] });
  const a = clone(b);
  a.segs[0].w = 0.3;
  a.segs[1].w = 0.3;
  assert.deepStrictEqual(plain(v.ecoOutsideDiff(b, a, WIN, [])), { changed: 1, details: [{ key: 's2', why: 'changed' }] });
});

/* ---------------- 连通性 ---------------- */

console.log('\n连通性（ecoVerifyConnectivity）');

// groupsFn 桩：焊盘自带的 grp 就是它的组号；没有 grp 的焊盘不在任何组里。
function groupsFn(b, nets) {
  const out = {};
  nets.forEach(function (net) {
    const g = {};
    (b.pads || []).forEach(function (p) {
      if (p.net === net && p.grp !== undefined) { g['p' + p.id] = p.grp; }
    });
    out[net] = g;
  });
  return out;
}
function cpad(id, net, grp) {
  const p = pad(id, net, 1, id, 0);
  if (grp !== undefined) { p.grp = grp; }
  return p;
}
function cboard(pads) {
  return board({ pads: pads });
}

test('改动前同组、改动后被拆开 -> 一条记录，含这两个焊盘 id', () => {
  const before = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0), cpad(3, 'B', 0)]);
  const after = cboard([cpad(1, 'A', 0), cpad(2, 'A', 1), cpad(3, 'B', 0)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, after, ['A', 'B'], groupsFn)), [{ net: 'A', pads: [1, 2] }]);
});

test('三个焊盘同组、其中一个被拆出去 -> 三个 id 去重后进同一条记录', () => {
  const before = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0), cpad(3, 'A', 0)]);
  const after = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0), cpad(3, 'A', 1)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, after, ['A'], groupsFn)), [{ net: 'A', pads: [1, 2, 3] }]);
  // 拆成三组也一样
  const three = cboard([cpad(1, 'A', 0), cpad(2, 'A', 1), cpad(3, 'A', 2)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, three, ['A'], groupsFn)), [{ net: 'A', pads: [1, 2, 3] }]);
});

test('本来就不同组 -> []；改动后合成一组也不违例', () => {
  const before = cboard([cpad(1, 'A', 0), cpad(2, 'A', 1)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, cboard([cpad(1, 'A', 0), cpad(2, 'A', 1)]), ['A'], groupsFn)), []);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, cboard([cpad(1, 'A', 5), cpad(2, 'A', 5)]), ['A'], groupsFn)), []);
});

test('只在 after 出现的焊盘忽略；只在 before 出现的也忽略', () => {
  const one = cboard([cpad(1, 'A', 0)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(one, cboard([cpad(1, 'A', 0), cpad(2, 'A', 1)]), ['A'], groupsFn)), []);
  const two = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(two, cboard([cpad(1, 'A', 0)]), ['A'], groupsFn)), []);
});

test('不同网络的焊盘互不相干；每个被破坏的网络各一条记录', () => {
  const before = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0), cpad(3, 'B', 0), cpad(4, 'B', 0), cpad(5, 'C', 0)]);
  const after = cboard([cpad(1, 'A', 0), cpad(2, 'A', 1), cpad(3, 'B', 0), cpad(4, 'B', 0), cpad(5, 'C', 1)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, after, ['A', 'B', 'C'], groupsFn)), [{ net: 'A', pads: [1, 2] }]);
  const both = cboard([cpad(1, 'A', 0), cpad(2, 'A', 1), cpad(3, 'B', 0), cpad(4, 'B', 1), cpad(5, 'C', 0)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, both, ['C', 'B', 'A'], groupsFn)),
    [{ net: 'B', pads: [3, 4] }, { net: 'A', pads: [1, 2] }]);
});

test('groupsFn 没给组号的焊盘不算同组；组号丢了算被拆开', () => {
  const before = cboard([cpad(1, 'A', 0), cpad(2, 'A'), cpad(3, 'A')]);
  const after = cboard([cpad(1, 'A', 0), cpad(2, 'A', 1), cpad(3, 'A', 1)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(before, after, ['A'], groupsFn)), [], '改动前就没有组号的两个焊盘之间不作要求');
  const lost = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0), cpad(3, 'A', 0)]);
  const after2 = cboard([cpad(1, 'A', 0), cpad(2, 'A', 0), cpad(3, 'A')]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(lost, after2, ['A'], groupsFn)), [{ net: 'A', pads: [1, 2, 3] }]);
});

test('没有网络要查 -> []', () => {
  const b = cboard([cpad(1, 'A', 0)]);
  assert.deepStrictEqual(plain(v.ecoVerifyConnectivity(b, b, [], groupsFn)), []);
});

/* ---------------- 新增图元不越界 ---------------- */

console.log('\n新增图元不越界（ecoVerifyContainment）');

test('窗口内的线段与过孔 -> []（含贴边与 1e-9 容差）', () => {
  const added = [
    seg('1', 'A', 1, 2, 2, 8, 8, 0.2),
    seg('2', 'A', 1, 5, 5, 9.9, 5, 0.2),                    // 右沿 10：贴边
    via('3', 'A', 9.7, 9.7, 0.3),                           // 右上角贴边
    Object.assign({ kind: 'seg' }, seg('4', 'A', 2, 0.1, 0.1, 0.1, 9.9, 0.2)),
    Object.assign({ kind: 'via' }, via('5', 'A', 0.3, 0.3, 0.3)),
    seg('6', 'A', 1, 5, 5, 9.9 + 5e-10, 5, 0.2)             // 越过 5e-10：容差内
  ];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(added, WIN)), []);
  assert.deepStrictEqual(plain(v.ecoVerifyContainment([], WIN)), []);
});

test('越过窗口边界 0.01 的线段 -> 返回它的 key', () => {
  const added = [seg('1', 'A', 1, 2, 2, 8, 2, 0.2), seg('7', 'A', 1, 5, 5, 10.01, 5, 0.1), via('3', 'A', 5, 5)];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(added, WIN)), ['s7']);
  assert.deepStrictEqual(plain(v.ecoVerifyContainment([Object.assign({ kind: 'seg' }, added[1])], WIN)), ['s7']);
});

test('线宽不计入：中心线在内、线宽伸出窗口的线段不算越界；过孔仍按半径；多个越界时按 added 的顺序全部返回', () => {
  const wide = [seg('1', 'A', 1, 5, 5, 9.95, 5, 0.2)];      // 中心线没出界；半个线宽越过边界 0.05
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(wide, WIN)), []);
  const wider = [seg('1', 'A', 1, 5, 5, 9.95, 5, 0.5)];     // 半个线宽越过边界 0.3
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(wider, WIN)), []);
  const bigVia = [via('2', 'A', 9.9, 5, 0.11)];             // 9.9 + 0.11 = 10.01
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(bigVia, WIN)), ['v2']);
  const fitVia = [via('2', 'A', 9.9, 5, 0.1)];              // 9.9 + 0.1 = 10：贴边
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(fitVia, WIN)), []);
  // 同样的位置与大小：线段看中心线，过孔看半径
  const pair = [seg('1', 'A', 1, 9.99, 2, 9.99, 8, 1), via('2', 'A', 9.99, 5, 0.5)];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(pair, WIN)), ['v2']);
  const many = [via('9', 'A', -0.2, 5, 0.1), seg('8', 'A', 1, 5, 5, 5, 10.5, 0.1), via('1', 'A', 5, 5)];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(many, WIN)), ['v9', 's8']);
});

test('线段中心线端点恰在窗口边界上、线宽一半伸在窗口外 -> 不算越界', () => {
  // 重布的线段从窗口边界上的端口出发去接窗口外的保留段：端口处半个线宽天然在窗口外
  const added = [
    seg('1', 'A', 1, 5, 5, 10, 5, 0.2),                     // 右端点正好在右边界 x = 10
    seg('2', 'A', 2, 10, 2, 10, 8, 0.3),                    // 整条线贴着右边界
    seg('3', 'A', 1, 0, 5, 0, 5, 0.25),                     // 左端点在左边界 x = 0
    seg('4', 'A', 1, 5, 5, 10 + 5e-10, 5, 0.2),             // 越过 5e-10：容差内
    seg('5', 'A', 1, 5, 5, 9.95, 5, 5)                      // 中心线离边界 0.05，线宽 5：一半线宽伸出 2.45
  ];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(added, WIN)), []);
  assert.deepStrictEqual(plain(v.ecoVerifyContainment([Object.assign({ kind: 'seg' }, added[0])], WIN)), []);
});

test('线段中心线越过窗口边界 0.01 -> 越界，返回它的 key', () => {
  const added = [seg('1', 'A', 1, 2, 2, 8, 2, 0.2), seg('7', 'A', 1, 5, 5, 10.01, 5, 0.1), via('3', 'A', 5, 5)];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(added, WIN)), ['s7']);
  // 线宽很大也一样：看的是中心线
  const wide = [seg('7', 'A', 1, 5, 5, 10.01, 5, 0.5)];
  assert.deepStrictEqual(plain(v.ecoVerifyContainment(wide, WIN)), ['s7']);
  // 向下越过下边界、起点越界、显式 kind
  assert.deepStrictEqual(plain(v.ecoVerifyContainment([seg('7', 'A', 2, 5, 5, 5, -0.01, 0.1)], WIN)), ['s7']);
  assert.deepStrictEqual(plain(v.ecoVerifyContainment([seg('7', 'A', 1, -0.01, 5, 5, 5, 0.1)], WIN)), ['s7']);
  assert.deepStrictEqual(plain(v.ecoVerifyContainment([Object.assign({ kind: 'seg' }, seg('7', 'A', 1, 5, 5, 10.01, 5, 0.1))], WIN)), ['s7']);
});

console.log('\n' + passed + ' passed');
