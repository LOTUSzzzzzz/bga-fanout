'use strict';
/* eco-route.js 单测：屏蔽图、A*、折线化、精确校验与重试、单源 / 多源路由。
 * 运行：node test\eco-route.test.js   （退出码 0 即通过）
 */
const assert = require('assert');
const { loadEco, plain } = require('./eco-harness.js');

const r = loadEco(['eco-geom.js', 'eco-route.js']);

const WIN = { x0: 0, y0: 0, x1: 10, y1: 10 };
function opts(extra) {
  return Object.assign({ window: WIN, grid: 0.1, layer: 1, width: 0.1, clearance: 0.1 }, extra || {});
}
function circle(x, y, rad, layers, net) {
  return { shape: { t: 'c', x: x, y: y, r: rad }, layers: layers === undefined ? [1] : layers, net: net || 'X' };
}
function capsule(x1, y1, x2, y2, w, layers, net) {
  return { shape: { t: 's', x1: x1, y1: y1, x2: x2, y2: y2, r: w / 2 }, layers: layers === undefined ? [1] : layers, net: net || 'X' };
}
function term(x, y, net, rad) { return { x: x, y: y, r: rad === undefined ? 0.05 : rad, net: net || 'A' }; }
function pathLen(segs) {
  return segs.reduce(function (s, g) { return s + r.ecoSegLength(g); }, 0);
}
// 结果里的每一段都必须与障碍保持间距（精确判定，与屏蔽图的格心判定无关）。
function assertClear(segs, obstacles, o) {
  segs.forEach(function (s) {
    assert.strictEqual(r.ecoSegClear(s, o.width, o.clearance, o.layer, '', obstacles), true,
      '段 ' + JSON.stringify(plain(s)) + ' 违反间距');
  });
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

console.log('屏蔽图');

test('ecoStampShape：圆、胶囊、矩形按"线宽/2 + 间距"膨胀', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  // 圆 r=0.2 在 (5,5)：格心距离 < 0.2 + 0.15 才屏蔽
  r.ecoStampShape(m, { t: 'c', x: 5, y: 5, r: 0.2 }, 0.15);
  const at = (x, y) => m.data[Math.round(y / 0.1) * m.nx + Math.round(x / 0.1)];
  assert.strictEqual(at(5, 5), 1);
  assert.strictEqual(at(5.3, 5), 1, '0.3 < 0.35');
  assert.strictEqual(at(5.4, 5), 0, '0.4 > 0.35');
  assert.strictEqual(at(5, 5.3), 1);
  assert.strictEqual(at(5.2, 5.2), 1, '对角 0.283 < 0.35');
});

test('ecoStampShape：多边形内部整片屏蔽，边界外按膨胀量', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  r.ecoStampShape(m, { t: 'p', pts: [[2, 2], [4, 2], [4, 4], [2, 4]] }, 0.15);
  const at = (x, y) => m.data[Math.round(y / 0.1) * m.nx + Math.round(x / 0.1)];
  assert.strictEqual(at(3, 3), 1, '内部');
  assert.strictEqual(at(2, 2), 1, '角点');
  assert.strictEqual(at(4.1, 3), 1, '边界外 0.1 < 0.15');
  assert.strictEqual(at(4.2, 3), 0, '边界外 0.2 > 0.15');
  assert.strictEqual(at(1.8, 1.8), 0);
});

test('ecoStampObstacles：只盖该层存在的障碍；通孔（layers=null）每一层都盖', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  r.ecoStampObstacles(m, [circle(5, 5, 0.5, [2]), circle(2, 2, 0.5, null)], 1, 0.1, 0.1);
  const at = (x, y) => m.data[Math.round(y / 0.1) * m.nx + Math.round(x / 0.1)];
  assert.strictEqual(at(5, 5), 0, '第 2 层的障碍不该挡第 1 层');
  assert.strictEqual(at(2, 2), 1, '通孔要挡');
});

test('ecoMaskClone：副本互不影响', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  const c = r.ecoMaskClone(m);
  c.data[0] = 1;
  assert.strictEqual(m.data[0], 0);
  assert.strictEqual(c.nx, m.nx);
  assert.strictEqual(c.g, m.g);
});

console.log('\n最小堆');

test('ecoHeap：按 f 升序弹出，topF 给出刚弹出的 f', () => {
  const h = r.ecoHeapNew();
  [5, 1, 4, 2, 3].forEach(function (f, i) { r.ecoHeapPush(h, f, i); });
  const out = [];
  while (h.n > 0) { out.push(r.ecoHeapPop(h)); assert.strictEqual(h.topF, out.length); }
  assert.deepStrictEqual(out, [1, 3, 4, 2, 0]);
});

console.log('\nA*');

test('ecoAStar：空场走直线；斜向单步', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  const prox = r.ecoProxField(m);
  const cell = (x, y) => Math.round(y / 0.1) * m.nx + Math.round(x / 0.1);
  const a = r.ecoAStar(m, prox, null, [cell(1, 1)], cell(5, 1), {});
  assert.strictEqual(a.ok, true);
  assert.strictEqual(a.path.length, 41);
  const d = r.ecoAStar(m, prox, null, [cell(1, 1)], cell(3, 3), {});
  assert.strictEqual(d.path.length, 21, '斜率 1:1 的直线共 21 个格点');
});

test('ecoAStar：斜走不许擦角（两个正交邻格都被堵时不能斜穿）', () => {
  const m = { g: 1, x0: 0, y0: 0, nx: 2, ny: 2, data: new Uint8Array(4) };
  m.data[1] = 1;   // (1,0)
  m.data[2] = 1;   // (0,1)
  const prox = r.ecoProxField(m);
  const res = r.ecoAStar(m, prox, null, [0], 3, {});
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'no-path');
});

test('ecoAStar：maxExpand 截断', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  const prox = r.ecoProxField(m);
  const res = r.ecoAStar(m, prox, null, [10 * m.nx + 10], 90 * m.nx + 90, { maxExpand: 5 });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'max-expand');
});

test('ecoAStar：必须绕障时，hint 把路径拉到原路径那一侧', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  r.ecoStampShape(m, { t: 'c', x: 5, y: 5, r: 0.5 }, 0.15);
  const prox = r.ecoProxField(m);
  const cell = (x, y) => Math.round(y / 0.1) * m.nx + Math.round(x / 0.1);
  const ys = (p) => p.map(function (c) { return Math.floor(c / m.nx) * 0.1; });
  const up = r.ecoAStar(m, prox, r.ecoHintField(m, [{ x: 1, y: 5 }, { x: 5, y: 7 }, { x: 9, y: 5 }], 12),
    [cell(1, 5)], cell(9, 5), {});
  const down = r.ecoAStar(m, prox, r.ecoHintField(m, [{ x: 1, y: 5 }, { x: 5, y: 3 }, { x: 9, y: 5 }], 12),
    [cell(1, 5)], cell(9, 5), {});
  assert.strictEqual(up.ok, true);
  assert.strictEqual(down.ok, true);
  assert.ok(Math.max.apply(null, ys(up.path)) > 6, 'hint 在上：应从上方绕');
  assert.ok(Math.min.apply(null, ys(down.path)) < 4, 'hint 在下：应从下方绕');
});

console.log('\n折线化与精确校验');

test('ecoSimplify：共线中间点被去掉，折点保留', () => {
  const pts = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 1 }, { x: 4, y: 1 }];
  assert.deepStrictEqual(plain(r.ecoSimplify(pts)), [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 1 }, { x: 4, y: 1 }]);
});

test('ecoSegClear：间隙够 / 不够 / 不同层 / 同网', () => {
  const seg = { layer: 1, x1: 0, y1: 0, x2: 4, y2: 0 };
  assert.strictEqual(r.ecoSegClear(seg, 0.1, 0.1, 1, 'A', [capsule(0, 0.2, 4, 0.2, 0.1)]), true, '0.2 - 0.05 - 0.05 = 0.1');
  assert.strictEqual(r.ecoSegClear(seg, 0.1, 0.1, 1, 'A', [capsule(0, 0.19, 4, 0.19, 0.1)]), false);
  assert.strictEqual(r.ecoSegClear(seg, 0.1, 0.1, 1, 'A', [capsule(0, 0.19, 4, 0.19, 0.1, [2])]), true, '另一层');
  assert.strictEqual(r.ecoSegClear(seg, 0.1, 0.1, 1, 'A', [capsule(0, 0.19, 4, 0.19, 0.1, [1], 'A')]), true, '同网');
  assert.strictEqual(r.ecoSegClear(seg, 0.1, 0.1, 1, 'A', [circle(2, 0.2, 0.05)]), true);
  assert.strictEqual(r.ecoSegClear(seg, 0.1, 0.1, 1, 'A', [circle(2, 0.14, 0.05)]), false);
});

test('ecoBlockAlong：沿线段的格点全部被屏蔽', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  r.ecoBlockAlong(m, { x1: 1, y1: 1, x2: 3, y2: 1 });
  for (let x = 1; x <= 3.0001; x += 0.1) {
    assert.strictEqual(m.data[10 * m.nx + Math.round(x / 0.1)], 1, 'x=' + x);
  }
  assert.strictEqual(m.data[11 * m.nx + 20], 0);
});

console.log('\n单源路由');

test('空场：一条直线段，端点逐位等于端子坐标', () => {
  const o = opts();
  const res = r.ecoRoute([], term(1, 1), term(5, 1), o);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.segs.length, 1);
  assert.strictEqual(res.segs[0].x1, 1);
  assert.strictEqual(res.segs[0].y1, 1);
  assert.strictEqual(res.segs[0].x2, 5);
  assert.strictEqual(res.segs[0].y2, 1);
  near(pathLen(res.segs), 4);
});

test('斜向：一条 45° 线段', () => {
  const res = r.ecoRoute([], term(1, 1), term(3, 3), opts());
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.segs.length, 1);
  near(pathLen(res.segs), Math.sqrt(8));
});

test('绕障：直线上有焊盘 -> 绕过去，每一段都满足间距，总长变长', () => {
  const obs = [circle(3, 1, 0.5)];
  const o = opts();
  const res = r.ecoRoute(obs, term(1, 1), term(5, 1), o);
  assert.strictEqual(res.ok, true);
  assert.ok(res.segs.length >= 3, '至少拐两个弯');
  assertClear(res.segs, obs, o);
  assert.ok(pathLen(res.segs) > 4.2, 'len=' + pathLen(res.segs));
  assert.strictEqual(res.segs[0].x1, 1);
  assert.strictEqual(res.segs[0].y1, 1);
  const last = res.segs[res.segs.length - 1];
  assert.strictEqual(last.x2, 5);
  assert.strictEqual(last.y2, 1);
});

test('堵死：一道横贯窗口的墙 -> no-path', () => {
  const obs = [capsule(5, 0, 5, 10, 0.4)];
  const res = r.ecoRoute(obs, term(1, 1), term(8, 1), opts());
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'no-path');
  assert.deepStrictEqual(plain(res.segs), []);
});

test('通道：刚好够宽能过，窄一档就过不去', () => {
  const wide = [capsule(0, 1.0, 10, 1.0, 0.4), capsule(0, 1.9, 10, 1.9, 0.4)];
  const ok = r.ecoRoute(wide, term(1, 1.45), term(9, 1.45), opts());
  assert.strictEqual(ok.ok, true);
  assertClear(ok.segs, wide, opts());
  // 窄一档：两条障碍之间只剩 0.2mm 的缝（需要 0.1 + 2×0.1 = 0.3）。
  // 起点在下面、终点在上面，障碍横贯整个窗口，唯一的通路就是这条缝 -> 搜不到路。
  const narrow = [capsule(0, 1.0, 10, 1.0, 0.4), capsule(0, 1.6, 10, 1.6, 0.4)];
  const bad = r.ecoRoute(narrow, term(1, 0.5), term(9, 2.3), opts());
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.reason, 'no-path');
});

test('端子：起点落在焊盘中心，紧贴焊盘外侧的障碍不误伤', () => {
  // 焊盘 r=0.3，障碍胶囊离焊盘边缘 0.12（> 间距 0.1）
  const obs = [capsule(0.6, 0.6, 0.6, 1.4, 0.1)];
  const o = opts();
  const res = r.ecoRoute(obs, term(1, 1, 'A', 0.3), term(6, 1), o);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.segs[0].x1, 1);
  assert.strictEqual(res.segs[0].y1, 1);
  assertClear(res.segs, obs, o);
});

test('端口：起点在窗口边界上且不在格点上 -> 第一段从精确坐标出发', () => {
  const res = r.ecoRoute([], term(0.02, 5), term(5, 5), opts());
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.segs[0].x1, 0.02);
  assert.strictEqual(res.segs[0].y1, 5);
});

test('目标被压住：dst-blocked', () => {
  const obs = [circle(5, 5, 0.6)];
  const res = r.ecoRoute(obs, term(1, 5), term(5, 5), opts());
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'dst-blocked');
});

test('其它层的障碍不挡；同网障碍不挡', () => {
  const other = [circle(3, 1, 0.5, [2])];
  const a = r.ecoRoute(other, term(1, 1), term(5, 1), opts());
  assert.strictEqual(a.segs.length, 1);
  const same = [circle(3, 1, 0.5, [1], 'A')];
  const b = r.ecoRoute(same, term(1, 1, 'A'), term(5, 1, 'A'), opts());
  assert.strictEqual(b.segs.length, 1, '同网障碍被忽略');
});

test('hint：绕障方向跟着原路径走（上 / 下各一次），仍满足间距', () => {
  const obs = [circle(3, 3, 0.4)];
  const o = opts();
  const up = r.ecoRoute(obs, term(1, 3), term(5, 3), opts({ hint: [{ x: 1, y: 3 }, { x: 3, y: 5 }, { x: 5, y: 3 }] }));
  assert.strictEqual(up.ok, true);
  assertClear(up.segs, obs, o);
  const upMax = Math.max.apply(null, up.segs.map(function (s) { return Math.max(s.y1, s.y2); }));
  assert.ok(upMax > 3.5, 'upMax=' + upMax);   // 贴着障碍上沿（3 + 0.4 + 0.1 + 0.05 = 3.55）绕过去
  const down = r.ecoRoute(obs, term(1, 3), term(5, 3), opts({ hint: [{ x: 1, y: 3 }, { x: 3, y: 1 }, { x: 5, y: 3 }] }));
  assert.strictEqual(down.ok, true);
  assertClear(down.segs, obs, o);
  const downMin = Math.min.apply(null, down.segs.map(function (s) { return Math.min(s.y1, s.y2); }));
  assert.ok(downMin < 2.5, 'downMin=' + downMin);
});

test('o.fixed：预建屏蔽图 + 哈希与现建的结果一致', () => {
  const obs = [circle(3, 1, 0.5), capsule(1, 3, 4, 3, 0.2)];
  const o = opts();
  const fresh = r.ecoRoute(obs, term(1, 1), term(5, 1), o);
  const fixed = {
    mask: r.ecoStampObstacles(r.ecoGridNew(WIN, 0.1), obs, 1, 0.1, 0.1),
    hash: r.ecoHashOf(obs, 0.5)
  };
  const cached = r.ecoRoute([], term(1, 1), term(5, 1), opts({ fixed: fixed }));
  assert.strictEqual(cached.ok, true);
  assert.deepStrictEqual(plain(cached.segs), plain(fresh.segs));
  // 动态障碍叠在预建图上：新增一条挡路的线（不压住两端端子），必须绕开
  const dyn = [capsule(1.8, 1, 4.2, 1, 0.2)];
  const withDyn = r.ecoRoute(dyn, term(1, 1), term(5, 1), opts({ fixed: fixed }));
  assert.strictEqual(withDyn.ok, true);
  assertClear(withDyn.segs, obs.concat(dyn), o);
});

test('精确校验失败后的重试不会把终点格屏蔽掉（否则永远 no-path）', () => {
  // 障碍落在两个格点之间：格心判定放行直线，逐段精确校验差 0.0005 mm 判违例。
  // 重试时不能把终点格堵死 —— 堵死的话 A* 永远进不了终点，只能 no-path。
  const obs = [circle(4.55, 1.049, 0.0045)];
  const o = { window: WIN, grid: 0.1, layer: 1, width: 0.05, clearance: 0.02 };
  const res = r.ecoRoute(obs, term(1, 1, 'A', 0), term(5, 1, 'A', 0), o);
  assert.strictEqual(res.ok, true, 'reason=' + res.reason);
  assert.ok(res.retries >= 1, '应经过重试');
  assertClear(res.segs, obs, o);
  const last = res.segs[res.segs.length - 1];
  assert.strictEqual(last.x2, 5);
  assert.strictEqual(last.y2, 1);
});

test('ecoBlockAlong：keep 里的格点不被屏蔽', () => {
  const m = r.ecoGridNew(WIN, 0.1);
  const keep = {};
  keep[10 * m.nx + 20] = true;       // (2, 1)
  r.ecoBlockAlong(m, { x1: 1, y1: 1, x2: 3, y2: 1 }, keep);
  assert.strictEqual(m.data[10 * m.nx + 20], 0, 'keep 的格点仍为空');
  assert.strictEqual(m.data[10 * m.nx + 10], 1);
  assert.strictEqual(m.data[10 * m.nx + 30], 1);
});

test('障碍自带更大的 clearance：屏蔽图与精确校验都按较大者', () => {
  // 圆离直线 0.2：默认间距 0.1 够，障碍自带 0.3 不够
  const obs = [{ shape: { t: 'c', x: 3, y: 1.2, r: 0.05 }, layers: [1], net: 'X', clearance: 0.3 }];
  const o = opts();
  const res = r.ecoRoute(obs, term(1, 1), term(5, 1), o);
  assert.strictEqual(res.ok, true);
  assertClear(res.segs, obs, o);
  const straight = { layer: 1, x1: 1, y1: 1, x2: 5, y2: 1 };
  assert.strictEqual(r.ecoSegClear(straight, o.width, o.clearance, o.layer, '', obs), false, '直线按 0.3 判违例');
  const plain2 = [{ shape: obs[0].shape, layers: [1], net: 'X' }];
  assert.strictEqual(r.ecoSegClear(straight, o.width, o.clearance, o.layer, '', plain2), true,
    '不带 clearance 时直线按 0.1 判通过');
  assert.ok(res.segs.length >= 3, '应绕行');
});

console.log('\n多源路由');

test('ecoRouteTree：连到离目标最近的树节点，起点是那个节点的精确坐标', () => {
  const tree = [term(1, 1), term(1, 5)];
  const res = r.ecoRouteTree([], tree, term(6, 4), opts());
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.segs[0].x1, 1);
  assert.strictEqual(res.segs[0].y1, 5, '应从 (1,5) 出发');
  const last = res.segs[res.segs.length - 1];
  assert.strictEqual(last.x2, 6);
  assert.strictEqual(last.y2, 4);
});

test('ecoRouteTree：已布路径上的中间格点也能当起点（r = 0）', () => {
  // 树里第二个节点是已布路径上的一个格点（不是端子），目标离它更近。
  const tree = [term(1, 1), { x: 3, y: 1, r: 0, net: 'A' }];
  const res = r.ecoRouteTree([], tree, term(3, 5), opts());
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.segs[0].x1, 3, '应从格点 (3,1) 出发');
  assert.strictEqual(res.segs[0].y1, 1);
  const last = res.segs[res.segs.length - 1];
  assert.strictEqual(last.x2, 3);
  assert.strictEqual(last.y2, 5);
});

console.log('\n' + passed + ' passed');
