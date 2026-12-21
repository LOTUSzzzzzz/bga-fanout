'use strict';
const assert = require('assert');
const g = require('../src/geometry.js');

function makeGrid(cols, rows, pitch) {
  const pads = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pads.push({ x: c * pitch, y: r * pitch });
    }
  }
  return pads;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

console.log('geoDetectArray');

test('29x33 全阵：pitch 0.8，行列正确', () => {
  const r = g.geoDetectArray(makeGrid(29, 33, 0.8));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.cols, 29);
  assert.strictEqual(r.rows, 33);
  assert.ok(Math.abs(r.pitch - 0.8) < 1e-9);
  assert.strictEqual(r.warn, null);
});

test('缺球仍识别：≤5% 容差内不警告，>5% 给出 depopulated 警告', () => {
  const full = makeGrid(29, 33, 0.8);
  // 3 / 957 = 0.31% < 5%：设计规格允许的容差，必须静默识别
  const few = full.slice();
  few.pop();
  few.pop();
  few.pop();
  const r1 = g.geoDetectArray(few);
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.warn, null);

  // 挖掉中心 5x10 = 50 球，50 / 957 = 5.22% > 5%：仍识别，但必须告警
  const many = full.filter(function (p) {
    const c = Math.round(p.x / 0.8);
    const r = Math.round(p.y / 0.8);
    return !(r >= 13 && r <= 17 && c >= 10 && c <= 19);
  });
  assert.strictEqual(many.length, 907);
  const r2 = g.geoDetectArray(many);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.cols, 29);
  assert.strictEqual(r2.rows, 33);
  assert.ok(Math.abs(r2.occupancy - 907 / 957) < 1e-9);
  assert.strictEqual(r2.warn, 'depopulated');
});

test('矩形阵（X 0.8 / Y 0.65）识别成功：pitchX / pitchY 分开给', () => {
  const pads = [];
  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) pads.push({ x: c * 0.8, y: r * 0.65 });
  }
  const r = g.geoDetectArray(pads);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.pitchX - 0.8) < 1e-9);
  assert.ok(Math.abs(r.pitchY - 0.65) < 1e-9);
  assert.strictEqual(r.cols, 20);
  assert.strictEqual(r.rows, 20);
  assert.strictEqual(r.warn, null);
});

test('列距忽大忽小（两套网格错开 0.1mm）必须拒绝：ragged-grid', () => {
  // 仿 CPU1：主网格 0.8，另一套整体平移 0.106mm，两套各占一半的位置。
  const pads = [];
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      if ((r + c) % 2 === 0) { pads.push({ x: c * 0.8, y: r * 0.8 }); }
      else { pads.push({ x: c * 0.8 + 0.106, y: r * 0.8 + 0.025 }); }
    }
  }
  const r = g.geoDetectArray(pads);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'ragged-grid');
  assert.strictEqual(r.axis, 'x');
});

test('零星几个不在网格上的焊盘（安装孔等）不影响识别', () => {
  const pads = makeGrid(10, 10, 0.8);
  pads.push({ x: -5, y: -5 }, { x: 12, y: -5 }, { x: -5, y: 12 }, { x: 12, y: 12 });
  const r = g.geoDetectArray(pads);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.pitch - 0.8) < 1e-9);
});

test('焊盘太少必须拒绝', () => {
  const r = g.geoDetectArray(makeGrid(5, 5, 0.8));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'too-few-pads');
});

console.log('\ngeoClassifyNet');

test('地网络（含后缀与数字）', () => {
  ['GND', 'GND_3V3', 'VSS_1', 'AGND_2', 'DGND_CORE', 'GND/ANA', 'GND-ANA', 'GND1', 'VSS0', 'AGND3',
   'PGND', 'GNDA', 'GNDD', 'VSSA', 'VSSD', '0V', 'gnd'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'ground', n);
  });
});

test('电源网络（词在任意边界）', () => {
  ['VCC', 'VDD', 'VDDIO', 'VBAT', 'CKA_VDD', 'CKA_VDDA', 'VDDQ_DDR', 'VDD3', 'VDDD', 'VCCIO',
   'AVDD', 'DVDD', 'PVDD', 'VREF_A', 'PVIN', 'PVCC', 'VBUS', 'VTT', 'VIN_12',
   '+3V3', '+3V3_S0', '1V2', 'VCC_1V2', '3.3V', '0.9V', 'VCC-1V2', 'COMMON_VCC', 'vcc_1v2'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'power', n);
  });
});

test('带"+"前缀的电源轨 / 地（CPU1 的 +VCCCORE 这类网络名）', () => {
  ['+VCC', '+VCCCORE', '+VCCGT', '+VCCIN_AUX_CPU', '+VCC1P05_PROC', '+VCC1P8_PROC',
   '+VCCIN_AUX_FLTR', '+VCCIN_AUX_EDGECAP', '+VDD2_EDGECAP', '++VCC', '+3V3'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'power', n);
  });
  ['+GND', '+GND_CORE', '+VSS'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'ground', n);
  });
  // 带"+"的信号提示词仍然优先：引用电源名的信号不能判成电源。
  ['+VCC_EN2', '+GND_SENSE', '+VDD_PG', '+VCC_MON'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'signal', n);
  });
  // 只有"+"或"+ 空格"：没有可判的词，按信号处理，不算空网络。
  assert.strictEqual(g.geoClassifyNet('+'), 'signal');
  assert.strictEqual(g.geoClassifyNet('++'), 'signal');
});

test('信号提示词优先（前缀、后缀、带数字都算）', () => {
  ['VBUS_DET_P', 'GND_SENSE_MON', '1V8_EN', 'EN_VDD', 'PG_VDD', 'INT_VDD',
   'VCC_EN2', 'P3V3_EN2', 'VDD_MON', 'VCC_PG'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'signal', n);
  });
});

test('纯信号网络', () => {
  ['PCIE_TX0P', 'DDR_DQ0', 'CLK_100M', 'SDA', 'CKA_OE1'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'signal', n);
  });
});

test('空与空白网络', () => {
  assert.strictEqual(g.geoClassifyNet(''), 'none');
  assert.strictEqual(g.geoClassifyNet('   '), 'none');
  assert.strictEqual(g.geoClassifyNet(null), 'none');
  assert.strictEqual(g.geoClassifyNet(undefined), 'none');
});

console.log('\ngeoPlan');

function pad(x, y, net, number) {
  return { x: x, y: y, net: net, number: number, r: 0.195 };
}

test('信号球每球一孔，孔在对角 +pitch/2', () => {
  const pads = makeGrid(3, 3, 0.8).map((p, i) => pad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.items.length, 9);
  const it = r.items[0];
  assert.ok(Math.abs(it.via.x - (it.pad.x + 0.4)) < 1e-9);
  assert.ok(Math.abs(it.via.y - (it.pad.y + 0.4)) < 1e-9);
});

test('电源/地和空网络默认跳过', () => {
  const pads = [
    pad(0, 0, 'GND', 'A1'),
    pad(0.8, 0, '+3V3', 'A2'),
    pad(1.6, 0, '', 'A3'),
    pad(2.4, 0, 'SIG', 'A4')
  ];
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.skipped.power, 2);
  assert.strictEqual(r.skipped.none, 1);
});

test('allowedNets 完全覆盖自动分类', () => {
  const pads = [
    pad(0, 0, 'GND', 'A1'),
    pad(0.8, 0, 'SIG', 'A2'),
    pad(1.6, 0, '+3V3', 'A3')
  ];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedNets: { GND: true, '+3V3': true }
  });
  assert.strictEqual(r.items.length, 2);
  assert.ok(r.items.every((it) => it.net !== 'SIG'));
});

test('已有过孔压住计划孔 -> 报 via-via 冲突', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { vias: [{ x: 0.4, y: 0.4, r: 0.2, net: 'OTHER' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 1);
  assert.strictEqual(r.conflicts[0].kind, 'via-via');
});

test('同网络障碍不算冲突', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { vias: [{ x: 0.4, y: 0.4, r: 0.2, net: 'SIG' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 0);
});

test('相邻焊盘压线 -> 报 trace-pad 冲突', () => {
  const pads = [
    { x: 0, y: 0, net: 'SIG', number: 'A1', r: 0.195 },
    { x: 0.4, y: 0.4, net: 'OTHER', number: 'A2', r: 0.195 }
  ];
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.ok(r.conflicts.some((c) => c.kind === 'via-pad' || c.kind === 'trace-pad'));
});

test('过孔压到已有走线 -> 报 via-track 冲突', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = {
    tracks: [{ x1: 0.6, y1: 0.1, x2: 0.6, y2: 0.7, width: 0.15, net: 'OTHER' }]
  };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 1);
  assert.strictEqual(r.conflicts[0].kind, 'via-track');
});

test('过孔压到相邻焊盘 -> 明确报 via-pad', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { pads: [{ x: 0.4, y: 0.4, r: 0.195, net: 'OTHER', number: 'B1' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.ok(r.conflicts.some((c) => c.kind === 'via-pad'), 'expected a via-pad conflict');
});

test('只有短线压到相邻焊盘 -> 报 trace-pad（不误报 via-pad）', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { pads: [{ x: 0.4, y: 0, net: 'OTHER', number: 'B1', r: 0.195 }] };
  const r = g.geoPlan(pads, {
    pitch: 1.6, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 1);
  assert.strictEqual(r.conflicts[0].kind, 'trace-pad');
});

test('焊盘没有 r 字段也要做冲突检查（不能静默放过）', () => {
  const pads = [{ x: 0, y: 0, net: 'SIG', number: 'A1' }];
  const obstacles = { vias: [{ x: 0.4, y: 0.4, net: 'OTHER' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.ok(r.conflicts.length > 0, 'missing radii must not silently disable checks');
  assert.strictEqual(r.conflicts[0].kind, 'via-via');
});

test('调用方把 BGA 自己的焊盘也传进来时不重复计数', () => {
  const pads = [pad(0, 0, 'SIG', 'A1'), pad(0.4, 0.4, 'OTHER', 'A2')];
  const base = { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 };
  const a = g.geoPlan(pads, base);
  assert.ok(a.conflicts.length > 0, 'fixture must produce conflicts');
  const b = g.geoPlan(pads, { pitch: base.pitch, viaDiameter: base.viaDiameter,
    trackWidth: base.trackWidth, clearance: base.clearance, obstacles: { pads: pads } });
  assert.strictEqual(b.conflicts.length, a.conflicts.length);
});

test('allowedNets 模式下被取消勾选的球计入 deselected', () => {
  const pads = [pad(0, 0, 'GND', 'A1'), pad(0.8, 0, 'SIG', 'A2')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedNets: { GND: true }
  });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.skipped.deselected, 1);
  assert.strictEqual(r.skipped.power, 0);
});

test('出线方向 sw 时孔落在左下', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, direction: 'sw', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15
  });
  assert.ok(Math.abs(r.items[0].via.x - (-0.4)) < 1e-9);
  assert.ok(Math.abs(r.items[0].via.y - (-0.4)) < 1e-9);
});

test('计划项字段形状完整', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15
  });
  const it = r.items[0];
  assert.strictEqual(it.net, 'SIG');
  assert.strictEqual(it.number, 'A1');
  assert.ok(it.via.r > 0);
  assert.strictEqual(it.trace.width, 0.15);
  assert.strictEqual(it.trace.net, 'SIG');
  ['x1', 'y1', 'x2', 'y2'].forEach((k) => assert.strictEqual(typeof it.trace[k], 'number', k));
});

test('allowedNets 里显式 false 表示不扇出', () => {
  const pads = [pad(0, 0, 'GND', 'A1'), pad(0.8, 0, 'SIG', 'A2')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedNets: { GND: true, SIG: false }
  });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].net, 'GND');
  assert.strictEqual(r.skipped.deselected, 1);
});

test('allowedPads：单颗焊盘的勾选优先于网络清单（按焊盘在数组里的序号）', () => {
  const pads = [pad(0, 0, 'GND', 'A1'), pad(0.8, 0, 'GND', 'A2'), pad(1.6, 0, 'GND', 'A3')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedNets: { GND: false }, allowedPads: { 1: true }
  });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].number, 'A2');
  assert.strictEqual(r.skipped.deselected, 2);
  assert.strictEqual(r.skipped.power, 0);
});

test('allowedPads：单颗取消优先于网络清单', () => {
  const pads = [pad(0, 0, 'GND', 'A1'), pad(0.8, 0, 'GND', 'A2')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedNets: { GND: true }, allowedPads: { 0: false }
  });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].number, 'A2');
  assert.strictEqual(r.skipped.deselected, 1);
});

test('allowedPads：没有网络清单时也能用；没给序号的焊盘照旧按开关走', () => {
  const pads = [pad(0, 0, 'SIG', 'A1'), pad(0.8, 0, 'GND', 'A2'), pad(1.6, 0, '', 'A3')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedPads: { 0: false, 2: true }
  });
  assert.deepStrictEqual(r.items.map((it) => it.number), ['A3']);
  assert.strictEqual(r.skipped.deselected, 1);
  assert.strictEqual(r.skipped.power, 1);
  assert.strictEqual(r.skipped.none, 0);
});

test('allowedPads：0.4mm 紧焊盘阵列同样优先', () => {
  const pads = makeGrid(4, 4, 0.4).map((p, i) => ({ x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: 0.125 }));
  const r = g.geoPlan(pads, {
    pitch: 0.4, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10,
    allowedNets: {}, allowedPads: { 5: true }
  });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].number, 'A5');
  assert.strictEqual(r.skipped.deselected, 15);
});

test('计划项带焊盘序号 padIndex（三套规划器都带，按 pads 数组里的位置）', () => {
  const pads = makeGrid(3, 3, 0.8).map((p, i) => pad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.deepStrictEqual(r.items.map((it) => it.padIndex), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  // 跳过别的球之后，序号仍是它在原数组里的位置
  const r2 = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, allowedNets: {}, allowedPads: { 4: true }
  });
  assert.strictEqual(r2.items.length, 1);
  assert.strictEqual(r2.items[0].padIndex, 4);
  // 逐球避让
  const loose = makeShiftedLattice(8, 8, 0.8, 0.106, 0.025);
  const r3 = g.geoPlanLoose(loose, {
    step: 0.4, direction: 'ne', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10
  });
  assert.ok(r3.items.length > 0);
  r3.items.forEach((it) => {
    const p = loose[it.padIndex];
    assert.ok(p, 'padIndex 越界: ' + it.padIndex);
    assert.strictEqual(p.number, it.number);
    assert.strictEqual(p.net, it.net);
    assert.ok(Math.abs(p.x - it.pad.x) < 1e-9 && Math.abs(p.y - it.pad.y) < 1e-9);
  });
  // 0.4mm 紧焊盘阵列
  const tight = makeGrid(4, 4, 0.4).map((p, i) => ({ x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: 0.125 }));
  const r4 = g.geoPlan(tight, {
    pitch: 0.4, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10,
    allowedNets: {}, allowedPads: { 7: true }
  });
  assert.strictEqual(r4.items.length, 1);
  assert.strictEqual(r4.items[0].padIndex, 7);
});

test('名为 constructor 的网络不会被原型链放行', () => {
  const pads = [pad(0, 0, 'constructor', 'A1')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, allowedNets: {}
  });
  assert.strictEqual(r.items.length, 0);
  assert.strictEqual(r.skipped.deselected, 1);
});

test('两个缺 r 的焊盘之间必须报冲突（焊盘侧归一化）', () => {
  const pads = [{ x: 0, y: 0, net: 'SIG', number: 'A1' }, { x: 0.4, y: 0.4, net: 'OTHER', number: 'A2' }];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15
  });
  assert.ok(r.conflicts.length > 0, 'pad-side missing radius must not disable checks');
});

test('无网络球之间也要查冲突（空网络不算同网）', () => {
  const pads = [{ x: 0, y: 0, net: '', number: 'A1' }, { x: 0.4, y: 0.4, net: '', number: 'A2' }];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, skipNC: false
  });
  // 精确计数：A1 的过孔落在 A2 中心、A1 的短线也止于 A2，恰好 via-pad + trace-pad。
  // 若去掉"跳过与自身比较"，每个焊盘还会与自己比一次，变成 4，这条断言就是钉子。
  assert.strictEqual(r.conflicts.length, 2);
});

test('单个无网络球不能与自己冲突', () => {
  const pads = [{ x: 0, y: 0, net: '', number: 'N1' }];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, skipNC: false
  });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.conflicts.length, 0);
});

/* ---------------- 盘中孔（via-in-pad / POFV，0.2.6） ----------------
 * 孔心与焊盘同心、没有短线。最要紧的是两件事：别把"孔自己坐着的那个焊盘"算成冲突，
 * 以及没有线段时不能拿 null 去算 trace-pad。
 */

test('盘中孔：孔心与焊盘中心重合，且不生成短线', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, direction: 'center', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15
  });
  assert.strictEqual(r.items.length, 1);
  const it = r.items[0];
  assert.strictEqual(it.via.x, it.pad.x);
  assert.strictEqual(it.via.y, it.pad.y);
  assert.strictEqual(it.trace, null, '盘中孔不该产生零长短线');
  assert.strictEqual(it.via.r, 0.2);
});

test('盘中孔：相邻焊盘（0.8mm、不同网）不报 via-pad / trace-pad 冲突', () => {
  // 0.8 − 0.195（焊盘半径）− 0.2（过孔半径）= 0.405 > 0.15：默认尺寸下盘中孔合法
  const pads = [pad(0, 0, 'SIG_A', 'A1'), pad(0.8, 0, 'SIG_B', 'A2')];
  const r = g.geoPlan(pads, {
    pitch: 0.8, direction: 'center', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15
  });
  assert.strictEqual(r.items.length, 2);
  assert.strictEqual(r.conflicts.length, 0);
});

test('盘中孔：无网络球（net 空串）也不与自己冲突', () => {
  const pads = [{ x: 0, y: 0, net: '', number: 'N1', r: 0.195 }];
  const r = g.geoPlan(pads, {
    pitch: 0.8, direction: 'center', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, skipNC: false
  });
  assert.strictEqual(r.items.length, 1);
  // 空网络不算"同网"，所以这里唯一能挡住自比的只有恒等跳过（op === p）。
  assert.strictEqual(r.conflicts.length, 0);
});

test('盘中孔：压在焊盘中心的异网过孔仍报 via-via 冲突', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { vias: [{ x: 0, y: 0, r: 0.2, net: 'OTHER' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, direction: 'center', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 1);
  assert.strictEqual(r.conflicts[0].kind, 'via-via');
});

test('geoViaFitsPad：盘径必须不大于焊盘直径', () => {
  assert.strictEqual(g.geoViaFitsPad(0.4, 0.39), false);
  assert.strictEqual(g.geoViaFitsPad(0.3, 0.39), true);
  assert.strictEqual(g.geoViaFitsPad(0.39, 0.39), true);
});

console.log('\ngeoDogBoneFit');

test('0.8mm 默认参数：五项间隙数值正确，ok，最紧的是焊盘到孔盘', () => {
  const r = g.geoDogBoneFit(0.8, 0.39, 0.4, 0.15, 0.15);
  assert.ok(r);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.gaps.padToVia - 0.170685) < 1e-5);
  assert.ok(Math.abs(r.gaps.padToTrack - 0.295685) < 1e-5);
  assert.ok(Math.abs(r.gaps.viaToTrack - 0.290685) < 1e-5);
  assert.ok(Math.abs(r.gaps.trackToTrack - 0.415685) < 1e-5);
  assert.ok(Math.abs(r.gaps.viaToVia - 0.4) < 1e-9);
  assert.strictEqual(r.limiting, 'padToVia');
  assert.strictEqual(r.shortfalls.length, 0);
});

test('0.5mm / 0.25 焊盘 / 0.25 孔盘 / 0.10 间距：可行，焊盘到孔盘 0.1036', () => {
  const r = g.geoDogBoneFit(0.5, 0.25, 0.25, 0.15, 0.10);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.gaps.padToVia - 0.103553) < 1e-5);
  assert.strictEqual(r.limiting, 'padToVia');
});

test('0.4mm / 0.20 焊盘 / 0.25 孔盘：焊盘到孔盘与孔盘到线都不达标', () => {
  const r = g.geoDogBoneFit(0.4, 0.2, 0.25, 0.15, 0.10);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.shortfalls.map((s) => s.pair), ['焊盘到孔盘', '孔盘到线']);
});

test('非法入参返回 null', () => {
  assert.strictEqual(g.geoDogBoneFit(NaN, 0.39, 0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit(0.8, 0, 0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit(0.8, 0.39, -0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit('0.8', 0.39, 0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit(0.8, 0.39, 0.4, 0.15, undefined), null);
});

console.log('\ngeoRecommend');

test('0.8mm / 0.39 焊盘：推荐值与现行默认逐项相同', () => {
  const r = g.geoRecommend(0.8, 0.39);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, {
    direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15
  });
});

test('0.65mm / 0.35 焊盘：0.35/0.2 孔、间距 0.10', () => {
  const r = g.geoRecommend(0.65, 0.35);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, {
    direction: 'ne', viaDiameter: 0.35, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.10
  });
});

test('0.5mm / 0.25 焊盘：0.25/0.15 孔、间距 0.10', () => {
  const r = g.geoRecommend(0.5, 0.25);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, {
    direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10
  });
  assert.ok(Math.abs(r.gaps.padToVia - 0.103553) < 1e-5);
});

test('0.4mm / 0.20 焊盘：狗骨无解，改推盘中孔（mode=vip）', () => {
  const r = g.geoRecommend(0.4, 0.2);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mode, 'vip');
  assert.strictEqual(r.params.direction, 'center');
  assert.strictEqual(r.params.viaDiameter, 0.25);
  assert.strictEqual(r.params.viaDrill, 0.15);
  assert.strictEqual(r.gaps, null);
  assert.ok(r.notes.some((n) => n.indexOf('盘中孔') >= 0));
});

test('0.4mm / 0.25 焊盘：盘中孔 0.15 / 0.25（目标极限组合）', () => {
  const r = g.geoRecommend(0.4, 0.25);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mode, 'vip');
  assert.deepStrictEqual(r.params, { direction: 'center', viaDiameter: 0.25, viaDrill: 0.15, clearance: 0.10 });
});

test('狗骨有解的档位仍是 dogbone（0.8 / 0.65 / 0.5，以及焊盘够小的 0.45 / 0.18）', () => {
  [[0.8, 0.39], [0.65, 0.35], [0.5, 0.25], [0.45, 0.18]].forEach((pair) => {
    assert.strictEqual(g.geoRecommend(pair[0], pair[1]).mode, 'dogbone', 'pitch ' + pair[0]);
  });
});

test('非法入参：无解且给出原因', () => {
  const a = g.geoRecommend(0, 0.39);
  assert.strictEqual(a.ok, false);
  assert.ok(a.notes.length > 0);
  assert.strictEqual(g.geoRecommend(0.8, NaN).ok, false);
});

console.log('\ngeoPlan 计划级冲突');

function finePad(x, y, net, number) {
  return { x: x, y: y, net: net, number: number, r: 0.125 };
}

test('计划级：0.5mm 阵列 + 盘径 0.45 -> 相邻孔盘与孔盘到线两条 plan-gap', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.5, viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10 });
  const planGaps = r.conflicts.filter((c) => c.kind === 'plan-gap');
  assert.strictEqual(planGaps.length, 2);
  assert.deepStrictEqual(planGaps.map((c) => c.detail), ['相邻孔盘', '孔盘到线']);
  assert.ok(Math.abs(planGaps[0].gap - 0.05) < 1e-9);
  assert.ok(Math.abs(planGaps[1].gap - 0.053553) < 1e-5);
  assert.ok(planGaps.every((c) => c.number === '*' && c.required === 0.10));
  // 逐球检查照常报 via-pad（孔盘压到相邻焊盘）
  assert.ok(r.conflicts.some((c) => c.kind === 'via-pad'));
});

test('计划级：0.8mm 默认参数不新增任何冲突', () => {
  const pads = makeGrid(5, 5, 0.8).map((p, i) => pad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.conflicts.length, 0);
});

test('计划级：没有任何球被选中时不检查', () => {
  const pads = makeGrid(5, 5, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, {
    pitch: 0.5, viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10, allowedNets: {}
  });
  assert.strictEqual(r.items.length, 0);
  assert.strictEqual(r.conflicts.length, 0);
});

test('计划级：盘中孔 0.5mm + 盘径 0.45 -> 恰有一条相邻孔盘 plan-gap', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, {
    pitch: 0.5, direction: 'center', viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10
  });
  const planGaps = r.conflicts.filter((c) => c.kind === 'plan-gap');
  assert.strictEqual(planGaps.length, 1);
  assert.strictEqual(planGaps[0].detail, '相邻孔盘');
  assert.ok(Math.abs(planGaps[0].gap - 0.05) < 1e-9);
});

test('geoMinPadDia：空数组返回 null；全无半径走 fallback；混合取最小', () => {
  assert.strictEqual(g.geoMinPadDia([], 0.195), null);
  assert.strictEqual(g.geoMinPadDia([{ x: 0, y: 0 }, { x: 0.8, y: 0 }], 0.195), 0.39);
  assert.ok(Math.abs(g.geoMinPadDia([{ x: 0, y: 0, r: 0.125 }, { x: 0.5, y: 0, r: 0.1 }], 0.195) - 0.2) < 1e-9);
});

console.log('\n0.4.0 接线纯函数');

test('geoRuleHoleCeiling：孔径上限 = 盘径上限 − 2×环宽；非法入参 null', () => {
  assert.ok(Math.abs(g.geoRuleHoleCeiling(0.44137, 0.05) - 0.34137) < 1e-9);
  assert.ok(Math.abs(g.geoRuleHoleCeiling(0.2571, 0.05) - 0.1571) < 1e-9);
  assert.strictEqual(g.geoRuleHoleCeiling(null, 0.05), null);
  assert.strictEqual(g.geoRuleHoleCeiling(0.44, undefined), null);
  assert.strictEqual(g.geoRuleHoleCeiling(0.44, -0.05), null);
  assert.strictEqual(g.geoRuleHoleCeiling('0.44', 0.05), null);
});

test('geoRuleHoleConflict：孔径下限高于上限才报；没读到规则恒为 false', () => {
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, 0.3), true);
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, 0.15), false);
  assert.strictEqual(g.geoRuleHoleConflict(null, 0.05, 0.3), false);
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, undefined), false);
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, '0.3'), false);
});

test('geoFabNotes：孔径 < 0.2 与间距 < 0.10 各一句；推荐无解单独一句', () => {
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15 }, null), []);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.15, clearance: 0.10 }, null),
    ['孔径 0.15 mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）']);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.09 }, null),
    ['间距 0.09 mm 已是 BGA 处下限']);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15 }, { ok: false }),
    ['这档 pitch 狗骨放不下，盘中孔也放不下']);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15 }, { ok: false, notes: ['X'] }), ['X']);
  // 参数缺失 / 非数值不产生提示（不能把 undefined 当成 0 报"低于下限"）
  assert.deepStrictEqual(g.geoFabNotes({}, null), []);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: NaN, clearance: '0.05' }, null), []);
});

test('geoMmText：最多 2 位小数、去掉尾随零（0.201 -> 0.2，0.3988 -> 0.4）', () => {
  assert.strictEqual(g.geoMmText(0.4), '0.4');
  assert.strictEqual(g.geoMmText(0.441), '0.44');
  assert.strictEqual(g.geoMmText(0.201), '0.2');
  assert.strictEqual(g.geoMmText(0.3988), '0.4');
  assert.strictEqual(g.geoMmText(0.5004), '0.5');
  assert.strictEqual(g.geoMmText(10), '10');
  assert.strictEqual(g.geoMmText(0.15), '0.15');
  assert.strictEqual(g.geoMmText(NaN), '—');
});

test('geoApplyRecommend：只写几何五项；无解时不动', () => {
  const p = { direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15,
              skipPower: true, skipNC: true, allowSkipConflict: false };
  assert.strictEqual(g.geoApplyRecommend(p, g.geoRecommend(0.5, 0.25)), true);
  assert.strictEqual(p.viaDiameter, 0.25);
  assert.strictEqual(p.viaDrill, 0.15);
  assert.strictEqual(p.clearance, 0.10);
  assert.strictEqual(p.trackWidth, 0.15);
  assert.strictEqual(p.skipPower, true);
  assert.strictEqual(p.allowSkipConflict, false);
  const q = { direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15 };
  assert.strictEqual(g.geoApplyRecommend(q, null), false);
  assert.strictEqual(q.viaDiameter, 0.4);
});

test('geoApplyRecommend：盘中孔推荐只写方向 / 孔径 / 盘径 / 间距，线宽不动', () => {
  const p = { direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15,
              skipPower: true, skipNC: true, allowSkipConflict: false };
  assert.strictEqual(g.geoApplyRecommend(p, g.geoRecommend(0.4, 0.25)), true);
  assert.strictEqual(p.direction, 'center');
  assert.strictEqual(p.viaDiameter, 0.25);
  assert.strictEqual(p.viaDrill, 0.15);
  assert.strictEqual(p.clearance, 0.10);
  assert.strictEqual(p.trackWidth, 0.15, '盘中孔不画短线，线宽不该被改');
  assert.strictEqual(p.skipPower, true);
});

test('geoMergeParams：只有几何参数真的变了才返回 true', () => {
  const p = { direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 };
  // 弹窗每次 change 都推全部字段：值没变 -> false
  assert.strictEqual(g.geoMergeParams(p, { viaDrill: 0.15, viaDiameter: 0.25, trackWidth: 0.15,
    clearance: 0.10, direction: 'ne', skipPower: false, skipNC: true, allowSkipConflict: true }), false);
  assert.strictEqual(p.skipPower, undefined, 'skip* 不该由 geoMergeParams 改');
  // 数值变了 -> true
  assert.strictEqual(g.geoMergeParams(p, { viaDiameter: 0.3 }), true);
  assert.strictEqual(p.viaDiameter, 0.3);
  // 方向变了 -> true；'center' 单独放行
  assert.strictEqual(g.geoMergeParams(p, { direction: 'center' }), true);
  assert.strictEqual(p.direction, 'center');
  assert.strictEqual(g.geoMergeParams(p, { direction: 'center' }), false);
  // 非法值（NaN / 0 / 负数 / 空串）被忽略
  assert.strictEqual(g.geoMergeParams(p, { viaDrill: NaN, viaDiameter: 0, trackWidth: -1, clearance: '' }), false);
  // 原型链上的名字不能当方向（'constructor' 不是 GEO_DIRS 的自有键）
  assert.strictEqual(g.geoMergeParams(p, { direction: 'constructor' }), false);
  assert.strictEqual(g.geoMergeParams(p, null), false);
});

test('geoFirstPlanGap：返回第一条计划级冲突的 detail；没有则 null', () => {
  assert.strictEqual(g.geoFirstPlanGap([]), null);
  assert.strictEqual(g.geoFirstPlanGap(null), null);
  assert.strictEqual(g.geoFirstPlanGap([{ kind: 'via-pad', number: 'A1', detail: 'x' }]), null);
  assert.strictEqual(g.geoFirstPlanGap([
    { kind: 'via-pad', number: 'A1', detail: 'x' },
    { kind: 'plan-gap', number: '*', detail: '相邻孔盘' },
    { kind: 'plan-gap', number: '*', detail: '孔盘到线' }
  ]), '相邻孔盘');
});

console.log('\n0.4.0 审查修复');

test('恰好达标不算冲突：0.5 − 0.4 在浮点下是 0.09999999999999998，不应进 shortfalls', () => {
  const r = g.geoDogBoneFit(0.5, 0.25, 0.4, 0.15, 0.10);
  assert.ok(Math.abs(r.gaps.viaToVia - 0.1) < 1e-9);
  assert.ok(!r.shortfalls.some((s) => s.pair === '相邻孔盘'));
});

test('计划级：盘中孔 0.5mm + 盘径 0.4 + 间距 0.10（孔盘间隙恰好 0.10）-> 不报 plan-gap', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, {
    pitch: 0.5, direction: 'center', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(r.conflicts.length, 0);
});

test('计划级：狗骨 0.5mm + 盘径 0.4 + 间距 0.10 -> 相邻孔盘恰好达标，只报孔盘到线', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.5, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.10 });
  assert.deepStrictEqual(r.conflicts.filter((c) => c.kind === 'plan-gap').map((c) => c.detail), ['孔盘到线']);
});

test('计划级冲突排在冲突表最前面（弹窗只显示前 40 条）', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.5, viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10 });
  const kinds = r.conflicts.map((c) => c.kind);
  assert.strictEqual(kinds[0], 'plan-gap');
  assert.strictEqual(kinds[1], 'plan-gap');
  const firstOther = kinds.indexOf('via-pad');
  assert.ok(firstOther >= 2, 'firstOther=' + firstOther);
  assert.ok(kinds.slice(firstOther).every((k) => k !== 'plan-gap'));
});

test('不变量：按推荐参数调 geoPlan，0.8 / 0.65 / 0.5 / 0.4 四档都零冲突', () => {
  [[0.8, 0.39], [0.65, 0.35], [0.5, 0.25], [0.4, 0.25], [0.4, 0.20]].forEach((pair) => {
    const pitch = pair[0];
    const padDia = pair[1];
    const rec = g.geoRecommend(pitch, padDia);
    assert.strictEqual(rec.ok, true);
    const pads = makeGrid(6, 6, pitch).map((p, i) => ({
      x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: padDia / 2
    }));
    const plan = g.geoPlan(pads, {
      pitch: pitch,
      direction: rec.params.direction,
      viaDiameter: rec.params.viaDiameter,
      trackWidth: rec.params.trackWidth,
      clearance: rec.params.clearance
    });
    assert.strictEqual(plan.conflicts.length, 0,
      'pitch ' + pitch + ': ' + JSON.stringify(plan.conflicts.slice(0, 3)));
  });
});

test('geoFabNotes：间距低于 0.09 单独一句（不是"已是下限"）', () => {
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.05 }, null),
    ['间距 0.05 mm 低于嘉立创 BGA 处最小间距 0.09 mm']);
});

console.log('\n盘中孔规则（0.4 mm）');

test('GEO_VIP_RULES：嘉立创公开的盘中孔最小值', () => {
  assert.deepStrictEqual(g.GEO_VIP_RULES, {
    minViaDrill: 0.15, maxViaDrill: 0.55, minViaPad: 0.25, minRing: 0.05, recRing: 0.075,
    minHoleGap: 0.20, bridge: 0.10, minPad: 0.20, enigPadMax: 0.25
  });
});

test('geoVipLimits：0.4mm / 0.25 焊盘 -> 外径上限 0.30、盘径上限 0.25、孔径上限 0.15', () => {
  const r = g.geoVipLimits(0.4, 0.25);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.maxOuter - 0.30) < 1e-9);
  assert.strictEqual(r.maxVia, 0.25);
  assert.ok(Math.abs(r.maxDrill - 0.15) < 1e-9);
  assert.deepStrictEqual(r.notes, []);
});

test('geoVipLimits：焊盘比最小孔盘还小时，盘径上限取最小孔盘 0.25（0.4 / 0.20）', () => {
  const r = g.geoVipLimits(0.4, 0.20);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.maxVia, 0.25);
  assert.ok(Math.abs(r.maxDrill - 0.15) < 1e-9);
});

test('geoVipLimits：0.8mm / 0.39 焊盘 -> 盘径上限 0.39（等于焊盘）、孔径上限 0.29', () => {
  const r = g.geoVipLimits(0.8, 0.39);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.maxVia, 0.39);
  assert.ok(Math.abs(r.maxDrill - 0.29) < 1e-9);
});

test('geoVipLimits：0.3mm 放不下最小孔盘 -> ok=false 并说明原因', () => {
  const r = g.geoVipLimits(0.3, 0.2);
  assert.strictEqual(r.ok, false);
  assert.ok(r.notes.length > 0);
});

test('geoVipLimits：非法入参 ok=false', () => {
  assert.strictEqual(g.geoVipLimits(NaN, 0.25).ok, false);
  assert.strictEqual(g.geoVipLimits(0.4, 0).ok, false);
  assert.strictEqual(g.geoVipLimits('0.4', 0.25).ok, false);
});

test('geoVipCheck：目标组合 0.4 / 0.25 / 孔 0.15 / 盘 0.25 -> 无超限；提示环宽低于推荐值、需沉金', () => {
  const r = g.geoVipCheck(0.4, 0.25, 0.15, 0.25);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(Math.abs(r.numbers.ring - 0.05) < 1e-9);
  assert.ok(Math.abs(r.numbers.holeGap - 0.25) < 1e-9);
  assert.ok(Math.abs(r.numbers.outer - 0.25) < 1e-9);
  // 推荐环宽 0.075 是三位小数：提示里不印它，改印两位小数能精确表示的"孔盘宜比孔径大 0.15 mm"
  assert.ok(r.warnings.some((w) => w.indexOf('环宽') >= 0 && w.indexOf('0.15') >= 0), JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((w) => w.indexOf('0.075') >= 0), JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => w.indexOf('沉金') >= 0), JSON.stringify(r.warnings));
  assert.ok(!r.warnings.some((w) => w.indexOf('溢出') >= 0));
});

test('geoVipCheck：孔径 0.10 低于板厂 0.15 -> 超限', () => {
  const r = g.geoVipCheck(0.4, 0.25, 0.10, 0.25);
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => e.indexOf('孔径') >= 0 && e.indexOf('0.15') >= 0), JSON.stringify(r.errors));
});

test('geoVipCheck：孔盘 0.20 低于板厂 0.25 -> 超限（环宽 0.025 也不够）', () => {
  const r = g.geoVipCheck(0.4, 0.25, 0.15, 0.20);
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => e.indexOf('孔盘') >= 0), JSON.stringify(r.errors));
  assert.ok(r.errors.some((e) => e.indexOf('环宽') >= 0), JSON.stringify(r.errors));
});

test('geoVipCheck：孔径 0.20 配盘 0.25 -> 环宽 0.025 超限', () => {
  const r = g.geoVipCheck(0.4, 0.25, 0.20, 0.25);
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => e.indexOf('环宽') >= 0), JSON.stringify(r.errors));
});

test('geoVipCheck：孔盘 0.30（顶到阻焅桥允许的外径）-> 不超限，提示盘径大于焊盘', () => {
  const r = g.geoVipCheck(0.4, 0.25, 0.15, 0.30);
  assert.strictEqual(r.ok, true);
  assert.ok(r.warnings.some((w) => w.indexOf('过孔盘径大于焊盘直径') >= 0), JSON.stringify(r.warnings));
});

test('geoVipCheck：孔盘 0.31 超出阻焅桥 -> 超限', () => {
  const r = g.geoVipCheck(0.4, 0.25, 0.15, 0.31);
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => e.indexOf('阻焅桥') >= 0), JSON.stringify(r.errors));
});

test('geoVipCheck：焊盘 0.18 低于板厂 BGA 下限 0.20 -> 超限', () => {
  const r = g.geoVipCheck(0.4, 0.18, 0.15, 0.25);
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => e.indexOf('焊盘') >= 0 && e.indexOf('0.2') >= 0), JSON.stringify(r.errors));
});

test('geoVipCheck：非法入参 -> ok=false 且 errors 非空', () => {
  const r = g.geoVipCheck(0.4, 0.25, undefined, 0.25);
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.length > 0);
  assert.strictEqual(g.geoVipCheck(NaN, 0.25, 0.15, 0.25).ok, false);
});

test('geoRecommendVip：0.4 / 0.25 -> 盘中孔 0.15 / 0.25、间距 0.10，且过得了自己的校验', () => {
  const r = g.geoRecommendVip(0.4, 0.25);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mode, 'vip');
  assert.deepStrictEqual(r.params, { direction: 'center', viaDiameter: 0.25, viaDrill: 0.15, clearance: 0.10 });
  assert.ok(r.notes.some((n) => n.indexOf('盘中孔') >= 0));
  const chk = g.geoVipCheck(0.4, 0.25, r.params.viaDrill, r.params.viaDiameter);
  assert.deepStrictEqual(chk.errors, []);
});

test('geoRecommendVip：0.4 / 0.20 -> 孔盘取板厂最小 0.25（大于焊盘，notes 说明）', () => {
  const r = g.geoRecommendVip(0.4, 0.20);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, { direction: 'center', viaDiameter: 0.25, viaDrill: 0.15, clearance: 0.10 });
  assert.ok(r.notes.some((n) => n.indexOf('大于焊盘') >= 0), JSON.stringify(r.notes));
});

test('geoRecommendVip：0.65 / 0.35 -> 0.20 / 0.35（环宽 0.075）；0.8 / 0.39 -> 0.24 / 0.39', () => {
  assert.deepStrictEqual(g.geoRecommendVip(0.65, 0.35).params,
    { direction: 'center', viaDiameter: 0.35, viaDrill: 0.2, clearance: 0.10 });
  assert.deepStrictEqual(g.geoRecommendVip(0.8, 0.39).params,
    { direction: 'center', viaDiameter: 0.39, viaDrill: 0.24, clearance: 0.10 });
});

test('geoRecommendVip：0.3mm 放不下 -> ok=false，params=null', () => {
  const r = g.geoRecommendVip(0.3, 0.2);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.params, null);
  assert.ok(r.notes.length > 0);
});

test('geoFabNotes：推荐是盘中孔且当前不是 center -> 提示切到盘中孔；已是 center 则不提', () => {
  const rec = g.geoRecommend(0.4, 0.25);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15, direction: 'ne' }, rec),
    ['这档 pitch 狗骨放不下，需要盘中孔（点「采用推荐参数」切换）']);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15, direction: 'center' }, rec), []);
});

test('geoPlan：0.4mm 阵列 + 盘中孔推荐（0.15 / 0.25、间距 0.10）-> 零冲突，每球一个孔、没有短线', () => {
  const pads = makeGrid(8, 8, 0.4).map((p, i) => ({ x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: 0.125 }));
  const r = g.geoPlan(pads, { pitch: 0.4, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10 });
  assert.strictEqual(r.items.length, 64);
  assert.ok(r.items.every((it) => it.trace === null));
  assert.strictEqual(r.conflicts.length, 0, JSON.stringify(r.conflicts.slice(0, 3)));
});

test('geoPlan：0.4mm 阵列 + 盘中孔 0.15 / 0.30（盘径顶到阻焅桥上限）-> 零冲突', () => {
  const pads = makeGrid(8, 8, 0.4).map((p, i) => ({ x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: 0.125 }));
  const r = g.geoPlan(pads, { pitch: 0.4, direction: 'center', viaDiameter: 0.30, trackWidth: 0.15, clearance: 0.10 });
  assert.strictEqual(r.conflicts.length, 0, JSON.stringify(r.conflicts.slice(0, 3)));
});

test('geoPlan：0.4mm 阵列 + 盘中孔 0.15 / 0.25 + 间距 0.15（孔盘到相邻焊盘恰好 0.15）-> 零冲突', () => {
  // 0.4 − 0.125 − 0.125 在浮点下是 0.1499999999999999：逐球检查也要有容差，
  // 否则每个球都会报一条假冲突。
  const pads = makeGrid(8, 8, 0.4).map((p, i) => ({ x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: 0.125 }));
  const r = g.geoPlan(pads, { pitch: 0.4, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.conflicts.length, 0, JSON.stringify(r.conflicts.slice(0, 3)));
});

test('geoPlan：0.4mm 阵列（紧焊盘）+ 间距 0.16 -> 孔盘间隙不够，状态 over 并写原因，不再报 plan-gap', () => {
  const pads = makeGrid(8, 8, 0.4).map((p, i) => ({ x: p.x, y: p.y, net: 'SIG' + i, number: 'A' + i, r: 0.125 }));
  const r = g.geoPlan(pads, { pitch: 0.4, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.16 });
  assert.strictEqual(r.items.length, 64);
  assert.strictEqual(r.conflicts.length, 0);
  assert.strictEqual(r.tightCount, 64);
  assert.strictEqual(r.tightOver, 64);
  assert.ok(r.items.every((it) => it.tight && it.tightStatus === 'over' && it.tightReason.indexOf('间隙') >= 0),
    JSON.stringify(r.items[0]));
});

test('geoVipEscapeNote：0.4 / 孔 0.15 -> 孔边到孔边 0.25，提示内层会被堵死', () => {
  const n = g.geoVipEscapeNote(0.4, 0.15);
  assert.ok(typeof n === 'string', String(n));
  assert.ok(n.indexOf('0.25') >= 0, n);
  assert.ok(n.indexOf('堵死') >= 0, n);
  assert.ok(n.indexOf('盲孔') >= 0 && n.indexOf('L1') >= 0 && n.indexOf('L2') >= 0, n);
  assert.ok(n.indexOf('错开打孔') >= 0, n);
});

test('geoVipEscapeNote：0.5 / 孔 0.15、0.5 / 孔 0.20 同样走不下一根线', () => {
  assert.ok(typeof g.geoVipEscapeNote(0.5, 0.15) === 'string');
  assert.ok(typeof g.geoVipEscapeNote(0.5, 0.20) === 'string');
});

test('geoVipEscapeNote：孔间距够宽（0.65 / 0.20、0.8 / 0.20、0.8 / 0.40）-> null', () => {
  assert.strictEqual(g.geoVipEscapeNote(0.65, 0.2), null);
  assert.strictEqual(g.geoVipEscapeNote(0.8, 0.2), null);
  assert.strictEqual(g.geoVipEscapeNote(0.8, 0.4), null);
});

test('geoVipEscapeNote：非法入参 -> null', () => {
  assert.strictEqual(g.geoVipEscapeNote(NaN, 0.15), null);
  assert.strictEqual(g.geoVipEscapeNote(0.4, undefined), null);
  assert.strictEqual(g.geoVipEscapeNote(0, 0.15), null);
});

console.log('\ngeoDogBoneFitRect（矩形阵）');

test('0.65 × 0.8 矩形阵的五对间隙：孔心距 = 对角线一半，线间距 = px·py / 对角线', () => {
  const r = g.geoDogBoneFitRect(0.65, 0.8, 0.39, 0.3, 0.15, 0.15);
  const span = Math.sqrt(0.65 * 0.65 + 0.8 * 0.8);
  const D = span / 2;
  const H = 0.65 * 0.8 / span;
  assert.ok(Math.abs(r.gaps.padToVia - (D - 0.195 - 0.15)) < 1e-12, 'padToVia=' + r.gaps.padToVia);
  assert.ok(Math.abs(r.gaps.padToTrack - (H - 0.195 - 0.075)) < 1e-12, 'padToTrack=' + r.gaps.padToTrack);
  assert.ok(Math.abs(r.gaps.viaToTrack - (H - 0.15 - 0.075)) < 1e-12, 'viaToTrack=' + r.gaps.viaToTrack);
  assert.ok(Math.abs(r.gaps.trackToTrack - (H - 0.15)) < 1e-12, 'trackToTrack=' + r.gaps.trackToTrack);
  assert.ok(Math.abs(r.gaps.viaToVia - (0.65 - 0.3)) < 1e-12, 'viaToVia=' + r.gaps.viaToVia);
  assert.strictEqual(r.ok, true);
});

test('X = Y 时与 geoDogBoneFit 的结论完全一致', () => {
  const a = g.geoDogBoneFit(0.8, 0.39, 0.4, 0.15, 0.15);
  const b = g.geoDogBoneFitRect(0.8, 0.8, 0.39, 0.4, 0.15, 0.15);
  Object.keys(a.gaps).forEach((k) => {
    assert.ok(Math.abs(a.gaps[k] - b.gaps[k]) < 1e-12, k + ': ' + a.gaps[k] + ' vs ' + b.gaps[k]);
  });
  assert.strictEqual(b.limiting, a.limiting);
  assert.strictEqual(b.ok, a.ok);
});

test('入参非法返回 null', () => {
  assert.strictEqual(g.geoDogBoneFitRect(0.65, NaN, 0.39, 0.3, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFitRect(0.65, 0, 0.39, 0.3, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFitRect('0.65', 0.8, 0.39, 0.3, 0.15, 0.15), null);
});

test('geoRecommend：矩形阵 0.65 × 0.8 / 焊盘 0.39 -> 孔 0.4 / 0.2、间距 0.10', () => {
  const r = g.geoRecommend(0.65, 0.39, { pitchY: 0.8 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mode, 'dogbone');
  assert.deepStrictEqual(r.params, { direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.10 });
  const fit = g.geoDogBoneFitRect(0.65, 0.8, 0.39, r.params.viaDiameter, r.params.trackWidth, r.params.clearance);
  assert.strictEqual(fit.ok, true, JSON.stringify(fit.shortfalls));
  // 同一档按方阵 0.65 算只能给 0.3 的孔：矩形阵的对角线更长，放得下更大的孔
  assert.strictEqual(g.geoRecommend(0.65, 0.39).params.viaDiameter, 0.3);
});

console.log('\ngeoPlan（矩形阵）');

function makeRectGrid(cols, rows, px, py) {
  const pads = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pads.push({ x: c * px, y: r * py, net: 'S' + r + '_' + c, number: 'A' + r + c, r: 0.195 });
    }
  }
  return pads;
}

test('0.65 × 0.8 按推荐参数零冲突；孔在 (pad + 0.325, pad + 0.4)', () => {
  const pads = makeRectGrid(8, 8, 0.65, 0.8);
  const plan = g.geoPlan(pads, {
    pitchX: 0.65, pitchY: 0.8, direction: 'ne', viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(plan.items.length, 64);
  assert.strictEqual(plan.conflicts.length, 0, JSON.stringify(plan.conflicts.slice(0, 3)));
  const it = plan.items[9];
  assert.ok(Math.abs(it.via.x - (pads[9].x + 0.325)) < 1e-9 && Math.abs(it.via.y - (pads[9].y + 0.4)) < 1e-9,
    JSON.stringify(it.via));
});

test('中心模式：相邻孔盘按较小的间距查（0.65 − 盘径）', () => {
  const pads = makeRectGrid(8, 8, 0.65, 0.8);
  const ok = g.geoPlan(pads, {
    pitchX: 0.65, pitchY: 0.8, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(ok.conflicts.length, 0, JSON.stringify(ok.conflicts.slice(0, 3)));
  const bad = g.geoPlan(pads, {
    pitchX: 0.65, pitchY: 0.8, direction: 'center', viaDiameter: 0.6, trackWidth: 0.15, clearance: 0.10
  });
  assert.ok(bad.conflicts.some((c) => c.kind === 'plan-gap' && c.detail === '相邻孔盘'), JSON.stringify(bad.conflicts.slice(0, 3)));
});

console.log('\ngeoPlanLoose（逐球避让：不要求阵列）');

// 仿 CPU1：一部分焊盘在主网格上，另一部分（下面三成的行）整体平移一点，各占一片区域；
// 每颗球最近的邻居仍在 0.8mm 外，但两片区域的列 / 行对不齐，识别不出统一网格。
function makeShiftedLattice(rows, cols, pitch, shiftX, shiftY) {
  const shiftedFrom = Math.floor(rows * 0.7);
  const pads = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = r >= shiftedFrom ? 1 : 0;
      pads.push({
        x: c * pitch + s * shiftX, y: r * pitch + s * shiftY,
        net: 'S' + r + '_' + c, number: 'A' + r + c, r: 0.2032
      });
    }
  }
  return pads;
}

// 独立复核（不调用被测代码里的距离函数）：计划里的每个图元与所有焊盘、其它图元逐一比间距。
function distPointSeg(px, py, t) {
  const dx = t.x2 - t.x1, dy = t.y2 - t.y1;
  const len2 = dx * dx + dy * dy;
  let u = len2 ? ((px - t.x1) * dx + (py - t.y1) * dy) / len2 : 0;
  u = Math.max(0, Math.min(1, u));
  return Math.hypot(px - (t.x1 + u * dx), py - (t.y1 + u * dy));
}
function orient(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
function segsCross(a, b) {
  const d1 = orient(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d2 = orient(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  const d3 = orient(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d4 = orient(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
function distSegSeg(a, b) {
  if (segsCross(a, b)) { return 0; }
  return Math.min(distPointSeg(a.x1, a.y1, b), distPointSeg(a.x2, a.y2, b),
    distPointSeg(b.x1, b.y1, a), distPointSeg(b.x2, b.y2, a));
}
function auditLoose(pads, plan, trackW, clearance) {
  const E = 1e-9;
  const problems = [];
  plan.items.forEach((it, idx) => {
    pads.forEach((op) => {
      if (op.number === it.number || (op.net && op.net === it.net)) { return; }
      const g1 = Math.hypot(it.via.x - op.x, it.via.y - op.y) - it.via.r - op.r;
      if (g1 < clearance - E) { problems.push(['via-pad', it.number, op.number, g1]); }
      if (it.trace) {
        const g2 = distPointSeg(op.x, op.y, it.trace) - op.r - trackW / 2;
        if (g2 < clearance - E) { problems.push(['trace-pad', it.number, op.number, g2]); }
      }
    });
    plan.items.forEach((jt, jdx) => {
      if (jdx === idx || (jt.net && jt.net === it.net)) { return; }
      const g3 = Math.hypot(it.via.x - jt.via.x, it.via.y - jt.via.y) - it.via.r - jt.via.r;
      if (g3 < clearance - E) { problems.push(['via-via', it.number, jt.number, g3]); }
      if (it.trace && jt.trace) {
        const g4 = distSegSeg(it.trace, jt.trace) - trackW;
        if (g4 < clearance - E) { problems.push(['track-track', it.number, jt.number, g4]); }
        const g5 = distPointSeg(jt.via.x, jt.via.y, it.trace) - jt.via.r - trackW / 2;
        if (g5 < clearance - E) { problems.push(['track-via', it.number, jt.number, g5]); }
      }
    });
  });
  return problems;
}

test('geoLooseStep：两套错开 0.8mm 网格的参考半间距是 0.4', () => {
  const pads = makeShiftedLattice(10, 10, 0.8, 0.106, 0.025);
  assert.ok(Math.abs(g.geoLooseStep(pads) - 0.4) < 1e-9, 'step=' + g.geoLooseStep(pads));
  assert.strictEqual(g.geoLooseStep([{ x: 0, y: 0 }]), null);
});

test('geoPlanLoose：放进去的图元逐对复核零冲突；放不下的记 no-spot', () => {
  const pads = makeShiftedLattice(10, 10, 0.8, 0.106, 0.025);
  const plan = g.geoPlanLoose(pads, {
    step: g.geoLooseStep(pads), direction: 'ne', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10
  });
  const noSpot = plan.conflicts.filter((c) => c.kind === 'no-spot');
  assert.strictEqual(plan.items.length + noSpot.length, 100, '每颗球要么放进去，要么记 no-spot');
  assert.strictEqual(plan.conflicts.length, noSpot.length, '除了 no-spot 不该有别的冲突');
  assert.ok(noSpot.every((c) => c.gap === null && c.number !== '*' && !!c.detail), JSON.stringify(noSpot.slice(0, 2)));
  assert.ok(plan.items.length >= 50, '至少一半的球找到了位置：' + plan.items.length);
  const problems = auditLoose(pads, plan, 0.15, 0.10);
  assert.deepStrictEqual(problems, [], JSON.stringify(problems.slice(0, 5)));
});

test('geoPlanLoose：孔都在所选方向的对角线上，短线从焊盘连到孔；同样的输入再算一次结果相同', () => {
  const pads = makeShiftedLattice(10, 10, 0.8, 0.106, 0.025);
  const step = g.geoLooseStep(pads);
  const o = { step: step, direction: 'ne', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10 };
  const plan = g.geoPlanLoose(pads, o);
  plan.items.forEach((it) => {
    const dx = it.via.x - it.pad.x;
    const dy = it.via.y - it.pad.y;
    assert.ok(dx > 0 && dy > 0, '孔必须在右上：' + JSON.stringify(it.via));
    assert.ok(Math.abs(dx - dy) < 1e-9, '孔应在 45° 对角线上：' + JSON.stringify(it.via));
    assert.ok(dx <= step * 1.8 + 1e-9, '不会比 1.8 倍半间距更远：' + dx);
    assert.strictEqual(it.trace.x1, it.pad.x);
    assert.strictEqual(it.trace.x2, it.via.x);
  });
  const again = g.geoPlanLoose(pads, o);
  assert.strictEqual(JSON.stringify(again), JSON.stringify(plan));
});

test('geoPlanLoose：太挤时绝大多数球找不到位置 -> 记 no-spot；放进去的仍然零冲突', () => {
  // 0.5mm 间距、0.41mm 焊盘、0.3mm 孔：阵列内部任何对角位置都会压到相邻焊盘，
  // 只有边缘的少数球能朝阵列外面放。
  const pads = makeShiftedLattice(10, 10, 0.5, 0, 0);
  const plan = g.geoPlanLoose(pads, {
    step: g.geoLooseStep(pads), direction: 'ne', viaDiameter: 0.3, trackWidth: 0.15, clearance: 0.15
  });
  assert.strictEqual(plan.items.length + plan.conflicts.length, 100);
  assert.ok(plan.items.length <= 8, '只有阵列边缘的少数球放得下：' + plan.items.length);
  assert.ok(plan.conflicts.length >= 92 && plan.conflicts.every((c) => c.kind === 'no-spot' && c.gap === null),
    '其余全部记 no-spot：' + plan.conflicts.length);
  assert.deepStrictEqual(auditLoose(pads, plan, 0.15, 0.15), []);
});

test('geoPlanLoose：中心模式每颗球一个盘中孔，全部放得下', () => {
  const pads = makeShiftedLattice(10, 10, 0.8, 0.106, 0.025);
  const plan = g.geoPlanLoose(pads, {
    step: 0.4, direction: 'center', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(plan.items.length, 100);
  assert.strictEqual(plan.conflicts.length, 0);
  assert.ok(plan.items.every((it) => it.trace === null && it.via.x === it.pad.x && it.via.y === it.pad.y));
});

test('geoPlanLoose：跳过电源/地、无网络球；allowedNets 以清单为准', () => {
  const pads = makeShiftedLattice(8, 8, 0.8, 0.106, 0.025).map((p, i) => {
    const row = Math.floor(i / 8);
    return Object.assign({}, p, { net: row === 0 ? 'GND' : (row === 1 ? 'VCC_3V3' : (row === 2 ? '' : p.net)) });
  });
  const a = g.geoPlanLoose(pads, {
    step: 0.4, direction: 'ne', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(a.skipped.power, 16);
  assert.strictEqual(a.skipped.none, 8);
  assert.strictEqual(a.items.length + a.conflicts.length, 40);
  const b = g.geoPlanLoose(pads, {
    step: 0.4, direction: 'ne', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10, allowedNets: { S3_0: true }
  });
  assert.strictEqual(b.items.length + b.conflicts.length, 1);
  assert.strictEqual(b.skipped.deselected, 63);
  // 单颗勾选：序号 0（第 0 行的 GND）单独勾上，序号 9（第 1 行的 VCC_3V3）单独取消
  const c = g.geoPlanLoose(pads, {
    step: 0.4, direction: 'ne', viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10,
    allowedNets: { S3_0: true }, allowedPads: { 0: true, 9: false }
  });
  assert.strictEqual(c.items.length + c.conflicts.length, 2);
  assert.strictEqual(c.skipped.deselected, 62);
});

console.log('\ngeoPlanLoose（只按所选方向；紧焊盘只做盘中孔）');

// 两套网格错开：下面三成的行整体平移 13% / 3% 的间距（每颗球最近的邻居仍在 pitch 外）。
function makeTightLattice(rows, cols, pitch, padDia) {
  const from = Math.floor(rows * 0.7);
  const pads = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = r >= from ? 1 : 0;
      pads.push({
        x: c * pitch + s * pitch * 0.13, y: r * pitch + s * pitch * 0.03,
        net: 'S' + r + '_' + c, number: 'A' + r + c, r: padDia / 2, width: padDia, height: padDia
      });
    }
  }
  return pads;
}
const LOOSE04 = { step: 0.2, direction: 'se', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 };

test('逐球避让：只出现所选方向；放不下的记 no-spot', () => {
  // 0.5 mm 间距、0.41 mm 焊盘：阵列内部的球在任何长度下都放不下，只有边缘的球能朝右上放。
  const pads = makeShiftedLattice(10, 10, 0.5, 0.065, 0.015);
  const plan = g.geoPlanLoose(pads, {
    step: g.geoLooseStep(pads), direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(plan.items.length + plan.conflicts.length, 100);
  assert.ok(plan.conflicts.length > 0 && plan.conflicts.every((c) => c.kind === 'no-spot'));
  assert.ok(plan.items.length > 0 && plan.items.length < 30, '只有边缘的球放得下：' + plan.items.length);
  assert.strictEqual(plan.tightCount, 0);
  plan.items.forEach((it) => {
    assert.ok(it.via.x > it.pad.x && it.via.y > it.pad.y, '孔必须在右上：' + JSON.stringify(it));
    assert.strictEqual(it.tight, undefined);
  });
  assert.deepStrictEqual(auditLoose(pads, plan, 0.15, 0.10), []);
});

test('逐球避让：标准长度放不下时先缩短（同方向），不换方向', () => {
  // 右上方向的标准位置被另一颗焊盘占着：缩短后放得下，方向不变。
  const step = 0.4;
  const pads = [
    { x: 0, y: 0, net: 'A', number: 'A1', r: 0.1, width: 0.2, height: 0.2 },
    { x: step, y: step, net: 'B', number: 'B1', r: 0.1, width: 0.2, height: 0.2 }
  ];
  const plan = g.geoPlanLoose(pads, {
    step: step, direction: 'ne', viaDiameter: 0.2, viaDrill: 0.1, trackWidth: 0.1, clearance: 0.05
  });
  const a = plan.items.filter((it) => it.number === 'A1')[0];
  assert.ok(a, 'A1 应有位置');
  assert.ok(a.via.x > a.pad.x && a.via.y > a.pad.y, '仍在右上');
  assert.ok(Math.abs(a.via.x - a.pad.x) < step - 1e-9, '比标准长度短：' + (a.via.x - a.pad.x));
});

test('0.4 mm 不规则排布：全部是紧焊盘、只做盘中孔；逐对复核零冲突（含孔边到孔边 ≥0.20）', () => {
  const pads = makeTightLattice(10, 10, 0.4, 0.2);
  const plan = g.geoPlanLoose(pads, LOOSE04);
  assert.strictEqual(plan.conflicts.length, 0, JSON.stringify(plan.conflicts.slice(0, 3)));
  assert.strictEqual(plan.items.length, 100);
  assert.strictEqual(plan.tightCount, 100);
  assert.strictEqual(plan.tightOver, 0);
  plan.items.forEach((it) => {
    assert.strictEqual(it.tight, true);
    assert.strictEqual(it.trace, null);
    assert.strictEqual(it.via.x, it.pad.x);
    assert.strictEqual(it.via.y, it.pad.y);
    assert.strictEqual(it.tightStatus, 'ok');
    assert.strictEqual(it.tightVia.diameter, 0.25);
    assert.strictEqual(it.tightVia.drill, 0.15);
    assert.strictEqual(it.tightOverflow, true, '孔盘 0.25 大于焊盘 0.2');
    assert.ok(Math.abs(it.tightPitch - 0.4) < 1e-9, 'tightPitch=' + it.tightPitch);
  });
  assert.deepStrictEqual(auditLoose(pads, plan, 0.15, 0.10), []);
  // 孔边到孔边 ≥ 0.20；盘中孔的铜皮间隙 ≥ 0.10
  const E = 1e-9;
  plan.items.forEach((a, i) => {
    plan.items.forEach((b, j) => {
      if (i === j) { return; }
      const d = Math.hypot(a.via.x - b.via.x, a.via.y - b.via.y);
      assert.ok(d - 0.15 >= 0.20 - E, '孔边到孔边 ' + (d - 0.15) + '：' + a.number + ' / ' + b.number);
    });
    pads.forEach((op) => {
      if (op.net === a.net) { return; }
      assert.ok(Math.hypot(a.via.x - op.x, a.via.y - op.y) - a.via.r - op.r >= 0.10 - E, '盘中孔到焊盘 ' + a.number + ' / ' + op.number);
    });
  });
});

test('0.8 mm 不规则排布：没有紧焊盘，全是所选方向的狗骨', () => {
  const pads = makeShiftedLattice(10, 10, 0.8, 0.106, 0.025);
  const plan = g.geoPlanLoose(pads, {
    step: g.geoLooseStep(pads), direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(plan.tightCount, 0);
  assert.strictEqual(plan.items.length + plan.conflicts.length, 100);
  assert.ok(plan.conflicts.every((c) => c.kind === 'no-spot'));
  plan.items.forEach((it) => {
    assert.strictEqual(it.tight, undefined);
    assert.ok(it.trace, '不是盘中孔');
    assert.ok(it.via.x > it.pad.x && it.via.y > it.pad.y, '孔在右上');
  });
});

test('孔边到孔边（中心模式）：中心距 0.41、孔盘 0.2 时，孔径 0.15 放下，孔径 0.22 记 no-spot', () => {
  const mk = () => [
    { x: 0, y: 0, net: 'A', number: 'A1', r: 0.1, width: 0.2, height: 0.2 },
    { x: 0.41, y: 0, net: 'B', number: 'A2', r: 0.1, width: 0.2, height: 0.2 }
  ];
  const base = { step: 0.2, direction: 'center', viaDiameter: 0.2, trackWidth: 0.15, clearance: 0.10 };
  const ok = g.geoPlanLoose(mk(), Object.assign({}, base, { viaDrill: 0.15 }));
  assert.strictEqual(ok.items.length, 2);
  assert.strictEqual(ok.conflicts.length, 0);
  const bad = g.geoPlanLoose(mk(), Object.assign({}, base, { viaDrill: 0.22 }));
  assert.strictEqual(bad.items.length, 1);
  assert.deepStrictEqual(Array.from(bad.conflicts.map((c) => [c.number, c.kind])), [['A2', 'no-spot']]);
});

test('紧焊盘：当前孔盘 0.2 低于板厂最小孔盘 -> 状态 min，改用 0.25 / 0.15', () => {
  const pads = makeTightLattice(10, 10, 0.4, 0.2);
  const plan = g.geoPlanLoose(pads, Object.assign({}, LOOSE04, { viaDiameter: 0.2 }));
  assert.strictEqual(plan.items.length, 100);
  assert.strictEqual(plan.conflicts.length, 0);
  assert.strictEqual(plan.tightOver, 0);
  plan.items.forEach((it) => {
    assert.strictEqual(it.tightStatus, 'min');
    assert.strictEqual(it.tightVia.diameter, 0.25);
    assert.strictEqual(it.tightVia.drill, 0.15);
  });
});

test('紧焊盘：焊盘 0.18 低于板厂下限 -> 状态 over 并写原因，项仍然列出', () => {
  const pads = makeTightLattice(10, 10, 0.4, 0.18);
  const plan = g.geoPlanLoose(pads, LOOSE04);
  assert.strictEqual(plan.items.length, 100);
  assert.strictEqual(plan.tightCount, 100);
  assert.strictEqual(plan.tightOver, 100);
  plan.items.forEach((it) => {
    assert.strictEqual(it.tightStatus, 'over');
    assert.ok(it.tightReason.indexOf('焊盘') >= 0, it.tightReason);
  });
});

test('规则阵列 0.4 mm：全部盘中孔并带紧焊盘信息', () => {
  const pads = [];
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      pads.push({ x: c * 0.4, y: r * 0.4, net: 'S' + r + '_' + c, number: 'A' + r + c, r: 0.1, width: 0.2, height: 0.2 });
    }
  }
  const plan = g.geoPlan(pads, {
    pitchX: 0.4, pitchY: 0.4, direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10
  });
  assert.strictEqual(plan.items.length, 100);
  assert.strictEqual(plan.conflicts.length, 0);
  assert.strictEqual(plan.tightCount, 100);
  assert.strictEqual(plan.tightOver, 0);
  plan.items.forEach((it) => {
    assert.strictEqual(it.tight, true);
    assert.strictEqual(it.trace, null);
    assert.strictEqual(it.via.x, it.pad.x);
    assert.strictEqual(it.tightStatus, 'ok');
  });
});

console.log('\ngeoTightFlags / geoTightVia（紧焊盘）');

test('紧焊盘判定：最近邻 0.40 算紧，0.41 不算', () => {
  const two = (d) => [{ x: 0, y: 0, number: 'A1' }, { x: d, y: 0, number: 'A2' }];
  const a = g.geoTightFlags(two(0.40), g.GEO_TIGHT_PITCH + g.GEO_TIGHT_TOL);
  assert.deepStrictEqual(Array.from(a), [{ tight: true, pitch: 0.40 }, { tight: true, pitch: 0.40 }]);
  const b = g.geoTightFlags(two(0.41), g.GEO_TIGHT_PITCH + g.GEO_TIGHT_TOL);
  assert.deepStrictEqual(Array.from(b), [{ tight: false, pitch: null }, { tight: false, pitch: null }]);
});

test('紧焊盘的孔尺寸：当前尺寸够用 -> ok；不够 -> 改用最小孔 min；最小孔也不够 -> over 并写原因', () => {
  const ok = g.geoTightVia(0.4, 0.2, 0.25, 0.15, undefined, 0.10);
  assert.deepStrictEqual(ok, { status: 'ok', diameter: 0.25, drill: 0.15, reason: '', overflow: true });
  const min = g.geoTightVia(0.4, 0.2, 0.4, 0.2, undefined, 0.10);
  assert.strictEqual(min.status, 'min');
  assert.strictEqual(min.diameter, 0.25);
  assert.strictEqual(min.drill, 0.15);
  const hole = g.geoTightVia(0.34, 0.2, 0.25, 0.15, undefined, 0.10);
  assert.strictEqual(hole.status, 'over');
  assert.ok(hole.reason.indexOf('孔边到孔边') >= 0, hole.reason);
  const pad = g.geoTightVia(0.4, 0.18, 0.25, 0.15, undefined, 0.10);
  assert.strictEqual(pad.status, 'over');
  assert.ok(pad.reason.indexOf('焊盘') >= 0, pad.reason);
  const clr = g.geoTightVia(0.4, 0.2, 0.25, 0.15, undefined, 0.20);
  assert.strictEqual(clr.status, 'over');
  assert.ok(clr.reason.indexOf('间隙') >= 0, clr.reason);
});

console.log('\ngeoPolyPoints / geoParseFootprintSource（真实外形）');

// CPU1 板上 A3 焊盘的真实路径（mil，绝对坐标）：两端半圆的长圆形
const BOARD_PATH = ["POLYGON", [541.5181, -709.2682, "L", 544.35, -706.44, 541.52, -709.27, 544.3481, -706.4381,
  "ARC", -179.9841, 555.6618, -717.7518, "L", 555.66, -717.75, 552.83, -720.58, 552.8318, -720.5818,
  "ARC", -179.9841, 541.5181, -709.2682]];

test('geoPolyPoints：直线按点连，圆弧采样成折线，首尾闭合', () => {
  const pts = g.geoPolyPoints(BOARD_PATH);
  assert.deepStrictEqual(pts[0], [541.5181, -709.2682]);
  assert.deepStrictEqual(pts[pts.length - 1], [541.5181, -709.2682]);
  assert.strictEqual(pts.length, 1 + 3 + 18 + 3 + 18, 'pts=' + pts.length);
  const bb = g.geoPolyBBox(pts);
  assert.ok(bb.maxX - bb.minX > 13 && bb.maxX - bb.minX < 20 && bb.maxY - bb.minY > 13 && bb.maxY - bb.minY < 20, JSON.stringify(bb));
  // 第一段半圆上的点（索引 4..21）到弦中点的距离都是 8 mil
  const mx = (544.3481 + 555.6618) / 2;
  const my = (-706.4381 - 717.7518) / 2;
  for (let i = 4; i < 22; i++) {
    assert.ok(Math.abs(Math.hypot(pts[i][0] - mx, pts[i][1] - my) - 8) < 0.01, 'i=' + i + ' ' + JSON.stringify(pts[i]));
  }
});

test('geoPolyPoints：封装源文件里的 path（没有 POLYGON 前缀）与非法输入', () => {
  assert.deepStrictEqual(g.geoPolyPoints([-1439.4, -1104.5, "L", -1870, -1535.1]), [[-1439.4, -1104.5], [-1870, -1535.1]]);
  assert.deepStrictEqual(g.geoPolyPoints(null), []);
  assert.deepStrictEqual(g.geoPolyPoints(["POLYGON", []]), []);
});

test('geoParseFootprintSource：取丝印 / 装配层的线条与填充，并换算到板坐标', () => {
  const src = [
    '{"type":"POLY","ticket":1,"id":"a"}||{"layerId":3,"width":6,"path":[-1439.4,-1104.5,"L",-1870,-1535.1]}|',
    '{"type":"POLY","ticket":2,"id":"b"}||{"layerId":1,"width":6,"path":[0,0,"L",10,0]}|',
    '{"type":"FILL","ticket":3,"id":"c"}||{"layerId":3,"width":0.2,"path":[[-1470,1035,"L",-1270,1035,-1470,835,-1470,1035]]}|',
    '{"type":"STRING","ticket":4,"id":"d"}||{"layerId":3,"x":1,"y":2,"text":"BD"}|',
    '坏记录||{'
  ].join('\n');
  // 器件在 (1245, 60) mil、旋转 90°：(x, y) -> (-y + 1245, x + 60)
  const r = g.geoParseFootprintSource(src, 1245, 60, 90, 0.0254);
  assert.strictEqual(r.bad, 1);
  assert.strictEqual(r.shapes.length, 2, '铜层的线与文字都不取');
  assert.strictEqual(r.shapes[0].kind, 'line');
  assert.strictEqual(r.shapes[0].layer, 3);
  assert.ok(Math.abs(r.shapes[0].width - 6 * 0.0254) < 1e-12);
  assert.ok(Math.abs(r.shapes[0].pts[0][0] - (1104.5 + 1245) * 0.0254) < 1e-9, JSON.stringify(r.shapes[0].pts[0]));
  assert.ok(Math.abs(r.shapes[0].pts[0][1] - (-1439.4 + 60) * 0.0254) < 1e-9);
  assert.strictEqual(r.shapes[1].kind, 'fill');
  assert.strictEqual(r.shapes[1].pts.length, 4);
  assert.deepStrictEqual(g.geoParseFootprintSource('', 0, 0, 0, 0.0254).shapes, []);
});

test('geoParseFootprintSource：文字项也解析出来（位置换算到板坐标，角度加器件旋转）', () => {
  const src = [
    '{"type":"STRING","ticket":1,"id":"t"}||{"layerId":3,"x":-962.6,"y":-599.7,"text":"BD","fontFamily":"得意黑","fontSize":30,"strokeWidth":8,"bold":false,"italic":false,"origin":"LEFT_BOTTOM","angle":270,"reverse":false,"mirror":false}|',
    '{"type":"STRING","ticket":2,"id":"u"}||{"layerId":1,"x":0,"y":0,"text":"铜层不要"}|'
  ].join('\n');
  const r = g.geoParseFootprintSource(src, 1245, 60, 90, 0.0254);
  assert.strictEqual(r.texts.length, 1);
  const t = r.texts[0];
  assert.strictEqual(t.text, 'BD');
  assert.strictEqual(t.layer, 3);
  assert.strictEqual(t.angle, 360);
  assert.ok(Math.abs(t.x - (599.7 + 1245) * 0.0254) < 1e-9 && Math.abs(t.y - (-962.6 + 60) * 0.0254) < 1e-9, JSON.stringify(t));
  assert.ok(Math.abs(t.size - 30 * 0.0254) < 1e-12);
  assert.strictEqual(t.origin, 'LEFT_BOTTOM');
  assert.strictEqual(t.reverse, false);
  assert.strictEqual(t.mirror, false);
  assert.strictEqual(t.family, '得意黑');
});

console.log('\n' + passed + ' passed');
