/* 顶栏单行适配检查（task17 / 0.3.6）。
 *
 * 用假 state 在 Edge 里渲染 iframe/fanout.html，然后在 1250px（弹窗真实宽度）、
 * 1090px 与 820px 三个视口宽度下逐条断言顶栏不换行、不溢出：
 *   1. #bar 的 rect.height === 52
 *   2. #bar 的 scrollWidth <= clientWidth + 1（没有横向溢出）
 *   3. 每个操作按钮的 bottom <= bar.bottom + 1（没有掉到第二行）
 *   4. getComputedStyle(bar).flexWrap === 'nowrap'
 * 每条打印 PASS/FAIL，全部通过才算过；任一失败 exitCode = 1。
 *
 * 运行：node tools\bar-fit-check.cjs
 */
var path = require('path');
var chromium = require('E:/deepseek harness/lceda-tests/node_modules/playwright').chromium;

var ROOT = path.join(__dirname, '..');
var HTML = 'file:///' + ROOT.replace(/\\/g, '/').replace(/ /g, '%20') + '/iframe/fanout.html';
var WIDTHS = [1250, 1090, 820];
var HEIGHT = 660;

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

function measure(page, width) {
  return page.evaluate(function (w) {
    var bar = document.querySelector('#bar');
    var br = bar.getBoundingClientRect();
    var cs = window.getComputedStyle(bar);
    var btns = ['#hlBtn', '#pickBtn', '#applyBtn', '#undoBtn', '#collapseBtn'];
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      bar: {
        height: br.height, width: br.width, top: br.top, bottom: br.bottom,
        scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth,
        flexWrap: cs.flexWrap, padding: cs.padding, gap: cs.gap, overflow: cs.overflow
      },
      /* 顶栏直接子节点的右边界：overflow:hidden 会把放不下的内容藏起来，
         所以额外断言没有任何子节点越过顶栏 padding box（= 真的没被裁掉）。 */
      children: (function () {
        var out = [];
        var kids = bar.children;
        for (var i = 0; i < kids.length; i++) {
          var r = kids[i].getBoundingClientRect();
          out.push({ tag: kids[i].tagName, id: kids[i].id || '', style: kids[i].getAttribute('style') || '', left: r.left, right: r.right, width: r.width, bottom: r.bottom });
        }
        return out;
      })(),
      barRight: br.right, padRight: parseFloat(cs.paddingRight),
      /* 0.3.7：收起按钮必须是 #bar 的最后一个子元素（排在「撤销」后面、贴右边缘），
         这样它永远不会把撤销按钮挤出可视区。 */
      lastChild: (function () {
        var kids = bar.children;
        var last = kids[kids.length - 1];
        return last ? { id: last.id || '', tag: last.tagName } : { id: '', tag: '' };
      })(),
      title: (function () {
        var t = document.querySelector('#barTitle');
        var r = t.getBoundingClientRect();
        var s = window.getComputedStyle(t);
        return { text: t.textContent, width: r.width, height: r.height, fontSize: s.fontSize, maxWidth: s.maxWidth, ellipsis: s.textOverflow };
      })(),
      buttons: btns.map(function (sel) {
        var e = document.querySelector(sel);
        var r = e.getBoundingClientRect();
        var s = window.getComputedStyle(e);
        return {
          sel: sel, text: e.textContent, title: e.getAttribute('title') || '',
          left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
          fontSize: s.fontSize, padding: s.padding
        };
      })
    };
  }, width);
}

function check(label, ok, detail) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label + (detail ? '  [' + detail + ']' : ''));
  return ok;
}

(async function () {
  var browser = await chromium.launch({ channel: 'msedge' });
  var allOk = true;
  var summary = [];

  for (var i = 0; i < WIDTHS.length; i++) {
    var width = WIDTHS[i];
    var page = await browser.newPage({ viewport: { width: width, height: HEIGHT } });
    await page.addInitScript(function (st) {
      var eda = { __bgaFanout: st, __bgaFanoutAlive: Date.now() };
      window._EXTAPI_SCRIPT_SPACES_ = { '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b': { eda: eda } };
      setInterval(function () { eda.__bgaFanoutAlive = Date.now(); }, 200);
    }, buildState());
    await page.goto(HTML);
    await page.waitForTimeout(800);

    var m = await measure(page, width);
    var rows = m.buttons.filter(function (b) { return b.sel !== '#hlBtn' || true; }).map(function (b) {
      return { sel: b.sel, text: b.text, bottom: b.bottom, right: b.right };
    });
    summary.push({ width: width, m: m, rows: rows });

    console.log('\n=== viewport ' + width + 'x' + HEIGHT + ' ===');
    console.log('bar: height=' + m.bar.height + ' scrollWidth=' + m.bar.scrollWidth +
      ' clientWidth=' + m.bar.clientWidth + ' flexWrap=' + m.bar.flexWrap +
      ' padding=' + m.bar.padding + ' gap=' + m.bar.gap + ' overflow=' + m.bar.overflow);
    console.log('title: "' + m.title.text + '" width=' + Math.round(m.title.width) +
      ' fontSize=' + m.title.fontSize + ' maxWidth=' + m.title.maxWidth);
    m.buttons.forEach(function (b) {
      console.log('  btn ' + b.sel + ' "' + b.text + '" title="' + b.title + '"' +
        ' left=' + Math.round(b.left) + ' right=' + Math.round(b.right) +
        ' bottom=' + Math.round(b.bottom) + ' w=' + Math.round(b.width) + ' fontSize=' + b.fontSize + ' padding=' + b.padding);
    });
    console.log('');

    var okHeight = check('bar height === 52' + ' @' + width, m.bar.height === 52, 'got ' + m.bar.height);
    var okScroll = check('bar scrollWidth <= clientWidth + 1 @' + width, m.bar.scrollWidth <= m.bar.clientWidth + 1,
      'scroll ' + m.bar.scrollWidth + ' vs client ' + m.bar.clientWidth);
    var spills = m.buttons.filter(function (b) { return !(b.bottom <= m.bar.bottom + 1); });
    var okBottom = check('all action buttons bottom <= bar.bottom + 1 @' + width, spills.length === 0,
      spills.length ? spills.map(function (b) { return b.sel + '.bottom=' + b.bottom + ' > ' + m.bar.bottom; }).join(', ')
        : 'max bottom ' + Math.max.apply(null, m.buttons.map(function (b) { return b.bottom; })) + ' <= bar.bottom ' + m.bar.bottom);
    var okWrap = check('computed flexWrap === "nowrap" @' + width, m.bar.flexWrap === 'nowrap', 'got ' + m.bar.flexWrap);
    var edge = m.barRight - m.padRight + 1;
    var clipped = m.children.filter(function (c) { return c.right > edge; });
    var okClip = check('no bar child clipped past right padding @' + width, clipped.length === 0,
      clipped.length ? clipped.map(function (c) { return (c.id || c.tag) + '.right=' + Math.round(c.right) + ' > ' + Math.round(edge); }).join(', ')
        : 'max right ' + Math.round(Math.max.apply(null, m.children.map(function (c) { return c.right; }))) + ' <= ' + Math.round(edge));

    /* 0.3.7 新增的收起按钮：必须真的在顶栏里、贴右边缘、且是最后一个子元素。
       条数没变就说明它没被 overflow:hidden 裁掉，也没把「撤销」挤走。 */
    var coll = m.buttons.filter(function (b) { return b.sel === '#collapseBtn'; })[0];
    var okCollEdge = check('#collapseBtn 贴右边缘 @' + width, !!coll && Math.abs(coll.right - edge) <= 1.5,
      coll ? 'right=' + Math.round(coll.right) + ' edge=' + Math.round(edge) : '没找到 #collapseBtn');
    var okCollLast = check('#collapseBtn 是 #bar 最后一个子元素 @' + width, m.lastChild.id === 'collapseBtn',
      'last child = ' + (m.lastChild.id || m.lastChild.tag));
    var okCollText = check('#collapseBtn 展开态文案是「收起 ▴」@' + width, !!coll && coll.text.indexOf('收起') === 0,
      coll ? 'text="' + coll.text + '"' : '');

    /* 真正证明"一行放得下"：所有固定项宽度 + 11 个 gap + 左右 padding <= 容器宽度。
       分隔用的 <span style="flex:1"> 是弹性空隙，按 0 算（它被压到 0 就是刚好放满）。 */
    var gap = parseFloat(m.bar.gap) || 0;
    var fixed = m.children.filter(function (c) { return c.style.indexOf('flex:1') < 0; });
    var spacer = m.children.filter(function (c) { return c.style.indexOf('flex:1') >= 0; });
    var contentWidth = fixed.reduce(function (a, c) { return a + c.width; }, 0) + gap * (m.children.length - 1) + 20;
    var okFit = check('contentWidth <= clientWidth @' + width, contentWidth <= m.bar.clientWidth + 1,
      'content ' + Math.round(contentWidth) + ' vs client ' + m.bar.clientWidth +
      ' (slack ' + Math.round(m.bar.clientWidth - contentWidth) + ', spacer ' + Math.round(spacer.length ? spacer[0].width : 0) + ')');

    allOk = allOk && okHeight && okScroll && okBottom && okWrap && okClip && okFit &&
      okCollEdge && okCollLast && okCollText;

    /* 可选：BAR_FIT_SHOT=1 时存一张截图，方便肉眼确认顶栏没有压住画布。 */
    if (process.env.BAR_FIT_SHOT === '1') {
      var shot = path.join(ROOT, '.superpowers', 'sdd', 'task17-barfit-' + width + '.png');
      await page.screenshot({ path: shot });
      console.log('  screenshot: ' + shot);
    }
    await page.close();
  }

  await browser.close();
  console.log('\n' + (allOk ? 'ALL PASS' : 'SOME CHECKS FAILED') + ' (widths ' + WIDTHS.join(', ') + ')');
  process.exitCode = allOk ? 0 : 1;
})().catch(function (e) {
  console.error('ERROR: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
