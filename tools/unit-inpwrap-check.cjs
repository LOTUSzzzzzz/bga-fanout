/* 单位移入输入框检查（task19 / 0.3.8）。
 *
 * 用假 state 在 Edge 里渲染 iframe/fanout.html，对四个数值输入（pDrill / pVia /
 * pWidth / pClear）逐条断言：
 *   1. 单位 span（.inu）存在，且 mm 模式下文本是 "mm"
 *   2. 单位 span 的 bounding box 完全落在输入框的 border box 内
 *      （left >= input.left - 0.5 && right <= input.right + 0.5），垂直居中
 *   3. 把「单位」下拉切到 mil：span 文本变 "mil"，且仍然完全在输入框内
 *   4. 数字还有地方显示：input.clientWidth - paddingRight >= 30px
 *   5. 标签文案：过孔孔径（内直径）/ 过孔盘径（外直径）/ 线宽 / 安全间距
 * 每条打印 PASS/FAIL，全部通过才算过；任一失败 exitCode = 1。
 *
 * 运行：node tools\unit-inpwrap-check.cjs
 */
var path = require('path');
var chromium = require('E:/deepseek harness/lceda-tests/node_modules/playwright').chromium;

var ROOT = path.join(__dirname, '..');
var HTML = 'file:///' + ROOT.replace(/\\/g, '/').replace(/ /g, '%20') + '/iframe/fanout.html';
var SIDEBAR_WIDTHS = [820, 760];
var HEIGHT = 660;

var FIELDS = [
  { id: 'pDrill', unitId: 'uuDrill', label: '过孔孔径（内直径）' },
  { id: 'pVia', unitId: 'uuVia', label: '过孔盘径（外直径）' },
  { id: 'pWidth', unitId: 'uuWidth', label: '线宽' },
  { id: 'pClear', unitId: 'uuClear', label: '安全间距' }
];

function buildState() {
  var pads = [];
  var netClasses = {};
  var allowedNets = {};
  for (var r = 0; r < 9; r++) {
    for (var c = 0; c < 9; c++) {
      var n = 'NET_' + r + c;
      pads.push({ x: (c - 4) * 0.8, y: (r - 4) * 0.8, net: n, number: 'A' + (r * 9 + c + 1), r: 0.195, width: 0.39, height: 0.39 });
      netClasses[n] = 'signal';
      allowedNets[n] = true;
    }
  }
  var items = pads.map(function (p) {
    return {
      number: p.number, net: p.net, pad: { x: p.x, y: p.y },
      via: { x: p.x + 0.4, y: p.y + 0.4, r: 0.2, net: p.net },
      trace: { x1: p.x, y1: p.y, x2: p.x + 0.4, y2: p.y + 0.4, width: 0.15, net: p.net }
    };
  });
  return {
    phase: 'loaded',
    component: { primitiveId: 'c1', designator: 'U1' },
    pads: pads,
    array: { ok: true, cols: 9, rows: 9, pitch: 0.8, pitchX: 0.8, pitchY: 0.8, occupancy: 1, warn: null },
    netClasses: netClasses, allowedNets: allowedNets, netsDirty: false,
    plan: { items: items, conflicts: [], skipped: { power: 0, none: 0, deselected: 0 } },
    params: { viaDrill: 0.2, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, direction: 'ne', skipPower: true, skipNC: true, allowSkipConflict: false },
    viaRule: { ok: false }, ruleCheck: null, warning: null, error: null,
    lastApply: { vias: ['v1'], lines: ['l1'], count: 1, at: Date.now() },
    revision: 9,
    actions: {
      pick: function () {}, apply: function () {}, undoLast: function () {},
      setParams: function () {}, setNets: function () {}, highlight: function () {}, resize: function () {}
    }
  };
}

function measure(page) {
  return page.evaluate(function (fields) {
    /* 数字本身的渲染宽度：用与输入框相同的字体量一遍，证明数字没有被单位压住。 */
    var cv = document.createElement('canvas');
    var cx = cv.getContext('2d');
    return fields.map(function (f) {
      var inp = document.getElementById(f.id);
      var u = document.getElementById(f.unitId);
      var ir = inp.getBoundingClientRect();
      var ur = u ? u.getBoundingClientRect() : null;
      var cs = window.getComputedStyle(inp);
      var paddingRight = parseFloat(cs.paddingRight);
      // 标签是 .fld 前一个兄弟节点（不是 .inpwrap 的），从输入框往上找 .fld 再取前一个
      var fld = inp.closest ? inp.closest('.fld') : null;
      var label = fld ? fld.previousElementSibling : null;
      cx.font = cs.fontSize + ' ' + cs.fontFamily;
      return {
        id: f.id,
        unitId: f.unitId,
        hasUnit: !!u,
        unitText: u ? u.textContent : null,
        unitDisplay: u ? window.getComputedStyle(u).display : null,
        value: inp.value,
        valueWidth: cx.measureText(inp.value).width,
        label: label ? label.textContent : '',
        input: { left: ir.left, right: ir.right, top: ir.top, bottom: ir.bottom, width: ir.width, height: ir.height },
        unit: ur ? { left: ur.left, right: ur.right, top: ur.top, bottom: ur.bottom, width: ur.width, height: ur.height } : null,
        clientWidth: inp.clientWidth,
        paddingRight: paddingRight,
        numberArea: inp.clientWidth - paddingRight,
        paddingLeft: parseFloat(cs.paddingLeft)
      };
    });
  }, FIELDS);
}

function check(label, ok, detail) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label + (detail ? '  [' + detail + ']' : ''));
  return ok;
}

function checkUnitInside(m, unitNow) {
  var ok = true;
  var r = function (v) { return Math.round(v * 100) / 100; };
  FIELDS.forEach(function (f) {
    var g = m.filter(function (x) { return x.id === f.id; })[0];
    var u = g.unit;
    var inBox = !!u && u.left >= g.input.left - 0.5 && u.right <= g.input.right + 0.5;
    var vCenter = u ? (u.top + u.bottom) / 2 : NaN;
    var iCenter = (g.input.top + g.input.bottom) / 2;
    var centered = !!u && Math.abs(vCenter - iCenter) <= 1;
    var room = g.numberArea >= 30;
    var fits = g.valueWidth <= g.numberArea;
    var text = unitNow === 'mil' ? 'mil' : 'mm';

    ok = check('#' + f.id + ' 单位 span 存在且文本是 "' + text + '" @' + unitNow, g.hasUnit && g.unitText === text,
      'exists=' + g.hasUnit + ' text="' + g.unitText + '"') && ok;
    ok = check('#' + f.id + ' 单位完全在输入框内 @' + unitNow, inBox,
      u ? 'unit.left=' + r(u.left) + ' >= input.left=' + r(g.input.left) +
        '; unit.right=' + r(u.right) + ' <= input.right+0.5=' + r(g.input.right + 0.5) : '没有单位 span') && ok;
    ok = check('#' + f.id + ' 单位垂直居中 @' + unitNow, centered,
      'unit.centerY=' + r(vCenter) + ' input.centerY=' + r(iCenter)) && ok;
    ok = check('#' + f.id + ' 数字区 >= 30px（clientWidth ' + g.clientWidth + ' - paddingRight ' + g.paddingRight + '）@' + unitNow,
      room, 'numberArea=' + r(g.numberArea) + 'px, 当前值 "' + g.value + '" 宽 ' + r(g.valueWidth) + 'px') && ok;
    ok = check('#' + f.id + ' 当前值放得下（valueWidth <= numberArea）@' + unitNow, fits,
      'valueWidth=' + r(g.valueWidth) + ' <= numberArea=' + r(g.numberArea)) && ok;
    ok = check('#' + f.id + ' 标签文案 "' + f.label + '" @' + unitNow, g.label === f.label, 'got "' + g.label + '"') && ok;
  });
  return ok;
}

(async function () {
  var browser = await chromium.launch({ channel: 'msedge' });
  var allOk = true;

  for (var i = 0; i < SIDEBAR_WIDTHS.length; i++) {
    var width = SIDEBAR_WIDTHS[i];
    var page = await browser.newPage({ viewport: { width: width, height: HEIGHT } });
    await page.addInitScript(function (st) {
      var eda = { __bgaFanout: st, __bgaFanoutAlive: Date.now() };
      window._EXTAPI_SCRIPT_SPACES_ = { '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b': { eda: eda } };
      setInterval(function () { eda.__bgaFanoutAlive = Date.now(); }, 200);
    }, buildState());
    await page.goto(HTML);
    await page.waitForTimeout(600);

    console.log('\n=== viewport ' + width + 'x' + HEIGHT + ' · unit=mm ===');
    var mm = await measure(page);
    mm.forEach(function (g) {
      console.log('  #' + g.id + ': input=[' + Math.round(g.input.left) + ',' + Math.round(g.input.top) + ' → ' +
        Math.round(g.input.right) + ',' + Math.round(g.input.bottom) + ']' +
        ' unit=[' + (g.unit ? Math.round(g.unit.left) + ',' + Math.round(g.unit.top) + ' → ' +
          Math.round(g.unit.right) + ',' + Math.round(g.unit.bottom) : 'null') + ']' +
        ' numberArea=' + Math.round(g.numberArea) + 'px label="' + g.label + '"');
    });
    allOk = checkUnitInside(mm, 'mm') && allOk;

    // 切换单位：真实的 change 事件，走 iframe 里那条 el.pUnit 监听
    await page.selectOption('#pUnit', 'mil');
    await page.waitForTimeout(300);

    console.log('\n=== viewport ' + width + 'x' + HEIGHT + ' · unit=mil ===');
    var mil = await measure(page);
    mil.forEach(function (g) {
      console.log('  #' + g.id + ': input=[' + Math.round(g.input.left) + ',' + Math.round(g.input.top) + ' → ' +
        Math.round(g.input.right) + ',' + Math.round(g.input.bottom) + ']' +
        ' unit=[' + (g.unit ? Math.round(g.unit.left) + ',' + Math.round(g.unit.top) + ' → ' +
          Math.round(g.unit.right) + ',' + Math.round(g.unit.bottom) : 'null') + ']' +
        ' numberArea=' + Math.round(g.numberArea) + 'px value="' + g.value + '"');
    });
    allOk = checkUnitInside(mil, 'mil') && allOk;

    // 规则表头的 .u 仍然跟着单位切换（不能因为参数标签去掉了 .u 就整体失效）
    var headText = await page.evaluate(function () {
      var s = document.querySelectorAll('#ruleTbl th .u');
      return Array.prototype.map.call(s, function (e) { return e.textContent; });
    });
    allOk = check('规则表头 .u 跟着切到 "(mil)" @' + width,
      headText.length === 3 && headText.every(function (t) { return t === '(mil)'; }), JSON.stringify(headText)) && allOk;

    // 切回 mm：单位必须跟着回去（不是单向的）
    await page.selectOption('#pUnit', 'mm');
    await page.waitForTimeout(300);
    var back = await measure(page);
    allOk = check('切回 mm 后四个 .inu 都变回 "mm" @' + width,
      back.every(function (g) { return g.unitText === 'mm'; }),
      JSON.stringify(back.map(function (g) { return g.id + '=' + g.unitText; }))) && allOk;

    await page.close();
  }

  await browser.close();
  console.log('\n' + (allOk ? 'ALL PASS' : 'SOME CHECKS FAILED') + ' (widths ' + SIDEBAR_WIDTHS.join(', ') + ')');
  process.exitCode = allOk ? 0 : 1;
})().catch(function (e) {
  console.error('ERROR: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
