'use strict';
/* eco.js（编排）单测：合成板上的端到端 ECO + 随机种子的性质测试。
 * 运行：node test\eco.test.js   （退出码 0 即通过）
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

/* ---------------- 独立的校验（不经过引擎自己的校验函数） ---------------- */

function shapesOf(board) {
  const out = [];
  board.pads.forEach((p) => out.push({ key: 'p' + p.id, shape: eco.ecoShapeOfPad(p), layers: p.layer === null ? null : [p.layer], net: p.net }));
  board.vias.forEach((v) => out.push({ key: 'v' + v.id, shape: eco.ecoShapeOfVia(v), layers: null, net: v.net }));
  board.segs.forEach((s) => out.push({ key: 's' + s.id, shape: eco.ecoShapeOfSeg(s), layers: [s.layer], net: s.net }));
  board.pours.forEach((g) => out.push({ key: 'g' + g.id, shape: eco.ecoShapeOfPour(g), layers: [g.layer], net: g.net }));
  return out;
}

// 暴力两两比较：所有异网、同层的铜皮对，间隙都要 ≥ clearance。返回违例数。
// skipPours：铺铜不拆、与铺铜的违例只报告（见 ecoRun），独立校验里同样不计入。
function bruteDrc(board, clearance, skipPours) {
  const list = shapesOf(board);
  let bad = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.net === b.net) { continue; }
      if (skipPours && (a.key[0] === 'g' || b.key[0] === 'g')) { continue; }
      if (a.layers && b.layers && a.layers.indexOf(b.layers[0]) < 0 && b.layers.indexOf(a.layers[0]) < 0) { continue; }
      if (eco.ecoGap(a.shape, b.shape) < clearance - 1e-6) { bad++; }
    }
  }
  return bad;
}

// 暴力连通：同网络的焊盘之间是否由相互接触的图元连成一片（只看线段 / 过孔 / 焊盘，不看铺铜）。
function bruteConnected(board, net) {
  const list = shapesOf(board).filter((s) => s.net === net && s.key[0] !== 'g');
  const n = list.length;
  const parent = list.map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = list[i], b = list[j];
      if (a.layers && b.layers && a.layers.indexOf(b.layers[0]) < 0 && b.layers.indexOf(a.layers[0]) < 0) { continue; }
      if (eco.ecoGap(a.shape, b.shape) <= 1e-6) { parent[find(i)] = find(j); }
    }
  }
  const pads = [];
  list.forEach((s, i) => { if (s.key[0] === 'p') { pads.push(find(i)); } });
  return pads.length > 0 && pads.every((g) => g === pads[0]);
}

function assertInvariants(board, fanout, res, label) {
  assert.strictEqual(res.ok, true, label + ' 应成功，实际 reason=' + res.reason +
    ' unroutable=' + JSON.stringify(plain(res.unroutable || [])) + ' drc=' + JSON.stringify(plain(res.drc.slice(0, 3))));
  assert.strictEqual(res.drc.length, 0, label + ' drc');
  assert.deepStrictEqual(plain(res.broken), [], label + ' broken');
  assert.strictEqual(res.outside.changed, 0, label + ' outside ' + JSON.stringify(plain(res.outside.details)));
  assert.deepStrictEqual(plain(res.contain), [], label + ' contain');
  const after = eco.ecoApplyChanges(board, res.removed, res.added.filter((a) => a.kind === 'seg' && a.id === undefined).map((a) => ({
    net: a.net, layer: a.layer, w: a.w, x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2
  })), fanout, 1);
  assert.strictEqual(bruteDrc(after.board, RULES.clearance, true), 0, label + ' 独立 DRC');
  // 重布出来的新线段必须连铺铜也绕开（铺铜只有"新器件焊盘 / 扇出铜皮"可以压到）
  const rerouted = after.board.segs.filter((s) => s.net !== undefined && res.victims.indexOf(s.net) >= 0 && String(s.id)[0] === 'n');
  rerouted.forEach((s) => {
    after.board.pours.forEach((g) => {
      if (g.net === s.net || g.layer !== s.layer) { return; }
      const gap = eco.ecoGap(eco.ecoShapeOfSeg(s), eco.ecoShapeOfPour(g));
      assert.ok(gap >= RULES.clearance - 1e-6, label + ' 重布线段压到铺铜 ' + g.id + ' gap=' + gap);
    });
  });
  res.victims.forEach((net) => {
    assert.strictEqual(bruteConnected(after.board, net), true, label + ' 独立连通 ' + net);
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
  // 窗口 = 新器件焊盘 ∪ 计划孔 / 短线的包围盒外扩 3mm：左下角焊盘半径 0.2 -> -0.2 - 3 = -3.2；
  // 右上角孔心 1.6 + 0.4 = 2.0，半径 0.2 -> 2.2 + 3 = 5.2。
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

console.log('\n性质测试（随机种子）');

function rng(seed) {
  let s = seed;
  return function () { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

test('40 个随机板：ok 时四条不变量成立；不 ok 时 reason 有值', () => {
  let okCount = 0;
  for (let seed = 1; seed <= 40; seed++) {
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
    const res = eco.ecoRun(board, fanout, OPTS);
    const label = 'seed ' + seed;
    if (res.ok) {
      okCount++;
      assertInvariants(board, fanout, res, label);
    } else {
      assert.ok(typeof res.reason === 'string' && res.reason.length > 0, label + ' 没有 reason');
      if (res.reason === 'unroutable' || res.reason === 'protected-net' || res.reason === 'plan-conflict') {
        assert.deepStrictEqual(plain(res.removed), [], label + ' 失败却带了 removed');
        assert.deepStrictEqual(plain(res.added), [], label + ' 失败却带了 added');
      }
    }
  }
  assert.ok(okCount >= 20, '40 个随机板里至少 20 个应能重布成功，实际 ' + okCount);
});

console.log('\n' + passed + ' passed');
