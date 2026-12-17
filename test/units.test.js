'use strict';
/* mm/mil 显示单位换算的纯函数测试。
 * 这些函数住在 iframe/fanout.html 里（弹窗自己用），用标记块圈出来，
 * 这里把标记之间的文本抽出来丢进 vm 跑，不依赖 DOM 也不需要额外依赖。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HTML = path.join(__dirname, '..', 'iframe', 'fanout.html');
const START = '/* UNIT-HELPERS-START */';
const END = '/* UNIT-HELPERS-END */';

function extractHelpers() {
  const src = fs.readFileSync(HTML, 'utf8');
  const i = src.indexOf(START);
  assert.ok(i >= 0, 'iframe/fanout.html 缺少 ' + START + ' 标记');
  const j = src.indexOf(END, i + START.length);
  assert.ok(j > i, 'iframe/fanout.html 缺少 ' + END + ' 标记');
  const code = src.slice(i + START.length, j);
  assert.ok(/function\s+unitMmToMil/.test(code), '标记块里没有 unitMmToMil');
  assert.ok(/function\s+unitMilToMm/.test(code), '标记块里没有 unitMilToMm');
  assert.ok(/function\s+unitToDisplay/.test(code), '标记块里没有 unitToDisplay');
  assert.ok(/function\s+unitFromDisplay/.test(code), '标记块里没有 unitFromDisplay');
  assert.ok(/function\s+unitFormat/.test(code), '标记块里没有 unitFormat');
  return code;
}

const sandbox = {};
vm.runInNewContext(extractHelpers(), sandbox, { filename: 'fanout.html#UNIT-HELPERS' });
const H = sandbox;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

function near(a, b, eps, label) {
  assert.ok(Math.abs(a - b) <= eps, (label || '') + ' expected ' + b + ', got ' + a);
}

console.log('unitMmToMil / unitMilToMm');

test('1 mil = 0.0254 mm（精确）', () => {
  assert.strictEqual(H.unitMmToMil(0.0254), 1);
  assert.strictEqual(H.unitMilToMm(1), 0.0254);
});

test('mm -> mil / mil -> mm 互为倒数（整数密尔不丢精度）', () => {
  assert.strictEqual(H.unitMmToMil(0), 0);
  assert.strictEqual(H.unitMilToMm(0), 0);
  near(H.unitMmToMil(0.2), 7.874015748, 1e-9);
  near(H.unitMilToMm(7.874), 0.1999996, 1e-9);
  // 常见参数在 mil 下的整数解：0.635 mm = 25 mil
  assert.strictEqual(H.unitMmToMil(0.635), 25);
});

console.log('\nunitToDisplay / unitFromDisplay');

test('显示值按单位取整：mm 与 mil 都最多 2 位小数', () => {
  assert.strictEqual(H.unitToDisplay(0.15, 'mm'), 0.15);
  assert.strictEqual(H.unitToDisplay(0.123456, 'mm'), 0.12);
  assert.strictEqual(H.unitToDisplay(0.201, 'mm'), 0.2);
  assert.strictEqual(H.unitToDisplay(0.3988, 'mm'), 0.4);
  assert.strictEqual(H.unitToDisplay(0.2, 'mil'), 7.87);
  assert.strictEqual(H.unitToDisplay(0, 'mil'), 0);
});

test('往返：mil 显示值换回 mm 的误差不超过半个显示粒度（0.005 mil = 1.27e-4 mm）', () => {
  const shown = H.unitToDisplay(0.2, 'mil');
  assert.strictEqual(shown, 7.87);
  near(H.unitFromDisplay(shown, 'mil'), 0.2, 1.3e-4, 'mil round-trip');
});

test('往返：默认参数在两种单位下都不漂（容差 = 半个显示粒度）', () => {
  // 显示只有两位小数：mm 的粒度是 0.01 mm，mil 的粒度是 0.01 mil = 2.54e-4 mm。
  // 输入框里没被用户动过的格子不回传显示值（见弹窗的 shownNum），所以这个粒度只在用户真敲过时才有意义。
  [0.2, 0.4, 0.15, 0.05, 0.635].forEach((mm) => {
    ['mm', 'mil'].forEach((unit) => {
      const back = H.unitFromDisplay(H.unitToDisplay(mm, unit), unit);
      near(back, mm, unit === 'mil' ? 1.3e-4 : 5.1e-3, mm + 'mm @' + unit);
    });
  });
});

test('unitFromDisplay 一定回到 mm 的量级（不是密尔）', () => {
  // 7.874 mil 约 0.2 mm；若实现忘了乘 0.0254，这里会得到 7.874
  assert.ok(H.unitFromDisplay(7.874, 'mil') < 0.3);
  assert.strictEqual(H.unitFromDisplay(0.2, 'mm'), 0.2);
});

console.log('\nunitFormat');

test('带单位后缀的字符串；尾部零去掉', () => {
  assert.strictEqual(H.unitFormat(0.2, 'mm'), '0.2 mm');
  assert.strictEqual(H.unitFormat(0.2, 'mil'), '7.87 mil');
  assert.strictEqual(H.unitFormat(0.15, 'mm'), '0.15 mm');
  assert.strictEqual(H.unitFormat(0.15, 'mil'), '5.91 mil');
});

test('mm 与 mil 都最多 2 位小数，都不补零', () => {
  assert.strictEqual(H.unitFormat(0.123456, 'mm'), '0.12 mm');
  assert.strictEqual(H.unitFormat(0.201, 'mm'), '0.2 mm');
  assert.strictEqual(H.unitFormat(0.3988, 'mm'), '0.4 mm');
  assert.strictEqual(H.unitFormat(0.0254, 'mm'), '0.03 mm');
  assert.strictEqual(H.unitFormat(0.0001, 'mm'), '0 mm');
  assert.strictEqual(H.unitFormat(0.1, 'mil'), '3.94 mil');
  assert.strictEqual(H.unitFormat(0, 'mm'), '0 mm');
});

test('换算后的字符串能被 unitFromDisplay 读回（格式可用于冲突列表）', () => {
  near(H.unitFromDisplay(parseFloat(H.unitFormat(0.15, 'mil')), 'mil'), 0.15, 1.3e-4);
});

console.log('\nunitFormatGap');

test('实测间隙向下取整到两位小数：0.0999 不显示成 0.1', () => {
  assert.strictEqual(H.unitFormatGap(0.0999, 'mm'), '0.09 mm');
  assert.strictEqual(H.unitFormatGap(0.15, 'mm'), '0.15 mm');
  assert.strictEqual(H.unitFormatGap(0.05, 'mm'), '0.05 mm');
  assert.strictEqual(H.unitFormatGap(-0.05, 'mm'), '-0.05 mm');
  assert.strictEqual(H.unitFormatGap(0.0999, 'mil'), '3.93 mil');
});

console.log('\n弹窗接线（静态检查）');

const html = fs.readFileSync(HTML, 'utf8');

test('#side 里有 单位 下拉，且两个选项都在', () => {
  assert.ok(/<label>\s*单位\s*<\/label>/.test(html), '缺少 单位 标签');
  const m = html.match(/<select id="pUnit">([\s\S]*?)<\/select>/);
  assert.ok(m, '缺少 <select id="pUnit">');
  assert.ok(/<option value="mm">mm<\/option>/.test(m[1]), '缺少 mm 选项');
  assert.ok(/<option value="mil">mil<\/option>/.test(m[1]), '缺少 mil 选项');
  // 必须排在第一个数值输入之前
  assert.ok(html.indexOf('id="pUnit"') < html.indexOf('id="pDrill"'), '单位下拉必须在参数输入之前');
});

test('四个数值输入的 step 固定 0.01（显示两位小数）', () => {
  ['pDrill', 'pVia', 'pWidth', 'pClear'].forEach((id) => {
    const re = new RegExp('id="' + id + '"[^>]*step="0\\.01"');
    assert.ok(re.test(html), id + ' 缺少默认 step=0.01');
  });
  assert.ok(/el\[id\]\.step\s*=\s*'0\.01'/.test(html), '没有把 step 固定成 0.01');
  assert.ok(!/unit\s*===\s*'mil'\s*\?\s*'0\.1'/.test(html), 'step 仍随单位切换');
});

test('编辑输入时先把显示值换回 mm 再 setParams；没动过的格子回传精确值', () => {
  // pushParams 里不能直接把输入框的点值当毫米喂给沙箱
  const body = html.slice(html.indexOf('function numToMm'), html.indexOf('function pushParams') + 700);
  assert.ok(/unitFromDisplay/.test(body), '回传前没有用 unitFromDisplay 换回 mm');
  assert.ok(/readNumInput\('pDrill'\)/.test(body), 'pushParams 没有走 readNumInput');
  assert.ok(/if \(s && raw === s\.text\) \{ return s\.mm; \}/.test(body), '没有"没动过就回传精确值"的判断');
  assert.ok(!/viaDrill:\s*parseFloat\(el\.pDrill\.value\)/.test(body),
    'pushParams 仍把显示值直接当 mm');
});

test('冲突列表：实测 gap 走 unitFormatGap（向下取整），要求走 unitFormat', () => {
  // 行文字现在由 conflictRowText 拼（renderConflicts 只负责列出来），格式化仍必须走这两个函数。
  const body = html.slice(html.indexOf('function conflictRowText'), html.indexOf('function renderConflicts'));
  assert.ok(body.length > 0, '找不到 conflictRowText');
  assert.ok(/unitFormatGap\(c\.gap,\s*unit\)/.test(body), 'gap 没有走 unitFormatGap');
  assert.ok(/unitFormat\(c\.required,\s*unit\)/.test(body), 'required 没有走 unitFormat');
});

console.log('\n' + passed + ' passed');
