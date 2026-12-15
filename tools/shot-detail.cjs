// 生成扩展详情页用的弹窗截图：真实的 iframe/fanout.html + 一份示例状态，输出 assets/detail-preview.png。
// 截图里的器件、网络、参数都是示例数据，不是从哪块板子上读出来的。
// 用法：node tools/shot-detail.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require('E:/deepseek harness/lceda-tests/node_modules/playwright');

const root = path.join(__dirname, '..');
const html = 'file:///' + path.join(root, 'iframe', 'fanout.html').replace(/\\/g, '/');
const out = path.join(root, 'assets', 'detail-preview.png');

const PITCH = 0.8;
const PAD_R = 0.195;
const N = 9;

const pads = [];
const items = [];
const netClasses = {};
const allowedNets = {};
for (let r = 0; r < N; r++) {
  for (let c = 0; c < N; c++) {
    const net = 'NET_' + r + '_' + c;
    const number = 'A' + (r * N + c + 1);
    const x = (c - 4) * PITCH;
    const y = (r - 4) * PITCH;
    pads.push({
      x: x, y: y, net: net, number: number, r: PAD_R,
      width: PAD_R * 2, height: PAD_R * 2, layer: 1, shape: 'ELLIPSE', corner: null, rotation: 0
    });
    netClasses[net] = 'signal';
    allowedNets[net] = true;
    items.push({
      number: number,
      net: net,
      pad: { x: x, y: y },
      via: { x: x + 0.4, y: y + 0.4, r: 0.2, net: net },
      trace: { x1: x, y1: y, x2: x + 0.4, y2: y + 0.4, width: 0.15, net: net }
    });
  }
}

const state = {
  phase: 'loaded',
  component: { primitiveId: 'comp_1', designator: 'U1' },
  pads: pads,
  array: { ok: true, cols: N, rows: N, pitch: PITCH },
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
  blindRules: [{ name: 'L1-L2', startLayer: 1, endLayer: 15 }],
  blindRuleName: 'L1-L2',
  layerCount: 10,
  netViaType: { NET_0_0: 'blind', NET_1_1: 'blind' },
  netBlindRule: { NET_0_0: 'L1-L2' },
  lastApply: { vias: items.map(function (it) { return 'via_' + it.number; }), lines: [], count: items.length, at: Date.now() },
  redoStack: [],
  revision: 7
};

(async () => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1250, height: 660 } });
  await page.addInitScript((st) => {
    // 动作必须在页面里建：addInitScript 的参数会被序列化，函数传不过去，
    // 少了它们「应用 / 撤销 / 重做」会被画成禁用。
    const noop = function () {};
    st.actions = {
      pick: noop, cancelPick: noop, setParams: noop, setNets: noop, highlight: noop,
      apply: noop, undoLast: noop, redoLast: noop, recommend: noop,
      lowerRule: noop, writeRule: noop, resize: noop, setNetViaType: noop, setBlindRule: noop,
      refreshBoard: noop, generateBlindRules: noop, writeBlindRules: noop, setNetBlindRule: noop,
      locate: function () { return true; }
    };
    const eda = { __bgaFanout: st, __bgaFanoutAlive: Date.now() };
    window._EXTAPI_SCRIPT_SPACES_ = { '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b': { eda: eda } };
    setInterval(function () { eda.__bgaFanoutAlive = Date.now(); }, 200);
  }, state);
  await page.goto(html);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out });
  await browser.close();
  console.log('shot -> ' + out);
})();
