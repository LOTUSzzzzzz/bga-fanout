# 统计行下移与冲突点击定位 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把弹窗的统计项从蓝色顶栏挪到下面一行（只在选中器件后显示），并让预览画布上的红圈和底部冲突列表里的逐球冲突行可以点击：画布上高亮该球所在网络、视图移到这颗球、弹窗自动收起。

**Architecture:** 沙箱侧新增一个纯动作 `bgaLocateConflict`（`src/entry.js`），按球号找到焊盘，调 `pcb_Net.highlightNet` 与 `dmt_EditorControl.zoomToRegion`（缺失时退到 `pcb_Document.navigateToRegion`），返回是否成功。弹窗侧（`iframe/fanout.html`）新增 `#stats` 行、`call` 改为返回动作的返回值、画布与冲突行加点击处理，成功才调既有的 `collapseDialog()`。

**Tech Stack:** 嘉立创EDA专业版扩展；沙箱入口为无依赖的 ES5 JavaScript；弹窗是单文件 HTML + Canvas；测试为纯 Node（`assert` + `vm`）；打包用 `pack.ps1`。

**Spec:** `docs/superpowers/specs/2026-12-12-bga-fanout-conflict-locate-design.md`

## Global Constraints

- **分支**：待在 `main`，不切分支（`CONTRIBUTING.md` §1）。
- **禁止 `git add -A` / `git add .`**：每个任务只 add 自己改的文件；提交前先 `git status`，确认暂存区里没有别人的文件（`CONTRIBUTING.md` §2）。
- **跨窗口改动**：`iframe/fanout.html`、`src/entry.js`、`test/entry.test.js`、`README.md`、`extension.json` 按 `CONTRIBUTING.md` 归 UI 窗口；本次由用户要求算法窗口代改，**每条提交信息都要写明原因**。
- `src/entry.js` 只用 ES5 写法（`var`、`function`），不碰 `document` / `window`。
- `iframe/fanout.html` 的内联脚本只用 ES5 写法。
- 测试命令（退出码 0 才算通过）：`node test\geometry.test.js`、`node test\rule.test.js`、`node test\units.test.js`、`node test\entry.test.js`。
- `test/entry.test.js` 优先读 `js/index.js`（打包产物），**跑之前先打包**：`powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1`；打包后第一行应为 `bundle: js/index.js (packed bundle)`。
- 版本号只有两处，必须同步：`extension.json` 的 `"version"`、`src/entry.js` 的 `BGA.version`。
- 注释用中文，写"为什么"。
- 不 `git push`。
- 基线（`main` @ `b908122`，已实测）：geometry 60 passed、rule 14 passed、units 13 passed、entry 100 passed。

## File Structure

```
bga-fanout/
├─ src/entry.js             # 沙箱入口：新增 bgaLocateConflict（Task 1）
├─ iframe/fanout.html       # 弹窗：#stats 行、call 返回值、画布与冲突行点击（Task 2）
├─ test/entry.test.js       # 入口单测：locate 6 条（Task 1）+ 结构断言 1 条（Task 2）
├─ extension.json           # 版本号（Task 3）
├─ README.md                # 测试条数与冲突表说明（Task 3）
├─ .superpowers/sdd/conflict-locate-iframe-smoke.cjs   # 弹窗冒烟，不进提交（Task 2）
├─ js/index.js              # 产物（pack.ps1 生成，不进 git）
└─ dist/                    # 产物 .eext（不进 git）
```

---

### Task 1: `locate` 动作（沙箱侧）

**Files:**
- Modify: `src/entry.js`（在 `bgaHighlightNets` 函数之后插入 `bgaLocateConflict`；`bgaInstallActions` 里加一行）
- Test: `test/entry.test.js`（`main()` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入）

**Interfaces:**
- Consumes: `bgaState()` 的 `component / pads[{number,x,y,net}] / array.pitch`（mm）；`eda.sys_Unit.mmToMil`、`eda.pcb_Net.highlightNet`、`eda.dmt_EditorControl.zoomToRegion`、`eda.pcb_Document.navigateToRegion`。
- Produces: `bgaLocateConflict(arg) -> boolean`（`arg = { number }`；成功 `true`），安装为 `actions.locate`。

- [ ] **Step 1: 写失败测试**

在 `test/entry.test.js` 的 `main()` 末尾 `console.log('\n' + passed + ' passed');` 之前插入：

```js
  // ============ 0.4.1：点击冲突定位 ============

  // 给假 eda 装上视图接口并记账。
  // noEditorControl：没有 dmt_EditorControl；withNavigate：有 pcb_Document.navigateToRegion。
  function attachViewApis(fake, opts) {
    opts = opts || {};
    const rec = { zoom: [], nav: [] };
    if (!opts.noEditorControl) {
      fake.eda.dmt_EditorControl = {
        zoomToRegion: function (l, r, t, b) { rec.zoom.push([l, r, t, b]); return Promise.resolve(true); }
      };
    }
    if (opts.withNavigate) {
      fake.eda.pcb_Document = {
        navigateToRegion: function (l, r, t, b) { rec.nav.push([l, r, t, b]); return Promise.resolve(true); }
      };
    }
    return rec;
  }

  await test('locate：有网络的球 -> 高亮该网络 + 视图缩放到以它为中心 ±20 pitch', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaInstallActions().locate, ctx.bgaLocateConflict, 'actions.locate 没装上');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
    assert.strictEqual(rec.zoom.length, 1);
    const half = st.array.pitch * 20;
    const mil = function (v) { return v / MIL2MM; };
    const z = rec.zoom[0];
    assert.ok(Math.abs(z[0] - mil(pad.x - half)) < 1e-6, 'left=' + z[0]);
    assert.ok(Math.abs(z[1] - mil(pad.x + half)) < 1e-6, 'right=' + z[1]);
    assert.ok(Math.abs(z[2] - mil(pad.y - half)) < 1e-6, 'top=' + z[2]);
    assert.ok(Math.abs(z[3] - mil(pad.y + half)) < 1e-6, 'bottom=' + z[3]);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('已定位到球 ' + pad.number) >= 0, last.msg);
    assert.ok(last.msg.indexOf(pad.net) >= 0, last.msg);
  });

  await test('locate：没有 dmt_EditorControl 时退回 pcb_Document.navigateToRegion', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake, { noEditorControl: true, withNavigate: true });
    assert.strictEqual(ctx.bgaLocateConflict({ number: st.pads[3].number }), true);
    assert.strictEqual(rec.zoom.length, 0);
    assert.strictEqual(rec.nav.length, 1);
  });

  await test('locate：无网络的球 -> 不高亮，仍移动视图，toast 不带网络名', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: makeFinePins(14, {
        netOf: function (row, col) { return (row === 0 && col === 0) ? '' : 'SIG_' + row + '_' + col; }
      })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake);
    const pad = st.pads[0];
    assert.strictEqual(pad.net, '');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    assert.strictEqual(fake.calls.highlighted.length, 0);
    assert.strictEqual(rec.zoom.length, 1);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已定位到球 ' + pad.number);
  });

  await test('locate：找不到球号 -> 只提示，不动视图，返回 false', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const rec = attachViewApis(fake);
    assert.strictEqual(ctx.bgaLocateConflict({ number: 'ZZ99' }), false);
    assert.strictEqual(rec.zoom.length, 0);
    assert.strictEqual(rec.nav.length, 0);
    assert.strictEqual(fake.calls.highlighted.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('找不到球 ZZ99') >= 0, last.msg);
  });

  await test("locate：计划级冲突（'*'）-> 只提示，返回 false", async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const rec = attachViewApis(fake);
    assert.strictEqual(ctx.bgaLocateConflict({ number: '*' }), false);
    assert.strictEqual(rec.zoom.length, 0);
    assert.strictEqual(fake.calls.highlighted.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('计划级冲突') >= 0, last.msg);
  });

  await test('locate：没有器件 -> 提示请先选择器件，返回 false', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaState();
    const rec = attachViewApis(fake);
    assert.strictEqual(ctx.bgaLocateConflict({ number: 'P0' }), false);
    assert.strictEqual(rec.zoom.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('请先选择器件') >= 0, last.msg);
  });
```

- [ ] **Step 2: 打包并跑测试确认失败**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: FAIL，`TypeError: ctx.bgaLocateConflict is not a function`，退出码 1。

- [ ] **Step 3: 实现**

3a. 在 `src/entry.js` 的 `bgaHighlightNets` 函数之后、`/* ---------------- Task 10 / 13：设计规则（过孔）` 注释之前插入：

```js
/* ---------------- 0.4.1：点击冲突定位到画布 ----------------
 * 高亮这颗球所在的网络，并把视图缩放到以它为中心的窗口。
 * 返回 true = 定位成功（弹窗据此收起）；false = 只提示，不动视图。
 * 永不抛：平台接口缺失或同步抛都只吞掉。 */
function bgaLocateConflict(arg) {
  var st = bgaState();
  var number = (arg && arg.number !== undefined && arg.number !== null) ? String(arg.number) : '';
  if (!st.component || !st.pads.length) {
    bgaToast('请先选择器件', 'warn');
    return false;
  }
  if (number === '*') {
    bgaToast('计划级冲突没有可定位的球', 'info');
    return false;
  }
  var pad = null;
  for (var i = 0; i < st.pads.length; i++) {
    if (String(st.pads[i].number) === number) { pad = st.pads[i]; break; }
  }
  if (!pad) {
    bgaToast('找不到球 ' + number, 'warn');
    return false;
  }
  var net = (typeof pad.net === 'string') ? pad.net : '';
  if (net && eda.pcb_Net && typeof eda.pcb_Net.highlightNet === 'function') {
    try { eda.pcb_Net.highlightNet(net); } catch (e) { /* 高亮失败不影响定位 */ }
  }
  var pitch = (st.array && st.array.ok && typeof st.array.pitch === 'number') ? st.array.pitch : 0.8;
  var half = pitch * 20;
  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  try {
    if (eda.dmt_EditorControl && typeof eda.dmt_EditorControl.zoomToRegion === 'function') {
      eda.dmt_EditorControl.zoomToRegion(toMil(pad.x - half), toMil(pad.x + half),
        toMil(pad.y - half), toMil(pad.y + half));
    } else if (eda.pcb_Document && typeof eda.pcb_Document.navigateToRegion === 'function') {
      eda.pcb_Document.navigateToRegion(toMil(pad.x - half), toMil(pad.x + half),
        toMil(pad.y - half), toMil(pad.y + half));
    }
  } catch (e2) { /* 视图移动失败不影响高亮 */ }
  bgaToast(net ? '已定位到球 ' + number + '（网络 ' + net + '）' : '已定位到球 ' + number, 'info');
  return true;
}
```

3b. `bgaInstallActions` 里，把

```js
    recommend: bgaRecommendParams,
```

替换为

```js
    recommend: bgaRecommendParams,
    locate: bgaLocateConflict,
```

- [ ] **Step 4: 打包并跑测试确认通过**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: PASS，最后一行 `106 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/entry.test.js
git commit -m "feat(entry): 新增 locate 动作——点击冲突高亮网络并把视图移到该球（跨窗口改动，用户要求算法窗口代改）"
```

---

### Task 2: 弹窗：统计行下移与冲突点击

**Files:**
- Modify: `iframe/fanout.html`（CSS、顶栏 HTML、元素表、`call`、`draw`、`renderConflicts`、`render`、画布事件）
- Test: `test/entry.test.js`（1 条结构断言）、`.superpowers/sdd/conflict-locate-iframe-smoke.cjs`（冒烟，不进提交）

**Interfaces:**
- Consumes: `actions.locate`（Task 1）、既有的 `collapseDialog()`、`draw()` 的坐标变换。
- Produces: `#stats` 元素（`el.stats`）；`call(name, arg)` 现在返回动作自己的返回值。

- [ ] **Step 1: 写失败测试**

1a. 创建 `.superpowers/sdd/conflict-locate-iframe-smoke.cjs`：

```js
'use strict';
/* 0.4.1 冒烟：统计行下移 + 点击冲突定位。用极简 DOM 桩在 Node 里跑 iframe/fanout.html 的内联脚本。
 *   1) 没有器件时 #stats 隐藏，有器件时显示；
 *   2) 逐球冲突行可点：调 actions.locate 并收起（按钮文案变「展开 ▾」、resize 收到 52）；
 *   3) 计划级行不可点；
 *   4) 点画布上的红圈同样触发 locate；点在空白处不触发；
 *   5) locate 返回 false 时不收起。
 * 不提交（.superpowers 已 ignore）。运行：node .superpowers\sdd\conflict-locate-iframe-smoke.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'iframe', 'fanout.html'), 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { throw new Error('no <script> block'); }
['id="stats"', 'id="recBtn"', 'id="sDev"'].forEach(function (needle) {
  assert.ok(html.indexOf(needle) >= 0, 'HTML 缺少 ' + needle);
});

const ctx2d = {
  setTransform: function () {}, clearRect: function () {}, beginPath: function () {},
  arc: function () {}, fill: function () {}, stroke: function () {},
  moveTo: function () {}, lineTo: function () {}, save: function () {},
  restore: function () {}, translate: function () {}, rotate: function () {},
  fillRect: function () {}, strokeRect: function () {}, closePath: function () {},
  fillText: function () {}, setLineDash: function () {}, measureText: function () { return { width: 0 }; }
};

function makeEl(tag) {
  return {
    tagName: tag, children: [], className: '', style: {}, value: '', textContent: '',
    placeholder: '', step: '', checked: false, disabled: false, title: '', width: 0, height: 0,
    _html: '', _attrs: {}, _listeners: {},
    classList: { add: function () {}, remove: function () {}, contains: function () { return false; } },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); this.children = []; },
    addEventListener(n, f) { (this._listeners[n] = this._listeners[n] || []).push(f); },
    fire(n) { (this._listeners[n] || []).forEach(function (f) { f({ target: this }); }); },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this._attrs, n) ? this._attrs[n] : null; },
    setAttribute(n, v) { this._attrs[n] = String(v); },
    appendChild(c) { this.children.push(c); return c; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 400 }; },
    getContext() { return ctx2d; },
    parentElement: null
  };
}

const ids = {};
function el(id) {
  if (!ids[id]) { ids[id] = makeEl('div'); ids[id].id = id; }
  return ids[id];
}
ids.cv = el('cv');
ids.cv.parentElement = makeEl('div');

const document = {
  body: makeEl('body'),
  activeElement: null,
  getElementById: function (id) { return el(id); },
  createElement: function (tag) { return makeEl(tag); },
  querySelectorAll: function () { return []; }
};

const sandbox = {
  window: {
    parent: { _EXTAPI_SCRIPT_SPACES_: {} },
    devicePixelRatio: 1,
    addEventListener: function () {},
    console: console,
    innerHeight: 660
  },
  document: document,
  console: console,
  Date: Date, Math: Math, JSON: JSON, Object: Object, Array: Array,
  String: String, Number: Number, parseFloat: parseFloat, isFinite: isFinite,
  encodeURIComponent: encodeURIComponent, decodeURIComponent: decodeURIComponent,
  setTimeout: function () { return 0; },
  clearTimeout: function () {},
  setInterval: function (fn) { sandbox.__tick = fn; return 1; }
};
sandbox.globalThis = sandbox;

const UUID = '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b';
const calls = [];
const pads = [
  { number: 'A1', x: 0, y: 0, net: 'N1', r: 0.125 },
  { number: 'A2', x: 0.5, y: 0, net: 'N2', r: 0.125 }
];
const items = pads.map(function (p) {
  return {
    number: p.number, net: p.net, pad: { x: p.x, y: p.y },
    via: { x: p.x + 0.25, y: p.y + 0.25, r: 0.125, net: p.net },
    trace: { x1: p.x, y1: p.y, x2: p.x + 0.25, y2: p.y + 0.25, width: 0.15, net: p.net }
  };
});
const state = {
  phase: 'loaded',
  component: { primitiveId: 'comp_1', designator: 'U1' },
  pads: pads,
  array: { ok: true, cols: 2, rows: 1, pitch: 0.5 },
  plan: {
    items: items,
    conflicts: [
      { number: 'A1', kind: 'via-pad', gap: 0.05, required: 0.10, detail: 'via vs pad A2' },
      { number: 'A2', kind: 'trace-pad', gap: 0.04, required: 0.10, detail: 'trace vs pad A1' },
      { number: '*', kind: 'plan-gap', gap: 0.05, required: 0.10, detail: '相邻孔盘' }
    ],
    skipped: { power: 0, none: 0, deselected: 0 }
  },
  params: {
    viaDrill: 0.15, viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10,
    direction: 'ne', skipPower: true, skipNC: true, allowSkipConflict: false
  },
  paramsDirty: false,
  recommend: { ok: true, params: null, gaps: null, notes: [] },
  netClasses: { N1: 'signal', N2: 'signal' },
  allowedNets: { N1: true, N2: true },
  netsDirty: false,
  warning: null,
  vipNotes: [],
  viaRule: { ok: false },
  ruleCheck: null,
  error: null,
  revision: 1
};
state.actions = {
  pick: function () {}, setParams: function () {}, setNets: function () {},
  highlight: function () {}, apply: function () {}, undoLast: function () {},
  lowerRule: function () {}, resize: function (o) { calls.push('resize:' + o.height); },
  writeRule: function () {},
  recommend: function () {},
  // A1 定位成功；A2 模拟失败（返回 false）。
  locate: function (o) { calls.push('locate:' + o.number); return o.number === 'A1'; }
};
const eda = { __bgaFanout: state, __bgaFanoutAlive: 0 };
sandbox.window.parent._EXTAPI_SCRIPT_SPACES_[UUID] = { eda: eda };

vm.createContext(sandbox);
vm.runInContext(m[1], sandbox, { filename: 'fanout-inline.js' });

function rerender() { state.revision++; sandbox.__tick(); }
function rows() { return ids.conflicts.children; }

// 1) 统计行：有器件显示，没有器件隐藏
assert.strictEqual(ids.stats.style.display, '', '有器件时 #stats 应显示');
state.component = null;
rerender();
assert.strictEqual(ids.stats.style.display, 'none', '没有器件时 #stats 应隐藏');
state.component = { primitiveId: 'comp_1', designator: 'U1' };
rerender();
assert.strictEqual(ids.stats.style.display, '', '重新选中器件后 #stats 应显示');

// 2) 逐球冲突行可点：locate + 收起
assert.strictEqual(rows().length, 3, '冲突行数 ' + rows().length);
assert.strictEqual(rows()[0].style.cursor, 'pointer');
assert.strictEqual(rows()[0].title, '点击在画布上定位并高亮');
calls.length = 0;
rows()[0].fire('click');
assert.deepStrictEqual(calls, ['locate:A1', 'resize:52'], JSON.stringify(calls));
assert.strictEqual(ids.collapseBtn.textContent, '展开 ▾');

// 3) 计划级行不可点
assert.strictEqual(rows()[2].style.cursor, '');
assert.ok(!rows()[2]._listeners.click, '计划级行不该有点击监听');

// 4) 画布：点红圈触发 locate；点空白处不触发
calls.length = 0;
ids.cv._listeners.click[0]({ clientX: 26, clientY: 200 });
assert.deepStrictEqual(calls, ['locate:A1', 'resize:52'], JSON.stringify(calls));
calls.length = 0;
ids.cv._listeners.click[0]({ clientX: 300, clientY: 380 });
assert.deepStrictEqual(calls, [], '点在空白处不该触发 locate');

// 5) locate 返回 false：不收起
ids.collapseBtn.textContent = '收起 ▴';
calls.length = 0;
rows()[1].fire('click');
assert.deepStrictEqual(calls, ['locate:A2'], JSON.stringify(calls));
assert.strictEqual(ids.collapseBtn.textContent, '收起 ▴');

console.log('conflict-locate iframe smoke ok');
```

1b. 在 `test/entry.test.js` 的 `main()` 末尾 `console.log('\n' + passed + ' passed');` 之前插入：

```js
  await test('弹窗侧（0.4.1）：统计行 #stats 在顶栏之后，顶栏里不再有统计项', function () {
    const html = fs.readFileSync(path.join(ROOT, 'iframe', 'fanout.html'), 'utf8');
    const barStart = html.indexOf('<div id="bar">');
    const barEnd = html.indexOf('</div>', barStart);
    const statsAt = html.indexOf('<div id="stats">');
    assert.ok(barStart >= 0 && statsAt > barEnd, '#stats 必须在 #bar 之后');
    const bar = html.slice(barStart, barEnd);
    assert.strictEqual(bar.indexOf('id="sDev"'), -1, '顶栏里还有统计项');
    ['sDev', 'sPitch', 'sSrc', 'sSig', 'sPwr', 'sVia', 'sCon'].forEach(function (id) {
      assert.ok(html.indexOf('id="' + id + '"') > statsAt, id + ' 不在 #stats 里');
    });
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run:
```
node .superpowers\sdd\conflict-locate-iframe-smoke.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: 冒烟 FAIL（`AssertionError: HTML 缺少 id="stats"`）；entry 套件 FAIL（`#stats 必须在 #bar 之后`），退出码 1。

- [ ] **Step 3: 实现**

3a. CSS：把

```css
  #bar .stat { color: rgba(255, 255, 255, .82); font-size: 12px; flex: none; }
  #bar .stat b { color: #ffffff; font-weight: 600; }
```

替换为

```css
  /* 0.4.1：统计项从顶栏挪到下面这一行。顶栏只留标题与按钮，820px 下不再截断。 */
  #stats { display: flex; gap: 12px; align-items: center; height: 30px; flex: none; padding: 0 10px; background: #f6f8fa; border-bottom: 1px solid #d0d7de; color: #57606a; font-size: 12px; white-space: nowrap; overflow: hidden; }
  #stats .stat { flex: none; }
  #stats .stat b { color: #1f2328; font-weight: 600; font-variant-numeric: tabular-nums; }
```

3b. 收起规则：把

```css
  body.collapsed #main, body.collapsed #conflicts, body.collapsed #err { display: none !important; }
```

替换为

```css
  body.collapsed #main, body.collapsed #conflicts, body.collapsed #err, body.collapsed #stats { display: none !important; }
```

3c. 顶栏与统计行的 HTML：把

```html
  <div id="bar">
    <span id="barTitle">BGA 自动扇出</span>
    <span class="barDiv" aria-hidden="true"></span>
    <span class="stat">器件 <b id="sDev">—</b></span>
    <span class="stat">间距 <b id="sPitch">—</b></span>
    <span class="stat">参数 <b id="sSrc">—</b></span>
    <span class="stat">信号球 <b id="sSig">0</b></span>
    <span class="stat">电源地 <b id="sPwr">0</b></span>
    <span class="stat">计划孔 <b id="sVia">0</b></span>
    <span class="stat">冲突 <b id="sCon">0</b></span>
    <span style="flex:1"></span>
    <button id="hlBtn" disabled title="高亮将扇出的网络">高亮网络</button>
    <button id="pickBtn">选择器件</button>
    <button id="applyBtn" disabled>应用</button>
    <button id="undoBtn" disabled title="撤销本次扇出">撤销</button>
    <button id="collapseBtn" title="收起，只保留顶栏">收起 ▴</button>
  </div>
```

替换为

```html
  <div id="bar">
    <span id="barTitle">BGA 自动扇出</span>
    <span style="flex:1"></span>
    <button id="hlBtn" disabled title="高亮将扇出的网络">高亮网络</button>
    <button id="pickBtn">选择器件</button>
    <button id="applyBtn" disabled>应用</button>
    <button id="undoBtn" disabled title="撤销本次扇出">撤销</button>
    <button id="collapseBtn" title="收起，只保留顶栏">收起 ▴</button>
  </div>
  <div id="stats">
    <span class="stat">器件 <b id="sDev">—</b></span>
    <span class="stat">间距 <b id="sPitch">—</b></span>
    <span class="stat">参数 <b id="sSrc">—</b></span>
    <span class="stat">信号球 <b id="sSig">0</b></span>
    <span class="stat">电源地 <b id="sPwr">0</b></span>
    <span class="stat">计划孔 <b id="sVia">0</b></span>
    <span class="stat">冲突 <b id="sCon">0</b></span>
  </div>
```

3d. 元素表：把

```js
   'ruleBox', 'recBtn',
```

替换为

```js
   'ruleBox', 'recBtn', 'stats',
```

3e. `call` 返回动作的返回值：把

```js
    try {
      st.actions[name](arg);
      return true;
    } catch (e) {
```

替换为

```js
    try {
      return st.actions[name](arg);
    } catch (e) {
```

3f. `draw` 记录最近一次的坐标变换：在 `/* ---------------- 预览画布 ---------------- */` 之后、`function draw(st) {` 之前加一行

```js
  var lastView = null;   // draw() 最近一次的坐标变换，点击命中要用
```

并把

```js
    ctx.clearRect(0, 0, w, h);
    if (!st || !st.pads || !st.pads.length) { return; }
```

替换为

```js
    ctx.clearRect(0, 0, w, h);
    lastView = null;   // 没有可点的视图时，冲突球也点不中
    if (!st || !st.pads || !st.pads.length) { return; }
```

再把

```js
    var badge = Math.max(1.1, (st.pads[0].r || 0.195) * s);
```

替换为

```js
    var badge = Math.max(1.1, (st.pads[0].r || 0.195) * s);
    lastView = { s: s, ox: ox, oy: oy, minX: minX, minY: minY, h: h, badge: badge };
```

3g. 冲突列表行可点：把

```js
    plan.conflicts.slice(0, 40).forEach(function (c) {
      // 计划级冲突没有球号：'*' 显示成"全部"，类型列显示"计划级"。
      var who = c.number === '*' ? '全部' : ('球 ' + c.number);
      var kind = c.kind === 'plan-gap' ? '计划级' : c.kind;
      line(who + ' · ' + kind + ' · 实测 ' + unitFormat(c.gap, unit) +
           ' / 要求 ' + unitFormat(c.required, unit) +
           (c.detail ? ' · ' + c.detail : ''));
    });
```

替换为

```js
    plan.conflicts.slice(0, 40).forEach(function (c) {
      // 计划级冲突没有球号：'*' 显示成"全部"，类型列显示"计划级"。
      var who = c.number === '*' ? '全部' : ('球 ' + c.number);
      var kind = c.kind === 'plan-gap' ? '计划级' : c.kind;
      var row = line(who + ' · ' + kind + ' · 实测 ' + unitFormat(c.gap, unit) +
           ' / 要求 ' + unitFormat(c.required, unit) +
           (c.detail ? ' · ' + c.detail : ''));
      if (c.number !== '*') {
        row.style.cursor = 'pointer';
        row.title = '点击在画布上定位并高亮';
        row.addEventListener('click', function () { locateConflict(String(c.number)); });
      }
    });
```

3h. 统计行按有无器件显示：把

```js
    var comp = st.component || null;
    var params = st.params || {};
```

替换为

```js
    var comp = st.component || null;
    el.stats.style.display = comp ? '' : 'none';
    var params = st.params || {};
```

3i. 画布点击与悬停：在 `/* ---------------- 统计条 / 冲突列表 / 主渲染 ---------------- */` 之前插入

```js
  /* ---------------- 点击冲突定位（0.4.1） ----------------
   * 预览画布上的红圈与底部冲突列表里的逐球冲突行都可以点：高亮这颗球的网络、
   * 把视图移过去，然后收起弹窗。计划级冲突（'*'）没有可定位的球，不可点。 */
  function conflictBallAt(st, mx, my) {
    if (!lastView || !st || !st.plan || !st.plan.conflicts || !st.pads) { return null; }
    var seen = {};
    var best = null;
    var bestD = Infinity;
    var radius = Math.max(lastView.badge + 4, 10);
    for (var i = 0; i < st.plan.conflicts.length; i++) {
      var num = String(st.plan.conflicts[i].number);
      if (num === '*' || seen[num]) { continue; }
      seen[num] = true;
      for (var j = 0; j < st.pads.length; j++) {
        var p = st.pads[j];
        if (String(p.number) !== num) { continue; }
        var sx = lastView.ox + (p.x - lastView.minX) * lastView.s;
        var sy = lastView.h - (lastView.oy + (p.y - lastView.minY) * lastView.s);
        var dx = sx - mx;
        var dy = sy - my;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d <= radius && d < bestD) { bestD = d; best = num; }
        break;
      }
    }
    return best;
  }

  function locateConflict(number) {
    if (!number) { return; }
    if (call('locate', { number: number })) { collapseDialog(); }
  }

  function canvasEventPos(ev) {
    var rect = el.cv.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  el.cv.addEventListener('click', function (ev) {
    var pos = canvasEventPos(ev);
    var num = conflictBallAt(state(), pos.x, pos.y);
    if (num) { locateConflict(num); }
  });
  el.cv.addEventListener('mousemove', function (ev) {
    var pos = canvasEventPos(ev);
    el.cv.style.cursor = conflictBallAt(state(), pos.x, pos.y) ? 'pointer' : '';
  });
  el.cv.addEventListener('mouseleave', function () { el.cv.style.cursor = ''; });
```

- [ ] **Step 4: 跑测试确认通过**

Run:
```
node .superpowers\sdd\conflict-locate-iframe-smoke.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: 冒烟输出 `conflict-locate iframe smoke ok`；entry 套件最后一行 `107 passed`；退出码均为 0。

- [ ] **Step 5: 提交**

```bash
git add iframe/fanout.html test/entry.test.js
git commit -m "feat(ui): 统计行下移并在选中器件后才显示，冲突可点定位并自动收起（跨窗口改动，用户要求算法窗口代改）"
```

---

### Task 3: 版本 0.4.1、README、全量回归

**Files:**
- Modify: `extension.json`、`src/entry.js`、`README.md`

**Interfaces:**
- Consumes: Task 1–2。
- Produces: 可导入的 `dist/bga-fanout-<时间戳>.eext`。

- [ ] **Step 1: 版本号**

`extension.json`：把

```json
  "version": "0.4.0",
```

替换为

```json
  "version": "0.4.1",
```

`src/entry.js`：把

```js
  version: '0.4.0',
```

替换为

```js
  version: '0.4.1',
```

- [ ] **Step 2: README**

把

```markdown
node test\entry.test.js       # 100 条：拾取、读板、参数、推荐、写入、撤销（fake eda）
```

替换为

```markdown
node test\entry.test.js       # 107 条：拾取、读板、参数、推荐、写入、撤销、冲突定位（fake eda）
```

把

```markdown
| 冲突表 | 每条冲突的球号、类型、实测间隙与要求值 |
```

替换为

```markdown
| 冲突表 | 每条冲突的球号、类型、实测间隙与要求值；点击逐球冲突会在画布上高亮并定位，弹窗自动收起 |
```

- [ ] **Step 3: 全量回归**

Run:
```
node test\geometry.test.js
node test\rule.test.js
node test\units.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
node .superpowers\sdd\conflict-locate-iframe-smoke.cjs
node --check src\entry.js
node --check js\index.js
```
Expected: `60 passed` / `14 passed` / `13 passed` / `107 passed` / `conflict-locate iframe smoke ok`，两个 `--check` 无输出，退出码全为 0。

- [ ] **Step 4: 提交**

```bash
git add extension.json src/entry.js README.md
git commit -m "chore: 版本 0.4.1，README 同步冲突定位（跨窗口改动，用户要求算法窗口代改）"
```

- [ ] **Step 5: 确认工作区干净**

Run: `git status --short`
Expected: 无输出（`js/`、`dist/`、`.superpowers/` 被忽略）。
