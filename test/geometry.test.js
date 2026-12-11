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

test('非方阵（X 0.8 / Y 0.65）必须拒绝', () => {
  const pads = [];
  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) pads.push({ x: c * 0.8, y: r * 0.65 });
  }
  const r = g.geoDetectArray(pads);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'not-square');
  assert.ok(Math.abs(r.pitchX - 0.8) < 1e-9);
  assert.ok(Math.abs(r.pitchY - 0.65) < 1e-9);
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

console.log('\n' + passed + ' passed');
