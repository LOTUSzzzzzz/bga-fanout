# 0.65 / 0.5 mm pitch 狗骨 · UI 窗口接线清单

- 版本：v2（取代 `2026-12-12-fine-pitch-ui-wiring-brief.md`）。相对 v1 的变化：版本号改成“从当前值升到 0.4.0”的说明（不再给 old/new 块，版本号会随 UI 窗口自己的提交漂移）；E2 改用严格判等；E7 的 toast 文案改准确；README 的测试条数与“已知限制”按最终审查更新。
- 日期：2026-12-12
- 面向：**UI 窗口**（`src/entry.js`、`iframe/fanout.html`、`README.md`、`extension.json`、`test/entry.test.js` 的负责方）
- 前置：算法窗口已把纯函数合进 `main`（`docs/superpowers/plans/2026-12-12-bga-fanout-fine-pitch-v2.md` 的 Task 1–4）
- 规格：`docs/superpowers/specs/2026-12-12-bga-fanout-fine-pitch-design.md`

## 1. 范围

算法侧已经把所有新逻辑做成 `src/geometry.js` 里的纯函数并配了单测。UI 窗口只做**接线**：在 `entry.js` 的七个位置调用这些纯函数，在弹窗里加两行统计、一个按钮和几处文案，再补入口层测试与版本号。

每个改动块都带 `old` / `new`：`old` 在当前文件里**恰好出现一次**，照着替换即可，不要顺手改别的。

## 2. 纯函数接口（`src/geometry.js`，算法窗口提供）

| 函数 | 签名 | 作用 |
|---|---|---|
| `geoDogBoneFit` | `(pitch, padDia, viaPad, trackWidth, clearance) -> { ok, gaps, limiting, shortfalls } \| null` | 狗骨五项均匀间隙 |
| `geoRecommend` | `(pitch, padDia) -> { ok, params, gaps, notes }` | 推荐参数；`params` 为 `{ direction, viaDiameter, viaDrill, trackWidth, clearance }` |
| `geoMinPadDia` | `(pads, fallbackRadius) -> number \| null` | 最小焊盘直径 |
| `geoRuleHoleCeiling` | `(ceilingMm, ringMm) -> number \| null` | 孔径上限 = 盘径上限 − 2×环宽 |
| `geoRuleHoleConflict` | `(ceilingMm, ringMm, ruleMinHoleMm) -> boolean` | 规则孔径下限是否高于孔径上限 |
| `geoFabNotes` | `(params, recommend) -> string[]` | 板厂下限提示 + 推荐无解提示 |
| `geoApplyRecommend` | `(params, recommend) -> boolean` | 把推荐参数写进 `params`（只动几何五项） |
| `geoMergeParams` | `(params, incoming) -> boolean` | 合并弹窗推来的几何参数，返回"是否真的变了" |
| `geoFirstPlanGap` | `(conflicts) -> string \| null` | 第一条计划级冲突的 `detail` |

`geoPlan` 的 `conflicts` 里会多出计划级条目：`{ number: '*', kind: 'plan-gap', gap, required, detail }`。

## 3. `src/entry.js` 接线

### E1 状态字段

<!-- patch:src/entry.js:state -->
old:
```js
      vipNotes: [],
```
new:
```js
      vipNotes: [],
      // 用户是否手动改过几何参数（孔径 / 盘径 / 线宽 / 间距 / 方向）。
      // false 时载入器件会自动套用推荐值；true 之后换器件不再自动套用。
      paramsDirty: false,
      // 当前器件的推荐参数（geoRecommend 的结果）；没有器件或识别不出方阵时为 null。
      recommend: null,
```
<!-- /patch -->

### E2 载入器件时套用推荐参数

<!-- patch:src/entry.js:load -->
old:
```js
      st.plan = null;
```
new:
```js
      st.plan = null;
      // 推荐参数（0.4.0）：只在用户没手动改过参数时套用。0.8mm 档算出来就是现行默认值，
      // 所以老用户的行为不变；0.65 / 0.5mm 档才会真的换值。纯函数都在 geometry.js。
      st.recommend = null;
      if (array && array.ok) {
        var recPadDia = bgaPadDiaMm(st);
        if (recPadDia !== null) { st.recommend = geoRecommend(array.pitch, recPadDia); }
        // 严格判等：热更新后复用旧状态时 paramsDirty 可能是 undefined，不能当成“没改过”。
        if (st.recommend && st.recommend.ok && st.paramsDirty === false) {
          geoApplyRecommend(st.params, st.recommend);
        }
      }
```
<!-- /patch -->

### E3 `bgaSetParams`：只有几何参数真的变了才置 `paramsDirty`

<!-- patch:src/entry.js:setparams -->
old:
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
new:
```js
  // 几何参数交给 geometry.js 的纯函数合并：只有"真的变了"才置 paramsDirty。
  // 弹窗每次 change 都把八个字段全推过来（pushParams 不做差量），只勾了「跳过电源/地」
  // 不该被当成"用户手动改过参数"。
  if (geoMergeParams(p, params)) { st.paramsDirty = true; }
```
<!-- /patch -->

### E4 新增动作 `recommend`

在 `bgaConvergeVipParams` 函数之后、`bgaUpdatePlanWarning` 之前插入：

<!-- patch:src/entry.js:recommend-fn -->
old:
```js
function bgaUpdatePlanWarning(st) {
```
new:
```js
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
  geoApplyRecommend(st.params, rec);
  st.paramsDirty = false;
  st.vipNotes = [];
  bgaUpdatePlanWarning(st);
  bgaComputePlan();
  bgaBump();
  bgaToast('已采用推荐参数', 'success');
  return st.params;
}

function bgaUpdatePlanWarning(st) {
```
<!-- /patch -->

<!-- patch:src/entry.js:actions -->
old:
```js
    writeRule: bgaWriteViaRule,
```
new:
```js
    writeRule: bgaWriteViaRule,
    recommend: bgaRecommendParams,
```
<!-- /patch -->

### E5 `bgaUpdateRuleCheck`：补孔径上限与孔径冲突

<!-- patch:src/entry.js:rulecheck -->
old:
```js
  var pitch = (s.array && s.array.ok && typeof s.array.pitch === 'number') ? s.array.pitch : null;
  var padR = (s.pads && s.pads.length && typeof s.pads[0].r === 'number') ? s.pads[0].r : null;
  var clr = (s.params && typeof s.params.clearance === 'number') ? s.params.clearance : null;
  var ceiling = (pitch === null || padR === null || clr === null) ? null : bgaRuleCeiling(pitch, padR, clr);
  s.ruleCheck = {
    ceilingMm: ceiling,
    conflict: !!(s.viaRule && s.viaRule.ok && ceiling !== null &&
      typeof s.viaRule.minDiaMm === 'number' && s.viaRule.minDiaMm > ceiling)
  };
  return s.ruleCheck;
```
new:
```js
  var pitch = (s.array && s.array.ok && typeof s.array.pitch === 'number') ? s.array.pitch : null;
  var padR = (s.pads && s.pads.length && typeof s.pads[0].r === 'number') ? s.pads[0].r : null;
  var clr = (s.params && typeof s.params.clearance === 'number') ? s.params.clearance : null;
  var ceiling = (pitch === null || padR === null || clr === null) ? null : bgaRuleCeiling(pitch, padR, clr);
  var ruleMinHole = (s.viaRule && s.viaRule.ok) ? s.viaRule.minHoleMm : null;
  s.ruleCheck = {
    ceilingMm: ceiling,
    conflict: !!(s.viaRule && s.viaRule.ok && ceiling !== null &&
      typeof s.viaRule.minDiaMm === 'number' && s.viaRule.minDiaMm > ceiling),
    // 孔径下限也要查：盘径放得下不代表孔径放得下（0.5mm 档孔径上限只有 0.157）。
    holeCeilingMm: geoRuleHoleCeiling(ceiling, BGA_VIP_RING),
    holeConflict: geoRuleHoleConflict(ceiling, BGA_VIP_RING, ruleMinHole)
  };
  return s.ruleCheck;
```
<!-- /patch -->

### E6 `bgaUpdatePlanWarning`：软提示扩到所有模式

<!-- patch:src/entry.js:warning -->
old:
```js
function bgaUpdatePlanWarning(st) {
  var s = st || bgaState();
  var p = s.params || {};
  if (p.direction !== 'center') {
    s.warning = null;
    return null;
  }
  var notes = [];
  var vip = s.vipNotes || [];
  for (var i = 0; i < vip.length; i++) { notes.push(vip[i]); }
  var padDia = bgaPadDiaMm(s);
  if (padDia !== null && !geoViaFitsPad(p.viaDiameter, padDia)) {
    notes.push('过孔盘径大于焊盘直径，盘中孔会溢出焊盘边缘');
  }
  // 工艺要求与"参数是否合规"无关，永远排在最后一句。
  notes.push('盘中孔需要树脂塞孔+电镀填平（POFV）工艺，请确认板厂支持');
  s.warning = notes.join('；');
  return s.warning;
}
```
new:
```js
/* 重算 st.warning（软提示）：任何模式都可能有提示，没有提示时为 null。
 * center 模式保留原有的三条；板厂下限与推荐无解对所有模式生效（纯函数在 geometry.js）。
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
  var fab = geoFabNotes(p, s.recommend);
  for (i = 0; i < fab.length; i++) { notes.push(fab[i]); }
  s.warning = notes.length ? notes.join('；') : null;
  return s.warning;
}
```
<!-- /patch -->

### E7 `bgaApply`：计划级冲突一律禁止写入

<!-- patch:src/entry.js:apply -->
old:
```js
  var conflicts = (plan.conflicts && plan.conflicts.length) ? plan.conflicts : [];
  if (conflicts.length && !st.params.allowSkipConflict) {
```
new:
```js
  var conflicts = (plan.conflicts && plan.conflicts.length) ? plan.conflicts : [];
  // 计划级冲突（number === '*'）影响每一个球，没有"跳过冲突球"这回事：勾了开关也一律拒绝。
  var planGap = geoFirstPlanGap(conflicts);
  if (planGap) {
    bgaToast('存在计划级冲突（' + planGap + '），按整片阵列的间隙计算，无法逐球跳过，已禁止写入', 'error');
    return Promise.resolve();
  }
  if (conflicts.length && !st.params.allowSkipConflict) {
```
<!-- /patch -->

## 4. `iframe/fanout.html`

### F1 统计条：间距与参数来源

<!-- patch:iframe/fanout.html:stats -->
old:
```html
    <span class="stat">器件 <b id="sDev">—</b></span>
```
new:
```html
    <span class="stat">器件 <b id="sDev">—</b></span>
    <span class="stat">间距 <b id="sPitch">—</b></span>
    <span class="stat">参数 <b id="sSrc">—</b></span>
```
<!-- /patch -->

### F2 参数面板：采用推荐参数按钮

<!-- patch:iframe/fanout.html:button -->
old:
```html
      <div class="row"><input id="pAllowSkip" type="checkbox"><span>允许跳过冲突球</span></div>
```
new:
```html
      <div class="row"><input id="pAllowSkip" type="checkbox"><span>允许跳过冲突球</span></div>
      <div class="row"><button id="recBtn" type="button" disabled>采用推荐参数</button></div>
```
<!-- /patch -->

### F3 元素表

<!-- patch:iframe/fanout.html:elids -->
old:
```js
  ['sDev', 'sSig', 'sPwr', 'sVia', 'sCon', 'pickBtn', 'applyBtn', 'undoBtn', 'hlBtn', 'pUnit',
```
new:
```js
  ['sDev', 'sPitch', 'sSrc', 'sSig', 'sPwr', 'sVia', 'sCon', 'pickBtn', 'applyBtn', 'undoBtn', 'hlBtn', 'pUnit',
```
<!-- /patch -->

<!-- patch:iframe/fanout.html:elids2 -->
old:
```js
   'ruleBox',
```
new:
```js
   'ruleBox', 'recBtn',
```
<!-- /patch -->

### F4 按钮事件

<!-- patch:iframe/fanout.html:event -->
old:
```js
  el.pickBtn.addEventListener('click', function () { call('pick'); });
```
new:
```js
  el.pickBtn.addEventListener('click', function () { call('pick'); });
  el.recBtn.addEventListener('click', function () {
    call('recommend');
    render();
  });
```
<!-- /patch -->

### F5 规则区：孔径提示并列

<!-- patch:iframe/fanout.html:rulewarn -->
old:
```js
    if (check && check.conflict) {
      el.ruleWarn.textContent = '⚠ 规则下限高于本板几何上限，按规则打孔会与焊盘冲突';
      el.ruleWarn.className = 'on';
    } else {
```
new:
```js
    if (check && (check.conflict || check.holeConflict)) {
      var warnParts = [];
      if (check.conflict) { warnParts.push('规则盘径下限高于本板几何上限'); }
      if (check.holeConflict) { warnParts.push('规则孔径下限高于本板孔径上限'); }
      el.ruleWarn.textContent = '⚠ ' + warnParts.join('；') + '，按规则打孔会与焊盘冲突';
      el.ruleWarn.className = 'on';
    } else {
```
<!-- /patch -->

### F6 冲突表：计划级条目

<!-- patch:iframe/fanout.html:conflicts -->
old:
```js
    plan.conflicts.slice(0, 40).forEach(function (c) {
      line('球 ' + c.number + ' · ' + c.kind + ' · 实测 ' + unitFormat(c.gap, unit) +
           ' / 要求 ' + unitFormat(c.required, unit) +
           (c.detail ? ' · ' + c.detail : ''));
    });
```
new:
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
<!-- /patch -->

### F7 `render()`：间距、参数来源、按钮状态

<!-- patch:iframe/fanout.html:render -->
old:
```js
    el.sDev.textContent = comp ? (comp.designator || comp.primitiveId || '—') : '—';
```
new:
```js
    el.sDev.textContent = comp ? (comp.designator || comp.primitiveId || '—') : '—';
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
<!-- /patch -->

### F8 `render()`：计划级冲突时应用按钮永远禁用

<!-- patch:iframe/fanout.html:gate -->
old:
```js
    var blockedByConflict = !!(plan && plan.conflicts && plan.conflicts.length && !params.allowSkipConflict);
    el.applyBtn.disabled = !plan || !plan.items.length || blockedByConflict || !hasApply(st);
    el.applyBtn.title = !hasApply(st) ? '应用（写入图元）将在确认步骤中接入'
      : (blockedByConflict ? '存在间距冲突，需先勾选"允许跳过冲突球"' : '把预览的孔与线写入 PCB');
```
new:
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
<!-- /patch -->

## 5. `test/entry.test.js`

### T1 夹具：0.5 mm 方阵

<!-- patch:test/entry.test.js:fixture -->
old:
```js
// 读器件 -> 注入方阵结论 -> 出计划：Task 7 的写入用例都从这里起步。
```
new:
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

// 读器件 -> 注入方阵结论 -> 出计划：Task 7 的写入用例都从这里起步。
```
<!-- /patch -->

### T2 改一条既有断言（狗骨模式也会有软提示）

<!-- patch:test/entry.test.js:assert -->
old:
```js
    assert.strictEqual(st.warning, null, 'st.warning=' + String(st.warning));
```
new:
```js
    // 0.4.0 起狗骨模式也有软提示：这里孔径已被收敛成 0.19（< 0.2），会带一条板厂下限提示。
    // 收敛类与 POFV 提示必须清空。
    assert.ok(st.warning.indexOf('收敛') < 0, 'st.warning=' + String(st.warning));
    assert.ok(st.warning.indexOf('POFV') < 0, 'st.warning=' + String(st.warning));
```
<!-- /patch -->

### T3 新增 12 条用例

插在 `main()` 末尾的 `console.log('\n' + passed + ' passed');` 之前：

<!-- patch:test/entry.test.js:tests -->
old:
```js
  console.log('\n' + passed + ' passed');
}
```
new:
```js
  // ============ 0.4.0：0.65 / 0.5 mm pitch 狗骨 ============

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

  console.log('\n' + passed + ' passed');
}
```
<!-- /patch -->

## 6. 冒烟脚本（不进提交）

创建 `.superpowers/sdd/fine-pitch-iframe-smoke.cjs`，内容见本清单末尾的附录 A。运行 `node .superpowers\sdd\fine-pitch-iframe-smoke.cjs`，期望输出 `iframe smoke ok`。

## 7. 版本与 README

<!-- patch:extension.json:description -->
old:
```json
  "description": "为规则方阵 BGA 生成每球一孔的对角狗骨扇出，先预览后写入（v1 面向 0.8mm pitch）",
```
new:
```json
  "description": "为规则方阵 BGA 生成每球一孔的对角狗骨扇出，先预览后写入（0.5–0.8 mm pitch）",
```
<!-- /patch -->

**版本号**（不走 patch 块，版本号会随 UI 窗口自己的提交漂移）：把 `extension.json` 的 `"version"` 与 `src/entry.js` 的 `BGA.version` 从**当前值**统一改成 `"0.4.0"` / `'0.4.0'`（写这份清单时是 0.3.6）。两处必须同步（`CONTRIBUTING.md` §5）。

<!-- patch:extension.json:keywords -->
old:
```json
  "keywords": ["PCB", "BGA", "扇出", "fanout", "0.8mm"],
```
new:
```json
  "keywords": ["PCB", "BGA", "扇出", "fanout", "0.8mm", "0.5mm"],
```
<!-- /patch -->

<!-- patch:README.md:version -->
old:
```markdown
当前版本 **v0.3.3**，首验对象是 0.8 mm pitch 的 956 球 BGA。
```
new:
```markdown
当前版本 **v0.4.0**。首验对象是 0.8 mm pitch 的 956 球 BGA；0.65 / 0.5 mm pitch 狗骨已支持（真机待验）。
```
<!-- /patch -->

<!-- patch:README.md:commands -->
old:
```markdown
node test\geometry.test.js    # 28 条：阵列识别、网络分类、扇出计划与冲突
node test\entry.test.js       # 58 条：拾取、读板、参数、写入、撤销（fake eda）
node test\units.test.js       # 13 条：mm/mil 换算与格式化
node test\rule.test.js        # 10 条：过孔规则探测
```
new:
```markdown
node test\geometry.test.js    # 60 条：阵列识别、网络分类、推荐参数、扇出计划与冲突、接线纯函数
node test\entry.test.js       # 100 条：拾取、读板、参数、推荐、写入、撤销（fake eda）
node test\units.test.js       # 13 条：mm/mil 换算与格式化
node test\rule.test.js        # 14 条：过孔规则探测
```
<!-- /patch -->

<!-- patch:README.md:limits -->
old:
```markdown
- 冲突检测目前只看本 BGA 的焊盘与计划图元，尚未把板上已有走线/铺铜纳入
```
new:
```markdown
- 冲突检测目前只看本 BGA 的焊盘与计划图元，尚未把板上已有走线/铺铜纳入
- 计划级冲突按整片阵列的 pitch 计算：只勾选少量球、或相邻球同网络时会多报，且不可逐球跳过
- 0.65 / 0.5 mm pitch 狗骨的真机验收尚未做（夹具与验收单独排期）
```
<!-- /patch -->

<!-- patch:README.md:roadmap -->
old:
```markdown
- [x] 过孔规则读取与冲突提示
```
new:
```markdown
- [x] 过孔规则读取与冲突提示
- [x] 0.65 / 0.5 mm pitch 狗骨（推荐参数自动套用 + 计划孔互查）
```
<!-- /patch -->

<!-- patch:README.md:parmrow -->
old:
```markdown
| 参数面板 | 孔径 / 盘径 / 线宽 / 间距 / 出线方向，支持 mm ⇄ mil 切换 |
```
new:
```markdown
| 参数面板 | 孔径 / 盘径 / 线宽 / 间距 / 出线方向，支持 mm ⇄ mil 切换；「采用推荐参数」一键回到这档 pitch 的推荐值 |
```
<!-- /patch -->

## 8. 验收顺序

```
node test\geometry.test.js
node test\rule.test.js
node test\units.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
node .superpowers\sdd\fine-pitch-iframe-smoke.cjs
node --check src\entry.js
node --check js\index.js
```

期望：`60 passed` / `14 passed` / `13 passed` / `100 passed` / `iframe smoke ok`，两个 `--check` 无输出，退出码全为 0。

## 9. 提交

只 add 自己改的文件，提交前先 `git status`（`CONTRIBUTING.md` §2）：

```bash
git add src/entry.js iframe/fanout.html test/entry.test.js extension.json README.md
git commit -m "feat(entry): 0.65/0.5mm pitch 推荐参数接线、计划级冲突门禁、弹窗提示（算法侧纯函数见 geometry.js）"
```

## 附录 A：冒烟脚本

<!-- smoke:fine-pitch-iframe-smoke.cjs -->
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
<!-- /smoke -->
