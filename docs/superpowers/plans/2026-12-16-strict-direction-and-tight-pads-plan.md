# 严格方向 + ≤0.4 mm 焊盘的盘中孔确认 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 逐球避让只按所选方向出狗骨；间距 ≤0.4 mm 的焊盘只做盘中孔，点「应用」时列出并由用户决定是否按盲埋孔生成。

**Architecture:** `src/geometry.js` 加三个纯函数（紧焊盘判定、盘中孔尺寸与状态、规则阵列的紧焊盘计划），并把 `geoPlanLoose` 改成"只按所选方向 + 紧焊盘盘中孔"。`src/entry.js` 的 `bgaApply` 遇到紧焊盘先返回清单、不写；带决定再写。`iframe/fanout.html` 加确认对话框与橙色预览。

**Tech Stack:** 纯 JS；Node 单测 `node test\*.test.js`（entry 单测跑打包后的 `js/index.js`，改完 `src` 先跑 `pack.ps1`）；Playwright + Edge 渲染检查 `tools\*.cjs`。

## Global Constraints

- 版本号保持 0.4.2；不推送；不改根 `README.md`。
- 跨所有权文件（`src/entry.js`、`iframe/fanout.html`）的改动要在提交信息里写明原因。
- 只 `git add` 明确的文件；提交信息写临时文件，`git commit -F`。
- 渲染检查用 `Start-Process` + `WaitForExit(150000)`，结束后清掉残留的 Playwright Edge 进程。
- 板厂盘中孔规则取自 `GEO_VIP_RULES`，不改数值。
- 设计文档：`docs/superpowers/specs/2026-12-16-strict-direction-and-tight-pads-design.md`。
- 本计划由作者在同一会话内按 TDD 执行；大函数的代码块是改动要点，完整实现以源码为准。

---

### Task 1: 紧焊盘判定与盘中孔尺寸（纯函数）

**Files:**
- Modify: `src/geometry.js`
- Test: `test/geometry.test.js`

**Interfaces:**
- Produces:
  - `geoTightFlags(pads, limit)` → 与 pads 等长的数组 `[{ tight: bool, pitch: number|null }]`（pitch = 到最近邻焊盘的中心距，只有 ≤ limit 才有值）。
  - `geoTightVia(pitch, padDia, viaDia, viaDrill, rules, clearance)` → `{ status: 'ok'|'min'|'over', diameter, drill, reason: string, overflow: bool }`。
  - 常量 `GEO_TIGHT_PITCH = 0.4`、`GEO_TIGHT_TOL = 0.005`。
  - 计划项上的紧焊盘字段：`tight: true`、`tightPitch`、`tightVia: { diameter, drill }`、`tightStatus`、`tightReason`、`tightOverflow`。

- [ ] **Step 1: 写失败的测试**

```js
console.log('\ngeoTightFlags / geoTightVia（紧焊盘）');

test('紧焊盘判定：最近邻 0.40 算紧，0.41 不算', () => {
  const two = (d) => [{ x: 0, y: 0, number: 'A1' }, { x: d, y: 0, number: 'A2' }];
  const a = g.geoTightFlags(two(0.40), g.GEO_TIGHT_PITCH + g.GEO_TIGHT_TOL);
  assert.deepStrictEqual(a, [{ tight: true, pitch: 0.40 }, { tight: true, pitch: 0.40 }]);
  const b = g.geoTightFlags(two(0.41), g.GEO_TIGHT_PITCH + g.GEO_TIGHT_TOL);
  assert.deepStrictEqual(b, [{ tight: false, pitch: null }, { tight: false, pitch: null }]);
});

test('紧焊盘的孔尺寸：当前尺寸够用 -> ok；不够 -> 改用最小孔 min；最小孔也不够 -> over 并写原因', () => {
  const ok = g.geoTightVia(0.4, 0.2, 0.25, 0.15, undefined, 0.10);
  assert.deepStrictEqual(ok, { status: 'ok', diameter: 0.25, drill: 0.15, reason: '', overflow: true });
  const min = g.geoTightVia(0.4, 0.2, 0.4, 0.2, undefined, 0.10);
  assert.strictEqual(min.status, 'min');
  assert.strictEqual(min.diameter, 0.25);
  assert.strictEqual(min.drill, 0.15);
  const hole = g.geoTightVia(0.34, 0.2, 0.25, 0.15, undefined, 0.10);
  assert.strictEqual(hole.status, 'over');
  assert.ok(hole.reason.indexOf('孔边到孔边') >= 0, hole.reason);
  const pad = g.geoTightVia(0.4, 0.18, 0.25, 0.15, undefined, 0.10);
  assert.strictEqual(pad.status, 'over');
  assert.ok(pad.reason.indexOf('焊盘') >= 0, pad.reason);
  const clr = g.geoTightVia(0.4, 0.2, 0.25, 0.15, undefined, 0.20);
  assert.strictEqual(clr.status, 'over');
  assert.ok(clr.reason.indexOf('间隙') >= 0, clr.reason);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL —— `g.geoTightFlags is not a function`。

- [ ] **Step 3: 实现**

```js
var GEO_TIGHT_PITCH = 0.4;   // 紧焊盘阈值（mm）：到最近邻焊盘的中心距不超过它
var GEO_TIGHT_TOL = 0.005;

function geoTightFlags(pads, limit) {
  var out = [];
  var cell = 1;
  var grid = {};
  var i;
  for (i = 0; i < pads.length; i++) {
    var k = Math.floor(pads[i].x / cell) + ',' + Math.floor(pads[i].y / cell);
    (grid[k] || (grid[k] = [])).push(i);
  }
  for (i = 0; i < pads.length; i++) {
    var p = pads[i];
    var cx = Math.floor(p.x / cell);
    var cy = Math.floor(p.y / cell);
    var best = Infinity;
    for (var ix = cx - 1; ix <= cx + 1; ix++) {
      for (var iy = cy - 1; iy <= cy + 1; iy++) {
        var list = grid[ix + ',' + iy];
        if (!list) { continue; }
        for (var j = 0; j < list.length; j++) {
          if (list[j] === i) { continue; }
          var dx = p.x - pads[list[j]].x;
          var dy = p.y - pads[list[j]].y;
          var d = Math.sqrt(dx * dx + dy * dy);
          if (d < best) { best = d; }
        }
      }
    }
    out.push({ tight: best <= limit, pitch: best <= limit ? best : null });
  }
  return out;
}

function geoTightVia(pitch, padDia, viaDia, viaDrill, rules, clearance) {
  var R = geoVipRules(rules);
  var E = GEO_GAP_EPS;
  var need = Math.max(typeof clearance === 'number' ? clearance : 0, R.bridge);
  function whyNot(vd, dr) {
    if (padDia < R.minPad - E) { return '焊盘 ' + geoMmText(padDia) + ' mm 低于板厂 BGA 焊盘下限 ' + geoMmText(R.minPad) + ' mm'; }
    if (dr < R.minViaDrill - E || dr > R.maxViaDrill + E) { return '孔径 ' + geoMmText(dr) + ' mm 不在板厂盘中孔范围 ' + geoMmText(R.minViaDrill) + '–' + geoMmText(R.maxViaDrill) + ' mm'; }
    if (vd < R.minViaPad - E) { return '孔盘 ' + geoMmText(vd) + ' mm 低于板厂最小孔盘 ' + geoMmText(R.minViaPad) + ' mm'; }
    if ((vd - dr) / 2 < R.minRing - E) { return '环宽 ' + geoMmText((vd - dr) / 2) + ' mm 低于必须值 ' + geoMmText(R.minRing) + ' mm'; }
    if (pitch - dr < R.minHoleGap - E) { return '孔边到孔边 ' + geoMmText(pitch - dr) + ' mm 低于板厂下限 ' + geoMmText(R.minHoleGap) + ' mm'; }
    if (pitch - Math.max(padDia, vd) < R.bridge - E) { return '阻焊桥 ' + geoMmText(pitch - Math.max(padDia, vd)) + ' mm 低于板厂下限 ' + geoMmText(R.bridge) + ' mm'; }
    if (pitch - vd < need - E) { return '孔盘间隙 ' + geoMmText(pitch - vd) + ' mm 小于 ' + geoMmText(need) + ' mm（安全间距 / 阻焊桥）'; }
    if (pitch - vd / 2 - padDia / 2 < need - E) { return '孔盘到相邻焊盘 ' + geoMmText(pitch - vd / 2 - padDia / 2) + ' mm 小于 ' + geoMmText(need) + ' mm（安全间距 / 阻焊桥）'; }
    return '';
  }
  var whyCur = whyNot(viaDia, viaDrill);
  if (!whyCur) { return { status: 'ok', diameter: viaDia, drill: viaDrill, reason: '', overflow: viaDia > padDia + E }; }
  var whyMin = whyNot(R.minViaPad, R.minViaDrill);
  if (!whyMin) {
    return { status: 'min', diameter: R.minViaPad, drill: R.minViaDrill,
      reason: '当前孔 ' + geoMmText(viaDia) + ' / ' + geoMmText(viaDrill) + ' mm 放不下（' + whyCur + '），改用板厂最小孔',
      overflow: R.minViaPad > padDia + E };
  }
  return { status: 'over', diameter: R.minViaPad, drill: R.minViaDrill, reason: whyMin, overflow: R.minViaPad > padDia + E };
}
```

并加进 `module.exports`：`GEO_TIGHT_PITCH`、`GEO_TIGHT_TOL`、`geoTightFlags`、`geoTightVia`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: `110 + 2 passed`。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -F <msg>   # feat: 紧焊盘判定与盘中孔尺寸、状态
```

---

### Task 2: 逐球避让只按所选方向；规则阵列的紧焊盘计划

**Files:**
- Modify: `src/geometry.js`（`geoPlanLoosePass` / `geoPlanLoose` / `geoPlan`）
- Test: `test/geometry.test.js`（改写受影响的旧用例）

**Interfaces:**
- Consumes: `geoTightFlags`、`geoTightVia`、`geoLoosePadDia`。
- Produces:
  - `geoPlanLoose(pads, opts)` → `{ items, conflicts, skipped, mode: 'loose', tightCount, tightOver }`。`opts.tightLimit` 缺省 `GEO_TIGHT_PITCH`。
  - `geoPlan(pads, opts)` 在 `min(pitchX, pitchY) ≤ tightLimit + tol` 时走 `geoPlanTightArray`，返回同样的 `tightCount` / `tightOver`。
  - 不再有 `vipFallback` / `vipBlocked` / `vipCount` / `vipOverflow` 字段；非紧焊盘放不下只记 no-spot。

- [ ] **Step 1: 写失败的测试（并改写受影响的旧用例）**

旧用例的改写：

- `geoPlanLoose：孔都在对角线候选位置上…`：候选档位改成"标准、逐档缩短、1.15 / 1.3 / 1.5 / 1.8"，断言里用 `Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-9` 与"长度在 `step×mag`（mag ∈ 允许集合）或 `≥ 最短可行`"代替固定的 7 档。
- `0.4 mm 不规则排布…`（上一轮的兜底用例）：改成断言全部项 `tight === true`、`trace === null`、`tightStatus` 为 `ok`（孔 0.25 / 0.15 时）、`tightOverflow === true`、`plan.tightCount === 100`。
- `过孔尺寸不满足板厂盘中孔规则（孔盘 0.2）…`：改成断言 `tightStatus === 'min'`、`tightVia` 为 0.25 / 0.15。
- `焊盘小于板厂下限 0.20 的球不兜底`、`vipFallback: false`：删除（语义没了）。
- `0.8 mm 不规则排布：没有球改用盘中孔`：保留，并加断言"所有孔都在所选方向"。

新增：

```js
test('逐球避让：只出现所选方向；放不下的记 no-spot', () => {
  const pads = makeShiftedLattice(10, 10, 0.8, 0.106, 0.025);
  const plan = g.geoPlanLoose(pads, { step: g.geoLooseStep(pads), direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
  assert.strictEqual(plan.items.length + plan.conflicts.length, 100);
  assert.ok(plan.conflicts.length > 0 && plan.conflicts.every((c) => c.kind === 'no-spot'));
  plan.items.forEach((it) => {
    assert.ok(it.via.x > it.pad.x && it.via.y > it.pad.y, '孔必须在右上：' + JSON.stringify(it));
    assert.strictEqual(it.tight, undefined);
  });
  assert.deepStrictEqual(auditLoose(pads, plan, 0.15, 0.10), []);
});

test('逐球避让：标准长度放不下时先缩短（同方向），不换方向', () => {
  // 一颗球 + 右上方向标准位置上的障碍焊盘（别的网络）：缩短后放得下。
  const step = 0.4;
  const pads = [
    { x: 0, y: 0, net: 'A', number: 'A1', r: 0.1, width: 0.2, height: 0.2 },
    { x: step, y: step, net: 'B', number: 'B1', r: 0.1, width: 0.2, height: 0.2 }
  ];
  const plan = g.geoPlanLoose(pads, { step: step, direction: 'ne', viaDiameter: 0.2, viaDrill: 0.1, trackWidth: 0.1, clearance: 0.05 });
  const a = plan.items.filter((it) => it.number === 'A1')[0];
  assert.ok(a, 'A1 应有位置');
  assert.ok(a.via.x > a.pad.x && a.via.y > a.pad.y, '仍在右上');
  assert.ok(Math.abs(a.via.x - a.pad.x) < step - 1e-9, '比标准长度短：' + (a.via.x - a.pad.x));
});

test('规则阵列 0.4 mm：全部盘中孔并带紧焊盘信息', () => {
  const pads = [];
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) pads.push({ x: c * 0.4, y: r * 0.4, net: 'S' + r + '_' + c, number: 'A' + r + c, r: 0.1, width: 0.2, height: 0.2 });
  const plan = g.geoPlan(pads, { pitchX: 0.4, pitchY: 0.4, direction: 'ne', viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
  assert.strictEqual(plan.items.length, 100);
  assert.strictEqual(plan.conflicts.length, 0);
  assert.strictEqual(plan.tightCount, 100);
  assert.strictEqual(plan.tightOver, 0);
  plan.items.forEach((it) => {
    assert.strictEqual(it.tight, true);
    assert.strictEqual(it.trace, null);
    assert.strictEqual(it.via.x, it.pad.x);
    assert.strictEqual(it.tightStatus, 'ok');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL —— 逐球避让仍会出现别的方向与盘中孔；`geoPlan` 没有 `tightCount`。

- [ ] **Step 3: 实现**

`geoPlanLoosePass` 的改动要点：

```js
  // 候选：只按所选方向。标准长度 -> 逐档缩短（5% 一档，到孔盘刚好离开自己的焊盘）-> 加长。
  var dv = GEO_DIRS[pref];
  function dogBoneSpot(p) {
    var mags = [1];
    var am = (geoRadiusOf(p, 0.195) + viaR + clearance) / Math.SQRT2;
    for (var m = 0.95; m * step >= am - 1e-9 && m > 0.05; m = Math.round((m - 0.05) * 100) / 100) { mags.push(m); }
    mags = mags.concat([1.15, 1.3, 1.5, 1.8]);
    for (var mi = 0; mi < mags.length; mi++) {
      var a = step * mags[mi];
      var cx = p.x + dv.x * a;
      var cy = p.y + dv.y * a;
      if (spotOk(p, cx, cy, true, need, false, viaR, viaDrill)) { return { x: cx, y: cy }; }
    }
    return null;
  }
  // spotOk 的 viaR / viaDrill 改成入参（紧焊盘可能用更小的孔）。
  // 每颗球：
  //   isCenter || tight -> 盘中孔：尺寸 = tight ? geoTightVia(...) : 当前尺寸；spotOk(p, p.x, p.y, false, needVip, true, vr, drill)
  //                        放不下 -> no-spot（detail: '焊盘中心放不下盘中孔（被相邻的孔或线挡住）'）
  //   否则 -> dogBoneSpot；放不下 -> no-spot（detail: '所选方向放不下狗骨孔'）
  // 返回 { items, conflicts, skipped, mode: 'loose', tightCount, tightOver }
```

`geoPlanLoose` 去掉"盘中孔优先再算一遍"的包装，直接返回 `geoPlanLoosePass(pads, opts)`。

`geoPlan` 开头加：

```js
  var tightLimit = (typeof opts.tightLimit === 'number' && opts.tightLimit > 0) ? opts.tightLimit : GEO_TIGHT_PITCH;
  var pitchMin = Math.min(pitchX, pitchY);
  if (pitchMin <= tightLimit + GEO_TIGHT_TOL) { return geoPlanTightArray(pads, opts, pitchMin); }
```

`geoPlanTightArray`：沿用 `geoPlan` 的选球逻辑（allowedNets / skipPower / skipNC），每颗球出盘中孔项（孔在焊盘中心、无短线、带紧焊盘字段），不产冲突。

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -F <msg>   # feat: 逐球避让只按所选方向；规则阵列 ≤0.4 mm 走盘中孔
```

---

### Task 3: 入口接线：提示、应用前确认、盲埋孔写入

**Files:**
- Modify: `src/entry.js`
- Test: `test/entry.test.js`

**Interfaces:**
- Consumes: 计划项的 `tight` / `tightPitch` / `tightVia` / `tightStatus` / `tightReason` / `tightOverflow`；计划的 `tightCount` / `tightOver`。
- Produces:
  - `bgaApply(opts)`：`opts` 缺省且有紧焊盘 → `Promise<{ pending }>` 且不写；`opts.tight === 'blind' | 'skip'` → 按决定写。
  - `pending` = `{ count, hasRule, ruleName, pads: [{ number, net, pitch, status, reason, overflow, viaDiameter, viaDrill, rule }] }`。
  - `st.warning` 的紧焊盘提示。

- [ ] **Step 1: 写失败的测试（并改写上一轮的三条入口用例）**

上一轮的三条（0.4 mm 兜底、孔盘 0.2 不兜底、孔径传给几何）改写为：

```js
  function tightFixture() {
    return load({ frame: 'show', pins: makeTightPins04(), layerCount: 10,
      boardRef: { value: makeRealRuleConfig([realRule('1-2', 1, 15)]) } });
  }

  await test('不规则排布 0.4 mm：全部是紧焊盘、只做盘中孔；提示写明只能盘中孔', async function () {
    const { ctx, fake } = await tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
    assert.strictEqual(st.plan.items.length, 100);
    assert.strictEqual(st.plan.conflicts.length, 0);
    assert.strictEqual(st.plan.tightCount, 100);
    assert.ok(st.plan.items.every(function (it) { return it.tight && it.trace === null && it.tightStatus === 'ok'; }));
    assert.ok(st.warning.indexOf('≤0.4 mm') >= 0 && st.warning.indexOf('只能用盘中孔') >= 0, String(st.warning));
  });

  await test('应用：遇到紧焊盘先返回清单、一条都不写', async function () {
    const { ctx, fake } = await tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams({ viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
    const res = await ctx.bgaApply();
    assert.ok(res && res.pending, '应返回 pending');
    assert.strictEqual(res.pending.count, 100);
    assert.strictEqual(res.pending.hasRule, true);
    assert.strictEqual(res.pending.pads[0].rule, '1-2');
    assert.strictEqual(res.pending.pads[0].status, 'ok');
    assert.strictEqual(fake.calls.vias.length, 0, '没做决定前不该写');
  });

  await test('应用：按盲埋孔生成 —— 孔在焊盘中心、盲埋孔、规则 1-2、尺寸 0.25 / 0.15', async function () {
    const { ctx, fake } = await tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams({ viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
    await ctx.bgaApply({ tight: 'blind' });
    assert.strictEqual(fake.calls.vias.length, 100);
    assert.ok(fake.calls.vias.every(function (v) { return v.type === 1 && v.rule === '1-2' && Math.abs(v.diameter - 0.25) < 1e-9 && Math.abs(v.drill - 0.15) < 1e-9; }));
    assert.strictEqual(fake.calls.lines.length, 0, '盘中孔不画短线');
  });

  await test('应用：不生成 —— 这些焊盘不扇出', async function () {
    const { ctx, fake } = await tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams({ viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
    await ctx.bgaApply({ tight: 'skip' });
    assert.strictEqual(fake.calls.vias.length, 0);
  });

  await test('应用：板子没有盲埋孔规则时拒绝按盲埋孔生成', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeTightPins04() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams({ viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
    const res = await ctx.bgaApply();
    assert.strictEqual(res.pending.hasRule, false);
    await ctx.bgaApply({ tight: 'blind' });
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.ok(fake.calls.toasts[fake.calls.toasts.length - 1].msg.indexOf('盲埋孔规则') >= 0);
  });

  await test('撤销 / 重做覆盖紧焊盘写出的孔', async function () {
    const { ctx, fake } = await tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams({ viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 });
    await ctx.bgaApply({ tight: 'blind' });
    assert.strictEqual(fake.calls.vias.length, 100);
    await ctx.bgaUndoLast();
    assert.strictEqual(fake.calls.vias.length, 0);
    await ctx.bgaRedoLast();
    assert.strictEqual(fake.calls.vias.length, 100);
    assert.ok(fake.calls.vias.every(function (v) { return v.type === 1 && v.rule === '1-2'; }));
  });
```

（`fake.calls.vias` 的每条记录要带 `type` / `rule` / `diameter` / `drill`；如果假 eda 现在没记这些字段，先补上。）

- [ ] **Step 2: 跑测试确认失败**

Run: `powershell -File .\pack.ps1; node test\entry.test.js`
Expected: FAIL —— `res.pending` 为 undefined；盲埋孔用例没有写入。

- [ ] **Step 3: 实现**

`bgaComputePlan`：`planOpts` 加 `tightLimit: BGA_TIGHT_PITCH`（常量 0.4）。

`bgaUpdatePlanWarning`：删掉逐球避让的 `vipBlocked` / `vipCount` / `vipOverflow` 提示，换成：

```js
  if (s.plan && s.plan.tightCount) {
    notes.push(s.plan.tightCount + ' 颗焊盘间距 ≤0.4 mm，放不下狗骨孔，只能用盘中孔；点「应用」后确认是否按盲埋孔生成');
    if (s.plan.tightOver) { notes.push('其中 ' + s.plan.tightOver + ' 颗超出板厂盘中孔极限'); }
  }
```

`bgaApply(opts)`：在算出 `list` 之后、写之前：

```js
  var tightMode = (opts && (opts.tight === 'blind' || opts.tight === 'skip')) ? opts.tight : '';
  var tightItems = list.filter(function (it) { return !!it.tight; });
  if (tightItems.length && !tightMode) { return Promise.resolve({ pending: bgaTightReport(st, tightItems) }); }
  if (tightMode === 'blind' && !(st.blindRules && st.blindRules.length)) {
    bgaToast('板子没有盲埋孔规则，无法按盲埋孔生成；请先点「一键生成盲埋孔规则」', 'error');
    return Promise.resolve();
  }
```

`params` 快照加 `tightMode: tightMode`；`bgaWriteItem` 里：

```js
  var tight = !!it.tight;
  if (tight && params.tightMode === 'skip') { acc.tightSkipped = (acc.tightSkipped || 0) + 1; return Promise.resolve(); }
  var blind = tight ? params.tightMode === 'blind' : !!(params.netViaType && params.netViaType[it.net] === 'blind');
  var ruleName = blind ? ((params.netBlindRule && params.netBlindRule[it.net]) || params.blindRuleName || '') : '';
  var drill = tight ? it.tightVia.drill : params.viaDrill;
  var dia = tight ? it.tightVia.diameter : params.viaDiameter;
```

成功提示追加：`；N 颗 ≤0.4 mm 焊盘按盲埋孔生成` / `；N 颗 ≤0.4 mm 焊盘未扇出`。

- [ ] **Step 4: 跑测试确认通过**

Run: `powershell -File .\pack.ps1; node test\entry.test.js`
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/entry.test.js
git commit -F <msg>   # 说明为何动 entry.js（跨所有权：接线与写入）
```

---

### Task 4: 弹窗：确认对话框与橙色预览

**Files:**
- Modify: `iframe/fanout.html`
- Test: `.superpowers\sdd\conflict-locate-iframe-smoke.cjs`、`tools\pad-info-check.cjs`

**Interfaces:**
- Consumes: `apply` 返回的 `{ pending }`；计划项的 `tight`。
- Produces: `#tightDlg`（`#tightDlgTitle`、`#tightDlgSub`、`#tightDlgList`、`#tightDlgRule`、`#tightBlind`、`#tightSkip`、`#tightCancel`）；`VIA_TIGHT_COLOR = '#ea580c'`。

- [ ] **Step 1: 写失败的测试**

冒烟：伪造 `state.plan.items[0].tight = true` 与 `actions.apply` 返回 `{ pending: {...} }`，断言点「应用」后 `#tightDlg` 显示、列表行数与内容、规则行文字；点三个按钮分别调用 `apply:{"tight":"blind"}` / `apply:{"tight":"skip"}` / 关闭且不再调用。

渲染检查（pad-info-check 新增 K 段）：`state.plan` 放两颗紧焊盘项 → 点「应用」→ 对话框可见、标题含"只能用盘中孔"、列表两行 → 截图；点「按盲埋孔生成」→ 回调记录 `apply:{"tight":"blind"}`；点「取消」→ 对话框关闭。

- [ ] **Step 2: 跑测试确认失败**

Run: 冒烟 + `tools\pad-info-check.cjs`（带超时）。
Expected: FAIL —— 没有 `#tightDlg`。

- [ ] **Step 3: 实现**

HTML（放在 `#blindDlg` 后面）：

```html
  <div id="tightDlg" class="overlay" style="display:none">
    <div class="dlg">
      <div class="dlg-title" id="tightDlgTitle"></div>
      <div class="dlg-sub" id="tightDlgSub">这些焊盘无法在非盘中孔情况下生成，只能生成盲埋孔。</div>
      <div class="dlg-list" id="tightDlgList"></div>
      <div class="dlg-sub" id="tightDlgRule"></div>
      <div class="dlg-btns">
        <button id="tightCancel" type="button">取消</button>
        <button id="tightSkip" type="button">不生成（这些焊盘不扇出）</button>
        <button id="tightBlind" type="button">按盲埋孔生成</button>
      </div>
    </div>
  </div>
```

JS：应用按钮改成拿返回值；`pending` 存在就开对话框；三个按钮分别调 `apply` 带 `{ tight: 'blind' }` / `{ tight: 'skip' }` / 关闭。列表每行：焊盘编号 | 网络 | 间距 | 状态 | 孔尺寸；`status === 'over'` 的行加红色类并显示原因。没有盲埋孔规则时禁用「按盲埋孔生成」，规则行写提示。

预览：`it.tight` 的孔用 `VIA_TIGHT_COLOR`、线宽 2。

- [ ] **Step 4: 跑测试确认通过**

Run: 冒烟 + 三个渲染检查。
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add iframe/fanout.html .superpowers/sdd/conflict-locate-iframe-smoke.cjs tools/pad-info-check.cjs
git commit -F <msg>   # 说明为何动 iframe（跨所有权：渲染）
```

---

### Task 5: 文档、全量回归、打包

**Files:**
- Modify: `docs/readme.md`、`assets/detail-preview.png`

- [ ] **Step 1: 更新 `docs/readme.md`**：逐球避让改成"只按所选方向，放不下标冲突"；新增"间距 ≤0.4 mm 的焊盘只做盘中孔，应用时确认是否按盲埋孔生成"。
- [ ] **Step 2: 全量回归**：先 `pack.ps1`，再五个单测、冒烟、三个渲染检查（带超时）。Expected: 全绿。
- [ ] **Step 3: 打包并复制到桌面**：`E:\桌面\bga-fanout-0.4.2-<yyyyMMdd-HHmm>.eext`，核对 SHA256。
- [ ] **Step 4: 提交**：`git add docs/readme.md assets/detail-preview.png`，`git commit -F <msg>`。

---

## 自查

- 规格覆盖：判定 → Task 1；规划（逐球避让、规则阵列）→ Task 2；提示与应用 → Task 3；对话框与预览 → Task 4；文档与打包 → Task 5。
- 占位符：无。
- 命名一致：`tightCount` / `tightOver` / `tight` / `tightVia` / `tightStatus` 在 Task 1–2 定义，Task 3–4 消费；`pending` 的字段在 Task 3 定义，Task 4 消费。
