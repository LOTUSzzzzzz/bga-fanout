'use strict';
/* eco-length.js 单测：网络总长、U 形绕行（trombone）、等长组补偿。
 * 运行：node test\eco-length.test.js   （退出码 0 即通过）
 */
const assert = require('assert');
const { loadEco, plain } = require('./eco-harness.js');

const r = loadEco(['eco-geom.js', 'eco-route.js', 'eco-length.js']);

function seg(net, x1, y1, x2, y2, w, layer) {
  return { net: net, layer: layer === undefined ? 1 : layer, w: w === undefined ? 0.1 : w, x1: x1, y1: y1, x2: x2, y2: y2 };
}
function capsule(x1, y1, x2, y2, w, layers, net) {
  return { shape: { t: 's', x1: x1, y1: y1, x2: x2, y2: y2, r: w / 2 }, layers: layers === undefined ? [1] : layers, net: net || 'X' };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}
function near(a, b, label) {
  assert.ok(Math.abs(a - b) < 1e-9, (label || '') + ' expected ' + b + ', got ' + a);
}
// 绕行结果必须是首尾相接的五段：首尾端点与原线段逐位相同，net / layer / w 原样不变。
function assertChain(segs, s) {
  assert.strictEqual(segs.length, 5);
  assert.strictEqual(segs[0].x1, s.x1);
  assert.strictEqual(segs[0].y1, s.y1);
  assert.strictEqual(segs[4].x2, s.x2);
  assert.strictEqual(segs[4].y2, s.y2);
  for (let i = 0; i + 1 < segs.length; i++) {
    assert.strictEqual(segs[i].x2, segs[i + 1].x1, '第 ' + i + ' 段的终点应逐位等于下一段的起点');
    assert.strictEqual(segs[i].y2, segs[i + 1].y1);
  }
  segs.forEach(function (g) {
    assert.strictEqual(g.net, s.net);
    assert.strictEqual(g.layer, s.layer);
    assert.strictEqual(g.w, s.w);
  });
}

console.log('长度');

test('ecoNetLen：横 + 竖 + 斜三段的总长', () => {
  near(r.ecoNetLen([seg('A', 0, 0, 3, 0), seg('A', 3, 0, 3, 4), seg('A', 3, 4, 6, 8)]), 12);
  near(r.ecoNetLen([seg('A', 0, 0, 1, 1), seg('A', 5, 5, 5, 7)]), Math.sqrt(2) + 2, '不相接也照样累加');
});

test('ecoNetLen：空数组为 0', () => {
  assert.strictEqual(r.ecoNetLen([]), 0);
});

console.log('\nU 形绕行');

test('ecoTrombone：空场成功，总长正好多 extra，首尾端点逐位不变，net / layer / w 不变', () => {
  const s = seg('A', 0.1 + 0.2, 0.7, 10.3, 0.7);   // 小数端点：必须逐位拷贝，不能重新算
  const before = r.ecoSegLength(s);
  const res = r.ecoTrombone(s, 2, { clearance: 0.15, candidates: [] });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.added, 2);
  assertChain(res.segs, s);
  near(r.ecoNetLen(res.segs), before + 2, '总长');
  near(r.ecoNetLen(res.segs) - before, 2, '多出来的长度');
  // u = (1,0) → n = (0,1)：先试 +n 一侧；两条竖边各 extra/2，中段长 = 绕行宽度（缺省 2w）
  assert.ok(res.segs[1].y2 > res.segs[1].y1, '应先试 +n 一侧');
  near(r.ecoSegLength(res.segs[1]), 1);
  near(r.ecoSegLength(res.segs[3]), 1);
  near(r.ecoSegLength(res.segs[2]), 0.2);
  near(r.ecoSegLength(res.segs[0]), r.ecoSegLength(res.segs[4]), '两侧直线等长');
  near(r.ecoSegLength(res.segs[0]), (before - 0.2) / 2);
});

test('ecoTrombone：斜线段；bumpWidth 生效；candidates 缺省按空场', () => {
  const s = seg('B', 0, 0, 6, 6, 0.2, 2);
  const before = r.ecoSegLength(s);
  const res = r.ecoTrombone(s, 1.5, { clearance: 0.2, bumpWidth: 0.5 });
  assert.strictEqual(res.ok, true);
  assertChain(res.segs, s);
  near(r.ecoNetLen(res.segs), before + 1.5);
  near(r.ecoSegLength(res.segs[2]), 0.5, '中段 = bumpWidth');
  near(r.ecoSegLength(res.segs[1]), 0.75);
  // n = (−u.y, u.x) = (−1, 1)/√2：P1→P2 指向左上
  const dx = res.segs[1].x2 - res.segs[1].x1;
  const dy = res.segs[1].y2 - res.segs[1].y1;
  near(dx, -dy);
  assert.ok(dy > 0);
});

test('ecoTrombone：+n 一侧有障碍 -> 换 −n 一侧成功，五段都满足间距', () => {
  const s = seg('A', 0, 0, 10, 0);
  const obs = [capsule(3, 1, 7, 1, 0.2)];   // 正好压在 +y 一侧 h = 1 的绕行顶边上
  const res = r.ecoTrombone(s, 2, { clearance: 0.15, candidates: obs });
  assert.strictEqual(res.ok, true);
  assertChain(res.segs, s);
  assert.ok(res.segs[1].y2 < res.segs[1].y1, '绕行应落在 −y 一侧');
  near(r.ecoNetLen(res.segs), 12);
  res.segs.forEach(function (g) {
    assert.strictEqual(r.ecoSegClear(g, s.w, 0.15, s.layer, s.net, obs), true, '违反间距：' + JSON.stringify(plain(g)));
  });
});

test('ecoTrombone：两侧都有障碍 -> { ok: false }', () => {
  const s = seg('A', 0, 0, 10, 0);
  const obs = [capsule(3, 1, 7, 1, 0.2), capsule(3, -1, 7, -1, 0.2)];
  assert.deepStrictEqual(plain(r.ecoTrombone(s, 2, { clearance: 0.15, candidates: obs })), { ok: false });
  // 只堵 −n 一侧时仍然成功在 +n 一侧
  const res = r.ecoTrombone(s, 2, { clearance: 0.15, candidates: [obs[1]] });
  assert.strictEqual(res.ok, true);
  assert.ok(res.segs[1].y2 > 0);
});

test('ecoTrombone：别的层 / 同网络的障碍不算障碍，绕行仍在 +n 一侧', () => {
  const s = seg('A', 0, 0, 10, 0);
  const other = r.ecoTrombone(s, 2, { clearance: 0.15, candidates: [capsule(3, 1, 7, 1, 0.2, [2])] });
  assert.strictEqual(other.ok, true);
  assert.ok(other.segs[1].y2 > 0);
  const same = r.ecoTrombone(s, 2, { clearance: 0.15, candidates: [capsule(3, 1, 7, 1, 0.2, [1], 'A')] });
  assert.strictEqual(same.ok, true);
  assert.ok(same.segs[1].y2 > 0);
});

test('ecoTrombone：线段太短放不下绕行 -> { ok: false }', () => {
  // w = 0.1 → 绕行宽 0.2，两侧各留 margin 0.2 → 至少要 0.6
  assert.deepStrictEqual(plain(r.ecoTrombone(seg('A', 0, 0, 0.5, 0), 1, { clearance: 0.1, candidates: [] })), { ok: false });
  // 自定义 margin：0.5 时至少要 0.2 + 2 × 0.5 = 1.2
  assert.deepStrictEqual(plain(r.ecoTrombone(seg('A', 0, 0, 1.1, 0), 1, { clearance: 0.1, margin: 0.5, candidates: [] })), { ok: false });
  const ok = r.ecoTrombone(seg('A', 0, 0, 1.5, 0), 1, { clearance: 0.1, margin: 0.5, candidates: [] });
  assert.strictEqual(ok.ok, true);
  near(r.ecoSegLength(ok.segs[0]), (1.5 - 0.2) / 2);
  near(r.ecoSegLength(ok.segs[4]), (1.5 - 0.2) / 2);
  // 零长度线段
  assert.deepStrictEqual(plain(r.ecoTrombone(seg('A', 2, 2, 2, 2), 1, { clearance: 0.1, candidates: [] })), { ok: false });
});

test('ecoTrombone：extra 为 0 / 负数 / NaN / Infinity / 非数字 -> { ok: false }', () => {
  [0, -1, NaN, Infinity, -Infinity, '2', null, undefined].forEach(function (extra) {
    assert.deepStrictEqual(plain(r.ecoTrombone(seg('A', 0, 0, 10, 0), extra, { clearance: 0.1, candidates: [] })),
      { ok: false }, 'extra = ' + String(extra));
  });
});

test('ecoTrombone：clearance 缺失 / 不是有限数 -> { ok: false }（没校验过间距的绕行宁可不要）', () => {
  const s = seg('A', 0, 0, 10, 0);
  assert.deepStrictEqual(plain(r.ecoTrombone(s, 2, { candidates: [] })), { ok: false });
  assert.deepStrictEqual(plain(r.ecoTrombone(s, 2, { clearance: NaN, candidates: [] })), { ok: false });
  assert.deepStrictEqual(plain(r.ecoTrombone(s, 2)), { ok: false });
});

console.log('\n等长组补偿');

test('ecoTuneGroups：被重布的短线补到残差 ≤ tolerance，组 ok，新段被换成五段', () => {
  const sA = seg('A', 0, 0, 4, 0);              // 本次新增：4 mm
  const newA = [sA];
  const keepB = [seg('B', 0, 5, 10, 5)];        // 未重布：10 mm
  const segsByNet = { A: [sA], B: keepB };
  const newSegsByNet = { A: newA };
  const res = r.ecoTuneGroups([{ name: 'G1', nets: ['A', 'B'], tolerance: 0.5 }],
    segsByNet, newSegsByNet, { A: [] }, { clearance: 0.15 });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.newSegsByNet, newSegsByNet, '返回的是原地修改后的同一个对象');
  assert.deepStrictEqual(plain(res.groups), [{
    name: 'G1', target: 10, tolerance: 0.5, entries: [
      { net: 'A', len: 4, added: 6, residual: 0 },
      { net: 'B', len: 10, added: 0, residual: 0 }
    ]
  }]);
  // newA 就是 newSegsByNet.A：原地被换成了五段，原线段对象已不在数组里
  assertChain(newSegsByNet.A, sA);
  near(r.ecoNetLen(newSegsByNet.A), 10);
  assert.strictEqual(newSegsByNet.A.indexOf(sA), -1, '原线段对象已被替换');
  // 整板线段表（segsByNet）一个对象都不能动
  assert.strictEqual(segsByNet.A.length, 1);
  assert.strictEqual(segsByNet.A[0], sA);
  assert.strictEqual(segsByNet.B[0], keepB[0]);
});

test('ecoTuneGroups：长度差本来就在 tolerance 内 -> 一条线段都不改，ok', () => {
  const a = seg('A', 0, 0, 5, 0);       // 5
  const b = seg('B', 0, 3, 5.4, 3);     // 5.4
  const newSegsByNet = { A: [a], B: [b] };
  const before = plain(newSegsByNet);
  const res = r.ecoTuneGroups([{ name: 'G', nets: ['A', 'B'], tolerance: 0.5 }],
    { A: [a], B: [b] }, newSegsByNet, { A: [], B: [] }, { clearance: 0.15 });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(plain(newSegsByNet), before);
  assert.strictEqual(newSegsByNet.A[0], a);
  assert.strictEqual(newSegsByNet.B[0], b);
  assert.deepStrictEqual(plain(res.groups[0].entries), [
    { net: 'A', len: 5, added: 0, residual: 5.4 - 5 },
    { net: 'B', len: 5.4, added: 0, residual: 0 }
  ]);
});

test('ecoTuneGroups：空间不够补不到 -> ok: false，残差如实写进 entry', () => {
  const a = seg('A', 0, 0, 4, 0);
  const b = seg('B', 0, 5, 10, 5);
  // 还差 6 mm → h = 3；绕行两侧各横着一条走线，哪一侧都放不下
  const blocked = [capsule(1, 1, 3, 1, 0.2), capsule(1, -1, 3, -1, 0.2)];
  const newSegsByNet = { A: [a] };
  const res = r.ecoTuneGroups([{ name: 'G', nets: ['A', 'B'], tolerance: 0.5 }],
    { A: [a], B: [b] }, newSegsByNet, { A: blocked }, { clearance: 0.15 });
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(plain(res.groups[0].entries), [
    { net: 'A', len: 4, added: 0, residual: 6 },
    { net: 'B', len: 10, added: 0, residual: 0 }
  ]);
  assert.strictEqual(newSegsByNet.A.length, 1);
  assert.strictEqual(newSegsByNet.A[0], a);
});

test('ecoTuneGroups：唯一的新段太短放不下绕行 -> 补不到', () => {
  const keep = seg('A', 0, 0, 4, 0);       // 窗口外保留段
  const fresh = seg('A', 4, 0, 4.5, 0);    // 本次新增，只有 0.5 mm
  const b = seg('B', 0, 5, 10, 5);
  const res = r.ecoTuneGroups([{ name: 'G', nets: ['A', 'B'], tolerance: 0.5 }],
    { A: [keep, fresh], B: [b] }, { A: [fresh] }, { A: [] }, { clearance: 0.15 });
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(plain(res.groups[0].entries[0]), { net: 'A', len: 4.5, added: 0, residual: 5.5 });
  assert.deepStrictEqual(plain(res.newSegsByNet.A), [plain(fresh)]);
});

test('ecoTuneGroups：从长到短逐条尝试；最长的那条两侧被堵时换下一条', () => {
  const long = seg('A', 0, 0, 6, 0);     // 6
  const short = seg('A', 0, 5, 3, 5);    // 3
  const b = seg('B', 0, 9, 11, 9);       // 11，未重布
  const blocked = [capsule(1, 1, 5, 1, 0.2), capsule(1, -1, 5, -1, 0.2)];
  const newSegsByNet = { A: [long, short] };
  const res = r.ecoTuneGroups([{ name: 'G', nets: ['A', 'B'], tolerance: 0.5 }],
    { A: [long, short], B: [b] }, newSegsByNet, { A: blocked }, { clearance: 0.15 });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(plain(res.groups[0].entries[0]), { net: 'A', len: 9, added: 2, residual: 0 });
  assert.strictEqual(newSegsByNet.A.length, 6);
  assert.strictEqual(newSegsByNet.A[0], long, '最长的那条原样未动');
  assertChain(newSegsByNet.A.slice(1), short);
  near(r.ecoNetLen(newSegsByNet.A), 11);
});

test('ecoTuneGroups：多个组各自独立，ok 取所有组所有条目的与', () => {
  const a = seg('A', 0, 0, 4, 0);
  const b = seg('B', 0, 5, 10, 5);
  const c = seg('C', 0, 10, 5, 10);
  const d = seg('D', 0, 15, 5.6, 15);    // 5.6：差 0.6 > tolerance 0.2
  const blocked = [capsule(1, 10.3, 4, 10.3, 0.2), capsule(1, 9.7, 4, 9.7, 0.2)];
  const newSegsByNet = { A: [a], C: [c] };
  const res = r.ecoTuneGroups([
    { name: 'G1', nets: ['A', 'B'], tolerance: 0.5 },
    { name: 'G2', nets: ['C', 'D'], tolerance: 0.2 }
  ], { A: [a], B: [b], C: [c], D: [d] }, newSegsByNet, { A: [], C: blocked }, { clearance: 0.15 });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.groups.length, 2);
  assert.deepStrictEqual(plain(res.groups[0].entries), [
    { net: 'A', len: 4, added: 6, residual: 0 },
    { net: 'B', len: 10, added: 0, residual: 0 }
  ]);
  assert.deepStrictEqual(plain(res.groups[1].entries), [
    { net: 'C', len: 5, added: 0, residual: 5.6 - 5 },
    { net: 'D', len: 5.6, added: 0, residual: 0 }
  ]);
  assert.strictEqual(newSegsByNet.A.length, 5);
  assert.strictEqual(newSegsByNet.C.length, 1);
});

test('ecoTuneGroups：不在 newSegsByNet 里的网络不会被改动', () => {
  const a = seg('A', 0, 0, 4, 0);       // 短，在 newSegsByNet 里
  const b = seg('B', 0, 5, 10, 5);      // 长，不在 newSegsByNet 里（未重布）
  const res = r.ecoTuneGroups([{ name: 'G', nets: ['A', 'B'], tolerance: 0.5 }],
    { A: [a], B: [b] }, { A: [a] }, { A: [] }, { clearance: 0.15 });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(res.newSegsByNet, 'B'), false);
  assert.deepStrictEqual(plain(b), { net: 'B', layer: 1, w: 0.1, x1: 0, y1: 5, x2: 10, y2: 5 });
  assert.deepStrictEqual(plain(res.groups[0].entries), [
    { net: 'A', len: 4, added: 6, residual: 0 },
    { net: 'B', len: 10, added: 0, residual: 0 }
  ]);

  // 短的那条不在 newSegsByNet 里：谁都不能动，残差如实报告
  const res2 = r.ecoTuneGroups([{ name: 'G', nets: ['A', 'B'], tolerance: 0.5 }],
    { A: [a], B: [b] }, { B: [b] }, {}, { clearance: 0.15 });
  assert.strictEqual(res2.ok, false);
  assert.deepStrictEqual(plain(res2.newSegsByNet), { B: [plain(b)] });
  assert.deepStrictEqual(plain(res2.groups[0].entries), [
    { net: 'A', len: 4, added: 0, residual: 6 },
    { net: 'B', len: 10, added: 0, residual: 0 }
  ]);
});

test('ecoTuneGroups：同一个网络出现在两个组里，前一组补的长度对后一组可见（网络名叫 __proto__ 也一样）', () => {
  const mine = seg('__proto__', 0, 0, 10, 0);     // 可改，10 mm
  const x = seg('X', 0, 5, 15, 5);               // 冻结，15 mm
  const y = seg('Y', 0, 9, 20, 9);               // 冻结，20 mm
  // 网络名叫 __proto__ 的表必须用 Object.create(null) 建（对象字面量里的 __proto__ 是设原型，不是自有属性）
  const segsByNet = Object.create(null);
  segsByNet.__proto__ = [mine]; segsByNet.X = [x]; segsByNet.Y = [y];
  const newSegsByNet = Object.create(null);
  newSegsByNet.__proto__ = [mine];
  const candByNet = Object.create(null);
  candByNet.__proto__ = [];
  const res = r.ecoTuneGroups([
    { name: 'A', nets: ['__proto__', 'X'], tolerance: 0.1 },
    { name: 'B', nets: ['__proto__', 'Y'], tolerance: 0.1 }
  ], segsByNet, newSegsByNet, candByNet, { clearance: 0.15 });
  assert.strictEqual(res.ok, true);
  // 组 A 补到 15，组 B 看到 15 再补到 20：总共只补 10，不是 15
  const total = r.ecoNetLen(newSegsByNet['__proto__']);
  assert.ok(Math.abs(total - 20) <= 0.1, '补后的总长 ' + total);
  assert.deepStrictEqual(plain(res.groups[0].entries), [
    { net: '__proto__', len: 10, added: 5, residual: 0 },
    { net: 'X', len: 15, added: 0, residual: 0 }
  ]);
  assert.deepStrictEqual(plain(res.groups[1].entries), [
    { net: '__proto__', len: 15, added: 5, residual: 0 },
    { net: 'Y', len: 20, added: 0, residual: 0 }
  ]);
});

console.log('\n' + passed + ' passed');
