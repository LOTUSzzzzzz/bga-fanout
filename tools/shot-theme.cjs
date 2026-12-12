const { chromium } = require('E:/deepseek harness/lceda-tests/node_modules/playwright');

const html = 'file:///E:/deepseek%20harness/bga-fanout/iframe/fanout.html';
const out = 'E:/deepseek harness/bga-fanout/tools/theme-preview.png';

function pad(x, y, net, number) {
  return { x: (x - 4) * 0.8, y: (y - 4) * 0.8, net: net, number: number, r: 0.195, width: 0.39, height: 0.39 };
}

const pads = [];
const netClasses = {};
const allowedNets = {};
for (let r = 0; r < 9; r++) {
  for (let c = 0; c < 9; c++) {
    const n = 'NET_' + r + c;
    pads.push(pad(c, r, n, 'A' + (r * 9 + c + 1)));
    netClasses[n] = 'signal';
    allowedNets[n] = true;
  }
}
netClasses.GND = 'ground';
allowedNets.GND = false;
pads.push(pad(0, 0, 'GND', 'G0'));

const items = pads.filter((p) => p.net !== 'GND').map((p) => ({
  number: p.number,
  net: p.net,
  pad: { x: p.x, y: p.y },
  via: { x: p.x + 0.4, y: p.y + 0.4, r: 0.2, net: p.net },
  trace: { x1: p.x, y1: p.y, x2: p.x + 0.4, y2: p.y + 0.4, width: 0.15, net: p.net }
}));

const state = {
  phase: 'loaded',
  component: { primitiveId: 'c1', designator: 'U1', xMil: 5000, yMil: 5000, rotation: 0 },
  pads: pads,
  array: { ok: true, cols: 9, rows: 9, pitch: 0.8, pitchX: 0.8, pitchY: 0.8, occupancy: 1, warn: null },
  netClasses: netClasses,
  allowedNets: allowedNets,
  netsDirty: false,
  plan: { items: items, conflicts: [], skipped: { power: 1, none: 0, deselected: 0 } },
  params: {
    viaDrill: 0.2, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    direction: 'ne', skipPower: true, skipNC: true, allowSkipConflict: false
  },
  viaRule: { ok: false },
  ruleCheck: null,
  warning: 'plan.warn.demo',
  error: null,
  lastApply: { vias: ['v1', 'v2'], lines: ['l1'], count: 3, at: Date.now() },
  revision: 7,
  actions: {
    pick: function () {},
    apply: function () {},
    undoLast: function () {},
    setParams: function () {},
    setNets: function () {},
    highlight: function () {},
    resize: function () {}
  }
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
  await page.waitForTimeout(1200);
  await page.screenshot({ path: out });
  await browser.close();
  console.log('shot -> ' + out);
})();
