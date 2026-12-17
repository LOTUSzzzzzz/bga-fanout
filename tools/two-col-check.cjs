/* 两列布局检查：参数列在左、网络选择列在右；滚动条只管网络树（#netList）。
 *
 * 在 Edge 里用假 state 渲染 iframe/fanout.html（视口 = 弹窗真实宽度 1250x660），断言：
 *   A（9 个网络，两列都不出现滚动条）
 *     1. #side 与 #sideNets 不滚动；#sideParams 与 #netList（网络树）各自是纵向滚动容器
 *     2. 两列并排、顶对齐：网络选择顶到侧栏最上面
 *     3. 两列内容宽约 244 / 405px，#side 没有横向溢出
 *     4. 画布宽仍是 552px（加宽都加在侧栏上）
 *   B（300 个网络，网络树出现滚动条）
 *     5. #netList 可纵向滚动、#side 与 #sideNets 不滚动、仍无横向溢出
 *     6. 滚动网络树时参数列与树上面的搜索框 / 按钮都不动
 *     7. 滚到底时表头完整吸在网络树顶部
 *     8. 分组标题紧贴表头下面
 *
 * 运行：node tools\two-col-check.cjs        （TWOCOL_SHOT=1 时把两张截图存到系统临时目录）
 */
var os = require('os');
var path = require('path');
var chromium = require('E:/deepseek harness/lceda-tests/node_modules/playwright').chromium;

var ROOT = path.join(__dirname, '..');
var HTML = 'file:///' + ROOT.replace(/\\/g, '/').replace(/ /g, '%20') + '/iframe/fanout.html';
var WIDTH = 1250;
var HEIGHT = 660;

function buildState(cols, rows) {
  var pads = [];
  var items = [];
  var netClasses = {};
  var allowedNets = {};
  for (var r = 0; r < rows; r++) {
    for (var c = 0; c < cols; c++) {
      var net = 'NET_' + r + '_' + c;
      var number = 'A' + (r * cols + c + 1);
      var x = (c - (cols - 1) / 2) * 0.8;
      var y = (r - (rows - 1) / 2) * 0.8;
      pads.push({ x: x, y: y, net: net, number: number, r: 0.195 });
      netClasses[net] = 'signal';
      allowedNets[net] = true;
      items.push({
        number: number, net: net, pad: { x: x, y: y },
        via: { x: x + 0.4, y: y + 0.4, r: 0.2, net: net },
        trace: { x1: x, y1: y, x2: x + 0.4, y2: y + 0.4, width: 0.15, net: net }
      });
    }
  }
  return {
    phase: 'loaded',
    component: { primitiveId: 'comp_1', designator: 'U1' },
    pads: pads,
    array: { ok: true, cols: cols, rows: rows, pitch: 0.8 },
    plan: { items: items, conflicts: [], skipped: { power: 0, none: 0, deselected: 0 } },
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
    lastApply: null,
    redoStack: [],
    revision: 7
  };
}

function measure(page) {
  return page.evaluate(function () {
    function info(sel) {
      var e = document.querySelector(sel);
      if (!e) { return null; }
      var r = e.getBoundingClientRect();
      var cs = window.getComputedStyle(e);
      var pl = parseFloat(cs.paddingLeft) || 0;
      var pr = parseFloat(cs.paddingRight) || 0;
      var bl = parseFloat(cs.borderLeftWidth) || 0;
      var br = parseFloat(cs.borderRightWidth) || 0;
      return {
        left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
        content: r.width - pl - pr - bl - br,
        overflowX: cs.overflowX, overflowY: cs.overflowY,
        scrollWidth: e.scrollWidth, clientWidth: e.clientWidth,
        scrollHeight: e.scrollHeight, clientHeight: e.clientHeight
      };
    }
    var out = {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      side: info('#side'), params: info('#sideParams'), nets: info('#sideNets'),
      netList: info('#netList'), canvas: info('#canvasWrap')
    };
    var list = document.querySelector('#netList');
    if (list && out.params) {
      var row = document.querySelector('#netList .netRow');
      var ctl = document.querySelector('#netSearch');
      out.before = {
        rowTop: row ? row.getBoundingClientRect().top : null,
        paramsTop: info('#sideParams').top,
        ctlTop: ctl ? ctl.getBoundingClientRect().top : null
      };
      list.scrollTop = list.scrollHeight;
      out.after = {
        scrollTop: list.scrollTop, rowTop: row ? row.getBoundingClientRect().top : null,
        paramsTop: info('#sideParams').top,
        ctlTop: ctl ? ctl.getBoundingClientRect().top : null,
        headTop: document.querySelector('#netList .netHead').getBoundingClientRect().top,
        headBottom: document.querySelector('#netList .netHead').getBoundingClientRect().bottom,
        grpTop: document.querySelector('#netList .grp').getBoundingClientRect().top,
        listTop: list.getBoundingClientRect().top
      };
    }
    return out;
  });
}

function check(label, ok, detail) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + label + (detail ? '  [' + detail + ']' : ''));
  return !!ok;
}

function near(a, b, tol) { return Math.abs(a - b) <= tol; }

function round(v) { return Math.round(v * 10) / 10; }

(async function () {
  var browser = await chromium.launch({ channel: 'msedge' });
  var allOk = true;

  async function open(cols, rows) {
    var page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.addInitScript(function (st) {
      // 动作必须在页面里建：addInitScript 的参数会被序列化，函数传不过去。
      var noop = function () {};
      st.actions = {
        pick: noop, cancelPick: noop, setParams: noop, setNets: noop, highlight: noop,
        apply: noop, undoLast: noop, redoLast: noop, recommend: noop,
        lowerRule: noop, writeRule: noop, resize: noop, locate: function () { return true; }
      };
      var eda = { __bgaFanout: st, __bgaFanoutAlive: Date.now() };
      window._EXTAPI_SCRIPT_SPACES_ = { '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b': { eda: eda } };
      setInterval(function () { eda.__bgaFanoutAlive = Date.now(); }, 200);
    }, buildState(cols, rows));
    await page.goto(HTML);
    await page.waitForTimeout(900);
    return page;
  }

  // ---------- A：少量网络，侧栏不滚动 ----------
  var pageA = await open(3, 3);
  var a = await measure(pageA);
  console.log('\n=== A：3x3（9 个网络）viewport ' + a.viewport.w + 'x' + a.viewport.h + ' ===');
  if (!a.params || !a.nets) {
    allOk = check('A1 #sideParams / #sideNets 存在', false,
      'params=' + (a.params ? 'yes' : 'no') + ' nets=' + (a.nets ? 'yes' : 'no'));
  } else {
    allOk = check('A1 #sideParams / #sideNets 存在', true) && allOk;
    allOk = check('A1 #side 与 #sideNets 不滚动；参数列与网络树（#netList）各自滚动',
      a.side.overflowY === 'hidden' && a.params.overflowY === 'auto' && a.nets.overflowY === 'hidden' &&
      a.netList.overflowY === 'auto',
      'side=' + a.side.overflowY + ' params=' + a.params.overflowY + ' nets=' + a.nets.overflowY +
      ' netList=' + a.netList.overflowY) && allOk;
    allOk = check('A2 两列并排且顶对齐（网络选择顶到侧栏最上面）',
      a.params.right <= a.nets.left + 0.5 && near(a.params.top, a.nets.top, 0.5) && near(a.nets.top - a.side.top, 10, 0.5),
      'params.right=' + round(a.params.right) + ' nets.left=' + round(a.nets.left) +
      ' params.top=' + round(a.params.top) + ' nets.top=' + round(a.nets.top) + ' side.top=' + round(a.side.top)) && allOk;
    allOk = check('A3 参数列 244px、网络选择列约 405px，#side 无横向溢出',
      near(a.params.content, 244, 1.5) && near(a.nets.content, 405, 1.5) &&
      a.side.scrollWidth <= a.side.clientWidth + 1,
      'params=' + round(a.params.content) + ' nets=' + round(a.nets.content) +
      ' side.scrollWidth=' + a.side.scrollWidth + ' clientWidth=' + a.side.clientWidth) && allOk;
    allOk = check('A4 画布宽仍是 552px', near(a.canvas.width, 552, 1), 'canvas=' + round(a.canvas.width)) && allOk;
  }
  if (process.env.TWOCOL_SHOT === '1') {
    var shotA = path.join(os.tmpdir(), 'two-col-A.png');
    await pageA.screenshot({ path: shotA });
    console.log('  screenshot: ' + shotA);
  }
  await pageA.close();

  // ---------- B：大量网络，侧栏滚动 ----------
  var pageB = await open(20, 15);
  var b = await measure(pageB);
  console.log('\n=== B：20x15（300 个网络）===');
  if (!b.params || !b.nets) {
    allOk = check('B1 #side 可纵向滚动', false, '两列不存在') && allOk;
  } else {
    allOk = check('B1 网络树可纵向滚动、#side 与 #sideNets 不滚动、仍无横向溢出',
      b.netList.scrollHeight > b.netList.clientHeight + 1 && b.side.scrollHeight <= b.side.clientHeight + 1 &&
      b.nets.scrollHeight <= b.nets.clientHeight + 1 &&
      b.side.scrollWidth <= b.side.clientWidth + 1,
      'netList.scrollHeight=' + b.netList.scrollHeight + ' clientHeight=' + b.netList.clientHeight +
      ' nets.scrollHeight=' + b.nets.scrollHeight + ' clientHeight=' + b.nets.clientHeight +
      ' side.scrollHeight=' + b.side.scrollHeight + ' clientHeight=' + b.side.clientHeight +
      ' side.scrollWidth=' + b.side.scrollWidth + ' clientWidth=' + b.side.clientWidth) && allOk;
    var movedRow = b.before.rowTop - b.after.rowTop;
    allOk = check('B2 滚动网络树时参数列与树上面的搜索框都不动',
      b.after.scrollTop > 0 && movedRow > 150 && near(b.before.paramsTop, b.after.paramsTop, 0.5) &&
      near(b.before.ctlTop, b.after.ctlTop, 0.5),
      'scrollTop=' + round(b.after.scrollTop) + ' 网络行移动 ' + round(movedRow) + 'px，params.top ' +
      round(b.before.paramsTop) + ' → ' + round(b.after.paramsTop) + '，搜索框 top ' +
      round(b.before.ctlTop) + ' → ' + round(b.after.ctlTop)) && allOk;
    allOk = check('B3 出现滚动条后两列仍并排、无横向溢出',
      b.params.right <= b.nets.left + 0.5 && b.side.scrollWidth <= b.side.clientWidth + 1,
      'params.content=' + round(b.params.content) + ' nets.content=' + round(b.nets.content)) && allOk;
    allOk = check('B4 网络树滚到底：表头完整吸在树顶部（不被裁掉）',
      near(b.after.headTop, b.after.listTop, 1),
      'head.top=' + round(b.after.headTop) + ' list.top=' + round(b.after.listTop)) && allOk;
    allOk = check('B5 分组标题紧贴表头下面（中间不留会透出行的缝）',
      near(b.after.grpTop, b.after.headBottom, 1),
      'grp.top=' + round(b.after.grpTop) + ' head.bottom=' + round(b.after.headBottom)) && allOk;
  }
  if (process.env.TWOCOL_SHOT === '1') {
    var shotB = path.join(os.tmpdir(), 'two-col-B.png');
    await pageB.screenshot({ path: shotB });
    console.log('  screenshot: ' + shotB);
  }
  await pageB.close();

  await browser.close();
  console.log('\n' + (allOk ? 'ALL PASS' : 'SOME CHECKS FAILED'));
  process.exitCode = allOk ? 0 : 1;
})().catch(function (e) {
  console.error('ERROR: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
