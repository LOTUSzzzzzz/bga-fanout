# 0.65 / 0.5 mm pitch 狗骨支持 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让插件对 0.65 / 0.5 mm pitch 的 BGA 自动套用一组放得下的对角狗骨参数，把"计划孔之间"的冲突纳入检查并禁止写入，0.8 mm pitch 的行为保持不变。

**Architecture:** 沿用现有三层，不加文件、不改 `pack.ps1`。`src/geometry.js` 新增两个纯函数（`geoDogBoneFit` 算均匀间隙、`geoRecommend` 按 pitch 与焊盘给推荐参数），`geoPlan` 增加计划级冲突；`src/entry.js` 在载入器件时套用推荐值、新增 `recommend` 动作、扩展软提示与规则冲突；`iframe/fanout.html` 增加间距与参数来源显示、"采用推荐参数"按钮、计划级冲突的门禁与文案。

**Tech Stack:** 嘉立创EDA专业版扩展（`.eext`）；沙箱入口为无依赖的 ES5 JavaScript；测试为纯 Node（`assert` + `vm`），无第三方依赖；打包用 `pack.ps1`（PowerShell）。

**Spec:** `docs/superpowers/specs/2026-12-12-bga-fanout-fine-pitch-design.md`

## Global Constraints

- 分支 `feat/bga-fanout-fine-pitch`，基线 `main` @ `54eef62`（v0.3.2）。**不 `git push`**。
- 测试只有四条命令，退出码 0 才算通过：
  - `node test\geometry.test.js`
  - `node test\rule.test.js`
  - `node test\units.test.js`
  - `node test\entry.test.js`
- `test/entry.test.js` 优先读 `js/index.js`（打包产物），不存在才回退到源码拼接。仓库里 `js/index.js` 是旧的，所以**每次跑 entry 测试前必须先打包**：
  `powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1`
  打包后 entry 套件第一行应为 `bundle: js/index.js (packed bundle)`。
- `src/geometry.js` 不引用 `eda`；所有长度单位为 mm。
- `src/entry.js` 只用 ES5 写法（`var`、`function`），不用箭头函数、`let`、`const`；沙箱里没有 `document` / `window`。
- `src/entry.js` 中 `/* RULE-HELPERS-START */` 与 `/* RULE-HELPERS-END */` 之间的代码会被 `test/rule.test.js` 抽出来单独执行：新增的规则纯函数放进这个块，且不能引用块外的常量。
- 版本号只有两处，必须同步：`extension.json` 的 `"version"`、`src/entry.js` 的 `BGA.version`。
- 注释用中文，写"为什么"。
- 提交信息沿用仓库风格：`feat(geo): …`、`feat(entry): …`、`feat(ui): …`、`chore: …`。
- **本计划不包含 0.5 mm 夹具与真机验收**（规格 §8.5、§8.6、§9），那是独立的一份计划。本计划结束时四个 Node 套件全绿并打出 `.eext`，真机验收状态在 README 里如实写"待验"。

**基线（已实测）：** geometry 33 passed、rule 14 passed、units 13 passed、entry 88 passed。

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

### Task 4: 载入时套用推荐参数 + `recommend` 动作

**Files:**
- Modify: `src/entry.js`（`bgaState` 初始状态、`bgaLoadComponent` 提交块、`bgaSetParams`、`bgaInstallActions`；在 `bgaConvergeVipParams` 之后新增两个函数）
- Test: `test/entry.test.js`（新增 `makeFinePins` 夹具；`main()` 末尾 `console.log('\n' + passed + ' passed');` 之前插入 7 条用例）

**Interfaces:**
- Consumes: `geoRecommend`（Task 2）。
- Produces:
  - 状态字段 `st.paramsDirty`（boolean，默认 false）、`st.recommend`（`geoRecommend` 的返回值或 null）。
  - `bgaApplyRecommend(st) -> boolean`。
  - `bgaRecommendParams() -> st.params`，并安装为 `actions.recommend`。

- [ ] **Step 1: 写失败测试**

在 `test/entry.test.js` 的 `makeGridPins` 函数之后插入夹具：

```js
// 0.5 mm pitch / 0.25 mm 焊盘的规则方阵（mil）。14x14 = 196 球，过得了生产路径的 minPads=40。
// pitchMil / padMil 可覆盖，用来造 0.4 mm 的"无解"样本。
const PITCH05_MIL = 19.685;   // 0.5 mm
const PAD05_MIL = 9.8425;     // 0.25 mm
function makeFinePins(n, cfg) {
  cfg = cfg || {};
  const x0 = cfg.x0 === undefined ? 1000 : cfg.x0;
  const y0 = cfg.y0 === undefined ? 2000 : cfg.y0;
  const pitchMil = cfg.pitchMil === undefined ? PITCH05_MIL : cfg.pitchMil;
  const padMil = cfg.padMil === undefined ? PAD05_MIL : cfg.padMil;
  const netOf = cfg.netOf || function (row, col) { return 'SIG_' + row + '_' + col; };
  const pins = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      pins.push({
        padNumber: 'P' + (r * n + c),
        x: x0 + c * pitchMil,
        y: y0 + r * pitchMil,
        diameter: padMil,
        net: netOf(r, c)
      });
    }
  }
  return pins;
}
```

在 `main()` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入：

```js
  // ============ 0.4.0：0.65 / 0.5 mm pitch 狗骨（推荐参数）============

  await test('载入 0.5mm 器件：自动套用推荐参数（0.25/0.15、间距 0.10），无冲突', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, true);
    assert.ok(Math.abs(st.array.pitch - 0.5) < 1e-4, 'pitch=' + st.array.pitch);
    assert.strictEqual(st.params.direction, 'ne');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.params.trackWidth, 0.15);
    assert.strictEqual(st.params.clearance, 0.10);
    assert.strictEqual(st.paramsDirty, false);
    assert.strictEqual(st.recommend.ok, true);
    assert.strictEqual(st.plan.conflicts.length, 0, JSON.stringify(st.plan.conflicts));
  });

  await test('载入 0.8mm 器件：参数与现行默认完全一致（不回归）', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makePins() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.direction, 'ne');
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.strictEqual(st.params.viaDrill, 0.2);
    assert.strictEqual(st.params.trackWidth, 0.15);
    assert.strictEqual(st.params.clearance, 0.15);
    assert.strictEqual(st.recommend.ok, true);
  });

  await test('手动改过参数后换器件：不再自动套用推荐值', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    ctx.bgaSetParams({ viaDiameter: 0.3 });
    let st = fake.eda.__bgaFanout;
    assert.strictEqual(st.paramsDirty, true);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.viaDiameter, 0.3, '手动值被推荐值覆盖了');
    assert.strictEqual(st.params.clearance, 0.15, '手动值被推荐值覆盖了');
    assert.strictEqual(st.recommend.ok, true);
  });

  await test('actions.recommend：回到推荐值并清掉 paramsDirty', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ viaDiameter: 0.3, clearance: 0.15 });
    assert.strictEqual(st.paramsDirty, true);
    assert.strictEqual(ctx.bgaInstallActions().recommend, ctx.bgaRecommendParams, 'actions.recommend 没装上');
    ctx.bgaRecommendParams();
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.params.clearance, 0.10);
    assert.strictEqual(st.paramsDirty, false);
    assert.strictEqual(st.plan.conflicts.length, 0);
  });

  await test('actions.recommend：没有器件时只提示，不改参数', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    const st = ctx.bgaState();
    const before = JSON.stringify(st.params);
    ctx.bgaRecommendParams();
    assert.strictEqual(JSON.stringify(st.params), before);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('请先选择器件') >= 0, last.msg);
  });

  await test('actions.recommend：0.4mm 器件推荐无解 -> 只提示，不改参数', async function () {
    const { ctx, fake } = load({
      frame: 'show', pins: makeFinePins(14, { pitchMil: 15.748, padMil: 7.874 })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.recommend.ok, false);
    assert.strictEqual(st.params.viaDiameter, 0.4, '无解时不该套用任何值');
    const before = JSON.stringify(st.params);
    ctx.bgaRecommendParams();
    assert.strictEqual(JSON.stringify(st.params), before);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('盘中孔') >= 0, last.msg);
  });

  await test('skip* 与 allowSkipConflict 的变化不算手动改参数', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ skipPower: false });
    assert.strictEqual(st.paramsDirty, false);
    ctx.bgaSetParams({ allowSkipConflict: true });
    assert.strictEqual(st.paramsDirty, false);
    // 弹窗每次 change 会把八个字段全推过来：值没变就不算改过。
    ctx.bgaSetParams({
      viaDrill: 0.15, viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10, direction: 'ne',
      skipPower: true, skipNC: true, allowSkipConflict: false
    });
    assert.strictEqual(st.paramsDirty, false);
  });
```

- [ ] **Step 2: 打包并跑测试确认失败**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: FAIL，`AssertionError`（`st.params.viaDiameter` 为 0.4，期望 0.25），退出码 1。

- [ ] **Step 3: 实现**

3a. `bgaState()` 的初始对象里，在 `vipNotes: [],` 之后加两行：

```js
      // 用户是否手动改过几何参数（孔径 / 盘径 / 线宽 / 间距 / 方向）。
      // false 时载入器件会自动套用推荐值；true 之后换器件不再自动套用。
      paramsDirty: false,
      // 当前器件的推荐参数（geoRecommend 的结果）；没有器件或识别不出方阵时为 null。
      recommend: null,
```

3b. 在 `bgaConvergeVipParams` 函数之后、`bgaUpdatePlanWarning` 之前插入：

```js
/* 把推荐参数写进 st.params。只动几何相关的五项：skip* 与 allowSkipConflict 是用户的
 * 选择，推荐值不该替用户改。推荐无解时什么都不做，返回 false。 */
function bgaApplyRecommend(st) {
  var rec = st ? st.recommend : null;
  if (!rec || !rec.ok || !rec.params) { return false; }
  var p = st.params;
  p.direction = rec.params.direction;
  p.viaDiameter = rec.params.viaDiameter;
  p.viaDrill = rec.params.viaDrill;
  p.trackWidth = rec.params.trackWidth;
  p.clearance = rec.params.clearance;
  return true;
}

/* 「采用推荐参数」：用户随时一键回到推荐值，并清掉 paramsDirty
 * （之后换器件会重新自动套用）。无器件 / 无解都只提示，不改任何状态。 */
function bgaRecommendParams() {
  var st = bgaState();
  var rec = st.recommend;
  if (!st.component || !rec) {
    bgaToast('请先选择器件', 'warn');
    return st.params;
  }
  if (!rec.ok) {
    bgaToast('这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）', 'warn');
    return st.params;
  }
  bgaApplyRecommend(st);
  st.paramsDirty = false;
  st.vipNotes = [];
  bgaUpdatePlanWarning(st);
  bgaComputePlan();
  bgaBump();
  bgaToast('已采用推荐参数', 'success');
  return st.params;
}
```

3c. `bgaLoadComponent` 的提交块里，在 `st.plan = null;` 之后、`bgaReadViaRule();` 之前插入：

```js
      // 推荐参数（0.4.0）：只在用户没手动改过参数时套用。0.8mm 档算出来就是现行默认值，
      // 所以老用户的行为不变；0.65 / 0.5mm 档才会真的换值。
      st.recommend = null;
      if (array && array.ok) {
        var recPadDia = bgaPadDiaMm(st);
        if (recPadDia !== null) { st.recommend = geoRecommend(array.pitch, recPadDia); }
        if (st.recommend && st.recommend.ok && !st.paramsDirty) { bgaApplyRecommend(st); }
      }
```

3d. `bgaSetParams` 里，把

```js
  ['viaDrill', 'viaDiameter', 'trackWidth', 'clearance'].forEach(function (k) {
    var v = parseFloat(params[k]);
    if (isFinite(v) && v > 0) { p[k] = v; }
  });
  // 'center' 不在 GEO_DIRS 里（它不是对角狗骨，没有偏移量），必须单独放行。
  if (params.direction === 'center' || (params.direction && GEO_DIRS[params.direction])) {
    p.direction = params.direction;
  }
```

替换为

```js
  // paramsDirty 只在几何参数**真的变了**时置位：弹窗每次 change 都把八个字段全推过来
  // （pushParams 不做差量），只勾了「跳过电源/地」不该被当成"用户手动改过参数"。
  var touched = false;
  ['viaDrill', 'viaDiameter', 'trackWidth', 'clearance'].forEach(function (k) {
    var v = parseFloat(params[k]);
    if (isFinite(v) && v > 0 && v !== p[k]) { p[k] = v; touched = true; }
  });
  // 'center' 不在 GEO_DIRS 里（它不是对角狗骨，没有偏移量），必须单独放行。
  if ((params.direction === 'center' || (params.direction && GEO_DIRS[params.direction])) &&
      params.direction !== p.direction) {
    p.direction = params.direction;
    touched = true;
  }
  if (touched) { st.paramsDirty = true; }
```

3e. `bgaInstallActions` 里，在 `writeRule: bgaWriteViaRule,` 之后加一行：

```js
    recommend: bgaRecommendParams,
```

- [ ] **Step 4: 打包并跑测试确认通过**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: PASS，最后一行 `95 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/entry.test.js
git commit -m "feat(entry): 载入器件自动套用推荐参数，新增 recommend 动作"
```

---

### Task 5: 软提示扩到所有模式 + 孔径规则冲突

**Files:**
- Modify: `src/entry.js`（RULE-HELPERS 块新增 `bgaRuleHoleCeiling`；`bgaUpdateRuleCheck`；`bgaUpdatePlanWarning`）
- Test: `test/rule.test.js`（`extractHelpers` 断言 + 2 条用例）、`test/entry.test.js`（改 1 条既有断言，新增 4 条）

**Interfaces:**
- Consumes: `BGA_VIP_RING`（entry.js 顶层常量，0.05）、`geoRecommend`（Task 2）。
- Produces:
  - `bgaRuleHoleCeiling(ceilingMm, ringMm) -> number | null`（RULE-HELPERS 块内）。
  - `st.ruleCheck.holeCeilingMm`、`st.ruleCheck.holeConflict`。
  - `st.warning`：任何模式都可能是字符串（没有提示时为 null）。

- [ ] **Step 1: 写失败测试**

1a. `test/rule.test.js` 的 `extractHelpers()` 里，在 `bgaValidateRuleField` 那条断言之后加一行：

```js
  assert.ok(/function\s+bgaRuleHoleCeiling/.test(code), '标记块里没有 bgaRuleHoleCeiling');
```

1b. 在 `test/rule.test.js` 末尾的 `console.log('\n' + passed + ' passed');` 之前插入：

```js
console.log('\nbgaRuleHoleCeiling');

test('孔径上限 = 盘径上限 − 2×环宽', () => {
  near(R.bgaRuleHoleCeiling(0.44137, 0.05), 0.34137, 1e-9, 'hole ceiling');
  near(R.bgaRuleHoleCeiling(0.2571, 0.05), 0.1571, 1e-9, '0.5mm 档');
});

test('入参不合法时返回 null', () => {
  assert.strictEqual(R.bgaRuleHoleCeiling(null, 0.05), null);
  assert.strictEqual(R.bgaRuleHoleCeiling(0.44, undefined), null);
  assert.strictEqual(R.bgaRuleHoleCeiling(0.44, -0.05), null);
  assert.strictEqual(R.bgaRuleHoleCeiling('0.44', 0.05), null);
});
```

1c. `test/entry.test.js`：把既有用例「切回 ne：参数不被放大（仍是 0.29），收敛类 warning 清空」里的

```js
    assert.strictEqual(st.warning, null, 'st.warning=' + String(st.warning));
```

替换为

```js
    // 0.4.0 起狗骨模式也有软提示：这里孔径已被收敛成 0.19（< 0.2），会带一条板厂下限提示。
    // 收敛类与 POFV 提示必须清空。
    assert.ok(st.warning.indexOf('收敛') < 0, 'st.warning=' + String(st.warning));
    assert.ok(st.warning.indexOf('POFV') < 0, 'st.warning=' + String(st.warning));
```

1d. 在 `test/entry.test.js` 的 `main()` 末尾 `console.log('\n' + passed + ' passed');` 之前插入：

```js
  // ============ 0.4.0：软提示与孔径规则冲突 ============

  await test('0.5mm 器件：默认板规则下盘径与孔径都报规则冲突；降下限后都消失', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    // 几何上限 = 2 × (0.5/√2 − 0.125 − 0.10) ≈ 0.257；孔径上限 = 0.257 − 0.10 ≈ 0.157
    assert.ok(Math.abs(st.ruleCheck.ceilingMm - 0.2571) < 1e-3, 'ceilingMm=' + st.ruleCheck.ceilingMm);
    assert.ok(Math.abs(st.ruleCheck.holeCeilingMm - 0.1571) < 1e-3, 'holeCeilingMm=' + st.ruleCheck.holeCeilingMm);
    assert.strictEqual(st.ruleCheck.conflict, true, '盘径下限 0.5 > 0.257');
    assert.strictEqual(st.ruleCheck.holeConflict, true, '孔径下限 0.3 > 0.157');
    ctx.bgaLowerRuleToParams();
    assert.strictEqual(st.ruleCheck.conflict, false);
    assert.strictEqual(st.ruleCheck.holeConflict, false);
  });

  await test('0.5mm 推荐参数：提示孔径 0.15 非常规；不阻止应用', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.ok(typeof st.warning === 'string' &&
      st.warning.indexOf('孔径 0.15 mm 属非常规工艺') >= 0, String(st.warning));
    assert.strictEqual(st.plan.conflicts.length, 0);
  });

  await test('间距低于 0.10：提示已是 BGA 处下限', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ clearance: 0.09 });
    assert.ok(st.warning.indexOf('间距 0.09 mm 已是 BGA 处下限') >= 0, String(st.warning));
  });

  await test('0.4mm 器件：提示需要盘中孔；参数不被自动改', async function () {
    const { ctx, fake } = load({
      frame: 'show', pins: makeFinePins(14, { pitchMil: 15.748, padMil: 7.874 })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.recommend.ok, false);
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.ok(st.warning.indexOf('这档 pitch 狗骨放不下，需要盘中孔') >= 0, String(st.warning));
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run:
```
node test\rule.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: rule 套件 FAIL（`标记块里没有 bgaRuleHoleCeiling`），entry 套件 FAIL（`holeConflict` 为 undefined、`st.warning` 为 null），退出码 1。

- [ ] **Step 3: 实现**

3a. 在 `src/entry.js` 的 `/* RULE-HELPERS-END */` 之前插入：

```js
/* 孔径上限 = 盘径几何上限 − 2×环宽。环宽由调用方传进来：标记块会被单独抽出来跑，
 * 不能依赖块外的 BGA_VIP_RING。入参不合法返回 null。 */
function bgaRuleHoleCeiling(ceilingMm, ringMm) {
  if (typeof ceilingMm !== 'number' || typeof ringMm !== 'number') { return null; }
  if (!isFinite(ceilingMm) || !isFinite(ringMm) || ringMm < 0) { return null; }
  return ceilingMm - 2 * ringMm;
}
```

3b. 把 `bgaUpdateRuleCheck` 的函数体（从 `var pitch =` 到 `return s.ruleCheck;`）替换为：

```js
  var pitch = (s.array && s.array.ok && typeof s.array.pitch === 'number') ? s.array.pitch : null;
  var padR = (s.pads && s.pads.length && typeof s.pads[0].r === 'number') ? s.pads[0].r : null;
  var clr = (s.params && typeof s.params.clearance === 'number') ? s.params.clearance : null;
  var ceiling = (pitch === null || padR === null || clr === null) ? null : bgaRuleCeiling(pitch, padR, clr);
  var holeCeiling = (ceiling === null) ? null : bgaRuleHoleCeiling(ceiling, BGA_VIP_RING);
  s.ruleCheck = {
    ceilingMm: ceiling,
    conflict: !!(s.viaRule && s.viaRule.ok && ceiling !== null &&
      typeof s.viaRule.minDiaMm === 'number' && s.viaRule.minDiaMm > ceiling),
    // 孔径下限也要查：盘径放得下不代表孔径放得下（0.5mm 档孔径上限只有 0.157）。
    holeCeilingMm: holeCeiling,
    holeConflict: !!(s.viaRule && s.viaRule.ok && holeCeiling !== null &&
      typeof s.viaRule.minHoleMm === 'number' && s.viaRule.minHoleMm > holeCeiling)
  };
  return s.ruleCheck;
```

3c. 把整个 `bgaUpdatePlanWarning` 函数替换为：

```js
/* 重算 st.warning（软提示）：任何模式都可能有提示，没有提示时为 null。
 * center 模式保留原有的三条；板厂下限两条对所有模式生效；推荐无解单独一条。
 * 全部是软提示：不阻止应用。 */
function bgaUpdatePlanWarning(st) {
  var s = st || bgaState();
  var p = s.params || {};
  var notes = [];
  var i;
  if (p.direction === 'center') {
    var vip = s.vipNotes || [];
    for (i = 0; i < vip.length; i++) { notes.push(vip[i]); }
    var padDia = bgaPadDiaMm(s);
    if (padDia !== null && !geoViaFitsPad(p.viaDiameter, padDia)) {
      notes.push('过孔盘径大于焊盘直径，盘中孔会溢出焊盘边缘');
    }
    notes.push('盘中孔需要树脂塞孔+电镀填平（POFV）工艺，请确认板厂支持');
  }
  if (typeof p.viaDrill === 'number' && p.viaDrill > 0 && p.viaDrill < 0.2) {
    notes.push('孔径 ' + bgaMmText(p.viaDrill) + ' mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）');
  }
  if (typeof p.clearance === 'number' && p.clearance > 0 && p.clearance < 0.10) {
    notes.push('间距 ' + bgaMmText(p.clearance) + ' mm 已是 BGA 处下限');
  }
  if (s.recommend && !s.recommend.ok) {
    notes.push('这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）');
  }
  s.warning = notes.length ? notes.join('；') : null;
  return s.warning;
}
```

- [ ] **Step 4: 跑测试确认通过**

Run:
```
node test\rule.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: rule 套件 `16 passed`，entry 套件 `99 passed`，退出码均为 0。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/rule.test.js test/entry.test.js
git commit -m "feat(entry): 软提示扩到所有模式，规则冲突补孔径下限"
```

---

### Task 6: 计划级冲突一律禁止写入

**Files:**
- Modify: `src/entry.js`（`bgaApply`）、`iframe/fanout.html`（`render()` 的 apply 门禁）
- Test: `test/entry.test.js`

**Interfaces:**
- Consumes: `geoPlan` 的 `plan-gap` 冲突（Task 3）。
- Produces: `bgaApply` 遇到任何 `kind === 'plan-gap'` 的冲突时一律拒绝写入；弹窗的"应用"按钮在有计划级冲突时永远禁用。

- [ ] **Step 1: 写失败测试**

在 `test/entry.test.js` 的 `main()` 末尾 `console.log('\n' + passed + ' passed');` 之前插入：

```js
  // ============ 0.4.0：计划级冲突的门禁 ============

  await test('计划级冲突：勾选「允许跳过冲突球」也拒绝写入', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ viaDiameter: 0.45, allowSkipConflict: true });
    assert.ok(st.plan.conflicts.some(function (c) { return c.kind === 'plan-gap'; }), '没有计划级冲突');
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, 0, '有计划级冲突却写了过孔');
    assert.strictEqual(fake.calls.lines.length, 0, '有计划级冲突却写了短线');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('计划级冲突') >= 0, last.msg);
    assert.strictEqual(last.type, 'error');
  });
```

- [ ] **Step 2: 打包并跑测试确认失败**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: FAIL，`fake.calls.vias.length` 为 196，期望 0，退出码 1。

- [ ] **Step 3: 实现**

3a. `src/entry.js` 的 `bgaApply` 里，把

```js
  var conflicts = (plan.conflicts && plan.conflicts.length) ? plan.conflicts : [];
  if (conflicts.length && !st.params.allowSkipConflict) {
```

替换为

```js
  var conflicts = (plan.conflicts && plan.conflicts.length) ? plan.conflicts : [];
  // 计划级冲突（number === '*'）影响每一个球，没有"跳过冲突球"这回事：勾了开关也一律拒绝。
  for (var pc = 0; pc < conflicts.length; pc++) {
    if (conflicts[pc].kind === 'plan-gap') {
      bgaToast('存在计划级冲突（' + conflicts[pc].detail + '），所有球都受影响，已禁止写入', 'error');
      return Promise.resolve();
    }
  }
  if (conflicts.length && !st.params.allowSkipConflict) {
```

3b. `iframe/fanout.html` 的 `render()` 里，把

```js
    var blockedByConflict = !!(plan && plan.conflicts && plan.conflicts.length && !params.allowSkipConflict);
    el.applyBtn.disabled = !plan || !plan.items.length || blockedByConflict || !hasApply(st);
    el.applyBtn.title = !hasApply(st) ? '应用（写入图元）将在确认步骤中接入'
      : (blockedByConflict ? '存在间距冲突，需先勾选"允许跳过冲突球"' : '把预览的孔与线写入 PCB');
```

替换为

```js
    // 计划级冲突影响所有球，「允许跳过冲突球」救不了：按钮永远禁用。
    var hasPlanGap = !!(plan && plan.conflicts && plan.conflicts.some(function (c) {
      return c.kind === 'plan-gap';
    }));
    var blockedByConflict = hasPlanGap ||
      !!(plan && plan.conflicts && plan.conflicts.length && !params.allowSkipConflict);
    el.applyBtn.disabled = !plan || !plan.items.length || blockedByConflict || !hasApply(st);
    el.applyBtn.title = !hasApply(st) ? '应用（写入图元）将在确认步骤中接入'
      : (hasPlanGap ? '存在计划级冲突，所有球都受影响，无法写入'
        : (blockedByConflict ? '存在间距冲突，需先勾选"允许跳过冲突球"' : '把预览的孔与线写入 PCB'));
```

- [ ] **Step 4: 打包并跑测试确认通过**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: PASS，最后一行 `100 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js iframe/fanout.html test/entry.test.js
git commit -m "feat(entry): 计划级冲突一律禁止写入，不受允许跳过开关影响"
```

---

### Task 7: 弹窗 —— 间距、参数来源、推荐按钮、冲突与规则文案

**Files:**
- Modify: `iframe/fanout.html`（统计条、参数面板、元素表、`ruleSyncUi`、`renderConflicts`、`render()`、按钮事件）
- Create: `.superpowers/sdd/fine-pitch-iframe-smoke.cjs`（冒烟脚本，不进提交）

**Interfaces:**
- Consumes: 沙箱状态 `st.array.pitch`、`st.paramsDirty`、`st.recommend`、`st.ruleCheck.holeConflict`、冲突 `kind === 'plan-gap'` / `number === '*'`；动作 `actions.recommend`（Task 4–6）。
- Produces: 无新接口。

- [ ] **Step 1: 写冒烟脚本**

创建 `.superpowers/sdd/fine-pitch-iframe-smoke.cjs`：

```js
'use strict';
/* 0.4.0 冒烟：用极简 DOM 桩在 Node 里跑 iframe/fanout.html 的内联脚本，只验证新增界面。
 *   1) 统计条显示间距与"已套用推荐参数"，「采用推荐参数」可点；
 *   2) 点按钮会调用 actions.recommend；
 *   3) paramsDirty=true 时来源显示"已手动修改"；
 *   4) 规则提示同时含盘径与孔径两句；
 *   5) 计划级冲突：冲突行显示"全部 · 计划级"，勾了允许跳过应用按钮仍禁用。
 * 不提交（.superpowers 已 ignore）。运行：node .superpowers\sdd\fine-pitch-iframe-smoke.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'iframe', 'fanout.html'), 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { throw new Error('no <script> block'); }
['id="sPitch"', 'id="sSrc"', 'id="recBtn"', '采用推荐参数'].forEach(function (needle) {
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
    getBoundingClientRect() { return { width: 600, height: 400 }; },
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
const state = {
  phase: 'loaded',
  component: { primitiveId: 'comp_1', designator: 'U1' },
  pads: [{ number: 'A1', x: 0, y: 0, net: 'N1', r: 0.125 }, { number: 'A2', x: 0.5, y: 0, net: 'N2', r: 0.125 }],
  array: { ok: true, cols: 2, rows: 1, pitch: 0.5 },
  plan: { items: [], conflicts: [], skipped: { power: 0, none: 0, deselected: 0 } },
  params: {
    viaDrill: 0.15, viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10,
    direction: 'ne', skipPower: true, skipNC: true, allowSkipConflict: false
  },
  paramsDirty: false,
  recommend: {
    ok: true,
    params: { direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 },
    gaps: null, notes: []
  },
  netClasses: { N1: 'signal', N2: 'signal' },
  allowedNets: { N1: true, N2: true },
  netsDirty: false,
  warning: '孔径 0.15 mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）',
  vipNotes: [],
  viaRule: {
    ok: true,
    path: 'RULE/RADIUS/viaSize.ruleContext',
    raw: { minRadius: 9.8425, defRadius: 12.0079, maxRadius: 393.7, minInner: 5.9055, defInner: 6.0039, maxInner: 248 },
    mm: { diMin: 0.5, diDef: 0.61, diMax: 20, hoMin: 0.3, hoDef: 0.305, hoMax: 12.5984 }
  },
  ruleCheck: { ceilingMm: 0.257, conflict: true, holeCeilingMm: 0.157, holeConflict: true },
  error: null,
  revision: 1
};
state.actions = {
  pick: function () {}, setParams: function () {}, setNets: function () {},
  highlight: function () {}, apply: function () {}, undoLast: function () {},
  lowerRule: function () {}, resize: function () {}, writeRule: function () {},
  recommend: function () { calls.push('recommend'); }
};
const eda = { __bgaFanout: state, __bgaFanoutAlive: 0 };
sandbox.window.parent._EXTAPI_SCRIPT_SPACES_[UUID] = { eda: eda };

vm.createContext(sandbox);
vm.runInContext(m[1], sandbox, { filename: 'fanout-inline.js' });

function rerender() { state.revision++; sandbox.__tick(); }

// 1) 统计条 + 按钮
assert.strictEqual(ids.sPitch.textContent, '0.5 mm');
assert.strictEqual(ids.sSrc.textContent, '已套用推荐参数');
assert.strictEqual(ids.recBtn.disabled, false);
assert.ok(ids.planWarn.textContent.indexOf('非常规') >= 0, ids.planWarn.textContent);

// 2) 点按钮 -> actions.recommend
ids.recBtn.fire('click');
assert.deepStrictEqual(calls, ['recommend']);

// 3) 手动改过参数
state.paramsDirty = true;
rerender();
assert.strictEqual(ids.sSrc.textContent, '已手动修改');

// 4) 规则提示两句都在
assert.ok(ids.ruleWarn.textContent.indexOf('盘径下限') >= 0, ids.ruleWarn.textContent);
assert.ok(ids.ruleWarn.textContent.indexOf('孔径下限') >= 0, ids.ruleWarn.textContent);

// 5) 计划级冲突：显示"全部 · 计划级"，勾了允许跳过也禁用应用
state.plan = {
  items: [{
    number: 'A1', net: 'N1', pad: { x: 0, y: 0 },
    via: { x: 0.25, y: 0.25, r: 0.125, net: 'N1' },
    trace: { x1: 0, y1: 0, x2: 0.25, y2: 0.25, width: 0.15, net: 'N1' }
  }],
  conflicts: [{ number: '*', kind: 'plan-gap', gap: 0.05, required: 0.10, detail: '相邻孔盘' }],
  skipped: { power: 0, none: 0, deselected: 0 }
};
state.params.allowSkipConflict = true;
rerender();
assert.strictEqual(ids.applyBtn.disabled, true, '计划级冲突下应用按钮应禁用');
const rows = ids.conflicts.children;
assert.strictEqual(rows.length, 1);
assert.strictEqual(rows[0].textContent, '全部 · 计划级 · 实测 0.05 mm / 要求 0.1 mm · 相邻孔盘');

// 6) 推荐无解：按钮禁用
state.recommend = { ok: false, params: null, gaps: null, notes: ['这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）'] };
rerender();
assert.strictEqual(ids.recBtn.disabled, true);

console.log('iframe smoke ok');
```

- [ ] **Step 2: 跑冒烟确认失败**

Run: `node .superpowers\sdd\fine-pitch-iframe-smoke.cjs`
Expected: FAIL，`AssertionError: HTML 缺少 id="sPitch"`，退出码 1。

- [ ] **Step 3: 实现**

3a. 统计条（`<div id="bar">` 内）：在

```html
    <span class="stat">器件 <b id="sDev">—</b></span>
```

之后加两行：

```html
    <span class="stat">间距 <b id="sPitch">—</b></span>
    <span class="stat">参数 <b id="sSrc">—</b></span>
```

3b. 参数面板：在

```html
      <div class="row"><input id="pAllowSkip" type="checkbox"><span>允许跳过冲突球</span></div>
```

之后加一行：

```html
      <div class="row"><button id="recBtn" type="button" disabled>采用推荐参数</button></div>
```

3c. 元素表：把

```js
  ['sDev', 'sSig', 'sPwr', 'sVia', 'sCon', 'pickBtn', 'applyBtn', 'undoBtn', 'hlBtn', 'pUnit',
```

替换为

```js
  ['sDev', 'sPitch', 'sSrc', 'sSig', 'sPwr', 'sVia', 'sCon', 'pickBtn', 'applyBtn', 'undoBtn', 'hlBtn', 'pUnit',
```

并在同一数组的 `'ruleBox',` 之后加一项 `'recBtn',`：

```js
   'ruleBox', 'recBtn',
```

3d. 事件：在

```js
  el.pickBtn.addEventListener('click', function () { call('pick'); });
```

之后加：

```js
  el.recBtn.addEventListener('click', function () {
    call('recommend');
    render();
  });
```

3e. `ruleSyncUi`：把

```js
    if (check && check.conflict) {
      el.ruleWarn.textContent = '⚠ 规则下限高于本板几何上限，按规则打孔会与焊盘冲突';
      el.ruleWarn.className = 'on';
    } else {
```

替换为

```js
    if (check && (check.conflict || check.holeConflict)) {
      var warnParts = [];
      if (check.conflict) { warnParts.push('规则盘径下限高于本板几何上限'); }
      if (check.holeConflict) { warnParts.push('规则孔径下限高于本板孔径上限'); }
      el.ruleWarn.textContent = '⚠ ' + warnParts.join('；') + '，按规则打孔会与焊盘冲突';
      el.ruleWarn.className = 'on';
    } else {
```

3f. `renderConflicts`：把

```js
    plan.conflicts.slice(0, 40).forEach(function (c) {
      line('球 ' + c.number + ' · ' + c.kind + ' · 实测 ' + unitFormat(c.gap, unit) +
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
      line(who + ' · ' + kind + ' · 实测 ' + unitFormat(c.gap, unit) +
           ' / 要求 ' + unitFormat(c.required, unit) +
           (c.detail ? ' · ' + c.detail : ''));
    });
```

3g. `render()`：在

```js
    el.sDev.textContent = comp ? (comp.designator || comp.primitiveId || '—') : '—';
```

之后加：

```js
    el.sPitch.textContent = (st.array && st.array.ok && typeof st.array.pitch === 'number')
      ? unitFormat(st.array.pitch, unit) : '—';
    el.sSrc.textContent = !comp ? '—'
      : (st.paramsDirty ? '已手动修改'
        : ((st.recommend && st.recommend.ok) ? '已套用推荐参数' : '默认'));
    var canRec = !!(comp && st.recommend && st.recommend.ok &&
      st.actions && typeof st.actions.recommend === 'function');
    el.recBtn.disabled = !canRec;
    el.recBtn.title = canRec ? '把孔径 / 盘径 / 线宽 / 间距 / 方向恢复成这档 pitch 的推荐值'
      : (!comp ? '先选择器件' : '这档 pitch 没有可用的推荐值');
```

（apply 门禁已在 Task 6 改好。）

- [ ] **Step 4: 跑冒烟确认通过**

Run: `node .superpowers\sdd\fine-pitch-iframe-smoke.cjs`
Expected: PASS，输出 `iframe smoke ok`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add iframe/fanout.html
git commit -m "feat(ui): 显示间距与参数来源，新增采用推荐参数按钮与计划级冲突文案"
```

---

### Task 8: 版本 0.4.0、README、全量回归、打包

**Files:**
- Modify: `extension.json`、`src/entry.js`、`README.md`

**Interfaces:**
- Consumes: 前面所有任务。
- Produces: 可导入的 `dist/bga-fanout-<时间戳>.eext`（`dist/` 与 `js/` 都在 `.gitignore` 内，不进提交）。

- [ ] **Step 1: 版本号**

`extension.json`：把

```json
  "description": "为规则方阵 BGA 生成每球一孔的对角狗骨扇出，先预览后写入（v1 面向 0.8mm pitch）",
  "version": "0.3.2",
```

替换为

```json
  "description": "为规则方阵 BGA 生成每球一孔的对角狗骨扇出，先预览后写入（0.5–0.8 mm pitch）",
  "version": "0.4.0",
```

并把

```json
  "keywords": ["PCB", "BGA", "扇出", "fanout", "0.8mm"],
```

替换为

```json
  "keywords": ["PCB", "BGA", "扇出", "fanout", "0.8mm", "0.5mm"],
```

`src/entry.js`：把

```js
  version: '0.3.2',
```

替换为

```js
  version: '0.4.0',
```

- [ ] **Step 2: README**

把

```markdown
当前版本 **v0.2.4**，首验对象是 0.8 mm pitch 的 956 球 BGA。
```

替换为

```markdown
当前版本 **v0.4.0**。首验对象是 0.8 mm pitch 的 956 球 BGA；0.65 / 0.5 mm pitch 狗骨已支持（真机待验）。
```

把

```markdown
node test\geometry.test.js    # 28 条：阵列识别、网络分类、扇出计划与冲突
node test\entry.test.js       # 58 条：拾取、读板、参数、写入、撤销（fake eda）
node test\units.test.js       # 13 条：mm/mil 换算与格式化
node test\rule.test.js        # 10 条：过孔规则探测
```

替换为

```markdown
node test\geometry.test.js    # 46 条：阵列识别、网络分类、推荐参数、扇出计划与冲突
node test\entry.test.js       # 100 条：拾取、读板、参数、推荐、写入、撤销（fake eda）
node test\units.test.js       # 13 条：mm/mil 换算与格式化
node test\rule.test.js        # 16 条：过孔规则探测与孔径上限
```

在"已知限制"末尾加一行：

```markdown
- 0.65 / 0.5 mm pitch 狗骨的真机验收尚未做（夹具与验收单独排期）
```

在"路线图"里 `- [x] 过孔规则读取与冲突提示` 之后加一行：

```markdown
- [x] 0.65 / 0.5 mm pitch 狗骨（推荐参数自动套用 + 计划孔互查）
```

把"弹窗里的东西"表格里"参数面板"那一行

```markdown
| 参数面板 | 孔径 / 盘径 / 线宽 / 间距 / 出线方向，支持 mm ⇄ mil 切换 |
```

替换为

```markdown
| 参数面板 | 孔径 / 盘径 / 线宽 / 间距 / 出线方向，支持 mm ⇄ mil 切换；「采用推荐参数」一键回到这档 pitch 的推荐值 |
```

- [ ] **Step 3: 全量回归**

Run:
```
node test\geometry.test.js
node test\rule.test.js
node test\units.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
node .superpowers\sdd\fine-pitch-iframe-smoke.cjs
node --check src\geometry.js
node --check src\entry.js
node --check js\index.js
```
Expected: `46 passed` / `16 passed` / `13 passed` / `100 passed` / `iframe smoke ok`，三个 `--check` 无输出，全部退出码 0。

- [ ] **Step 4: 打包产物核对**

Run: `Get-ChildItem dist\*.eext | Sort-Object LastWriteTime | Select-Object -Last 1 Name,Length`
Expected: 列出刚才 `pack.ps1` 输出的那个 `bga-fanout-<时间戳>.eext`，`Length` 大于 30000。

- [ ] **Step 5: 提交**

```bash
git add extension.json src/entry.js README.md
git commit -m "chore: 版本 0.4.0，README 同步 0.65/0.5mm pitch 狗骨"
```

- [ ] **Step 6: 确认工作区干净**

Run: `git status --short --branch`
Expected: 只显示 `## feat/bga-fanout-fine-pitch`，没有未提交的改动（`js/`、`dist/`、`.superpowers/` 被忽略）。
