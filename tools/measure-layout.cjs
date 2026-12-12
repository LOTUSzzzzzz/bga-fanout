const { chromium } = require('E:/deepseek harness/lceda-tests/node_modules/playwright');
const html = 'file:///E:/deepseek%20harness/bga-fanout/iframe/fanout.html';
const out = 'E:/deepseek harness/bga-fanout/tools/theme-preview.png';

const pads = [];
const netClasses = {};
const allowedNets = {};
for (let r = 0; r < 9; r++) {
  for (let c = 0; c < 9; c++) {
    const n = 'NET_' + r + c;
    pads.push({ x: (c - 4) * 0.8, y: (r - 4) * 0.8, net: n, number: 'A' + (r * 9 + c + 1), r: 0.195, width: 0.39, height: 0.39 });
    netClasses[n] = 'signal';
    allowedNets[n] = true;
  }
}
const items = pads.map((p) => ({
  number: p.number, net: p.net, pad: { x: p.x, y: p.y },
  via: { x: p.x + 0.4, y: p.y + 0.4, r: 0.2, net: p.net },
  trace: { x1: p.x, y1: p.y, x2: p.x + 0.4, y2: p.y + 0.4, width: 0.15, net: p.net }
}));

const state = {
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
  actions: { pick: function () {}, apply: function () {}, undoLast: function () {}, setParams: function () {}, setNets: function () {}, highlight: function () {}, resize: function () {} }
};

(async () => {
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 820, height: 660 } });
  await page.addInitScript((st) => {
    const eda = { __bgaFanout: st, __bgaFanoutAlive: Date.now() };
    window._EXTAPI_SCRIPT_SPACES_ = { '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b': { eda: eda } };
    setInterval(function () { eda.__bgaFanoutAlive = Date.now(); }, 200);
  }, state);
  await page.goto(html);
  await page.waitForTimeout(1000);
  const rects = await page.evaluate(() => {
    const pick = (sel) => {
      const e = document.querySelector(sel);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { top: Math.round(r.top), height: Math.round(r.height), left: Math.round(r.left), width: Math.round(r.width) };
    };
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      bar: pick('#bar'), main: pick('#main'), side: pick('#side'),
      canvasWrap: pick('#canvasWrap'), canvas: pick('canvas'), conflicts: pick('#conflicts')
    };
  });
  console.log(JSON.stringify(rects, null, 2));
  await page.screenshot({ path: out });
  await browser.close();
})();
