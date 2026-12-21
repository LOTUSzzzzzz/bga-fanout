/* 焊盘显示 / 选中属性行 / 按网络选过孔类型的渲染检查（Edge + 假 state）。
 *
 *   A. 预览里的焊盘按外形画，并显示编号与网络（截图人工看）
 *   B. 单击焊盘 -> 顶部属性行：焊盘 → 层 → 网络 → 形状 → 宽 → 高 →（矩形）圆角；
 *      网络只显示四位、悬浮看全名，无网络写"网络无"；点空白取消选中
 *   C. 网络行的过孔类型下拉与盲埋孔规则下拉：下拉永远可点，层数 / 规则只影响提示
 *   D. 一键生成盲埋孔规则：弹出对话框、列表可滚动、可切换分组、写入 / 取消
 *   E. 网络清单的表头、焊盘编号列、每行的盲埋孔层下拉、网络选择列宽度
 *   F. 点网络行：预览里这个网络的焊盘高亮，不影响勾选框；勾选框变大
 *   G. 点预览里的焊盘：左边对应的网络行高亮，靠后的行自动滚进可视区；其他焊盘不亮
 *   O. 同名焊盘：只选中被点的那一颗
 *   P. 点焊盘 / 点网络行不重建网络树与冲突列表（只切换行的高亮、属性行与画布）
 *   Q. 电源 / 地 / 无网络的焊盘展开成每领一行；信号网络不展开
 *   R. 每颗焊盘都能单独勾选；网络行 = 整组全选（全勾 / 半勾 / 不勾）
 *   H. 网络行按焊盘编号排序（打乱焊盘顺序也不变）
 *   I. 「按焊盘编号排序」「按网络名称排序」两个按钮
 *   J. 参数列与网络树各自滚动；树上面的按钮 / 搜索框不随树滚动
 *   K. 紧焊盘确认对话框（应用先问沙箱）；预览里紧焊盘的孔为橙色
 *   M. 真实外形（多边形焊盘、孔、丝印外框）与缩放（滚轮 / 拖动 / 双击复位）
 *   L. 冲突列表全部列出；固定在列表上方的搜索框（编号 / 网络 / 原因）
 *   N. 丝印文字、读外框的转圈、右键拖动平移、画布不弹右键菜单
 * 任一断言失败 exitCode = 1；PADINFO_SHOT=1 时把截图存到系统临时目录。
 *
 * 运行：node tools\pad-info-check.cjs
 */
var os = require('os');
var path = require('path');
var chromium = require('E:/deepseek harness/lceda-tests/node_modules/playwright').chromium;

var ROOT = path.join(__dirname, '..');
var HTML = 'file:///' + ROOT.replace(/\\/g, '/').replace(/ /g, '%20') + '/iframe/fanout.html';
var WIDTH = 1250;
var HEIGHT = 660;

var COLS = 4;
var ROWS = 4;
var PITCH = 0.8;

// 左上角一颗一颗来：圆形 / 矩形 / 长圆形 / 底层圆 / 多层圆。
var SPEC = [
  { shape: 'ELLIPSE', w: 0.5, h: 0.5, layer: 1, corner: null, rotation: 0, net: 'NET_LONG_NAME_01' },
  { shape: 'RECT', w: 0.5, h: 0.3, layer: 1, corner: 25, rotation: 0, net: 'N2' },
  { shape: 'OVAL', w: 0.6, h: 0.3, layer: 1, corner: null, rotation: 90, net: '' },
  { shape: 'ELLIPSE', w: 0.4, h: 0.4, layer: 2, corner: null, rotation: 0, net: 'GND' }
];

function buildState() {
  var pads = [];
  var items = [];
  var netClasses = {};
  var allowedNets = {};
  for (var r = 0; r < ROWS; r++) {
    for (var c = 0; c < COLS; c++) {
      var i = r * COLS + c;
      var sp = SPEC[i] || { shape: 'ELLIPSE', w: 0.5, h: 0.5, layer: 12, corner: null, rotation: 0, net: 'NET_' + r + '_' + c };
      if (i === 7) { sp = Object.assign({}, sp, { net: 'GND' }); }   // 让 GND 网络有两颗焊盘（A4、A8）
      var number = 'A' + (i + 1);
      var x = c * PITCH;
      var y = -r * PITCH;
      pads.push({
        number: number, x: x, y: y, net: sp.net, r: Math.min(sp.w, sp.h) / 2,
        width: sp.w, height: sp.h, layer: sp.layer, shape: sp.shape, corner: sp.corner, rotation: sp.rotation
      });
      netClasses[sp.net] = sp.net === 'GND' ? 'ground' : (sp.net === '' ? 'none' : 'signal');
      allowedNets[sp.net] = sp.net !== 'GND' && sp.net !== '';
      if (sp.net !== 'GND' && sp.net !== '') {
        items.push({
          number: number, net: sp.net, pad: { x: x, y: y },
          via: { x: x + 0.4, y: y + 0.4, r: 0.2, net: sp.net },
          trace: { x1: x, y1: y, x2: x + 0.4, y2: y + 0.4, width: 0.15, net: sp.net }
        });
      }
    }
  }
  return {
    phase: 'loaded',
    component: { primitiveId: 'comp_1', designator: 'U1' },
    pads: pads,
    array: { ok: true, cols: COLS, rows: ROWS, pitch: PITCH },
    plan: { items: items, conflicts: [], skipped: { power: 1, none: 1, deselected: 0 } },
    params: {
      viaDrill: 0.2, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
      direction: 'ne', skipPower: true, skipNC: true, allowSkipConflict: false
    },
    paramsDirty: false,
    recommend: { ok: true, mode: 'dogbone', params: null, gaps: null, notes: [] },
    netClasses: netClasses,
    allowedNets: allowedNets,
    netsDirty: false,
    warning: null,
    vipNotes: [],
    viaRule: { ok: false },
    ruleCheck: null,
    error: null,
    version: '0.4.2',
    blindRules: [],
    blindRuleName: '',
    netViaType: {},
    netBlindRule: {},
    layerCount: 10,
    blindProposal: null,
    lastApply: null,
    redoStack: [],
    revision: 7
  };
}

function check(label, ok, detail) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label + (detail ? '  [' + detail + ']' : ''));
  return !!ok;
}

var browser = null;
(async function () {
  browser = await chromium.launch({ channel: 'msedge' });
  var page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  var calls = [];
  await page.addInitScript(function (st) {
    var noop = function () {};
    st.actions = {
      pick: noop, cancelPick: noop, setParams: noop, setNets: noop, highlight: noop,
      apply: function (o) { window.__calls.push('apply:' + JSON.stringify(o || null)); return Promise.resolve(window.__applyResult || null); },
      undoLast: noop, redoLast: noop, recommend: noop,
      lowerRule: noop, writeRule: noop, resize: noop, locate: function () { return true; },
      setNetViaType: function (m, rules) {
        window.__calls.push('setNetViaType:' + JSON.stringify(m) + '|' + JSON.stringify(rules || null));
        st.netViaType = m; if (rules) { st.netBlindRule = rules; } st.revision++;
        return Promise.resolve(st.netViaType);
      },
      setBlindRule: function (n) { window.__calls.push('setBlindRule:' + n); st.blindRuleName = n; st.revision++; return Promise.resolve(n); },
      setNetBlindRule: function (m) { window.__calls.push('setNetBlindRule:' + JSON.stringify(m)); st.netBlindRule = m; st.revision++; return Promise.resolve(m); },
      refreshBoard: function () { window.__calls.push('refreshBoard'); return Promise.resolve(st); },
      generateBlindRules: function (mode) {
        window.__calls.push('generateBlindRules:' + mode);
        var n = st.layerCount;
        if (typeof n !== 'number' || n < 4) {
          st.blindProposal = null; st.revision++;
          return Promise.resolve({ ok: false, reason: 'layers', items: [] });
        }
        var names = [];
        for (var a = 0; a + 1 < n; a++) {
          for (var b = a + 1; b < n; b++) {
            if (mode === 'adjacent' && b > a + 1) { break; }
            if (a === 0 && b === n - 1) { continue; }
            names.push((a + 1) + '-' + (b + 1));
          }
        }
        var items = names.map(function (nm) {
          var q = nm.split('-');
          return {
            name: nm, startLayer: 0, endLayer: 0,
            startLabel: q[0] === '1' ? '顶层' : ('内层' + (q[0] - 1)),
            endLabel: q[1] === String(n) ? '底层' : ('内层' + (q[1] - 1)),
            kind: (q[0] === '1' || q[1] === String(n)) ? '盲孔' : '埋孔',
            exists: false
          };
        });
        st.blindProposal = { mode: mode, layerCount: n, items: items };
        st.revision++;
        return Promise.resolve({ ok: true, layerCount: n, items: items });
      },
      writeBlindRules: function () {
        window.__calls.push('writeBlindRules');
        var pr = st.blindProposal;
        var fresh = pr ? pr.items.filter(function (it) { return !it.exists; }) : [];
        st.blindRules = fresh.map(function (it) { return { name: it.name, startLayer: 1, endLayer: 2 }; });
        st.blindRuleName = st.blindRules.length ? st.blindRules[0].name : '';
        st.blindProposal = null;
        st.revision++;
        return Promise.resolve({ ok: true, count: fresh.length });
      }
    };
    window.__calls = [];
    var eda = { __bgaFanout: st, __bgaFanoutAlive: Date.now() };
    window._EXTAPI_SCRIPT_SPACES_ = { '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b': { eda: eda } };
    setInterval(function () { eda.__bgaFanoutAlive = Date.now(); }, 200);
  }, buildState());
  await page.goto(HTML);
  await page.waitForTimeout(1000);

  var st = buildState();
  var allOk = true;

  // 画布坐标变换与 draw() 同一套算法，用来算每颗焊盘在屏幕上的位置。
  var box = await page.evaluate(function () {
    var r = document.querySelector('#canvasWrap').getBoundingClientRect();
    return { left: r.left, top: r.top, w: Math.floor(r.width), h: Math.floor(r.height) };
  });
  // 取景范围：焊盘取外接圆，计划里的过孔也算进去（与 draw() 同一套算法）。
  var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  function grow(x, y, r) {
    if (x - r < minX) { minX = x - r; }
    if (x + r > maxX) { maxX = x + r; }
    if (y - r < minY) { minY = y - r; }
    if (y + r > maxY) { maxY = y + r; }
  }
  st.pads.forEach(function (p) { grow(p.x, p.y, Math.max(p.width, p.height, p.r * 2) / 2); });
  st.plan.items.forEach(function (it) { grow(it.via.x, it.via.y, it.via.r); });
  var margin = 26;
  var spanX = Math.max(maxX - minX, 1e-6);
  var spanY = Math.max(maxY - minY, 1e-6);
  var s = Math.min((box.w - margin * 2) / spanX, (box.h - margin * 2) / spanY);
  var ox = (box.w - spanX * s) / 2;
  var oy = (box.h - spanY * s) / 2;
  function pos(i) {
    var p = st.pads[i];
    return { x: box.left + ox + (p.x - minX) * s, y: box.top + box.h - (oy + (p.y - minY) * s) };
  }

  console.log('\n=== A. 取景 ===');
  var clipped = st.pads.filter(function (p, i) {
    var c = pos(i);
    var r = Math.max(p.width, p.height) / 2 * s;
    return c.x - r < box.left - 0.5 || c.x + r > box.left + box.w + 0.5 ||
      c.y - r < box.top - 0.5 || c.y + r > box.top + box.h + 0.5;
  });
  allOk = check('焊盘完整落在画布内（不被边缘裁掉）', clipped.length === 0,
    clipped.length ? '被裁的焊盘：' + clipped.map(function (p) { return p.number; }).join(',') : 's=' + s.toFixed(1) + ' px/mm') && allOk;
  var viaOut = st.plan.items.filter(function (it) {
    var vx = box.left + ox + (it.via.x - minX) * s;
    var vy = box.top + box.h - (oy + (it.via.y - minY) * s);
    var r = it.via.r * s;
    return vx - r < box.left - 0.5 || vx + r > box.left + box.w + 0.5 || vy - r < box.top - 0.5 || vy + r > box.top + box.h + 0.5;
  });
  allOk = check('过孔完整落在画布内', viaOut.length === 0, '越界 ' + viaOut.length + ' 个') && allOk;
  function info() {
    return page.evaluate(function () {
      var box = document.querySelector('#padInfo');
      var items = Array.prototype.map.call(box.querySelectorAll('.pi'), function (sp) {
        var b = sp.querySelector('b');
        return sp.textContent.replace(/\s+$/, '').split(' ')[0] + '|' + b.textContent + (b.title ? '(' + b.title + ')' : '');
      });
      return { display: getComputedStyle(box).display, items: items };
    });
  }

  console.log('\n=== B. 单击选中与属性行 ===');
  var before = await info();
  allOk = check('没选中时属性行不显示', before.display === 'none', 'display=' + before.display) && allOk;

  await page.mouse.click(pos(0).x, pos(0).y);
  await page.waitForTimeout(150);
  var a1 = await info();
  allOk = check('圆形 / 顶层 / 长网络：顺序与内容',
    a1.display !== 'none' && a1.items.join(',') === '焊盘|A1,层|顶层,网络|NET_(NET_LONG_NAME_01),形状|圆形,宽|0.5 mm,高|0.5 mm',
    a1.items.join(',')) && allOk;

  await page.mouse.click(pos(1).x, pos(1).y);
  await page.waitForTimeout(150);
  var a2 = await info();
  allOk = check('矩形：多一个圆角；短网络不截断',
    a2.items.join(',') === '焊盘|A2,层|顶层,网络|N2,形状|矩形,宽|0.5 mm,高|0.3 mm,圆角|25%',
    a2.items.join(',')) && allOk;

  await page.mouse.click(pos(2).x, pos(2).y);
  await page.waitForTimeout(150);
  var a3 = await info();
  allOk = check('长圆形 / 无网络：写"网络无"，没有圆角',
    a3.items.join(',') === '焊盘|A3,层|顶层,网络|网络无,形状|长圆形,宽|0.6 mm,高|0.3 mm',
    a3.items.join(',')) && allOk;

  await page.mouse.click(pos(3).x, pos(3).y);
  await page.waitForTimeout(150);
  var a4 = await info();
  allOk = check('底层焊盘：层显示"底层"',
    a4.items[1] === '层|底层', a4.items.join(',')) && allOk;

  await page.mouse.click(pos(4).x, pos(4).y);
  await page.waitForTimeout(150);
  var a5 = await info();
  allOk = check('多层焊盘：层显示"多层"', a5.items[1] === '层|多层', a5.items.join(',')) && allOk;

  // 换单位：尺寸跟着换算
  await page.selectOption('#pUnit', 'mil');
  await page.waitForTimeout(400);
  var a6 = await info();
  allOk = check('换到 mil 后宽高跟着换算', a6.items[4] === '宽|19.69 mil' && a6.items[5] === '高|19.69 mil', a6.items.join(',')) && allOk;
  await page.selectOption('#pUnit', 'mm');
  await page.waitForTimeout(400);

  // 属性行与器件统计在同一行
  var sameRow = await page.evaluate(function () {
    var a = document.querySelector('#sDev').getBoundingClientRect();
    var b = document.querySelector('#padInfo').getBoundingClientRect();
    return { aTop: a.top, aBottom: a.bottom, bTop: b.top, bBottom: b.bottom, aRight: a.right, bLeft: b.left };
  });
  allOk = check('属性行与器件属性同一行（在器件统计之后）',
    Math.abs(sameRow.aTop - sameRow.bTop) < 12 && sameRow.bLeft >= sameRow.aRight - 1,
    JSON.stringify(sameRow)) && allOk;

  // 点空白（A1 与 A2 之间的空隙）：取消选中
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(150);
  var blank = await info();
  allOk = check('点空白取消选中', blank.display === 'none', 'display=' + blank.display) && allOk;

  function netState() {
    return page.evaluate(function () {
      return {
        ruleBox: getComputedStyle(document.querySelector('#viaRuleBox')).display,
        hint: document.querySelector('#blindHint').textContent,
        hintShown: getComputedStyle(document.querySelector('#blindHint')).display !== 'none',
        enabled: Array.prototype.every.call(document.querySelectorAll('#netList select.vt'), function (s) { return !s.disabled; }),
        count: document.querySelectorAll('#netList select.vt').length,
        genDisabled: document.querySelector('#blindGenBtn').disabled
      };
    });
  }
  function setBoard(patch) {
    return page.evaluate(function (p) {
      var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
      Object.keys(p).forEach(function (k) { st[k] = p[k]; });
      st.revision++;
    }, patch);
  }
  function callsNoRefresh() {
    return page.evaluate(function () {
      return window.__calls.filter(function (c) { return c.indexOf('refreshBoard') !== 0; });
    });
  }

  console.log('\n=== C. 按网络选过孔类型 ===');
  var noRule = await netState();
  allOk = check('没有盲埋孔规则（10 层）：规则下拉隐藏、提示缺规则、类型下拉可点',
    noRule.ruleBox === 'none' && noRule.hint.indexOf('当前画布没有盲埋孔规则') >= 0 && noRule.hintShown &&
    noRule.enabled && noRule.count > 0 && !noRule.genDisabled, JSON.stringify(noRule)) && allOk;

  await setBoard({ layerCount: 2 });
  await page.waitForTimeout(400);
  var two = await netState();
  allOk = check('2 层板：提示层数太低，类型下拉仍然可点',
    two.hint.indexOf('2 层板层数太低') >= 0 && two.enabled && two.count > 0, JSON.stringify(two)) && allOk;

  await setBoard({ layerCount: 10, blindRules: [{ name: 'L1-L2', startLayer: 1, endLayer: 15 }, { name: 'L2-L3', startLayer: 15, endLayer: 16 }], blindRuleName: 'L1-L2' });
  await page.waitForTimeout(500);
  var withRule = await netState();
  var options = await page.evaluate(function () {
    return Array.prototype.map.call(document.querySelectorAll('#blindRule option'), function (o) { return o.value; });
  });
  allOk = check('有盲埋孔规则：规则下拉列出规则、提示消失、类型下拉可点',
    withRule.ruleBox !== 'none' && options.join(',') === 'L1-L2,L2-L3' && !withRule.hintShown && withRule.enabled,
    JSON.stringify(withRule) + ' options=' + options.join(',')) && allOk;

  await page.selectOption('#blindRule', 'L2-L3');
  await page.waitForTimeout(400);
  await page.selectOption('#netList select.vt[data-net="NET_LONG_NAME_01"]', 'blind');
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  allOk = check('改规则与网络类型都回调沙箱',
    calls.join('|') === 'setBlindRule:L2-L3|setNetViaType:{"NET_LONG_NAME_01":"blind"}|null', calls.join('|')) && allOk;
  await page.click('#viaAllBlind');
  await page.waitForTimeout(400);
  await page.click('#viaAllThrough');
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  allOk = check('批量按钮：全部盲埋孔再全部通孔',
    calls[calls.length - 2].indexOf('setNetViaType:{') === 0 && calls[calls.length - 2].indexOf('"NET_LONG_NAME_01":"blind"') > 0 &&
    calls[calls.length - 1] === 'setNetViaType:{}|{}', calls.slice(-2).join('|')) && allOk;
  await page.selectOption('#netList select.vt[data-net="NET_LONG_NAME_01"]', 'blind');
  await page.waitForTimeout(400);

  console.log('\n=== E. 焊盘编号列与每行的盲埋孔层 ===');
  var head = await page.evaluate(function () {
    return Array.prototype.map.call(document.querySelectorAll('#netList .netHead span'), function (s) { return s.textContent; });
  });
  allOk = check('表头：焊盘编号 / 网络 / 过孔 / 盲埋孔层', head.join('|') === '|焊盘编号|网络|过孔|盲埋孔层', head.join('|')) && allOk;
  function rowsInfo() {
    return page.evaluate(function () {
      return Array.prototype.map.call(document.querySelectorAll('#netList .netRow'), function (row) {
        var vr = row.querySelector('.vr');
        return {
          pn: row.querySelector('.pn').textContent,
          pnTitle: row.querySelector('.pn').title,
          nm: row.querySelector('.nm').textContent,
          vt: row.querySelector('.vt').value,
          vrDisabled: vr.disabled,
          vr: vr.value,
          vrOptions: Array.prototype.map.call(vr.options, function (o) { return o.textContent; }),
          checked: row.querySelector('input').checked
        };
      });
    });
  }
  function rowOf(rows, net) { return rows.filter(function (r) { return r.nm === net; })[0]; }
  var rows = await rowsInfo();
  var gnd = rowOf(rows, 'GND');
  function padRowCol() {
    return page.evaluate(function () {
      return Array.prototype.map.call(document.querySelectorAll('#netList .padRow .pn'), function (s) { return s.textContent; });
    });
  }
  var gndPads = await page.evaluate(function () {
    return Array.prototype.map.call(document.querySelectorAll('#netList .padRow[data-net="GND"] .pn'), function (s) { return s.textContent; });
  });
  allOk = check('地网络：网络行的焊盘编号列显示颗数，下面每颗焊盘一行（A4、A8）；信号网络行也显示颗数',
    !!gnd && gnd.pn === '2 颗' && gndPads.join('|') === 'A4|A8' &&
    rowOf(rows, 'N2').pn === '1 颗' && rowOf(rows, 'NET_LONG_NAME_01').pn === '1 颗',
    JSON.stringify(gnd) + ' padRows=' + gndPads.join('|')) && allOk;
  var longRow = rowOf(rows, 'NET_LONG_NAME_01');
  allOk = check('盲埋孔行：层下拉可选，选项 = 通孔 + 各条规则（带起止层）',
    !!longRow && longRow.vt === 'blind' && !longRow.vrDisabled && longRow.vrOptions.length === 3 &&
    longRow.vrOptions[0] === '通孔' && longRow.vrOptions[1].indexOf('L1-L2') >= 0 &&
    longRow.vrOptions[1].indexOf('顶层') >= 0 && longRow.vrOptions[1].indexOf('内层1') >= 0 &&
    longRow.vr === 'L2-L3', JSON.stringify(longRow)) && allOk;   // 没单独选过：用默认规则（此时默认是 L2-L3）
  var n2 = rowOf(rows, 'N2');
  allOk = check('通孔行：层下拉同样可点（停在「通孔」）',
    !!n2 && n2.vt === 'through' && !n2.vrDisabled && n2.vr === '' && n2.vrOptions[0] === '通孔', JSON.stringify(n2)) && allOk;

  // 真鼠标点击（不是 selectOption 那种直接设值）：点得中、不会误触勾选框
  async function realClick(sel) {
    // 先把网络树滚到顶：这里测的是"点得中、不会误触勾选框"。网络树比原来矮了，Playwright 的
    // 自动滚动（selectOption）会把行滚到吸顶的分组标题下面，真鼠标就点到了标题上。
    await page.evaluate(function () { document.querySelector('#netList').scrollTop = 0; });
    await page.waitForTimeout(150);
    var box = await page.locator(sel).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(250);
    var r = await page.evaluate(function (s) {
      var e = document.querySelector(s);
      var row = e.closest('.netRow');
      return { focused: document.activeElement === e, checked: row.querySelector('input').checked };
    }, sel);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    return r;
  }
  var clickVr = await realClick('#netList select.vr[data-net="N2"]');
  allOk = check('通孔行的盲埋孔层下拉：真鼠标点得中，勾选框没被误触',
    clickVr.focused === true && clickVr.checked === true, JSON.stringify(clickVr)) && allOk;
  var clickVt = await realClick('#netList select.vt[data-net="N2"]');
  allOk = check('过孔下拉：真鼠标点得中，勾选框没被误触',
    clickVt.focused === true && clickVt.checked === true, JSON.stringify(clickVt)) && allOk;

  // 通孔行直接选一层：一次变成盲埋孔 + 那条规则
  await page.selectOption('#netList select.vr[data-net="N2"]', 'L2-L3');
  await page.waitForTimeout(500);
  calls = await callsNoRefresh();
  allOk = check('通孔行选层：一次调用同时改类型与规则',
    calls[calls.length - 1] === 'setNetViaType:{"NET_LONG_NAME_01":"blind","N2":"blind"}|{"N2":"L2-L3"}',
    calls.slice(-1).join('|')) && allOk;
  rows = await rowsInfo();
  n2 = rowOf(rows, 'N2');
  allOk = check('选完这一行变成盲埋孔、显示新选的层，勾选没变',
    !!n2 && n2.vt === 'blind' && n2.vr === 'L2-L3' && n2.checked === true, JSON.stringify(n2)) && allOk;
  // 层下拉里选「通孔」：变回通孔
  await page.selectOption('#netList select.vr[data-net="N2"]', '');
  await page.waitForTimeout(500);
  calls = await callsNoRefresh();
  rows = await rowsInfo();
  n2 = rowOf(rows, 'N2');
  allOk = check('层下拉选「通孔」：变回通孔，规则一起清掉',
    calls[calls.length - 1] === 'setNetViaType:{"NET_LONG_NAME_01":"blind"}|{}' && !!n2 && n2.vt === 'through' && n2.vr === '',
    calls.slice(-1).join('|') + ' ' + JSON.stringify(n2)) && allOk;
  // 盲埋孔行改层
  await page.selectOption('#netList select.vr[data-net="NET_LONG_NAME_01"]', 'L2-L3');
  await page.waitForTimeout(500);
  calls = await callsNoRefresh();
  allOk = check('盲埋孔行改层回调沙箱',
    calls[calls.length - 1] === 'setNetViaType:{"NET_LONG_NAME_01":"blind"}|{"NET_LONG_NAME_01":"L2-L3"}', calls.slice(-1).join('|')) && allOk;
  rows = await rowsInfo();
  longRow = rowOf(rows, 'NET_LONG_NAME_01');
  allOk = check('改完后下拉显示新选的层，这一行的勾选没有被切换',
    !!longRow && longRow.vr === 'L2-L3' && longRow.checked === true, JSON.stringify(longRow)) && allOk;
  var widths = await page.evaluate(function () {
    var a = document.querySelector('#sideParams').getBoundingClientRect();
    var b = document.querySelector('#sideNets').getBoundingClientRect();
    var c = document.querySelector('#canvasWrap').getBoundingClientRect();
    return { params: a.width, nets: b.width, canvas: c.width, vw: window.innerWidth };
  });
  allOk = check('网络选择列加宽，参数列与画布宽度不变',
    Math.abs(widths.params - 244) < 1 && widths.nets >= 400 && Math.abs(widths.canvas - 552) < 1 && widths.vw === 1250,
    JSON.stringify(widths)) && allOk;

  console.log('\n=== F. 点网络行高亮焊盘 ===');
  // 先点一下画布空白处：清掉之前选中的焊盘，免得它的描边盖住高亮色
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(300);
  function rowState(net) {
    return page.evaluate(function (n) {
      var row = document.querySelector('#netList .netRow[data-net="' + n + '"]');
      var cb = row.querySelector('input');
      var r = cb.getBoundingClientRect();
      return { tag: row.tagName, on: row.className.indexOf('on') >= 0, checked: cb.checked, cbW: r.width, cbH: r.height };
    }, net);
  }
  // 焊盘上沿外 3px 处的画布像素：高亮时是光晕色（191,212,255），平时是透明的
  function haloAt(i) {
    var c = pos(i);
    var p = st.pads[i];
    var rot = (p.rotation || 0) % 180;
    var hh = (rot === 90) ? p.width / 2 : p.height / 2;
    return page.evaluate(function (pt) {
      var cv = document.querySelector('#cv');
      var rect = cv.getBoundingClientRect();
      var x = Math.round((pt.x - rect.left) * cv.width / rect.width);
      var y = Math.round((pt.y - rect.top) * cv.height / rect.height);
      var d = cv.getContext('2d').getImageData(x, y, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    }, { x: c.x, y: c.y - hh * s - 3 });
  }
  function isHalo(px) { return px[0] === 191 && px[1] === 212 && px[2] === 255 && px[3] === 255; }
  function isClear(px) { return px[3] === 0; }

  var r0 = await rowState('N2');
  allOk = check('行是 div（不是 label），勾选框放大到 16px',
    r0.tag === 'DIV' && Math.abs(r0.cbW - 16) < 0.6 && Math.abs(r0.cbH - 16) < 0.6, JSON.stringify(r0)) && allOk;

  await page.click('#netList .netRow[data-net="N2"] .nm');
  await page.waitForTimeout(400);
  var r1 = await rowState('N2');
  var h1 = await haloAt(1);   // A2：N2
  var h0 = await haloAt(0);   // A1：别的网络
  allOk = check('点网络名：该行高亮、这个网络的焊盘在预览里亮起，别的网络不亮',
    r1.on === true && isHalo(h1) && isClear(h0), JSON.stringify(r1) + ' A2=' + h1.join(',') + ' A1=' + h0.join(',')) && allOk;
  allOk = check('点行不影响勾选框', r1.checked === r0.checked, 'before=' + r0.checked + ' after=' + r1.checked) && allOk;

  await page.click('#netList .netRow[data-net="N2"] .pn');
  await page.waitForTimeout(400);
  var r2 = await rowState('N2');
  var h2 = await haloAt(1);
  allOk = check('再点同一行（点焊盘编号）：取消高亮，勾选框仍不变',
    r2.on === false && isClear(h2) && r2.checked === r0.checked, JSON.stringify(r2) + ' A2=' + h2.join(',')) && allOk;

  await page.click('#netList .netRow[data-net="NET_LONG_NAME_01"] .nm');
  await page.waitForTimeout(400);
  await page.click('#netList .netRow[data-net="N2"] .nm');
  await page.waitForTimeout(400);
  var ra = await rowState('NET_LONG_NAME_01');
  var rb = await rowState('N2');
  var ha = await haloAt(0);
  var hb = await haloAt(1);
  allOk = check('点另一行：换成新那一行高亮，旧的那行熄灭',
    ra.on === false && rb.on === true && isClear(ha) && isHalo(hb), JSON.stringify([ra, rb]) + ' A1=' + ha.join(',') + ' A2=' + hb.join(',')) && allOk;
  if (process.env.PADINFO_SHOT === '1') {
    var shotHl = path.join(os.tmpdir(), 'pad-highlight.png');
    await page.screenshot({ path: shotHl });
    console.log('  screenshot: ' + shotHl);
  }

  await page.click('#netList .netRow[data-net="N2"] input');
  await page.waitForTimeout(400);
  var r3 = await rowState('N2');
  var h3 = await haloAt(1);
  allOk = check('点勾选框：只切换勾选，高亮不变',
    r3.checked === !r0.checked && r3.on === true && isHalo(h3), JSON.stringify(r3)) && allOk;
  await page.click('#netList .netRow[data-net="N2"] input');
  await page.waitForTimeout(400);
  var r3b = await rowState('N2');
  allOk = check('再点勾选框：勾选恢复', r3b.checked === r0.checked && r3b.on === true, JSON.stringify(r3b)) && allOk;

  await page.click('#netList .netRow[data-net="N2"] select.vt');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  var r4 = await rowState('N2');
  allOk = check('点下拉：不高亮、不取消高亮、不碰勾选框',
    r4.on === true && r4.checked === r0.checked, JSON.stringify(r4)) && allOk;

  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(300);
  var r5 = await rowState('N2');
  var h5 = await haloAt(1);
  allOk = check('点画布空白处：取消高亮', r5.on === false && isClear(h5), JSON.stringify(r5) + ' A2=' + h5.join(',')) && allOk;

  console.log('\n=== G. 点焊盘高亮对应的网络行 ===');
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);   // 先清掉之前的高亮
  await page.waitForTimeout(300);
  var beforeG = await rowState('N2');
  await page.mouse.click(pos(1).x, pos(1).y);   // A2 -> N2
  await page.waitForTimeout(400);
  var g1 = await rowState('N2');
  var gh1 = await haloAt(1);
  var gh0 = await haloAt(0);
  // 被点的那颗焊盘同时带着「选中」的蓝色描边（3px），正好在取样点上：
  // 那里是不透明的蓝色就算高亮（光晕填充色或描边色）。
  // 描边只有 2px 宽，取样点落在它的抗锯齿边上时 alpha 不到 255：容差放宽到 150。
  function isBlue(px) { return px[3] >= 150 && px[0] < 200 && px[2] >= 225; }
  allOk = check('点焊盘：左边对应的网络行高亮，被点的那颗有选中描边，其他焊盘不亮',
    g1.on === true && isBlue(gh1) && isClear(gh0), JSON.stringify(g1) + ' A2=' + gh1.join(',') + ' A1=' + gh0.join(',')) && allOk;
  // 同网络的其他焊盘不该亮：点 A4（GND），A8（也是 GND）必须没有光晕
  await page.mouse.click(pos(3).x, pos(3).y);
  await page.waitForTimeout(400);
  var g4 = await rowState('GND');
  var gA4 = await haloAt(3);
  var gA8 = await haloAt(7);
  allOk = check('点 GND 的一颗焊盘：左边的 GND 行高亮，同网络的其他焊盘不亮',
    g4.on === true && isBlue(gA4) && isClear(gA8), JSON.stringify(g4) + ' A4=' + gA4.join(',') + ' A8=' + gA8.join(',')) && allOk;
  // 点网络行才点亮这个网络的焊盘
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);   // 先清掉选中
  await page.waitForTimeout(300);
  await page.click('#netList .netRow[data-net="GND"] .nm');
  await page.waitForTimeout(400);
  var g5 = await rowState('GND');
  var hA4 = await haloAt(3);
  var hA8 = await haloAt(7);
  allOk = check('点 GND 那一行：GND 的两颗焊盘都亮起',
    g5.on === true && isHalo(hA4) && isHalo(hA8), JSON.stringify(g5) + ' A4=' + hA4.join(',') + ' A8=' + hA8.join(',')) && allOk;
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(300);
  allOk = check('点焊盘不影响勾选框', g1.checked === beforeG.checked, 'before=' + beforeG.checked + ' after=' + g1.checked) && allOk;

  // 点最后一颗焊盘（它的网络行在列表很下面）：要高亮并滚进可视区，且不藏在吸顶表头下面
  var gBefore = await page.evaluate(function () {
    return {
      searchTop: document.querySelector('#netSearch').getBoundingClientRect().top,
      sortTop: document.querySelector('#netSortPad').getBoundingClientRect().top,
      listTop: document.querySelector('#netList').getBoundingClientRect().top
    };
  });
  await page.mouse.click(pos(15).x, pos(15).y);   // A16 -> NET_3_3
  await page.waitForTimeout(500);
  var g2 = await page.evaluate(function () {
    var list = document.querySelector('#netList');
    var lRect = list.getBoundingClientRect();
    var row = document.querySelector('#netList .netRow[data-net="NET_3_3"]');
    var r = row.getBoundingClientRect();
    var head = document.querySelector('#netList .netHead').getBoundingClientRect();
    return {
      on: row.className.indexOf('on') >= 0, top: r.top, bottom: r.bottom,
      listTop: lRect.top, listBottom: lRect.bottom, headTop: head.top, headBottom: head.bottom,
      scrollTop: list.scrollTop, paramsScrollTop: document.querySelector('#sideParams').scrollTop,
      searchTop: document.querySelector('#netSearch').getBoundingClientRect().top,
      sortTop: document.querySelector('#netSortPad').getBoundingClientRect().top
    };
  });
  allOk = check('点靠后的焊盘：对应网络行高亮并滚进可视区（不藏在吸顶表头下面）；参数列与树上面的按钮 / 搜索框都不动',
    g2.on === true && g2.scrollTop > 0 && g2.top >= g2.headBottom - 1 && g2.bottom <= g2.listBottom + 1 &&
    g2.paramsScrollTop === 0 && g2.headTop >= g2.listTop - 1 &&
    Math.abs(g2.searchTop - gBefore.searchTop) < 0.5 && Math.abs(g2.sortTop - gBefore.sortTop) < 0.5 &&
    Math.abs(g2.listTop - gBefore.listTop) < 0.5,
    JSON.stringify(gBefore) + ' -> ' + JSON.stringify(g2)) && allOk;
  var g2b = await rowState('N2');
  allOk = check('换成这颗焊盘后，之前那行不再高亮', g2b.on === false, JSON.stringify(g2b)) && allOk;

  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(300);
  var g3 = await rowState('NET_3_3');
  allOk = check('点画布空白：网络行高亮取消', g3.on === false, JSON.stringify(g3)) && allOk;

  console.log('\n=== H. 网络按焊盘编号排序 ===');
  function padCol() {
    return page.evaluate(function () {
      return Array.prototype.map.call(document.querySelectorAll('#netList .netRow .pn'), function (s) { return s.textContent; });
    });
  }
  var colBefore = await padCol();
  // 把焊盘顺序倒过来：网络行仍应按焊盘编号排
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.pads.reverse(); st.revision++;
  });
  await page.waitForTimeout(500);
  var colAfter = await padCol();
  // 信号组 13 行按编号（每行 1 颗）；地组一行（2 颗）、无网络组一行（1 颗）；焊盘行按组排，组内按编号
  var oneBall = '1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗|1 颗';
  var want = oneBall + '|2 颗|1 颗';
  var padBefore = await padRowCol();
  var padAfter = await padRowCol();
  allOk = check('焊盘顺序打乱后，网络行仍按焊盘编号排（地、无网络各自成组排在后面），焊盘行也按编号排',
    colAfter.join('|') === want && colBefore.join('|') === want &&
    padBefore.join('|') === 'A1|A2|A5|A6|A7|A9|A10|A11|A12|A13|A14|A15|A16|A4|A8|A3' &&
    padAfter.join('|') === 'A1|A2|A5|A6|A7|A9|A10|A11|A12|A13|A14|A15|A16|A4|A8|A3',
    colAfter.join('|') + ' padRows=' + padAfter.join('|')) && allOk;
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.pads.reverse(); st.revision++;
  });
  await page.waitForTimeout(400);

  console.log('\n=== I. 排序按钮 ===');
  function sortBtns() {
    return page.evaluate(function () {
      var batch = document.querySelector('#viaAllThrough').getBoundingClientRect();
      var p = document.querySelector('#netSortPad');
      var n = document.querySelector('#netSortNet');
      var pr = p.getBoundingClientRect();
      var nr = n.getBoundingClientRect();
      return {
        batchBottom: batch.bottom, padTop: pr.top, netTop: nr.top,
        padText: p.textContent, netText: n.textContent,
        padOn: p.className.indexOf('on') >= 0, netOn: n.className.indexOf('on') >= 0
      };
    });
  }
  var b0 = await sortBtns();
  allOk = check('两个排序按钮在「全部通孔」下面；默认按焊盘编号排序',
    b0.padTop >= b0.batchBottom - 1 && Math.abs(b0.padTop - b0.netTop) < 0.5 &&
    b0.padText === '按焊盘编号排序' && b0.netText === '按网络名称排序' && b0.padOn && !b0.netOn,
    JSON.stringify(b0)) && allOk;

  await page.click('#netSortNet');
  await page.waitForTimeout(400);
  var colNet = await padCol();
  var b1 = await sortBtns();
  var padNet = await padRowCol();
  allOk = check('点「按网络名称排序」：网络行按名称排（N2、NET_1_0…、NET_LONG_NAME_01），焊盘行跟着换顺序',
    colNet.join('|') === oneBall + '|2 颗|1 颗' && b1.netOn && !b1.padOn &&
    padNet.join('|') === 'A2|A5|A6|A7|A9|A10|A11|A12|A13|A14|A15|A16|A1|A4|A8|A3',
    colNet.join('|') + ' padRows=' + padNet.join('|') + ' ' + JSON.stringify(b1)) && allOk;

  await page.click('#netSortPad');
  await page.waitForTimeout(400);
  var colPad = await padCol();
  var b2 = await sortBtns();
  allOk = check('点「按焊盘编号排序」：换回按编号排',
    colPad.join('|') === want && b2.padOn && !b2.netOn, colPad.join('|') + ' ' + JSON.stringify(b2)) && allOk;

  console.log('\n=== J. 参数列与网络树各自滚动 ===');
  var ov = await page.evaluate(function () {
    function cs(id) { return getComputedStyle(document.querySelector(id)).overflowY; }
    return { side: cs('#side'), params: cs('#sideParams'), nets: cs('#sideNets'), list: cs('#netList') };
  });
  allOk = check('#side 与 #sideNets 不滚动；参数列与网络树各自滚动',
    ov.side === 'hidden' && ov.params === 'auto' && ov.nets === 'hidden' && ov.list === 'auto', JSON.stringify(ov)) && allOk;
  var j1 = await page.evaluate(function () {
    var list = document.querySelector('#netList');
    var params = document.querySelector('#sideParams');
    var search = document.querySelector('#netSearch');
    var searchBefore = search.getBoundingClientRect().top;
    list.scrollTop = list.scrollHeight;
    return { list: list.scrollTop, params: params.scrollTop,
      searchMoved: Math.abs(search.getBoundingClientRect().top - searchBefore),
      headTop: document.querySelector('#netList .netHead').getBoundingClientRect().top,
      listTop: list.getBoundingClientRect().top };
  });
  // 这个用例里列表很短：滚到底表头也没到顶部，吸顶交给 two-col-check 的 300 网络用例去验证。
  allOk = check('网络树滚到底：参数列不动，树上面的搜索框不动',
    j1.list > 0 && j1.params === 0 && j1.searchMoved < 0.5 && j1.headTop >= j1.listTop - 1, JSON.stringify(j1)) && allOk;
  await page.setViewportSize({ width: WIDTH, height: 360 });
  await page.waitForTimeout(400);
  var j2 = await page.evaluate(function () {
    var list = document.querySelector('#netList');
    var params = document.querySelector('#sideParams');
    var listBefore = list.scrollTop;
    params.scrollTop = params.scrollHeight;
    return { listBefore: listBefore, list: list.scrollTop, params: params.scrollTop };
  });
  allOk = check('参数列滚到底：网络树不动', j2.params > 0 && j2.list === j2.listBefore, JSON.stringify(j2)) && allOk;
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.waitForTimeout(400);

  console.log('\n=== D. 一键生成盲埋孔规则 ===');
  await setBoard({ layerCount: 2 });
  await page.waitForTimeout(400);
  await page.click('#blindGenBtn');
  await page.waitForTimeout(500);
  var dlg2 = await page.evaluate(function () { return getComputedStyle(document.querySelector('#blindDlg')).display; });
  allOk = check('2 层板点生成：沙箱拒绝，不弹对话框', dlg2 === 'none', dlg2) && allOk;

  await setBoard({ layerCount: 10 });
  await page.waitForTimeout(400);
  await page.click('#blindGenBtn');
  await page.waitForTimeout(600);
  function dlgState() {
    return page.evaluate(function () {
      var list = document.querySelector('#blindDlgList');
      return {
        display: getComputedStyle(document.querySelector('#blindDlg')).display,
        rows: Array.prototype.map.call(list.querySelectorAll('.row'), function (r) { return r.textContent.replace(/\s+/g, ' ').trim(); }),
        scrollHeight: list.scrollHeight, clientHeight: list.clientHeight,
        sub: document.querySelector('#blindDlgSub').textContent,
        writeDisabled: document.querySelector('#blindDlgWrite').disabled
      };
    });
  }
  var dlg = await dlgState();
  var has19 = dlg.rows.some(function (r) { return r.indexOf('1-9') === 0; });
  var has110 = dlg.rows.some(function (r) { return r.indexOf('1-10') === 0; });
  allOk = check('10 层板点生成：弹出对话框，列出全部 44 对（1-2、1-3、…、9-10，不含 1-10）',
    dlg.display === 'flex' && dlg.rows.length === 44 && dlg.rows[0].indexOf('1-2') >= 0 &&
    dlg.rows[1].indexOf('1-3') >= 0 && has19 && !has110 &&
    dlg.rows[0].indexOf('顶层') >= 0 && dlg.rows[0].indexOf('内层1') >= 0 && dlg.rows[0].indexOf('盲孔') >= 0 &&
    dlg.rows[43].indexOf('9-10') >= 0 && dlg.rows[43].indexOf('底层') >= 0, 'rows=' + dlg.rows.length + ' 1-9=' + has19 + ' 1-10=' + has110) && allOk;
  allOk = check('规则列表可以滚动（内容比可视区高）', dlg.scrollHeight > dlg.clientHeight + 1,
    'scrollHeight=' + dlg.scrollHeight + ' clientHeight=' + dlg.clientHeight) && allOk;
  if (process.env.PADINFO_SHOT === '1') {
    var shotDlg = path.join(os.tmpdir(), 'blind-dlg.png');
    await page.screenshot({ path: shotDlg });
    console.log('  screenshot: ' + shotDlg);
  }
  await page.check('#blindModeAdjacent');
  await page.waitForTimeout(600);
  var pairs = await dlgState();
  allOk = check('切到「只要相邻两层」：9 条（1-2、2-3、…、9-10）',
    pairs.display === 'flex' && pairs.rows.length === 9 && pairs.rows[1].indexOf('2-3') >= 0, JSON.stringify(pairs.rows)) && allOk;
  await page.click('#blindDlgWrite');
  await page.waitForTimeout(600);
  var afterWrite = await page.evaluate(function () {
    return {
      display: getComputedStyle(document.querySelector('#blindDlg')).display,
      options: Array.prototype.map.call(document.querySelectorAll('#blindRule option'), function (o) { return o.value; })
    };
  });
  calls = await callsNoRefresh();
  allOk = check('写入设计规则：对话框关闭，规则下拉出现新规则',
    calls[calls.length - 1] === 'writeBlindRules' && afterWrite.display === 'none' &&
    afterWrite.options.join(',') === '1-2,2-3,3-4,4-5,5-6,6-7,7-8,8-9,9-10', JSON.stringify(afterWrite) + ' calls=' + calls.slice(-1).join('|')) && allOk;
  await page.click('#blindGenBtn');
  await page.waitForTimeout(600);
  await page.click('#blindDlgCancel');
  await page.waitForTimeout(200);
  var afterCancel = await page.evaluate(function () { return getComputedStyle(document.querySelector('#blindDlg')).display; });
  allOk = check('取消：对话框关闭', afterCancel === 'none', afterCancel) && allOk;

  // 留一张"有规则 + 一个网络选了盲埋孔 + 选中一颗焊盘"的截图
  await page.mouse.click(pos(1).x, pos(1).y);
  await page.waitForTimeout(300);
  if (process.env.PADINFO_SHOT === '1') {
    var shot = path.join(os.tmpdir(), 'pad-info.png');
    await page.screenshot({ path: shot });
    console.log('  screenshot: ' + shot);
  }

  console.log('\n=== K. 紧焊盘确认对话框 ===');
  // 把 A1 换成紧焊盘项（盘中孔），并让 apply 返回清单
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    var p = st.pads[0];
    st.plan.items[0] = {
      number: p.number, net: p.net, pad: { x: p.x, y: p.y },
      via: { x: p.x, y: p.y, r: 0.125, net: p.net, vip: true }, trace: null, vip: true,
      tight: true, tightPitch: 0.4, tightVia: { diameter: 0.25, drill: 0.15 },
      tightStatus: 'ok', tightReason: '', tightOverflow: true
    };
    st.plan.conflicts = [];
    st.revision++;
    window.__applyResult = {
      pending: {
        count: 2, hasRule: true, ruleName: '1-2',
        pads: [
          { number: 'A1', net: 'NET_LONG_NAME_01', pitch: 0.4, status: 'ok', reason: '', overflow: true, viaDiameter: 0.25, viaDrill: 0.15, rule: '1-2' },
          { number: 'A2', net: 'N2', pitch: 0.34, status: 'over', reason: '孔边到孔边 0.19 mm 低于板厂下限 0.2 mm', overflow: false, viaDiameter: 0.25, viaDrill: 0.15, rule: '1-2' }
        ]
      }
    };
  });
  await page.waitForTimeout(500);
  // 预览里紧焊盘的孔是橙色：取孔环上一点的像素（234,88,12）
  var ringPx = await page.evaluate(function (pt) {
    var cv = document.querySelector('#cv');
    var rect = cv.getBoundingClientRect();
    var x = Math.round((pt.x - rect.left) * cv.width / rect.width);
    var y = Math.round((pt.y - rect.top) * cv.height / rect.height);
    var d = cv.getContext('2d').getImageData(x, y, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  }, { x: pos(0).x + 0.125 * s, y: pos(0).y });
  allOk = check('预览里紧焊盘的孔是橙色（234,88,12）',
    Math.abs(ringPx[0] - 234) <= 40 && Math.abs(ringPx[1] - 88) <= 40 && Math.abs(ringPx[2] - 12) <= 40 && ringPx[3] === 255,
    ringPx.join(',')) && allOk;

  function tightDlg() {
    return page.evaluate(function () {
      return {
        display: getComputedStyle(document.querySelector('#tightDlg')).display,
        title: document.querySelector('#tightDlgTitle').textContent,
        sub: document.querySelector('#tightDlgSub').textContent,
        rows: Array.prototype.map.call(document.querySelectorAll('#tightDlgList .row'), function (r) { return r.className + '|' + r.textContent; }),
        rule: document.querySelector('#tightDlgRule').textContent,
        blindDisabled: document.querySelector('#tightBlind').disabled
      };
    });
  }
  await page.click('#applyBtn');
  await page.waitForTimeout(500);
  calls = await callsNoRefresh();
  var k0 = await tightDlg();
  allOk = check('点「应用」：先问沙箱并弹出确认对话框（标题、说明、两行清单、规则行）',
    calls[calls.length - 1] === 'apply:null' && k0.display === 'flex' &&
    k0.title.indexOf('2') >= 0 && k0.title.indexOf('≤0.4 mm') >= 0 && k0.sub.indexOf('只能生成盲埋孔') >= 0 &&
    k0.rows.length === 2 && k0.rows[0].indexOf('A1') >= 0 && k0.rows[0].indexOf('0.4') >= 0 && k0.rows[0].indexOf('0.25') >= 0 &&
    k0.rows[1].indexOf('over') >= 0 && k0.rows[1].indexOf('孔边到孔边') >= 0 &&
    k0.rule.indexOf('1-2') >= 0 && k0.blindDisabled === false,
    calls.slice(-1).join('|') + ' ' + JSON.stringify(k0)) && allOk;
  if (process.env.PADINFO_SHOT === '1') {
    var shotTight = path.join(os.tmpdir(), 'tight-dlg.png');
    await page.screenshot({ path: shotTight });
    console.log('  screenshot: ' + shotTight);
  }
  await page.click('#tightSkip');
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  var k1 = await tightDlg();
  allOk = check('点「不生成」：按 skip 再问一次沙箱，对话框关闭',
    calls[calls.length - 1] === 'apply:{"tight":"skip"}' && k1.display === 'none', calls.slice(-1).join('|') + ' display=' + k1.display) && allOk;
  await page.click('#applyBtn');
  await page.waitForTimeout(400);
  await page.click('#tightBlind');
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  var k2 = await tightDlg();
  allOk = check('点「按盲埋孔生成」：按 blind 再问一次沙箱，对话框关闭',
    calls[calls.length - 1] === 'apply:{"tight":"blind"}' && k2.display === 'none', calls.slice(-1).join('|') + ' display=' + k2.display) && allOk;
  await page.click('#applyBtn');
  await page.waitForTimeout(400);
  var beforeCancel = (await callsNoRefresh()).length;
  await page.click('#tightCancel');
  await page.waitForTimeout(300);
  calls = await callsNoRefresh();
  var k3 = await tightDlg();
  allOk = check('点「取消」：不再问沙箱，对话框关闭', calls.length === beforeCancel && k3.display === 'none',
    'calls ' + beforeCancel + ' → ' + calls.length + ' display=' + k3.display) && allOk;
  await page.evaluate(function () {
    var r = window.__applyResult;
    r.pending.hasRule = false; r.pending.ruleName = '';
    r.pending.pads.forEach(function (p) { p.rule = ''; });
  });
  await page.click('#applyBtn');
  await page.waitForTimeout(400);
  var k4 = await tightDlg();
  allOk = check('板子没有盲埋孔规则：「按盲埋孔生成」不可用，规则行写明',
    k4.display === 'flex' && k4.blindDisabled === true && k4.rule.indexOf('盲埋孔规则') >= 0, JSON.stringify(k4)) && allOk;
  await page.click('#tightCancel');
  await page.waitForTimeout(200);
  await page.evaluate(function () { window.__applyResult = null; });
  await page.click('#applyBtn');
  await page.waitForTimeout(400);
  var k5 = await tightDlg();
  allOk = check('没有紧焊盘：不弹对话框', k5.display === 'none', k5.display) && allOk;

  console.log('\n=== M. 真实外形与缩放 ===');
  // A1 改成多边形焊盘（0.5 x 0.2 mm 的长方形），A2 带孔，加一条丝印线和一个丝印填充；
  // A1 的计划项换回普通狗骨（K 段把它改成了紧焊盘）。
  var mPoly = [[-0.25, -0.1], [0.25, -0.1], [0.25, 0.1], [-0.25, 0.1]];
  var mOutline = [
    { kind: 'line', layer: 3, width: 0.15, pts: [[-0.6, 0.9], [0.6, 0.9]] },
    { kind: 'fill', layer: 3, width: 0, pts: [[-0.4, 1.0], [0.4, 1.0], [0, 1.3]] }
  ];
  function mPatch(p, poly, outline) {
    p.shape = 'POLYGON'; p.poly = poly; p.width = 0.5; p.height = 0.2; p.r = 0.25;
    return {
      number: p.number, net: p.net, pad: { x: p.x, y: p.y },
      via: { x: p.x + 0.4, y: p.y + 0.4, r: 0.2, net: p.net },
      trace: { x1: p.x, y1: p.y, x2: p.x + 0.4, y2: p.y + 0.4, width: 0.15, net: p.net }
    };
  }
  await page.evaluate(function (patch) {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    var p = st.pads[0];
    p.shape = 'POLYGON'; p.poly = patch.poly; p.width = 0.5; p.height = 0.2; p.r = 0.25;
    st.pads[1].holeDiameter = 0.2;
    st.plan.items[0] = patch.item;
    st.outline = patch.outline;
    st.revision++;
  }, { poly: mPoly, outline: mOutline, item: mPatch(st.pads[0], mPoly, mOutline) });
  st.pads[1].holeDiameter = 0.2;
  st.outline = mOutline;
  await page.waitForTimeout(500);
  await page.mouse.click(box.left + 6, box.top + 6);   // 先取消选中，免得蓝色描边影响取样
  await page.waitForTimeout(250);

  // 与 draw() 同一套取景算法（多边形按点、其余按外接圆；外框点也算进去）
  function fitNow() {
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    function grow(x, y, r) {
      if (x - r < minX) { minX = x - r; }
      if (x + r > maxX) { maxX = x + r; }
      if (y - r < minY) { minY = y - r; }
      if (y + r > maxY) { maxY = y + r; }
    }
    st.pads.forEach(function (p) {
      if (p.poly && p.poly.length) { p.poly.forEach(function (q) { grow(p.x + q[0], p.y + q[1], 0); }); return; }
      var w = (typeof p.width === 'number' && p.width > 0) ? p.width : ((p.r > 0) ? p.r * 2 : 0);
      var h = (typeof p.height === 'number' && p.height > 0) ? p.height : ((p.r > 0) ? p.r * 2 : 0);
      grow(p.x, p.y, Math.max(w, h, (p.r || 0) * 2) / 2);
    });
    ((st.plan && st.plan.items) || []).forEach(function (it) { if (it && it.via) { grow(it.via.x, it.via.y, it.via.r || 0.2); } });
    (st.outline || []).forEach(function (sh) { (sh.pts || []).forEach(function (q) { grow(q[0], q[1], 0); }); });
    var margin = 26;
    var spanX = Math.max(maxX - minX, 1e-6);
    var spanY = Math.max(maxY - minY, 1e-6);
    var s = Math.min((box.w - margin * 2) / spanX, (box.h - margin * 2) / spanY);
    return { s: s, minX: minX, minY: minY, ox: (box.w - spanX * s) / 2, oy: (box.h - spanY * s) / 2, h: box.h };
  }
  function at(f, x, y) {
    return { x: box.left + f.ox + (x - f.minX) * f.s, y: box.top + f.h - (f.oy + (y - f.minY) * f.s) };
  }
  function canvasPx(pt) {
    return page.evaluate(function (q) {
      var cv = document.querySelector('#cv');
      var rect = cv.getBoundingClientRect();
      var x = Math.round((q.x - rect.left) * cv.width / rect.width);
      var y = Math.round((q.y - rect.top) * cv.height / rect.height);
      var d = cv.getContext('2d').getImageData(x, y, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    }, pt);
  }
  function isPadFill(px) { return px[0] === 255 && px[1] === 236 && px[2] === 236 && px[3] === 255; }

  var f = fitNow();
  var a1 = at(f, st.pads[0].x, st.pads[0].y);
  var a2 = at(f, st.pads[1].x, st.pads[1].y);
  var corner = await canvasPx({ x: a1.x + 0.22 * f.s, y: a1.y - 0.05 * f.s });
  allOk = check('多边形焊盘按路径画：包围盒角上的点是焊盘色（按椭圆画的话这里是空的）',
    isPadFill(corner), corner.join(',')) && allOk;
  var holeIn = await canvasPx({ x: a2.x + 0.06 * f.s, y: a2.y + 0.06 * f.s });
  var holeOut = await canvasPx({ x: a2.x + 0.15 * f.s, y: a2.y });
  allOk = check('通孔焊盘画出孔：孔内是白的，孔外仍是焊盘色',
    holeIn[0] === 255 && holeIn[1] === 255 && holeIn[2] === 255 && holeIn[3] === 255 && isPadFill(holeOut),
    holeIn.join(',') + ' / ' + holeOut.join(',')) && allOk;
  var silk = await canvasPx(at(f, 0, 0.9));
  allOk = check('丝印线画出来了（181,154,0）',
    Math.abs(silk[0] - 181) <= 12 && Math.abs(silk[1] - 154) <= 12 && silk[2] <= 12 && silk[3] === 255, silk.join(',')) && allOk;
  var fillPx = await canvasPx(at(f, 0, 1.05));
  allOk = check('丝印填充画出来了（半透明）',
    Math.abs(fillPx[0] - 181) <= 12 && Math.abs(fillPx[1] - 154) <= 12 && fillPx[2] <= 12 && fillPx[3] > 60 && fillPx[3] < 120,
    fillPx.join(',')) && allOk;

  // 滚轮：以光标为中心放大
  await page.mouse.move(a1.x, a1.y);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(350);
  var zoomed = await canvasPx({ x: a1.x - 0.4 * f.s, y: a1.y });
  allOk = check('滚轮放大：光标下的焊盘不动，原来在焊盘外的点现在落在焊盘里',
    isPadFill(zoomed), zoomed.join(',')) && allOk;
  await page.mouse.click(a1.x, a1.y);
  await page.waitForTimeout(250);
  var zInfo = await info();
  allOk = check('放大后点选仍然命中光标下的焊盘',
    zInfo.display !== 'none' && zInfo.items[0] === '焊盘|A1', zInfo.items.join(',')) && allOk;

  // 拖动平移
  await page.mouse.move(a1.x, a1.y);
  await page.mouse.down();
  await page.mouse.move(a1.x + 80, a1.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  await page.mouse.click(a1.x + 80, a1.y);
  await page.waitForTimeout(250);
  var dInfo = await info();
  allOk = check('拖动平移：焊盘跟着挪了 80px，点新位置命中',
    dInfo.display !== 'none' && dInfo.items[0] === '焊盘|A1', dInfo.items.join(',')) && allOk;
  await page.mouse.click(a1.x, a1.y);
  await page.waitForTimeout(250);
  var oldInfo = await info();
  allOk = check('拖动后旧位置不再是那颗焊盘',
    oldInfo.display === 'none' || oldInfo.items[0] !== '焊盘|A1', oldInfo.items.join(',')) && allOk;

  // 双击空白处复位
  await page.mouse.dblclick(box.left + 8, box.top + 8);
  await page.waitForTimeout(350);
  await page.mouse.click(a1.x, a1.y);
  await page.waitForTimeout(250);
  var rInfo = await info();
  allOk = check('双击空白处复位：焊盘回到原来的位置',
    rInfo.display !== 'none' && rInfo.items[0] === '焊盘|A1', rInfo.items.join(',')) && allOk;
  if (process.env.PADINFO_SHOT === '1') {
    var shotZoom = path.join(os.tmpdir(), 'preview-zoom.png');
    await page.screenshot({ path: shotZoom });
    console.log('  screenshot: ' + shotZoom);
  }

  console.log('\n=== L. 冲突列表与搜索框 ===');
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    var many = [];
    for (var i = 1; i <= 60; i++) {
      many.push({ number: 'A' + i, kind: 'via-pad', gap: 0.05, required: 0.10, detail: 'via vs pad B' + i });
    }
    st.plan.conflicts = many;
    st.revision++;
  });
  await page.waitForTimeout(500);
  function listState() {
    return page.evaluate(function () {
      var list = document.querySelector('#conflicts');
      var b = document.querySelector('#conflictBar').getBoundingClientRect();
      var l = list.getBoundingClientRect();
      return {
        rows: list.querySelectorAll('div').length,
        count: document.querySelector('#conflictCount').textContent,
        barTop: b.top, barBottom: b.bottom, listTop: l.top,
        scrollTop: list.scrollTop, scrollable: list.scrollHeight > list.clientHeight + 1
      };
    });
  }
  var l0 = await listState();
  allOk = check('60 条冲突全部列出（没有"另有"行），计数写"显示 60 / 共 60 条"',
    l0.rows === 60 && l0.count.indexOf('60 / 共 60') >= 0 && l0.scrollable, JSON.stringify(l0)) && allOk;
  await page.evaluate(function () { var l = document.querySelector('#conflicts'); l.scrollTop = l.scrollHeight; });
  await page.waitForTimeout(250);
  var l1 = await listState();
  allOk = check('列表滚到底：搜索框固定在列表上方，位置不变',
    l1.scrollTop > 0 && Math.abs(l1.barBottom - l1.listTop) <= 1 && l1.barTop < l1.listTop, JSON.stringify(l1)) && allOk;
  await page.fill('#conflictSearch', 'A5');
  await page.waitForTimeout(300);
  var l2 = await listState();
  allOk = check('搜索 A5：只剩匹配的 11 行（A5、A50–A59），计数"显示 11 / 共 60 条"',
    l2.rows === 11 && l2.count.indexOf('11 / 共 60') >= 0, JSON.stringify(l2)) && allOk;
  await page.fill('#conflictSearch', 'NET_1_0');
  await page.waitForTimeout(300);
  var l3 = await listState();
  allOk = check('按网络搜 NET_1_0：只剩 A5 那一行',
    l3.rows === 1 && l3.count.indexOf('1 / 共 60') >= 0, JSON.stringify(l3)) && allOk;
  await page.fill('#conflictSearch', '');
  await page.waitForTimeout(300);
  var l4 = await listState();
  allOk = check('清空搜索：60 行都回来', l4.rows === 60, JSON.stringify(l4)) && allOk;
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.plan.conflicts = [];
    st.revision++;
  });

  console.log('\n=== N. 丝印文字、加载遮罩、右键拖动平移 ===');
  // 文字锚点放在第一排焊盘上面（y=0.42），字高 0.3 mm，往上画到 0.72 mm：这块区域里不该有别的丝印色像素
  var nText = { layer: 3, x: -0.2, y: 0.42, angle: 0, text: 'MMMMMMMM', size: 0.3, bold: true, italic: false,
    origin: 'LEFT_BOTTOM', reverse: false, mirror: false, family: '' };
  async function silkPixels(texts) {
    await page.evaluate(function (t) {
      var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
      st.outlineTexts = t;
      st.outlineLoading = false;
      st.revision++;
    }, texts);
    await page.waitForTimeout(400);
    var fn = fitNow();
    var a = at(fn, -0.25, 0.74);
    var b = at(fn, 1.6, 0.40);
    return page.evaluate(function (r) {
      var cv = document.querySelector('#cv');
      var cr = cv.getBoundingClientRect();
      var x0 = Math.max(0, Math.round(r.x - cr.left));
      var y0 = Math.max(0, Math.round(r.y - cr.top));
      var x1 = Math.min(cv.width, Math.round(r.x + r.w - cr.left));
      var y1 = Math.min(cv.height, Math.round(r.y + r.h - cr.top));
      var d = cv.getContext('2d').getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data;
      var n = 0;
      for (var i = 0; i < d.length; i += 4) {
        if (Math.abs(d[i] - 181) <= 12 && Math.abs(d[i + 1] - 154) <= 12 && d[i + 2] <= 12 && d[i + 3] === 255) { n++; }
      }
      return n;
    }, { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
  }
  var silkNone = await silkPixels([]);
  var silkText = await silkPixels([nText]);
  allOk = check('丝印文字画出来了（这块区域没有文字时是 0 个丝印色像素，有文字时明显多于 0）',
    silkNone === 0 && silkText > 100, 'none=' + silkNone + ' text=' + silkText) && allOk;
  // 加载中：画布上什么都不画，预览区正中间是覆盖整个区域的大转圈；点画布选不中焊盘。
  async function loadingState() {
    return page.evaluate(function () {
      var cv = document.querySelector('#cv');
      var l = document.querySelector('#cvLoading');
      var cr = cv.getBoundingClientRect();
      var lr = l.getBoundingClientRect();
      var sp = l.querySelector('.spin').getBoundingClientRect();
      var d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      var drawn = 0;
      for (var i = 3; i < d.length; i += 4) { if (d[i] !== 0) { drawn++; } }
      return {
        drawn: drawn, display: getComputedStyle(l).display,
        dx: Math.abs((lr.left + lr.right) / 2 - (cr.left + cr.right) / 2),
        dy: Math.abs((lr.top + lr.bottom) / 2 - (cr.top + cr.bottom) / 2),
        covers: lr.width >= cr.width - 1 && lr.height >= cr.height - 1,
        spin: sp.width
      };
    });
  }
  await page.mouse.click(box.left + 6, box.top + 6);   // 先清掉选中
  await page.waitForTimeout(250);
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.outlineTexts = [];
    st.outlineLoading = true;
    st.revision++;
  });
  await page.waitForTimeout(400);
  var ldOn = await loadingState();
  allOk = check('加载中：画布上不画焊盘，预览区正中间是覆盖整个区域的大转圈',
    ldOn.drawn === 0 && ldOn.display === 'flex' && ldOn.dx <= 2 && ldOn.dy <= 2 && ldOn.covers && ldOn.spin >= 30,
    JSON.stringify(ldOn)) && allOk;
  await page.mouse.click(pos(0).x, pos(0).y);
  await page.waitForTimeout(250);
  var ldInfo = await info();
  allOk = check('加载中：点画布选不中焊盘', ldInfo.display === 'none', ldInfo.items.join(',')) && allOk;
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.outlineLoading = false;
    st.revision++;
  });
  await page.waitForTimeout(400);
  var ldOff = await loadingState();
  allOk = check('加载完成：转圈消失，焊盘画出来', ldOff.drawn > 1000 && ldOff.display === 'none', JSON.stringify(ldOff)) && allOk;
  var ctxMenu = await page.evaluate(function () {
    var cv = document.querySelector('#cv');
    return cv.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
  allOk = check('画布上不弹右键菜单（contextmenu 被阻止）', ctxMenu === false, String(ctxMenu)) && allOk;

  // 右键拖动平移（和 PCB 画布一样）；缩放只靠滚轮。先复位视图。
  await page.mouse.dblclick(box.left + 8, box.top + 8);
  await page.waitForTimeout(350);
  var fn0 = fitNow();
  var p1 = at(fn0, st.pads[0].x, st.pads[0].y);
  async function rightDrag(dx, dy) {
    await page.mouse.move(p1.x, p1.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(p1.x + dx, p1.y + dy, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(300);
  }
  await rightDrag(80, 0);
  await page.mouse.click(p1.x + 80, p1.y);
  await page.waitForTimeout(250);
  var rn1 = await info();
  allOk = check('按住右键向右拖 80px：画布跟着移动，点新位置命中那颗焊盘',
    rn1.display !== 'none' && rn1.items[0] === '焊盘|A1', rn1.items.join(',')) && allOk;
  var noZoom = await canvasPx({ x: p1.x + 80 - 0.3 * fn0.s, y: p1.y });
  allOk = check('右键拖动不缩放（焊盘大小不变：0.3 mm 外的点仍在焊盘外）', noZoom[3] === 0, noZoom.join(',')) && allOk;
  await page.mouse.click(p1.x, p1.y);
  await page.waitForTimeout(250);
  var rn2 = await info();
  allOk = check('右键拖动后旧位置不再是那颗焊盘',
    rn2.display === 'none' || rn2.items[0] !== '焊盘|A1', rn2.items.join(',')) && allOk;
  await rightDrag(0, -80);
  await page.mouse.click(p1.x + 80, p1.y - 80);
  await page.waitForTimeout(250);
  var rn3 = await info();
  allOk = check('按住右键向上拖 80px：画布跟着移动',
    rn3.display !== 'none' && rn3.items[0] === '焊盘|A1', rn3.items.join(',')) && allOk;
  // 滚轮仍然缩放
  await page.mouse.move(p1.x + 80, p1.y - 80);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(300);
  var rn4 = await canvasPx({ x: p1.x + 80 - 0.4 * fn0.s, y: p1.y - 80 });
  allOk = check('滚轮仍然缩放（放大后 0.4 mm 外的点落进焊盘）', isPadFill(rn4), rn4.join(',')) && allOk;
  await page.mouse.dblclick(box.left + 8, box.top + 8);
  await page.waitForTimeout(300);

  console.log('\n=== O. 同名焊盘：只选中被点的那一颗 ===');
  // 把 A5 的编号改成和 A2 一样，再点 A5
  var oSaved = await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    var old = st.pads[4].number;
    st.pads[4].number = st.pads[1].number;
    st.revision++;
    return old;
  });
  st.pads[4].number = st.pads[1].number;
  await page.waitForTimeout(400);
  var fo = fitNow();
  var o1 = at(fo, st.pads[1].x, st.pads[1].y);
  var o4 = at(fo, st.pads[4].x, st.pads[4].y);
  await page.mouse.click(box.left + 6, box.top + 6);   // 清掉选中
  await page.waitForTimeout(250);
  await page.mouse.click(o4.x, o4.y);
  await page.waitForTimeout(400);
  var oInfo = await info();
  allOk = check('两颗焊盘同名时点第二颗：属性行显示被点的那一颗（网络 NET_1_0），不是第一颗（N2）',
    oInfo.display !== 'none' && oInfo.items[0] === '焊盘|A2' && oInfo.items[2] === '网络|NET_(NET_1_0)', oInfo.items.join(',')) && allOk;
  var edge4 = await canvasPx({ x: o4.x, y: o4.y - (st.pads[4].height / 2) * fo.s - 3 });
  var edge1 = await canvasPx({ x: o1.x, y: o1.y - (st.pads[1].height / 2) * fo.s - 3 });
  allOk = check('被点的那颗有蓝色选中描边，同名的另一颗没有',
    isBlue(edge4) && edge1[3] === 0, 'A5=' + edge4.join(',') + ' A2=' + edge1.join(',')) && allOk;
  await page.evaluate(function (old) {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.pads[4].number = old;
    st.revision++;
  }, oSaved);
  st.pads[4].number = oSaved;
  await page.mouse.click(box.left + 6, box.top + 6);
  await page.waitForTimeout(250);

  console.log('\n=== P. 点焊盘不重建列表 ===');
  // 给网络树的第一行和冲突列表的第一行打标记：重建（innerHTML）会把节点换成新的。
  // 取景用 fitNow()：M 段加了外框，起步时算的 pos() 已经对不上了。
  await page.mouse.dblclick(box.left + 8, box.top + 8);   // 复位视图
  await page.waitForTimeout(350);
  var fp = fitNow();
  function pAt(i) { var p = st.pads[i]; return at(fp, p.x, p.y); }
  function haloPxAt(i) {
    var c = pAt(i);
    var p = st.pads[i];
    var rot = (p.rotation || 0) % 180;
    var hh = (rot === 90) ? p.width / 2 : p.height / 2;
    return canvasPx({ x: c.x, y: c.y - hh * fp.s - 3 });
  }
  await page.evaluate(function () {
    var row = document.querySelector('#netList .netRow');
    var c = document.querySelector('#conflicts div');
    row.__mark = 'row'; if (c) { c.__mark = 'conflict'; }
    window.__marked = { row: row, conflict: c };
  });
  function stillMarked() {
    return page.evaluate(function () {
      var m = window.__marked;
      return {
        row: !!m.row && m.row.__mark === 'row' && document.contains(m.row),
        conflict: !m.conflict || (m.conflict.__mark === 'conflict' && document.contains(m.conflict))
      };
    });
  }
  await page.mouse.click(pAt(1).x, pAt(1).y);   // A2 -> N2
  await page.waitForTimeout(300);
  var p1 = await stillMarked();
  var pn2 = await rowState('N2');
  var pLong = await rowState('NET_LONG_NAME_01');
  var pInfo = await info();
  allOk = check('点焊盘：网络树与冲突列表没有重建（还是同一个 DOM 节点），只有对应行加上高亮',
    p1.row && p1.conflict && pn2.on === true && pLong.on === false && pInfo.items[0] === '焊盘|A2',
    JSON.stringify(p1) + ' ' + JSON.stringify(pn2) + ' ' + JSON.stringify(pLong) + ' ' + pInfo.items.join(',')) && allOk;
  await page.mouse.click((pAt(0).x + pAt(1).x) / 2, pAt(0).y);   // 空白
  await page.waitForTimeout(300);
  var p2 = await stillMarked();
  var pn2b = await rowState('N2');
  var pInfo2 = await info();
  allOk = check('点空白：高亮清掉，列表同样没有重建',
    p2.row && p2.conflict && pn2b.on === false && pInfo2.display === 'none', JSON.stringify(p2) + ' ' + JSON.stringify(pn2b)) && allOk;
  await page.click('#netList .netRow[data-net="GND"] .nm');
  await page.waitForTimeout(300);
  var p3 = await stillMarked();
  var pGnd = await rowState('GND');
  var hGnd4 = await haloPxAt(3);
  var hGnd8 = await haloPxAt(7);
  allOk = check('点网络行：这一行高亮、GND 的焊盘点亮，列表没有重建',
    p3.row && p3.conflict && pGnd.on === true && isHalo(hGnd4) && isHalo(hGnd8),
    JSON.stringify(p3) + ' ' + JSON.stringify(pGnd) + ' A4=' + hGnd4.join(',') + ' A8=' + hGnd8.join(',')) && allOk;
  await page.mouse.click((pAt(0).x + pAt(1).x) / 2, pAt(0).y);
  await page.waitForTimeout(300);
  await page.evaluate(function () { window.__marked = null; });

  console.log('\n=== Q. 电源 / 地 / 无网络的焊盘展开 ===');
  // 往器件里加焊盘：GND 再加 G1..G12（原来有 A4、A8），无网络加 U1..U3（原来有 A3），电源 +VCCCORE 加 P1、P2。
  var extraPads = [];
  for (var qi = 1; qi <= 12; qi++) { extraPads.push({ number: 'G' + qi, x: 4 + qi * 0.8, y: 3, net: 'GND', r: 0.2, width: 0.4, height: 0.4, layer: 1, shape: 'ELLIPSE', corner: null, rotation: 0, poly: null, holeDiameter: 0 }); }
  for (var qu = 1; qu <= 3; qu++) { extraPads.push({ number: 'U' + qu, x: 4 + qu * 0.8, y: 4, net: '', r: 0.2, width: 0.4, height: 0.4, layer: 1, shape: 'ELLIPSE', corner: null, rotation: 0, poly: null, holeDiameter: 0 }); }
  extraPads.push({ number: 'P1', x: 4, y: 5, net: '+VCCCORE', r: 0.2, width: 0.4, height: 0.4, layer: 1, shape: 'ELLIPSE', corner: null, rotation: 0, poly: null, holeDiameter: 0 });
  extraPads.push({ number: 'P2', x: 4.8, y: 5, net: '+VCCCORE', r: 0.2, width: 0.4, height: 0.4, layer: 1, shape: 'ELLIPSE', corner: null, rotation: 0, poly: null, holeDiameter: 0 });
  extraPads.push({ number: '', x: 5.6, y: 5, net: '', r: 0.2, width: 0.4, height: 0.4, layer: 1, shape: 'ELLIPSE', corner: null, rotation: 0, poly: null, holeDiameter: 0 });
  await page.evaluate(function (add) {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.pads = st.pads.concat(add);
    st.netClasses['+VCCCORE'] = 'power';
    st.revision++;
  }, extraPads);
  st.pads = st.pads.concat(extraPads);
  await page.waitForTimeout(500);
  var q = await page.evaluate(function () {
    function cells(sel) {
      return Array.prototype.map.call(document.querySelectorAll(sel), function (r) {
        var pn = r.querySelector('.pn'), nm = r.querySelector('.nm');
        return [(pn ? pn.textContent : null), (nm ? nm.textContent : null),
          r.querySelectorAll('input').length + r.querySelectorAll('select').length, r.className,
          decodeURIComponent(r.getAttribute('data-net') || '')];
      });
    }
    function netRow(net) {
      var r = document.querySelector('#netList .netRow[data-net="' + encodeURIComponent(net) + '"]');
      return { pn: r.querySelector('.pn').textContent, on: r.className.indexOf('on') >= 0 };
    }
    var padRows = Array.prototype.slice.call(document.querySelectorAll('#netList .padRow'));
    var firstOfNet = {};
    padRows.forEach(function (r, i) {
      var n = decodeURIComponent(r.getAttribute('data-net'));
      if (!(n in firstOfNet)) { firstOfNet[n] = i; }
    });
    return {
      padRows: cells('#netList .padRow'),
      signalPadRows: document.querySelectorAll('#netList .padRow[data-net="N2"], #netList .padRow[data-net="NET_LONG_NAME_01"], #netList .padRow[data-net="NET_1_0"]').length,
      gnd: netRow('GND'), none: netRow(''), pwr: netRow('+VCCCORE'), sig: netRow('NET_LONG_NAME_01'),
      order: { gnd: firstOfNet.GND, pwr: firstOfNet['+VCCCORE'], none: firstOfNet[''] }
    };
  });
  var gndCells = q.padRows.filter(function (c) { return c[4] === 'GND'; });
  var pwrCells = q.padRows.filter(function (c) { return c[4] === '+VCCCORE'; });
  var noneCells = q.padRows.filter(function (c) { return c[4] === ''; });
  var wantGnd = ['A4', 'A8'].concat(Array.apply(null, { length: 12 }).map(function (_, i) { return 'G' + (i + 1); }));
  allOk = check('所有网络的每颗焊盘各占一行：信号 13 + 地 14 + 电源 2 + 无网络 5 = 34 行',
    q.padRows.length === 34 && q.signalPadRows === 3, 'rows=' + q.padRows.length + ' signalPadRows=' + q.signalPadRows) && allOk;
  allOk = check('地网络的焊盘行：编号按自然序（A4, A8, G1 … G12），网络列显示 GND，有勾选框与两个下拉',
    JSON.stringify(gndCells.map(function (c) { return [c[0], c[1], c[2]]; })) ===
    JSON.stringify(wantGnd.map(function (n) { return [n, 'GND', 3]; })), JSON.stringify(gndCells)) && allOk;
  allOk = check('电源网络的焊盘行：P1、P2，网络列显示 +VCCCORE',
    JSON.stringify(pwrCells.map(function (c) { return [c[0], c[1], c[2]]; })) === JSON.stringify([['P1', '+VCCCORE', 3], ['P2', '+VCCCORE', 3]]),
    JSON.stringify(pwrCells)) && allOk;
  allOk = check('无网络的焊盘行：只显示焊盘编号（网络列为空），没有编号的那颗显示「（无编号）」',
    JSON.stringify(noneCells.map(function (c) { return [c[0], c[1], c[2]]; })) ===
    JSON.stringify([['A3', '', 3], ['U1', '', 3], ['U2', '', 3], ['U3', '', 3], ['（无编号）', '', 3]]),
    JSON.stringify(noneCells)) && allOk;
  allOk = check('网络行：所有网络在焊盘编号列都显示颗数',
    q.gnd.pn === '14 颗' && q.pwr.pn === '2 颗' && q.none.pn === '5 颗' && q.sig.pn === '1 颗',
    JSON.stringify({ gnd: q.gnd, pwr: q.pwr, none: q.none, sig: q.sig })) && allOk;
  // 点一颗 GND 焊盘：网络行高亮，焊盘行不高亮，列表不重建；点焊盘行什么都不做
  var fq = fitNow();
  var gPad = null;
  st.pads.forEach(function (p) { if (p.number === 'G5') { gPad = p; } });
  var gp = at(fq, gPad.x, gPad.y);
  await page.evaluate(function () { window.__markedRow = document.querySelector('#netList .padRow'); });
  await page.mouse.click(gp.x, gp.y);
  await page.waitForTimeout(300);
  var q2 = await page.evaluate(function () {
    return {
      gndOn: document.querySelector('#netList .netRow[data-net="GND"]').className.indexOf('on') >= 0,
      anyPadRowOn: document.querySelectorAll('#netList .padRow.on').length,
      same: document.contains(window.__markedRow),
      padRows: document.querySelectorAll('#netList .padRow').length
    };
  });
  allOk = check('点 GND 的焊盘：GND 网络行与这颗焊盘行高亮，列表不重建',
    q2.gndOn === true && q2.anyPadRowOn === 1 && q2.same === true && q2.padRows === 34, JSON.stringify(q2)) && allOk;
  var padRowBox = await page.evaluate(function () {
    var r = document.querySelector('#netList .padRow[data-net="GND"]');
    if (!r) { return null; }
    r.scrollIntoView({ block: 'center' });
    var b = r.getBoundingClientRect();
    return { x: b.left + 60, y: b.top + b.height / 2 };
  });
  allOk = check('找到 GND 的焊盘行', !!padRowBox, JSON.stringify(padRowBox)) && allOk;
  if (padRowBox) {
    await page.mouse.click(padRowBox.x, padRowBox.y);
    await page.waitForTimeout(300);
  }
  var q3 = await page.evaluate(function () {
    var b = document.querySelector('#padInfo .pi b');
    return {
      gndOn: document.querySelector('#netList .netRow[data-net="GND"]').className.indexOf('on') >= 0,
      anyOn: document.querySelectorAll('#netList .netRow.on').length,
      same: document.contains(window.__markedRow),
      info: getComputedStyle(document.querySelector('#padInfo')).display,
      padText: b ? b.textContent : null,
      padRowOn: document.querySelectorAll('#netList .padRow.on').length
    };
  });
  allOk = check('点焊盘行：选中这颗焊盘（属性行显示 A4、网络行与这一行高亮），列表不重建',
    !!padRowBox && q3.gndOn === true && q3.anyOn === 1 && q3.same === true && q3.info !== 'none' &&
    q3.padText === 'A4' && q3.padRowOn === 1, JSON.stringify(q3)) && allOk;
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(300);
  await page.evaluate(function () { window.__markedRow = null; });

  console.log('\n=== R. 每颗焊盘单独勾选 ===');
  // 沙箱侧的 setNets 按真实入口的约定：map 为 null 表示不改网络清单，padsMap 省略表示不改单颗勾选。
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.allowedPads = {};
    st.actions.setNets = function (map, pads) {
      window.__calls.push('setNets:' + JSON.stringify(map === undefined ? null : map) + '|' + JSON.stringify(pads === undefined ? null : pads));
      if (map !== null && map !== undefined) { st.allowedNets = map; }
      if (pads !== null && pads !== undefined) { st.allowedPads = pads; }
      st.revision++;
      return st.allowedNets;
    };
    st.revision++;
  });
  await page.waitForTimeout(400);
  function rState() {
    return page.evaluate(function () {
      var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
      function netRow(net) {
        var r = document.querySelector('#netList .netRow[data-net="' + encodeURIComponent(net) + '"]');
        var cb = r.querySelector('input[type=checkbox]');
        return { state: cb.getAttribute('data-state'), checked: cb.checked, indeterminate: cb.indeterminate };
      }
      var grp = {};
      Array.prototype.forEach.call(document.querySelectorAll('#netList .grp'), function (g) {
        var m = g.textContent.match(/^(\S+) · /);
        if (m) { grp[m[1]] = (g.textContent.match(/已选 (\d+)/) || [])[1]; }
      });
      return {
        pads: Array.prototype.map.call(document.querySelectorAll('#netList .padRow'), function (r) {
          var cb = r.querySelector('input[type=checkbox]');
          return { pad: r.getAttribute('data-pad'), net: decodeURIComponent(r.getAttribute('data-net') || ''),
            has: !!cb, checked: cb ? cb.checked : null, text: r.querySelector('.pn').textContent };
        }),
        gnd: netRow('GND'), none: netRow(''), pwr: netRow('+VCCCORE'), sig: netRow('N2'),
        grp: grp, allowedPads: st.allowedPads, allowedNets: st.allowedNets
      };
    });
  }
  function padsOf(rs, net) { return rs.pads.filter(function (p) { return p.net === net; }); }
  function countChecked(list) { return list.filter(function (p) { return p.checked === true; }).length; }
  function padRowOf(rs, text) { return rs.pads.filter(function (p) { return p.text === text; })[0]; }

  var r0 = await rState();
  allOk = check('每行焊盘行都有勾选框（34 行，含信号、无网络、无编号）；默认信号勾上、其余不勾；信号网络行"全勾"，其余"未勾"',
    r0.pads.length === 34 && r0.pads.every(function (p) {
      var want = p.net !== 'GND' && p.net !== '+VCCCORE' && p.net !== '';
      return p.has && p.checked === want;
    }) &&
    r0.gnd.state === 'none' && r0.none.state === 'none' && r0.pwr.state === 'none' &&
    r0.gnd.indeterminate === false && r0.sig.state === 'all' && r0.sig.checked === true,
    'rows=' + r0.pads.length + ' gnd=' + JSON.stringify(r0.gnd) + ' none=' + JSON.stringify(r0.none) + ' pwr=' + JSON.stringify(r0.pwr) + ' sig=' + JSON.stringify(r0.sig)) && allOk;

  // 勾一颗 GND 焊盘（G5）：只这一颗打勾；网络行半勾；地组"已选 1"
  var idxG5 = await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    return st.pads.findIndex(function (p) { return p.number === 'G5'; });
  });
  await page.click('#netList .padRow[data-pad="' + idxG5 + '"] input');
  await page.waitForTimeout(400);
  var r1 = await rState();
  allOk = check('勾一颗地网络焊盘：只有这一颗打勾，网络行半勾，地组"已选 1"',
    countChecked(padsOf(r1, 'GND')) === 1 && padRowOf(r1, 'G5').checked === true &&
    r1.gnd.state === 'some' && r1.gnd.checked === false && r1.gnd.indeterminate === true &&
    r1.grp['地'] === '1' && JSON.stringify(r1.allowedPads) === JSON.stringify({ [idxG5]: true }),
    'checked=' + countChecked(padsOf(r1, 'GND')) + ' gnd=' + JSON.stringify(r1.gnd) + ' grp=' + JSON.stringify(r1.grp) + ' allowedPads=' + JSON.stringify(r1.allowedPads)) && allOk;

  // 无网络、无编号的焊盘也能单独勾
  var noNum = padRowOf(r1, '（无编号）');
  await page.click('#netList .padRow[data-pad="' + noNum.pad + '"] input');
  await page.waitForTimeout(400);
  var r2 = await rState();
  allOk = check('勾无编号的那颗焊盘：只有它打勾，无网络组"已选 1"，网络行半勾',
    countChecked(padsOf(r2, '')) === 1 && padRowOf(r2, '（无编号）').checked === true &&
    r2.none.state === 'some' && r2.none.indeterminate === true && r2.grp['无网络'] === '1',
    'checked=' + countChecked(padsOf(r2, '')) + ' none=' + JSON.stringify(r2.none) + ' grp=' + JSON.stringify(r2.grp)) && allOk;

  // 点地网络的网络行：整组勾上，并清掉这一组的单颗勾选
  await page.click('#netList .netRow[data-net="GND"] input');
  await page.waitForTimeout(400);
  var r3 = await rState();
  allOk = check('点地网络的网络行：14 颗全勾，网络行打勾、不是半勾，单颗勾选里没有地网络的序号',
    countChecked(padsOf(r3, 'GND')) === 14 && r3.gnd.state === 'all' && r3.gnd.checked === true && r3.gnd.indeterminate === false &&
    r3.grp['地'] === '14' && !Object.prototype.hasOwnProperty.call(r3.allowedPads, String(idxG5)) &&
    Object.prototype.hasOwnProperty.call(r3.allowedPads, String(noNum.pad)),
    'checked=' + countChecked(padsOf(r3, 'GND')) + ' gnd=' + JSON.stringify(r3.gnd) + ' grp=' + JSON.stringify(r3.grp) + ' allowedPads=' + JSON.stringify(r3.allowedPads)) && allOk;

  // 再取消这一颗：整组里只剩它不勾
  await page.click('#netList .padRow[data-pad="' + idxG5 + '"] input');
  await page.waitForTimeout(400);
  var r4 = await rState();
  allOk = check('整组勾上后取消一颗：13 颗打勾，网络行回到半勾',
    countChecked(padsOf(r4, 'GND')) === 13 && padRowOf(r4, 'G5').checked === false &&
    r4.gnd.state === 'some' && r4.gnd.indeterminate === true && r4.grp['地'] === '13',
    'checked=' + countChecked(padsOf(r4, 'GND')) + ' gnd=' + JSON.stringify(r4.gnd) + ' grp=' + JSON.stringify(r4.grp)) && allOk;
  if (process.env.PADINFO_SHOT === '1') {
    // 把地网络的网络行滚到树顶：截图里同时看得到半勾的网络行和下面各颗焊盘的勾选框。
    await page.evaluate(function () {
      var list = document.querySelector('#netList');
      var grp = document.querySelectorAll('#netList .grp')[2];   // 信号、电源、地、无网络
      list.scrollTop = grp.offsetTop - list.offsetTop - 20;   // 分组标题落在吸顶表头下面，网络行跟着露出来
    });
    await page.waitForTimeout(200);
    var shotR = path.join(os.tmpdir(), 'pad-checkboxes.png');
    await page.screenshot({ path: shotR });
    console.log('  screenshot: ' + shotR);
  }

  // 全不选：网络清单与单颗勾选都清空
  await page.click('#netNone');
  await page.waitForTimeout(400);
  var r5 = await rState();
  allOk = check('全不选：所有焊盘行与网络行都不勾，单颗勾选清空',
    r5.pads.every(function (p) { return p.checked === false; }) && r5.sig.checked === false &&
    r5.gnd.state === 'none' && r5.none.state === 'none' && r5.pwr.state === 'none' &&
    JSON.stringify(r5.allowedPads) === '{}' && JSON.stringify(r5.allowedNets) === '{}',
    'gnd=' + JSON.stringify(r5.gnd) + ' sig=' + JSON.stringify(r5.sig) + ' allowedPads=' + JSON.stringify(r5.allowedPads)) && allOk;

  // 全选：全部打勾，单颗勾选清空
  await page.click('#netAll');
  await page.waitForTimeout(400);
  var r6 = await rState();
  allOk = check('全选：所有焊盘行与网络行都勾上，单颗勾选清空',
    r6.pads.every(function (p) { return p.checked === true; }) && r6.sig.checked === true &&
    r6.gnd.state === 'all' && r6.none.state === 'all' && r6.pwr.state === 'all' &&
    JSON.stringify(r6.allowedPads) === '{}',
    'gnd=' + JSON.stringify(r6.gnd) + ' none=' + JSON.stringify(r6.none) + ' pwr=' + JSON.stringify(r6.pwr) + ' allowedPads=' + JSON.stringify(r6.allowedPads)) && allOk;

  console.log('\n=== S. 点焊盘行选中焊盘 + 每颗焊盘自定义过孔类型 / 盲埋孔层 ===');
  // 沙箱侧：setPadViaType 按真实入口的约定（map 整份替换 padViaType；rules 省略 = 不改规则）。
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    st.padViaType = {};
    st.padBlindRule = {};
    st.netViaType = {};
    st.netBlindRule = {};
    st.actions.setPadViaType = function (map, rules) {
      window.__calls.push('setPadViaType:' + JSON.stringify(map === undefined ? null : map) + '|' + JSON.stringify(rules === undefined ? null : rules));
      if (map !== null && map !== undefined) { st.padViaType = map; }
      if (rules !== null && rules !== undefined) { st.padBlindRule = rules; }
      st.revision++;
      return st.padViaType;
    };
    st.revision++;
  });
  await page.waitForTimeout(400);
  // 先点画布空白清掉选中
  await page.mouse.click((pos(0).x + pos(1).x) / 2, pos(0).y);
  await page.waitForTimeout(300);
  // 点 G5 的焊盘行（点焊盘编号那一格）
  await page.evaluate(function (idx) {
    var r = document.querySelector('#netList .padRow[data-pad="' + idx + '"]');
    if (r) { r.scrollIntoView({ block: 'center' }); }
  }, idxG5);
  await page.waitForTimeout(200);
  var g5pt = await page.evaluate(function (idx) {
    var r = document.querySelector('#netList .padRow[data-pad="' + idx + '"]');
    var b = r.querySelector('.pn').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }, idxG5);
  await page.mouse.click(g5pt.x, g5pt.y);
  await page.waitForTimeout(300);
  var s1 = await page.evaluate(function (idx) {
    var b = document.querySelector('#padInfo .pi b');
    var r = document.querySelector('#netList .padRow[data-pad="' + idx + '"]');
    return {
      info: getComputedStyle(document.querySelector('#padInfo')).display,
      padText: b ? b.textContent : null,
      rowOn: r.className.indexOf('on') >= 0,
      netOn: document.querySelector('#netList .netRow[data-net="GND"]').className.indexOf('on') >= 0,
      padRowsOn: document.querySelectorAll('#netList .padRow.on').length
    };
  }, idxG5);
  allOk = check('点焊盘行：选中这颗焊盘（属性行显示 G5、这一行与 GND 网络行高亮）',
    s1.info !== 'none' && s1.padText === 'G5' && s1.rowOn === true && s1.netOn === true && s1.padRowsOn === 1, JSON.stringify(s1)) && allOk;
  // 选中描边是焊盘外形向外扩 3px（padPath(6)）、线宽 2px：在焊盘上沿外 3px 处取样。
  // 视图在 M 段之后变过（外框、多出来的焊盘）：用当前的 fitNow()，不能用起步时的 pos()。
  var fS = fitNow();
  var pS = st.pads[idxG5];
  var cS = at(fS, pS.x, pS.y);
  var g5edge = await canvasPx({ x: cS.x, y: cS.y - (pS.height / 2) * fS.s - 3 });
  allOk = check('预览里这颗焊盘有蓝色选中描边', isBlue(g5edge), g5edge.join(',') + ' at ' + JSON.stringify(cS)) && allOk;
  // 焊盘行的过孔下拉默认跟网络（现在网络都是通孔）
  var s0 = await page.evaluate(function (idx) {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    var r = document.querySelector('#netList .padRow[data-pad="' + idx + '"]');
    var pvt = r.querySelector('select.pvt'), pvr = r.querySelector('select.pvr');
    return { pvt: pvt ? pvt.value : null, pvr: pvr ? pvr.value : null, pvrOptions: pvr ? pvr.options.length : 0,
      pvtDisabled: pvt ? pvt.disabled : null, rules: (st.blindRules || []).length,
      ruleName: (st.blindRules && st.blindRules.length) ? st.blindRules[0].name : '' };
  }, idxG5);
  allOk = check('焊盘行有 过孔 / 盲埋孔层 下拉：默认跟网络（通孔），层下拉可选（通孔 + 各规则）',
    s0.pvt === 'through' && s0.pvr === '' && s0.pvrOptions === s0.rules + 1 && s0.rules > 0 && s0.pvtDisabled === false, JSON.stringify(s0)) && allOk;
  // 焊盘行的过孔下拉：只改这一颗（整份替换，不带规则）
  await page.selectOption('#netList .padRow[data-pad="' + idxG5 + '"] select.pvt', 'blind');
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  allOk = check('改焊盘行的过孔下拉：setPadViaType 只带这一颗，规则不动',
    calls[calls.length - 1] === 'setPadViaType:{"' + idxG5 + '":"blind"}|null', calls.slice(-1).join('|')) && allOk;
  // 焊盘行的盲埋孔层下拉：一次同时改类型与规则
  await page.selectOption('#netList .padRow[data-pad="' + idxG5 + '"] select.pvr', s0.ruleName);
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  allOk = check('改焊盘行的盲埋孔层：一次同时改类型与规则',
    calls[calls.length - 1] === 'setPadViaType:{"' + idxG5 + '":"blind"}|{"' + idxG5 + '":"' + s0.ruleName + '"}', calls.slice(-1).join('|')) && allOk;
  // 沙箱落定后：这一颗的焊盘行显示盲埋孔 + 选的层；同网络的另一颗仍跟网络（通孔）
  var s2 = await page.evaluate(function (idx) {
    function st0(i) {
      var r = document.querySelector('#netList .padRow[data-pad="' + i + '"]');
      return { pvt: r.querySelector('select.pvt').value, pvr: r.querySelector('select.pvr').value };
    }
    var other = -1;
    Array.prototype.forEach.call(document.querySelectorAll('#netList .padRow[data-net="GND"]'), function (r) {
      if (other < 0 && r.getAttribute('data-pad') !== String(idx)) { other = Number(r.getAttribute('data-pad')); }
    });
    return { g5: st0(idx), other: other >= 0 ? st0(other) : null, otherIdx: other,
      netRow: document.querySelector('#netList .netRow[data-net="GND"] select.vt').value };
  }, idxG5);
  allOk = check('沙箱落定后：这一颗显示盲埋孔 + 选的层，同网络的另一颗仍跟网络（通孔），网络行不变',
    s2.g5.pvt === 'blind' && s2.g5.pvr === s0.ruleName && s2.other && s2.other.pvt === 'through' && s2.other.pvr === '' && s2.netRow === 'through',
    JSON.stringify(s2)) && allOk;
  // 层下拉选「通孔」：改回通孔并清掉这颗的规则
  await page.selectOption('#netList .padRow[data-pad="' + idxG5 + '"] select.pvr', '');
  await page.waitForTimeout(400);
  calls = await callsNoRefresh();
  allOk = check('焊盘行层下拉选「通孔」：改成通孔并清掉这颗的规则',
    calls[calls.length - 1] === 'setPadViaType:{"' + idxG5 + '":"through"}|{}', calls.slice(-1).join('|')) && allOk;

  await browser.close();
  console.log('\n' + (allOk ? 'ALL PASS' : 'SOME CHECKS FAILED'));
  process.exitCode = allOk ? 0 : 1;
})().catch(async function (e) {
  console.error('ERROR: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
  // 出错也要关掉浏览器：否则 Node 被 Playwright 的连接吊住，表现为"卡住不退出"。
  try { if (browser) { await browser.close(); } } catch (e2) { /* 已经关了 */ }
});
