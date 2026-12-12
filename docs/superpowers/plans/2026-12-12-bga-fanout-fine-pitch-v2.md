# 0.65 / 0.5 mm pitch 狗骨支持 · 算法窗口实施计划（v2）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `src/geometry.js` 里补齐 0.65 / 0.5 mm pitch 的狗骨几何：按 pitch 与焊盘给出推荐参数、算出计划孔之间的均匀间隙并作为计划级冲突报出，并提供入口层接线要用的纯函数。0.8 mm pitch 的行为不变。

**Architecture:** 所有新逻辑都是不引用 `eda` 的纯函数，落在算法窗口自有的 `src/geometry.js`，测试落在 `test/geometry.test.js`。`src/entry.js`、`iframe/fanout.html`、`README.md`、`extension.json` 归 UI 窗口所有，本计划一个字节都不碰；UI 窗口的接线清单见 `docs/superpowers/briefs/2026-12-12-fine-pitch-ui-wiring-brief.md`。

**Tech Stack:** 纯 ES5 风格 JavaScript（客户端沙箱直接 eval）；测试为纯 Node（`assert`），无第三方依赖；打包用 `pack.ps1`（PowerShell）。

**Spec:** `docs/superpowers/specs/2026-12-12-bga-fanout-fine-pitch-design.md`

## 与 v1 计划的关系

`docs/superpowers/plans/2026-12-12-bga-fanout-fine-pitch.md`（下称 v1）写于 `CONTRIBUTING.md` 之前，按"一个窗口做完全部"组织：Task 4–8 要改 `src/entry.js`、`iframe/fanout.html`、`README.md`、`extension.json`，这些文件归 UI 窗口。v2 按文件所有权重切：

| v1 | v2 |
|---|---|
| Task 1–3（`geometry.js` + `geometry.test.js`） | Task 1–3，代码不变 |
| Task 4–6 里属于"纯逻辑"的部分 | Task 4：抽成 `geometry.js` 里的纯函数 |
| Task 4–8 里属于"接线 / 界面 / 版本"的部分 | 移到 UI 窗口的接线清单（brief） |

v1 的代码片段仍然是对的，但不建议照着执行：它会让两个窗口同时改 `src/entry.js`。

## 与规格的差异

- 规格 §5.4 / §5.6 里的 `bgaApplyRecommend`、`bgaRuleHoleCeiling` 改为 `geometry.js` 里的 `geoApplyRecommend`、`geoRuleHoleCeiling`；行为不变。
- 规格 §8.3 写"在 `test/rule.test.js` 测孔径上限"，v2 改为在 `test/geometry.test.js` 测（纯函数已移到 `geometry.js`），`test/rule.test.js` 不改。
- 版本号由 UI 窗口在接线时统一升（`CONTRIBUTING.md` §5），本计划不改 `extension.json` 与 `BGA.version`。

## Global Constraints

- **分支**：待在 `main`，不切分支（`CONTRIBUTING.md` §1）。本计划的所有提交直接落在 `main`。
- **禁止 `git add -A` / `git add .`**：每个任务只 add 自己改的两个文件；提交前先 `git status`，确认里面没有别人的文件（`CONTRIBUTING.md` §2）。
- **只改自己的文件**：本计划只允许修改 `src/geometry.js` 与 `test/geometry.test.js`。`src/entry.js`、`iframe/fanout.html`、`README.md`、`extension.json` 归 UI 窗口；`pack.ps1` 共同只读。
- **不改版本号**（`CONTRIBUTING.md` §5）。
- 测试只有四条命令，退出码 0 才算通过：`node test\geometry.test.js`、`node test\rule.test.js`、`node test\units.test.js`、`node test\entry.test.js`。
- `test/entry.test.js` 优先读 `js/index.js`（打包产物），跑之前先 `powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1`；打包后第一行应为 `bundle: js/index.js (packed bundle)`。
- `src/geometry.js` 不引用 `eda`；长度单位一律 mm；只用 ES5 写法（`var`、`function`）。
- 注释用中文，写"为什么"。
- 提交信息沿用仓库风格，跨窗口影响要点明：`feat(geo): …（UI 窗口接线见 brief）`。
- **本计划不包含 0.5 mm 夹具与真机验收**（规格 §8.5、§8.6、§9），那是独立的一份计划。
- 基线（`main`，v0.3.3，2026-12-12，已实测）：geometry 33 passed、rule 14 passed、units 13 passed、entry 88 passed。

## File Structure

```
bga-fanout/
├─ src/
│  ├─ geometry.js          # 纯函数：阵列识别、网络分类、孔位与冲突、推荐参数、接线用纯函数（本计划改）
│  └─ entry.js             # 沙箱入口（UI 窗口所有，本计划不改）
├─ iframe/fanout.html      # 弹窗（UI 窗口所有，本计划不改）
├─ test/
│  ├─ geometry.test.js     # 算法单测（本计划改）
│  ├─ entry.test.js        # 入口单测（UI 窗口所有，本计划不改）
│  ├─ rule.test.js         # 规则纯函数单测（本计划不改）
│  └─ units.test.js
├─ docs/superpowers/
│  ├─ specs/2026-12-12-bga-fanout-fine-pitch-design.md      # 规格
│  ├─ plans/2026-12-12-bga-fanout-fine-pitch-v2.md          # 本计划
│  └─ briefs/2026-12-12-fine-pitch-ui-wiring-brief.md       # UI 窗口接线清单
├─ js/index.js             # 产物（pack.ps1 生成，不进 git）
└─ dist/                   # 产物 .eext（不进 git）
```

---

### Task 1: `geoDogBoneFit` —— 狗骨的均匀间隙

**Files:**
- Modify: `src/geometry.js`（在 `geoViaFitsPad` 之后、`geoPlan` 之前插入；`module.exports` 增加一项）
- Test: `test/geometry.test.js`（在末尾 `console.log('\n' + passed + ' passed');` 之前插入）

**Interfaces:**
- Consumes: 无（纯函数）。
- Produces: `geoDogBoneFit(pitch, padDia, viaPad, trackWidth, clearance) -> { ok, gaps, limiting, shortfalls } | null`
  - `gaps`: `{ padToVia, padToTrack, viaToTrack, trackToTrack, viaToVia }`（mm）。
  - `shortfalls`: `[{ key, pair, gap }]`，`pair` 是中文短语，`key` 是 `gaps` 的键，按 `gap` 升序。
  - 任何一个入参不是有限正数时返回 `null`。

- [ ] **Step 1: 写失败测试**

在 `test/geometry.test.js` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入：

```js
console.log('\ngeoDogBoneFit');

test('0.8mm 默认参数：五项间隙数值正确，ok，最紧的是焊盘到孔盘', () => {
  const r = g.geoDogBoneFit(0.8, 0.39, 0.4, 0.15, 0.15);
  assert.ok(r);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.gaps.padToVia - 0.170685) < 1e-5);
  assert.ok(Math.abs(r.gaps.padToTrack - 0.295685) < 1e-5);
  assert.ok(Math.abs(r.gaps.viaToTrack - 0.290685) < 1e-5);
  assert.ok(Math.abs(r.gaps.trackToTrack - 0.415685) < 1e-5);
  assert.ok(Math.abs(r.gaps.viaToVia - 0.4) < 1e-9);
  assert.strictEqual(r.limiting, 'padToVia');
  assert.strictEqual(r.shortfalls.length, 0);
});

test('0.5mm / 0.25 焊盘 / 0.25 孔盘 / 0.10 间距：可行，焊盘到孔盘 0.1036', () => {
  const r = g.geoDogBoneFit(0.5, 0.25, 0.25, 0.15, 0.10);
  assert.strictEqual(r.ok, true);
  assert.ok(Math.abs(r.gaps.padToVia - 0.103553) < 1e-5);
  assert.strictEqual(r.limiting, 'padToVia');
});

test('0.4mm / 0.20 焊盘 / 0.25 孔盘：焊盘到孔盘与孔盘到线都不达标', () => {
  const r = g.geoDogBoneFit(0.4, 0.2, 0.25, 0.15, 0.10);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.shortfalls.map((s) => s.pair), ['焊盘到孔盘', '孔盘到线']);
});

test('非法入参返回 null', () => {
  assert.strictEqual(g.geoDogBoneFit(NaN, 0.39, 0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit(0.8, 0, 0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit(0.8, 0.39, -0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit('0.8', 0.39, 0.4, 0.15, 0.15), null);
  assert.strictEqual(g.geoDogBoneFit(0.8, 0.39, 0.4, 0.15, undefined), null);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL，`TypeError: g.geoDogBoneFit is not a function`，退出码 1。

- [ ] **Step 3: 实现**

在 `src/geometry.js` 的 `geoViaFitsPad` 函数之后、`function geoPlan` 之前插入：

```js
/* ---------------- 狗骨几何（0.4.0：0.65 / 0.5 mm pitch） ----------------
 * 同一方向扇出时，阵列里每一对相邻图元的关系完全一样，所以"焊盘到孔盘"这类间隙
 * 算一次就代表全部球，不需要两两比较。记号：p = pitch，r_pad = 焊盘半径，
 * r_via = 孔盘半径，w = 线宽。
 */
var GEO_GAP_PAIRS = {
  padToVia: '焊盘到孔盘',
  padToTrack: '焊盘到线',
  viaToTrack: '孔盘到线',
  trackToTrack: '线到线',
  viaToVia: '相邻孔盘'
};

function geoDogBoneFit(pitch, padDia, viaPad, trackWidth, clearance) {
  var nums = [pitch, padDia, viaPad, trackWidth, clearance];
  var i;
  for (i = 0; i < nums.length; i++) {
    // 任何一个不是有限正数就不猜：返回 null，让调用方明确知道"算不出来"。
    if (typeof nums[i] !== 'number' || !isFinite(nums[i]) || nums[i] <= 0) { return null; }
  }
  var diag = pitch / Math.SQRT2;
  var gaps = {
    padToVia: diag - padDia / 2 - viaPad / 2,
    padToTrack: diag - padDia / 2 - trackWidth / 2,
    viaToTrack: diag - viaPad / 2 - trackWidth / 2,
    trackToTrack: diag - trackWidth,
    viaToVia: pitch - viaPad
  };
  var limiting = null;
  var shortfalls = [];
  for (var k in gaps) {
    if (!Object.prototype.hasOwnProperty.call(gaps, k)) { continue; }
    if (limiting === null || gaps[k] < gaps[limiting]) { limiting = k; }
    if (gaps[k] < clearance) {
      shortfalls.push({ key: k, pair: GEO_GAP_PAIRS[k], gap: gaps[k] });
    }
  }
  shortfalls.sort(function (a, b) { return a.gap - b.gap; });
  return { ok: shortfalls.length === 0, gaps: gaps, limiting: limiting, shortfalls: shortfalls };
}
```

在 `module.exports` 对象里，`geoViaFitsPad: geoViaFitsPad,` 之后加一行：

```js
    geoDogBoneFit: geoDogBoneFit,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: PASS，最后一行 `37 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -m "feat(geo): 新增 geoDogBoneFit，一次算出狗骨的五项均匀间隙"
```

---

### Task 2: `geoRecommend` —— 按 pitch 与焊盘给推荐参数

**Files:**
- Modify: `src/geometry.js`（在 `geoDogBoneFit` 之后插入；`module.exports` 增加一项）
- Test: `test/geometry.test.js`

**Interfaces:**
- Consumes: `geoDogBoneFit`（Task 1）。
- Produces: `geoRecommend(pitch, padDia) -> { ok, params, gaps, notes }`
  - `params`: `{ direction: 'ne', viaDiameter, viaDrill, trackWidth, clearance }` 或 `null`。
  - `gaps`: 命中那组参数的 `geoDogBoneFit().gaps` 或 `null`。
  - `notes`: `string[]`；无解时含"这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）"。

- [ ] **Step 1: 写失败测试**

在 `test/geometry.test.js` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入：

```js
console.log('\ngeoRecommend');

test('0.8mm / 0.39 焊盘：推荐值与现行默认逐项相同', () => {
  const r = g.geoRecommend(0.8, 0.39);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, {
    direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15
  });
});

test('0.65mm / 0.35 焊盘：0.35/0.2 孔、间距 0.10', () => {
  const r = g.geoRecommend(0.65, 0.35);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, {
    direction: 'ne', viaDiameter: 0.35, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.10
  });
});

test('0.5mm / 0.25 焊盘：0.25/0.15 孔、间距 0.10', () => {
  const r = g.geoRecommend(0.5, 0.25);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.params, {
    direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10
  });
  assert.ok(Math.abs(r.gaps.padToVia - 0.103553) < 1e-5);
});

test('0.4mm / 0.20 焊盘：无解，提示需要盘中孔', () => {
  const r = g.geoRecommend(0.4, 0.2);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.params, null);
  assert.strictEqual(r.gaps, null);
  assert.ok(r.notes.some((n) => n.indexOf('盘中孔') >= 0));
});

test('非法入参：无解且给出原因', () => {
  const a = g.geoRecommend(0, 0.39);
  assert.strictEqual(a.ok, false);
  assert.ok(a.notes.length > 0);
  assert.strictEqual(g.geoRecommend(0.8, NaN).ok, false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL，`TypeError: g.geoRecommend is not a function`，退出码 1。

- [ ] **Step 3: 实现**

在 `src/geometry.js` 的 `geoDogBoneFit` 之后插入：

```js
/* 推荐参数：按"过孔从大到小、间距从大到小、线宽从大到小"找第一组五项全部达标的。
 * 候选表是固定的，不做连续搜索：推荐值必须可复现、可写进文档。
 * 0.8mm / 0.39 焊盘命中的第一组就是现行默认值，所以老用户的行为不变。 */
var GEO_VIA_CANDIDATES = [
  { pad: 0.4, hole: 0.2 },
  { pad: 0.35, hole: 0.2 },
  { pad: 0.3, hole: 0.15 },
  { pad: 0.25, hole: 0.15 }
];
var GEO_CLEARANCE_CANDIDATES = [0.15, 0.10];
var GEO_TRACK_CANDIDATES = [0.15, 0.09];

function geoRecommend(pitch, padDia) {
  if (typeof pitch !== 'number' || typeof padDia !== 'number' ||
      !isFinite(pitch) || !isFinite(padDia) || pitch <= 0 || padDia <= 0) {
    return { ok: false, params: null, gaps: null, notes: ['参数无效，无法给出推荐值'] };
  }
  for (var i = 0; i < GEO_VIA_CANDIDATES.length; i++) {
    for (var j = 0; j < GEO_CLEARANCE_CANDIDATES.length; j++) {
      for (var k = 0; k < GEO_TRACK_CANDIDATES.length; k++) {
        var v = GEO_VIA_CANDIDATES[i];
        var clr = GEO_CLEARANCE_CANDIDATES[j];
        var w = GEO_TRACK_CANDIDATES[k];
        var fit = geoDogBoneFit(pitch, padDia, v.pad, w, clr);
        if (fit && fit.ok) {
          return {
            ok: true,
            params: {
              direction: 'ne',
              viaDiameter: v.pad,
              viaDrill: v.hole,
              trackWidth: w,
              clearance: clr
            },
            gaps: fit.gaps,
            notes: []
          };
        }
      }
    }
  }
  return {
    ok: false,
    params: null,
    gaps: null,
    notes: ['这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）']
  };
}
```

在 `module.exports` 对象里，`geoDogBoneFit: geoDogBoneFit,` 之后加一行：

```js
    geoRecommend: geoRecommend,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: PASS，最后一行 `42 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -m "feat(geo): 新增 geoRecommend，按 pitch 与焊盘给推荐狗骨参数"
```

---

### Task 3: `geoPlan` 的计划级冲突

**Files:**
- Modify: `src/geometry.js`（新增 `geoMinPadDia`；`geoPlan` 的 `return` 之前加计划级检查；`module.exports` 增加一项）
- Test: `test/geometry.test.js`

**Interfaces:**
- Consumes: `geoDogBoneFit`（Task 1）。
- Produces:
  - `geoMinPadDia(pads, fallbackRadius) -> number | null`。
  - `geoPlan` 的 `conflicts` 里新增计划级条目：`{ number: '*', kind: 'plan-gap', gap, required, detail }`。狗骨模式只报 `viaToVia` / `viaToTrack` / `trackToTrack` 三对（焊盘到孔盘、焊盘到线已由逐球 `via-pad` / `trace-pad` 报）；盘中孔模式只报相邻孔盘。没有任何 item 时不检查。

- [ ] **Step 1: 写失败测试**

在 `test/geometry.test.js` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入：

```js
console.log('\ngeoPlan 计划级冲突');

function finePad(x, y, net, number) {
  return { x: x, y: y, net: net, number: number, r: 0.125 };
}

test('计划级：0.5mm 阵列 + 盘径 0.45 -> 相邻孔盘与孔盘到线两条 plan-gap', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.5, viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10 });
  const planGaps = r.conflicts.filter((c) => c.kind === 'plan-gap');
  assert.strictEqual(planGaps.length, 2);
  assert.deepStrictEqual(planGaps.map((c) => c.detail), ['相邻孔盘', '孔盘到线']);
  assert.ok(Math.abs(planGaps[0].gap - 0.05) < 1e-9);
  assert.ok(Math.abs(planGaps[1].gap - 0.053553) < 1e-5);
  assert.ok(planGaps.every((c) => c.number === '*' && c.required === 0.10));
  // 逐球检查照常报 via-pad（孔盘压到相邻焊盘）
  assert.ok(r.conflicts.some((c) => c.kind === 'via-pad'));
});

test('计划级：0.8mm 默认参数不新增任何冲突', () => {
  const pads = makeGrid(5, 5, 0.8).map((p, i) => pad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.conflicts.length, 0);
});

test('计划级：没有任何球被选中时不检查', () => {
  const pads = makeGrid(5, 5, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, {
    pitch: 0.5, viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10, allowedNets: {}
  });
  assert.strictEqual(r.items.length, 0);
  assert.strictEqual(r.conflicts.length, 0);
});

test('计划级：盘中孔 0.5mm + 盘径 0.45 -> 恰有一条相邻孔盘 plan-gap', () => {
  const pads = makeGrid(4, 4, 0.5).map((p, i) => finePad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, {
    pitch: 0.5, direction: 'center', viaDiameter: 0.45, trackWidth: 0.15, clearance: 0.10
  });
  const planGaps = r.conflicts.filter((c) => c.kind === 'plan-gap');
  assert.strictEqual(planGaps.length, 1);
  assert.strictEqual(planGaps[0].detail, '相邻孔盘');
  assert.ok(Math.abs(planGaps[0].gap - 0.05) < 1e-9);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL，`AssertionError`（`planGaps.length` 为 0，期望 2），退出码 1。

- [ ] **Step 3: 实现**

在 `src/geometry.js` 的 `geoRecommend` 之后、`function geoPlan` 之前插入：

```js
// 焊盘直径（mm）：取所有焊盘里最小的半径 ×2。缺半径的焊盘按 fallback 算，
// 与逐球检查用同一套归一化（geoRadiusOf），避免"半径缺失"让计划级检查静默失效。
function geoMinPadDia(pads, fallbackRadius) {
  var min = null;
  for (var i = 0; i < pads.length; i++) {
    var r = geoRadiusOf(pads[i], fallbackRadius);
    if (r > 0 && (min === null || r < min)) { min = r; }
  }
  return min === null ? null : min * 2;
}
```

在 `geoPlan` 里，把

```js
  return { items: items, conflicts: conflicts, skipped: skipped };
```

替换为

```js
  /* 计划级冲突：同一方向扇出时"计划图元之间"的间隙对所有球都一样，算一次即可。
   * 只查逐球检查覆盖不到的三对 —— 焊盘到孔盘、焊盘到线已由 via-pad / trace-pad 报，
   * 这里再报会重复。number 用 '*' 表示"全部"，kind 固定为 plan-gap。 */
  if (items.length) {
    var planShortfalls = [];
    if (isCenter) {
      var gapViaVia = (opts.pitch || 0.8) - (opts.viaDiameter || 0.4);
      if (gapViaVia < clearance) { planShortfalls.push({ pair: '相邻孔盘', gap: gapViaVia }); }
    } else {
      var fit = geoDogBoneFit(opts.pitch || 0.8, geoMinPadDia(pads, 0.195),
        opts.viaDiameter || 0.4, opts.trackWidth || 0.15, clearance);
      if (fit) {
        planShortfalls = fit.shortfalls.filter(function (s) {
          return s.key === 'viaToVia' || s.key === 'viaToTrack' || s.key === 'trackToTrack';
        });
      }
    }
    for (var ps = 0; ps < planShortfalls.length; ps++) {
      conflicts.push({
        number: '*',
        kind: 'plan-gap',
        gap: planShortfalls[ps].gap,
        required: clearance,
        detail: planShortfalls[ps].pair
      });
    }
  }

  return { items: items, conflicts: conflicts, skipped: skipped };
```

在 `module.exports` 对象里，`geoRecommend: geoRecommend,` 之后加一行：

```js
    geoMinPadDia: geoMinPadDia,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: PASS，最后一行 `46 passed`，退出码 0。原有的 33 条全部仍通过（0.8 mm 各用例不新增冲突）。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -m "feat(geo): geoPlan 增加计划级冲突（plan-gap）"
```

---

---

### Task 4: 入口层接线用的纯函数

**Files:**
- Modify: `src/geometry.js`（在 `geoMinPadDia` 之后、`geoPlan` 之前插入；`module.exports` 增加七项）
- Test: `test/geometry.test.js`

**Interfaces:**
- Consumes: `geoRecommend`（Task 2）。
- Produces:
  - `geoMmText(v) -> string`：最多 3 位小数、去掉尾随零。
  - `geoRuleHoleCeiling(ceilingMm, ringMm) -> number | null`：孔径上限 = 盘径上限 − 2×环宽。
  - `geoRuleHoleConflict(ceilingMm, ringMm, ruleMinHoleMm) -> boolean`：规则孔径下限是否高于孔径上限。
  - `geoFabNotes(params, recommend) -> string[]`：板厂下限提示 + 推荐无解提示。
  - `geoApplyRecommend(params, recommend) -> boolean`：把推荐参数写进 `params`（只动几何五项）。
  - `geoMergeParams(params, incoming) -> boolean`：合并弹窗推来的几何参数，返回"是否真的变了"。
  - `geoFirstPlanGap(conflicts) -> string | null`：第一条计划级冲突的 `detail`。

- [ ] **Step 1: 写失败测试**

在 `test/geometry.test.js` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入：

```js
console.log('\n0.4.0 接线纯函数');

test('geoRuleHoleCeiling：孔径上限 = 盘径上限 − 2×环宽；非法入参 null', () => {
  assert.ok(Math.abs(g.geoRuleHoleCeiling(0.44137, 0.05) - 0.34137) < 1e-9);
  assert.ok(Math.abs(g.geoRuleHoleCeiling(0.2571, 0.05) - 0.1571) < 1e-9);
  assert.strictEqual(g.geoRuleHoleCeiling(null, 0.05), null);
  assert.strictEqual(g.geoRuleHoleCeiling(0.44, undefined), null);
  assert.strictEqual(g.geoRuleHoleCeiling(0.44, -0.05), null);
  assert.strictEqual(g.geoRuleHoleCeiling('0.44', 0.05), null);
});

test('geoRuleHoleConflict：孔径下限高于上限才报；没读到规则恒为 false', () => {
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, 0.3), true);
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, 0.15), false);
  assert.strictEqual(g.geoRuleHoleConflict(null, 0.05, 0.3), false);
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, undefined), false);
  assert.strictEqual(g.geoRuleHoleConflict(0.2571, 0.05, '0.3'), false);
});

test('geoFabNotes：孔径 < 0.2 与间距 < 0.10 各一句；推荐无解单独一句', () => {
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15 }, null), []);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.15, clearance: 0.10 }, null),
    ['孔径 0.15 mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）']);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.09 }, null),
    ['间距 0.09 mm 已是 BGA 处下限']);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: 0.2, clearance: 0.15 }, { ok: false }),
    ['这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）']);
  // 参数缺失 / 非数值不产生提示（不能把 undefined 当成 0 报"低于下限"）
  assert.deepStrictEqual(g.geoFabNotes({}, null), []);
  assert.deepStrictEqual(g.geoFabNotes({ viaDrill: NaN, clearance: '0.05' }, null), []);
});

test('geoMmText：最多 3 位小数、去掉尾随零', () => {
  assert.strictEqual(g.geoMmText(0.4), '0.4');
  assert.strictEqual(g.geoMmText(0.441), '0.441');
  assert.strictEqual(g.geoMmText(10), '10');
  assert.strictEqual(g.geoMmText(0.15), '0.15');
  assert.strictEqual(g.geoMmText(NaN), '—');
});

test('geoApplyRecommend：只写几何五项；无解时不动', () => {
  const p = { direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15,
              skipPower: true, skipNC: true, allowSkipConflict: false };
  assert.strictEqual(g.geoApplyRecommend(p, g.geoRecommend(0.5, 0.25)), true);
  assert.strictEqual(p.viaDiameter, 0.25);
  assert.strictEqual(p.viaDrill, 0.15);
  assert.strictEqual(p.clearance, 0.10);
  assert.strictEqual(p.trackWidth, 0.15);
  assert.strictEqual(p.skipPower, true);
  assert.strictEqual(p.allowSkipConflict, false);
  const q = { direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2, trackWidth: 0.15, clearance: 0.15 };
  assert.strictEqual(g.geoApplyRecommend(q, g.geoRecommend(0.4, 0.2)), false);
  assert.strictEqual(q.viaDiameter, 0.4);
  assert.strictEqual(g.geoApplyRecommend(q, null), false);
});

test('geoMergeParams：只有几何参数真的变了才返回 true', () => {
  const p = { direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 };
  // 弹窗每次 change 都推全部字段：值没变 -> false
  assert.strictEqual(g.geoMergeParams(p, { viaDrill: 0.15, viaDiameter: 0.25, trackWidth: 0.15,
    clearance: 0.10, direction: 'ne', skipPower: false, skipNC: true, allowSkipConflict: true }), false);
  assert.strictEqual(p.skipPower, undefined, 'skip* 不该由 geoMergeParams 改');
  // 数值变了 -> true
  assert.strictEqual(g.geoMergeParams(p, { viaDiameter: 0.3 }), true);
  assert.strictEqual(p.viaDiameter, 0.3);
  // 方向变了 -> true；'center' 单独放行
  assert.strictEqual(g.geoMergeParams(p, { direction: 'center' }), true);
  assert.strictEqual(p.direction, 'center');
  assert.strictEqual(g.geoMergeParams(p, { direction: 'center' }), false);
  // 非法值（NaN / 0 / 负数 / 空串）被忽略
  assert.strictEqual(g.geoMergeParams(p, { viaDrill: NaN, viaDiameter: 0, trackWidth: -1, clearance: '' }), false);
  // 原型链上的名字不能当方向（'constructor' 不是 GEO_DIRS 的自有键）
  assert.strictEqual(g.geoMergeParams(p, { direction: 'constructor' }), false);
  assert.strictEqual(g.geoMergeParams(p, null), false);
});

test('geoFirstPlanGap：返回第一条计划级冲突的 detail；没有则 null', () => {
  assert.strictEqual(g.geoFirstPlanGap([]), null);
  assert.strictEqual(g.geoFirstPlanGap(null), null);
  assert.strictEqual(g.geoFirstPlanGap([{ kind: 'via-pad', number: 'A1', detail: 'x' }]), null);
  assert.strictEqual(g.geoFirstPlanGap([
    { kind: 'via-pad', number: 'A1', detail: 'x' },
    { kind: 'plan-gap', number: '*', detail: '相邻孔盘' },
    { kind: 'plan-gap', number: '*', detail: '孔盘到线' }
  ]), '相邻孔盘');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL，`TypeError: g.geoRuleHoleCeiling is not a function`，退出码 1。

- [ ] **Step 3: 实现**

在 `src/geometry.js` 的 `geoMinPadDia` 之后、`function geoPlan` 之前插入：

```js
/* ---------------- 0.4.0：入口层接线用的纯函数 ----------------
 * entry.js 归 UI 窗口所有，算法侧只提供不碰 eda、不碰 DOM 的纯函数，
 * 由 UI 窗口在 entry.js 里接线（CONTRIBUTING.md 的文件所有权）。
 */

// mm 文本：最多 3 位小数、去掉尾随零（0.4 / 0.441 / 10）。给提示文案用。
function geoMmText(v) {
  if (typeof v !== 'number' || !isFinite(v)) { return '—'; }
  var s = v.toFixed(3);
  return s.replace(/\.?0+$/, '') || '0';
}

// 孔径上限 = 盘径几何上限 − 2×环宽。环宽由调用方传（entry 侧用 BGA_VIP_RING = 0.05）。
// 入参不合法返回 null：没有器件 / 没有规则时不该报一个假的上限。
function geoRuleHoleCeiling(ceilingMm, ringMm) {
  if (typeof ceilingMm !== 'number' || typeof ringMm !== 'number') { return null; }
  if (!isFinite(ceilingMm) || !isFinite(ringMm) || ringMm < 0) { return null; }
  return ceilingMm - 2 * ringMm;
}

// 规则孔径下限是否高于本板孔径上限。ruleMinHoleMm 不是有限数（没读到规则）时恒为 false。
function geoRuleHoleConflict(ceilingMm, ringMm, ruleMinHoleMm) {
  var holeCeiling = geoRuleHoleCeiling(ceilingMm, ringMm);
  if (holeCeiling === null || typeof ruleMinHoleMm !== 'number' || !isFinite(ruleMinHoleMm)) {
    return false;
  }
  return ruleMinHoleMm > holeCeiling;
}

// 板厂下限软提示 + 推荐无解提示（任何模式都查）。只产出与"当前参数"有关的句子；
// center 模式原有的三条（收敛说明 / 孔环溢出 / POFV 工艺）仍由 entry 自己拼在前面。
function geoFabNotes(params, recommend) {
  var p = params || {};
  var notes = [];
  if (typeof p.viaDrill === 'number' && p.viaDrill > 0 && p.viaDrill < 0.2) {
    notes.push('孔径 ' + geoMmText(p.viaDrill) + ' mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）');
  }
  if (typeof p.clearance === 'number' && p.clearance > 0 && p.clearance < 0.10) {
    notes.push('间距 ' + geoMmText(p.clearance) + ' mm 已是 BGA 处下限');
  }
  if (recommend && !recommend.ok) {
    notes.push('这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）');
  }
  return notes;
}

// 把推荐参数写进 params。只动几何相关的五项：skip* 与 allowSkipConflict 是用户的选择。
// 推荐无解时什么都不做，返回 false。
function geoApplyRecommend(params, recommend) {
  if (!params || !recommend || !recommend.ok || !recommend.params) { return false; }
  var r = recommend.params;
  params.direction = r.direction;
  params.viaDiameter = r.viaDiameter;
  params.viaDrill = r.viaDrill;
  params.trackWidth = r.trackWidth;
  params.clearance = r.clearance;
  return true;
}

// 合并弹窗推来的几何参数，返回"是否有几何参数真的变了"。
// 弹窗每次 change 都把八个字段全推过来（不做差量），所以判据是"新值与当前值不同"，
// 不是"调用里带了这个键"；skip* / allowSkipConflict 不在这里处理。
// 数值项有效 = parseFloat 后有限且大于 0；方向有效 = 属于 GEO_DIRS 或 'center'。
function geoMergeParams(params, incoming) {
  if (!params || !incoming) { return false; }
  var touched = false;
  ['viaDrill', 'viaDiameter', 'trackWidth', 'clearance'].forEach(function (k) {
    var v = parseFloat(incoming[k]);
    if (isFinite(v) && v > 0 && v !== params[k]) { params[k] = v; touched = true; }
  });
  var d = incoming.direction;
  var dirOk = d === 'center' || (d && Object.prototype.hasOwnProperty.call(GEO_DIRS, d));
  if (dirOk && d !== params.direction) { params.direction = d; touched = true; }
  return touched;
}

// 第一条计划级冲突的 detail（没有则 null）。计划级冲突影响所有球，不能逐球跳过。
function geoFirstPlanGap(conflicts) {
  var list = conflicts || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].kind === 'plan-gap') { return list[i].detail || '计划级'; }
  }
  return null;
}
```

在 `module.exports` 对象里，`geoMinPadDia: geoMinPadDia,` 之后加七行：

```js
    geoMmText: geoMmText,
    geoRuleHoleCeiling: geoRuleHoleCeiling,
    geoRuleHoleConflict: geoRuleHoleConflict,
    geoFabNotes: geoFabNotes,
    geoApplyRecommend: geoApplyRecommend,
    geoMergeParams: geoMergeParams,
    geoFirstPlanGap: geoFirstPlanGap,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: PASS，最后一行 `53 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -m "feat(geo): 入口层接线用纯函数（孔径上限、板厂提示、推荐参数合并、计划级门禁），UI 窗口接线见 brief"
```

---

### Task 5: 全量回归与收尾

**Files:**
- 无改动。

**Interfaces:**
- Consumes: Task 1–4。
- Produces: 无。

- [ ] **Step 1: 跑三个纯逻辑套件**

Run:
```
node test\geometry.test.js
node test\rule.test.js
node test\units.test.js
```
Expected: `53 passed` / `14 passed` / `13 passed`，退出码均为 0。

- [ ] **Step 2: 打包并跑入口套件（确认没有连带破坏）**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: 第一行 `bundle: js/index.js (packed bundle)`，最后一行 `88 passed`，退出码 0。entry 套件此时还没有新用例（接线在 UI 窗口），88 就是"没有连带破坏"的证据。

- [ ] **Step 3: 语法检查**

Run: `node --check src\geometry.js`
Expected: 无输出，退出码 0。

- [ ] **Step 4: 确认工作区干净**

Run: `git status --short`
Expected: 无输出（`js/`、`dist/`、`.superpowers/` 被忽略）。

Run: `git log --oneline -5`
Expected: 四个 `feat(geo)` 提交在 `main` 顶上。

- [ ] **Step 5: 通知 UI 窗口**

在对话里说明：算法侧已合入 `main`，可以按 `docs/superpowers/briefs/2026-12-12-fine-pitch-ui-wiring-brief.md` 接线。
