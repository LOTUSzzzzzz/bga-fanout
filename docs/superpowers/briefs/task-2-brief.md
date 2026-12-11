# BGA 自动扇出插件 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个嘉立创EDA专业版扩展，对选中的规则方阵 BGA（首验 0.8 mm pitch）生成"每球一孔"的对角狗骨扇出，先弹窗预览、确认后才写入图元。

**Architecture:** 沙箱入口 `src/entry.js` 负责读板/拾取/写图元；纯几何逻辑独立成 `src/geometry.js`（不引用 `eda`，可 Node 单测）；`pack.ps1` 把两者拼成 `js/index.js` 再打包成 `.eext`。弹窗 `iframe/fanout.html` 只做预览与调参，通过 `window.parent._EXTAPI_SCRIPT_SPACES_[uuid].eda.__bgaFanout` 读写沙箱状态。

**Tech Stack:** 纯 ES5 风格 JS（客户端沙箱直接 eval，无构建器、无 import）、Node `assert` 单测、PowerShell 打包脚本、HTML+Canvas。


## Global Constraints

- 坐标单位：**PCB 数据单位 = mil**（官方 `SYS_Unit` 备注明确写入；实测 BGA 焊盘 `15.3543` 对应 0.39 mm）。入口层统一转 mm：`mm = mil * 0.0254`，或直接用 `eda.sys_Unit.milToMm(v)`。
- 沙箱内**禁止** `document` / `window` / `fetch` / `eval` / `Function` / `localStorage`；一切走 `eda.*`。
- 入口文件必须**可重入**：顶层只放常量与函数声明，不放副作用（每次触发都会重新执行整个文件）。
- 菜单 `registerFn` 格式：`<uuid>.<函数名>`。
- 扩展 uuid 固定为 `7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b`，所有文件引用同一值。
- 弹窗 id 固定 `bgaFanout`（不得含 `.`、空格、`|`、`/`、`\`、`#`、`@`）。
- 图元写入顺序：先过孔后走线；任一失败只记录不中断。
- 所有几何计算使用 mm；只在调用 `eda` 写图元时转回 mil。
- v1 只支持 0.8 mm pitch 规则方阵；其他情况必须明确拒绝，不静默降级。
- 提交约定：每个任务末尾一次 `git commit`，信息用中文，形如 `feat: ...` / `test: ...`。


## File Structure

```
bga-fanout/
├─ extension.json          # 清单：uuid/菜单/激活事件
├─ pack.ps1                # 拼接 + 打 .eext
├─ src/
│  ├─ geometry.js          # 纯几何：阵列识别、网络分类、孔位、冲突判定
│  └─ entry.js             # 沙箱入口：菜单、拾取、读板、预览调用、写图元
├─ iframe/fanout.html      # 预览 + 参数面板
├─ locales/zh-Hans.json
├─ test/geometry.test.js   # Node 单测（无第三方依赖）
├─ js/index.js             # 产物（pack.ps1 生成，不手改，不进 git）
├─ dist/                   # 产物 .eext（不进 git）
└─ README.md
```

职责边界：
- `geometry.js`：输入是普通 JS 数组（mm），输出是计划和冲突表。**不知道 `eda` 存在**。
- `entry.js`：唯一接触 `eda` 的文件。读 → 调 geometry → 写。
- `fanout.html`：唯一接触 DOM 的文件。不直接调 `eda` 的图元接口，只读写共享状态。

---


---

### Task 2: 纯几何 - 阵列识别

**Files:**
- Create: `src/geometry.js`
- Create: `test/geometry.test.js`

**Interfaces:**
- Consumes: 无
- Produces:
  - `geoClusters(values: number[], tol: number): number[]`
  - `geoMedianStep(centers: number[]): number`
  - `geoDetectArray(pads: {x:number,y:number}[], opts?: {minPads?:number, clusterTolerance?:number}): {ok:boolean, reason?:string, cols?:number, rows?:number, pitch?:number, pitchX?:number, pitchY?:number, occupancy?:number, slots?:number, warn?:string|null}`

- [ ] **Step 1: 写失败测试**

`test/geometry.test.js`：

```js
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

test('缺 1 球仍识别，并给出 depopulated 警告', () => {
  const pads = makeGrid(29, 33, 0.8);
  pads.pop();
  pads.pop();
  pads.pop();
  const r = g.geoDetectArray(pads);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.warn, 'depopulated');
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

console.log('\n' + passed + ' passed');
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node test/geometry.test.js`

Expected: `Error: Cannot find module '../src/geometry.js'`

- [ ] **Step 3: 写最小实现**

`src/geometry.js`：

```js
/* geometry.js - BGA 扇出纯几何逻辑
 * 不引用 eda；所有输入输出长度单位统一为 mm。
 * 末尾的 module.exports 仅用于 Node 单测，沙箱里 module 未定义不执行。
 */
'use strict';

var GEO_DIRS = {
  ne: { x: 1, y: 1 },
  nw: { x: -1, y: 1 },
  se: { x: 1, y: -1 },
  sw: { x: -1, y: -1 }
};

function geoClusters(values, tol) {
  var sorted = values.slice().sort(function (a, b) { return a - b; });
  var out = [];
  for (var i = 0; i < sorted.length; i++) {
    if (!out.length || sorted[i] - out[out.length - 1] > tol) {
      out.push(sorted[i]);
    }
  }
  return out;
}

function geoMedianStep(centers) {
  if (!centers || centers.length < 2) { return 0; }
  var ds = [];
  for (var i = 1; i < centers.length; i++) { ds.push(centers[i] - centers[i - 1]); }
  ds.sort(function (a, b) { return a - b; });
  var mid = Math.floor(ds.length / 2);
  return ds.length % 2 === 1 ? ds[mid] : (ds[mid - 1] + ds[mid]) / 2;
}

function geoDetectArray(pads, opts) {
  opts = opts || {};
  var minPads = opts.minPads || 40;
  if (!pads || pads.length < minPads) {
    return { ok: false, reason: 'too-few-pads', count: pads ? pads.length : 0, minPads: minPads };
  }
  var tol = opts.clusterTolerance || 0.05;
  var xs = geoClusters(pads.map(function (p) { return p.x; }), tol);
  var ys = geoClusters(pads.map(function (p) { return p.y; }), tol);
  var pitchX = geoMedianStep(xs);
  var pitchY = geoMedianStep(ys);
  if (!(pitchX > 0) || !(pitchY > 0)) {
    return { ok: false, reason: 'no-grid', cols: xs.length, rows: ys.length };
  }
  if (Math.abs(pitchX - pitchY) / Math.max(pitchX, pitchY) > 0.01) {
    return { ok: false, reason: 'not-square', pitchX: pitchX, pitchY: pitchY };
  }
  var cols = xs.length;
  var rows = ys.length;
  var slots = cols * rows;
  var occupancy = pads.length / slots;
  return {
    ok: true,
    cols: cols,
    rows: rows,
    pitchX: pitchX,
    pitchY: pitchY,
    pitch: (pitchX + pitchY) / 2,
    slots: slots,
    occupancy: occupancy,
    warn: occupancy < 0.95 ? 'depopulated' : null
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GEO_DIRS: GEO_DIRS,
    geoClusters: geoClusters,
    geoMedianStep: geoMedianStep,
    geoDetectArray: geoDetectArray
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node test/geometry.test.js`

Expected: 4 行 `ok - ...` + `4 passed`

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -m "feat(geo): 阵列识别"
```

---

