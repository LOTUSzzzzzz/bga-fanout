# 冲突悬停高亮、只选中焊盘与拾取流程 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 可点的冲突行悬停时整行高亮；点击冲突后画布上只选中这颗球的焊盘（选中失败退回"只高亮它所在的网络"）；点"选择器件"后弹窗折叠成顶栏，右键或"取消选择"按钮取消拾取并展开弹窗。

**Architecture:** 沙箱侧（`src/entry.js`）：`bgaLocateConflict` 改为"清选中 → 按 ID 选中焊盘 → 读已选列表确认 → 失败退回网络高亮"；拾取不再隐藏弹窗，用 `pickSeq` 序号丢弃取消后迟到的拾取结果，新增 `bgaCancelPickFromUi`。弹窗侧（`iframe/fanout.html`）：冲突行加 `rowItem` 类；拾取时自己折叠，按钮与标题切换，在父文档上挂 `contextmenu` 捕获监听实现右键取消。

**Tech Stack:** 嘉立创EDA专业版扩展；沙箱入口为无依赖的 ES5 JavaScript；弹窗是单文件 HTML + Canvas；测试为纯 Node（`assert` + `vm`）；打包用 `pack.ps1`。

**Spec:** `docs/superpowers/specs/2026-12-12-bga-fanout-pick-flow-design.md`

## Global Constraints

- **分支 / 目录**：只在本 worktree 工作——`algorithm` 分支，`E:\deepseek harness\bga-fanout-algo`。**不要 `git checkout` 别的分支**（`CONTRIBUTING.md` §1）。
- **禁止 `git add -A` / `git add .`**：每个任务只 add 自己改的文件；提交前先 `git status`，确认暂存区里没有别人的文件（`CONTRIBUTING.md` §5）。
- **跨窗口改动**：`iframe/fanout.html`、`src/entry.js`、`test/entry.test.js` 按 `CONTRIBUTING.md` 归 UI 窗口；本次由用户要求算法窗口代改，**每条提交信息都要写明原因**。
- **不改版本号**（`extension.json` 的 `version` 与 `src/entry.js` 的 `BGA.version` 都不动），不改 `README.md`（`CONTRIBUTING.md` §4）。
- `src/entry.js` 与 `iframe/fanout.html` 的内联脚本只用 ES5 写法（`var`、`function`）。
- 测试命令（退出码 0 才算通过）：`node test\geometry.test.js`、`node test\rule.test.js`、`node test\units.test.js`、`node test\entry.test.js`。
- `test/entry.test.js` 优先读 `js/index.js`（打包产物），**跑之前先打包**：`powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1`；打包后第一行应为 `bundle: js/index.js (packed bundle)`。
- 注释用中文，写"为什么"。
- 不 `git push`。
- 基线（`algorithm` @ `2ba7ee2`，已实测）：geometry 60 passed、rule 14 passed、units 13 passed、entry 107 passed。

## File Structure

```
bga-fanout-algo/
├─ src/entry.js             # 沙箱入口：定位改选中焊盘、拾取不隐藏 + 迟到结果丢弃（Task 1、2）
├─ iframe/fanout.html       # 弹窗：悬停高亮、拾取折叠 / 右键 / 按钮取消（Task 3）
├─ test/entry.test.js       # 入口单测（Task 1、2）
├─ .superpowers/sdd/conflict-locate-iframe-smoke.cjs   # 弹窗冒烟，不进提交（Task 3）
├─ js/index.js              # 产物（pack.ps1 生成，不进 git）
└─ dist/                    # 产物 .eext（不进 git）
```

每个替换块都带 `<!-- patch:文件:名字 -->` 标记和 `old:` / `new:`：`old` 在当前文件里**恰好出现一次**，照着替换即可，不要顺手改别的。

---

### Task 1: 定位改为只选中焊盘

**Files:**
- Modify: `src/entry.js`（读焊盘时存 `primitiveId`；`bgaLocateConflict` 改选中；新增 `bgaFallbackHighlight`）
- Test: `test/entry.test.js`（假 `eda` 补选中接口；`makeFinePins` 带 `primitiveId`；改 2 条既有用例；新增 4 条）

**Interfaces:**
- Consumes: `eda.pcb_SelectControl.clearSelected / doSelectPrimitives / getAllSelectedPrimitives_PrimitiveId`、`eda.pcb_Net.unhighlightAllNets / highlightNet`、既有的 `bgaAsPromise`。
- Produces: 焊盘投影多一个 `primitiveId`（string，取不到为 `''`）；`bgaFallbackHighlight(net)`；`bgaLocateConflict` 行为改为"选中焊盘优先"。

- [ ] **Step 1: 写失败测试**

1a. `test/entry.test.js` —— 记账字段：

<!-- patch:test/entry.test.js:calls -->
old:
```js
    toasts: [], iframe: [], added: [], removed: [], clearSelected: 0, highlighted: [],
```
new:
```js
    toasts: [], iframe: [], added: [], removed: [], clearSelected: 0, highlighted: [],
    // 0.4.2 定位：doSelectPrimitives 收到的 id 数组、读已选列表的次数、取消全部网络高亮的次数。
    selected: [], selectedRead: 0, unhighlighted: 0,
```
<!-- /patch -->

1b. 选中状态的"板子状态"：

<!-- patch:test/entry.test.js:selectedIds -->
old:
```js
  const listeners = {};
  const frame = cfg.frame || 'show';
```
new:
```js
  const listeners = {};
  // 0.4.2：按 ID 选中的"板子状态"。cfg.selectByIdNoop = 返回 true 但什么也没选中（假成功）；
  // cfg.selectByIdRejects = 接口拒绝；cfg.selectByIdReturnsFalse = 返回 false。
  let selectedIds = [];
  const frame = cfg.frame || 'show';
```
<!-- /patch -->

1c. 假 `pcb_SelectControl` 补两个接口：

<!-- patch:test/entry.test.js:selectControl -->
old:
```js
    pcb_SelectControl: {
      clearSelected: function () { calls.clearSelected++; },
      getAllSelectedPrimitives: function () {
        if (cfg.selectThrows) { throw new Error('select read failed'); }
        return Promise.resolve(cfg.prims || []);
      }
    },
```
new:
```js
    pcb_SelectControl: {
      clearSelected: function () { calls.clearSelected++; selectedIds = []; },
      getAllSelectedPrimitives: function () {
        if (cfg.selectThrows) { throw new Error('select read failed'); }
        return Promise.resolve(cfg.prims || []);
      },
      doSelectPrimitives: function (ids) {
        // 重新装一遍：沙箱里的数组来自另一个 realm，原样记账会让 deepStrictEqual 因原型不同而失败。
        const src = Array.isArray(ids) ? ids : [ids];
        const list = [];
        for (let i = 0; i < src.length; i++) { list.push(src[i]); }
        calls.selected.push(list);
        if (cfg.selectByIdRejects) { return Promise.reject(new Error('select by id failed')); }
        if (cfg.selectByIdReturnsFalse) { return Promise.resolve(false); }
        if (!cfg.selectByIdNoop) { selectedIds = list.slice(); }
        return Promise.resolve(true);
      },
      getAllSelectedPrimitives_PrimitiveId: function () {
        calls.selectedRead++;
        return Promise.resolve(selectedIds.slice());
      }
    },
```
<!-- /patch -->

1d. 老客户端开关（放在 `const eda = { … };` 之后）：

<!-- patch:test/entry.test.js:noSelectByIdApi -->
old:
```js
        if (cfg.pinsReject) { return Promise.reject(new Error('pins read failed')); }
        return Promise.resolve(cfg.pins === undefined ? makePins() : cfg.pins);
      }
    }
  };
```
new:
```js
        if (cfg.pinsReject) { return Promise.reject(new Error('pins read failed')); }
        return Promise.resolve(cfg.pins === undefined ? makePins() : cfg.pins);
      }
    }
  };
  // cfg.noSelectByIdApi：老客户端没有按 ID 选中 / 读已选 ID 的接口。
  if (cfg.noSelectByIdApi) {
    eda.pcb_SelectControl.doSelectPrimitives = undefined;
    eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId = undefined;
  }
```
<!-- /patch -->

1e. 假 `pcb_Net` 补 `unhighlightAllNets`：

<!-- patch:test/entry.test.js:pcbNet -->
old:
```js
    eda.pcb_Net = {
      highlightNet: function (net) {
        calls.highlighted.push(net);
        if (cfg.highlightThrows) { throw new Error('highlight failed'); }
      }
    };
```
new:
```js
    eda.pcb_Net = {
      highlightNet: function (net) {
        calls.highlighted.push(net);
        if (cfg.highlightThrows) { throw new Error('highlight failed'); }
      },
      unhighlightAllNets: function () { calls.unhighlighted++; }
    };
```
<!-- /patch -->

1f. `makeFinePins` 的每颗球带 `primitiveId`：

<!-- patch:test/entry.test.js:makeFinePins -->
old:
```js
      pins.push({
        padNumber: 'P' + (r * n + c),
        x: x0 + c * pitchMil,
        y: y0 + r * pitchMil,
        diameter: padMil,
        net: netOf(r, c)
      });
```
new:
```js
      const pin = {
        padNumber: 'P' + (r * n + c),
        x: x0 + c * pitchMil,
        y: y0 + r * pitchMil,
        diameter: padMil,
        net: netOf(r, c)
      };
      // cfg.noPrimitiveId：造"读不到图元 ID"的样本（定位只能退回网络高亮）。
      if (!cfg.noPrimitiveId) { pin.primitiveId = 'pad_' + r + '_' + c; }
      pins.push(pin);
```
<!-- /patch -->

1g. 改既有用例"有网络的球"：

<!-- patch:test/entry.test.js:locateNet -->
old:
```js
  await test('locate：有网络的球 -> 高亮该网络 + 视图缩放到以它为中心 ±20 pitch', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaInstallActions().locate, ctx.bgaLocateConflict, 'actions.locate 没装上');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
```
new:
```js
  await test('locate：有网络的球 -> 只选中该焊盘（不高亮网络）+ 视图缩放到以它为中心 ±20 pitch', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(pad.primitiveId, 'pad_0_7');
    assert.strictEqual(ctx.bgaInstallActions().locate, ctx.bgaLocateConflict, 'actions.locate 没装上');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.clearSelected, 1, '定位前要先清掉旧的选中');
    assert.deepStrictEqual(fake.calls.selected, [[pad.primitiveId]]);
    assert.strictEqual(fake.calls.highlighted.length, 0, '选中成功时不该高亮网络');
    assert.strictEqual(fake.calls.unhighlighted, 0);
```
<!-- /patch -->

1h. 改既有用例"无网络的球"（两处）：

<!-- patch:test/entry.test.js:locateNoNetTitle -->
old:
```js
  await test('locate：无网络的球 -> 不高亮，仍移动视图，toast 不带网络名', async function () {
```
new:
```js
  await test('locate：无网络的球 -> 只选中焊盘、不高亮，仍移动视图，toast 不带网络名', async function () {
```
<!-- /patch -->

<!-- patch:test/entry.test.js:locateNoNetBody -->
old:
```js
    assert.strictEqual(pad.net, '');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    assert.strictEqual(fake.calls.highlighted.length, 0);
```
new:
```js
    assert.strictEqual(pad.net, '');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.deepStrictEqual(fake.calls.selected, [[pad.primitiveId]]);
    assert.strictEqual(fake.calls.highlighted.length, 0);
```
<!-- /patch -->

1i. 新增 4 条（插在"弹窗侧（0.4.1）"那条用例之前）：

<!-- patch:test/entry.test.js:locateNew -->
old:
```js
  await test('弹窗侧（0.4.1）：统计行 #stats 在顶栏之后，顶栏里不再有统计项', function () {
```
new:
```js
  await test('locate：选中失败（已选列表里没有它）-> 退回"只高亮它所在的网络"', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14), selectByIdNoop: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.deepStrictEqual(fake.calls.selected, [[pad.primitiveId]]);
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('locate：doSelectPrimitives 拒绝 -> 退回网络高亮，不抛', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14), selectByIdRejects: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('locate：焊盘读不到图元 ID -> 不调选中接口，直接退回网络高亮', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14, { noPrimitiveId: true }) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(pad.primitiveId, '');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.selected.length, 0);
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('locate：老客户端没有按 ID 选中的接口 -> 退回网络高亮', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14), noSelectByIdApi: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.selected.length, 0);
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('弹窗侧（0.4.1）：统计行 #stats 在顶栏之后，顶栏里不再有统计项', function () {
```
<!-- /patch -->

- [ ] **Step 2: 打包并跑测试确认失败**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: FAIL，`AssertionError: Expected values to be strictly equal`（`locate：有网络的球` 断言 `pad.primitiveId` 为 `'pad_0_7'`，此时沙箱还没把这个字段投影出来）。退出码 1。

- [ ] **Step 3: 实现**

3a. `src/entry.js` —— 读焊盘时存图元 ID：

<!-- patch:src/entry.js:padPrimitiveId -->
old:
```js
        var num = (pin.padNumber !== undefined) ? pin.padNumber
                : (pin.number !== undefined ? pin.number : (pin.pinNumber !== undefined ? pin.pinNumber : ''));
        return {
          number: String(num),
```
new:
```js
        var num = (pin.padNumber !== undefined) ? pin.padNumber
                : (pin.number !== undefined ? pin.number : (pin.pinNumber !== undefined ? pin.pinNumber : ''));
        // 图元 ID：点击冲突定位时要按 ID 选中这颗焊盘。接口形状各版本不一，逐级回退；取不到就留空。
        var pid = '';
        try {
          if (typeof pin.getState_PrimitiveId === 'function') { pid = pin.getState_PrimitiveId(); }
          else if (pin.primitiveId) { pid = pin.primitiveId; }
          else if (pin.id) { pid = pin.id; }
        } catch (e) { pid = ''; }
        return {
          number: String(num),
          primitiveId: (pid === undefined || pid === null) ? '' : String(pid),
```
<!-- /patch -->

3b. 函数头注释：

<!-- patch:src/entry.js:locateHeader -->
old:
```js
/* ---------------- 0.4.1：点击冲突定位到画布 ----------------
 * 高亮这颗球所在的网络，并把视图缩放到以它为中心的窗口。
 * 返回 true = 定位成功（弹窗据此收起）；false = 只提示，不动视图。
 * 永不抛：平台接口缺失或同步抛都只吞掉。 */
```
new:
```js
/* ---------------- 0.4.1：点击冲突定位到画布 ----------------
 * 只选中这颗球的焊盘图元，并把视图缩放到以它为中心的窗口。
 * 选中失败（接口缺失 / 抛 / 已选列表里没有它）时退回"只高亮它所在的网络"。
 * 返回 true = 定位成功（弹窗据此收起）；false = 只提示，不动视图。
 * 永不抛：平台接口缺失或同步抛都只吞掉。 */
```
<!-- /patch -->

3c. 高亮网络那一段改成"清选中 → 按 ID 选中 → 确认 → 失败退回"：

<!-- patch:src/entry.js:locateSelect -->
old:
```js
  var net = (typeof pad.net === 'string') ? pad.net : '';
  if (net && eda.pcb_Net && typeof eda.pcb_Net.highlightNet === 'function') {
    try { eda.pcb_Net.highlightNet(net); } catch (e) { /* 高亮失败不影响定位 */ }
  }
```
new:
```js
  var net = (typeof pad.net === 'string') ? pad.net : '';
  var sel = eda.pcb_SelectControl || {};
  // 先清掉上一次的选中：画布上只留这一颗。
  try { if (typeof sel.clearSelected === 'function') { sel.clearSelected(); } } catch (e) { /* 忽略 */ }
  var pid = (typeof pad.primitiveId === 'string') ? pad.primitiveId : '';
  if (pid && typeof sel.doSelectPrimitives === 'function' &&
      typeof sel.getAllSelectedPrimitives_PrimitiveId === 'function') {
    // 选中后读一次已选列表确认：接口返回 true 不等于真的选中了。
    bgaAsPromise(function () { return sel.doSelectPrimitives([pid]); })
      .then(function () {
        return bgaAsPromise(function () { return sel.getAllSelectedPrimitives_PrimitiveId(); })
          .then(function (ids) {
            return !!(ids && typeof ids.indexOf === 'function' && ids.indexOf(pid) >= 0);
          }, function () { return false; });
      }, function () { return false; })
      .then(function (selected) {
        if (!selected) { bgaFallbackHighlight(net); }
      });
  } else {
    bgaFallbackHighlight(net);
  }
```
<!-- /patch -->

3d. 函数之后加退回函数：

<!-- patch:src/entry.js:fallbackHighlight -->
old:
```js
  bgaToast(net ? '已定位到球 ' + number + '（网络 ' + net + '）' : '已定位到球 ' + number, 'info');
  return true;
}
```
new:
```js
  bgaToast(net ? '已定位到球 ' + number + '（网络 ' + net + '）' : '已定位到球 ' + number, 'info');
  return true;
}

// 定位的退路：清掉所有网络高亮后只高亮这一条网络。net 为空什么都不做。
function bgaFallbackHighlight(net) {
  if (!net) { return; }
  try {
    if (eda.pcb_Net && typeof eda.pcb_Net.unhighlightAllNets === 'function') { eda.pcb_Net.unhighlightAllNets(); }
  } catch (e) { /* 忽略 */ }
  try {
    if (eda.pcb_Net && typeof eda.pcb_Net.highlightNet === 'function') { eda.pcb_Net.highlightNet(net); }
  } catch (e2) { /* 忽略 */ }
}
```
<!-- /patch -->

- [ ] **Step 4: 打包并跑测试确认通过**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: PASS，最后一行 `111 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/entry.test.js
git commit -m "feat(entry): 定位改为只选中该球的焊盘，选中失败退回网络高亮（跨窗口改动，用户要求算法窗口代改）"
```

---

### Task 2: 拾取期间不隐藏弹窗，丢弃迟到的拾取结果

**Files:**
- Modify: `src/entry.js`（`bgaState` 加 `pickSeq`；`bgaRequestPick` 不再隐藏；`bgaCancelPick` 加序号 + 新增 `bgaCancelPickFromUi`；`bgaOnCanvasPick` 判序号；`bgaInstallActions` 改挂 `cancelPick`）
- Test: `test/entry.test.js`（改 5 处既有断言，新增 2 条）

**Interfaces:**
- Consumes: `bgaAsPromise`、`bgaPickComponent`、`bgaLoadComponent`、`bgaPickFailed`、`bgaShowFrame`（都已在 `entry.js` 里）。
- Produces: `st.pickSeq`（number）；`bgaCancelPickFromUi()`；`actions.cancelPick === bgaCancelPickFromUi`。

- [ ] **Step 1: 写失败测试**

1a. 改"bgaRequestPick"用例（两处）：

<!-- patch:test/entry.test.js:pickTitle -->
old:
```js
  await test('bgaRequestPick()：隐藏弹窗 + 清选 + 注册 bgaPick 鼠标监听 + 提示', async function () {
```
new:
```js
  await test('bgaRequestPick()：不隐藏弹窗 + 清选 + 注册 bgaPick 鼠标监听 + 提示', async function () {
```
<!-- /patch -->

<!-- patch:test/entry.test.js:pickHide -->
old:
```js
    assert.deepStrictEqual(fake.calls.iframe, [['hide', 'bgaFanout']]);
    assert.strictEqual(fake.calls.clearSelected, 1);
```
new:
```js
    assert.ok(!fake.calls.iframe.some(function (c) { return c[0] === 'hide'; }), '拾取期间弹窗只折叠，不隐藏');
    assert.strictEqual(fake.calls.clearSelected, 1);
```
<!-- /patch -->

<!-- patch:test/entry.test.js:pickToast -->
old:
```js
    assert.strictEqual(fake.calls.toasts[0].msg, '请在画布上点击目标 BGA');
```
new:
```js
    assert.strictEqual(fake.calls.toasts[0].msg, '请在画布上点击目标 BGA（右键取消）');
```
<!-- /patch -->

1b. 改"拾取→读板"用例里对窗口的断言：

<!-- patch:test/entry.test.js:pickReadIframe -->
old:
```js
    // 拾取成功后重新打开弹窗
    assert.strictEqual(fake.calls.iframe[0][0], 'hide');
    assert.strictEqual(fake.calls.iframe[1][0], 'show');
```
new:
```js
    // 拾取成功后确保弹窗可见（拾取期间不隐藏，所以这里只有 show）
    assert.ok(!fake.calls.iframe.some(function (c) { return c[0] === 'hide'; }));
    assert.strictEqual(fake.calls.iframe[0][0], 'show');
```
<!-- /patch -->

1c. 改写"hideIFrame 返回裸 true"用例：

<!-- patch:test/entry.test.js:pickNoHide -->
old:
```js
  await test('hideIFrame 返回裸 true（非 promise）：bgaRequestPick 不抛，监听照常注册', async function () {
    const { ctx, fake } = load({ frame: 'show', hideReturn: true });
    assert.doesNotThrow(function () { ctx.bgaRequestPick(); });
    await settle();
    assert.strictEqual(fake.calls.added.length, 1);
```
new:
```js
  await test('bgaRequestPick：从不调用 hideIFrame（折叠由弹窗自己负责），监听照常注册', async function () {
    const { ctx, fake } = load({ frame: 'show', hideReturn: true });
    assert.doesNotThrow(function () { ctx.bgaRequestPick(); });
    await settle();
    assert.ok(!fake.calls.iframe.some(function (c) { return c[0] === 'hide'; }));
    assert.strictEqual(fake.calls.added.length, 1);
```
<!-- /patch -->

1d. 改标题与一条过期注释：

<!-- patch:test/entry.test.js:noIframeTitle -->
old:
```js
  await test('eda.sys_IFrame 整体缺失：bgaRequestPick 也不抛（hide 归一化为 false）', async function () {
```
new:
```js
  await test('eda.sys_IFrame 整体缺失：bgaRequestPick 也不抛（拾取不再依赖窗口接口）', async function () {
```
<!-- /patch -->

<!-- patch:test/entry.test.js:staleComment -->
old:
```js
    // 重开窗口：先 hide（进入拾取时），失败后重新 show
```
new:
```js
    // 失败后重新 show（拾取期间弹窗只折叠，没有 hide）
```
<!-- /patch -->

1e. 新增 2 条（插在"openFanoutDialog() 先清掉上一次遗留的 pick 监听"用例之后）：

<!-- patch:test/entry.test.js:pickNew -->
old:
```js
    assert.ok(removedAfter.indexOf('bgaPick') >= 0, '开窗时未撤销遗留监听');
    assert.strictEqual(fake.listeners.bgaPick, undefined, '遗留监听仍在，下一次普通选中会误触发拾取');
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未打开');
  });
```
new:
```js
    assert.ok(removedAfter.indexOf('bgaPick') >= 0, '开窗时未撤销遗留监听');
    assert.strictEqual(fake.listeners.bgaPick, undefined, '遗留监听仍在，下一次普通选中会误触发拾取');
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未打开');
  });

  await test('actions.cancelPick：摘监听 + phase 复位 + toast「已取消选择器件」', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaRequestPick();
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.strictEqual(ctx.bgaInstallActions().cancelPick, ctx.bgaCancelPickFromUi, 'actions.cancelPick 没装上');
    ctx.bgaInstallActions().cancelPick();
    await settle();
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.phase, 'idle');
    assert.strictEqual(fake.listeners.bgaPick, undefined, '监听没摘');
    assert.ok(fake.calls.removed.indexOf('bgaPick') >= 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已取消选择器件');
    assert.strictEqual(last.type, 'info');
  });

  await test('取消后迟到的拾取结果被丢弃：不载入、不报错', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1' }]
    });
    ctx.bgaRequestPick();
    await settle();
    const late = fake.listeners.bgaPick;   // 选中事件已触发，读选中集的 promise 还没回来
    assert.strictEqual(typeof late, 'function');
    late();
    ctx.bgaInstallActions().cancelPick();   // 同一拍里用户右键取消
    await settle();
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.component, null, '迟到的结果被载入了');
    assert.strictEqual(st.error, null, '迟到的结果报了错');
    assert.strictEqual(st.phase, 'idle');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已取消选择器件');
  });
```
<!-- /patch -->

- [ ] **Step 2: 打包并跑测试确认失败**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: FAIL，`AssertionError: 拾取期间弹窗只折叠，不隐藏`（`bgaRequestPick()：不隐藏弹窗` 那条；实现前仍会 hide）。退出码 1。

- [ ] **Step 3: 实现**

3a. 初始状态加 `pickSeq`：

<!-- patch:src/entry.js:pickSeq -->
old:
```js
      // 当前器件的推荐参数（geoRecommend 的结果）；没有器件或识别不出方阵时为 null。
      recommend: null,
```
new:
```js
      // 当前器件的推荐参数（geoRecommend 的结果）；没有器件或识别不出方阵时为 null。
      recommend: null,
      // 拾取序号：每次开始 / 取消拾取都加一；结果返回时序号对不上就说明已被取消，丢弃。
      pickSeq: 0,
```
<!-- /patch -->

3b. `bgaCancelPick` 加序号、取消入口换成带提示的版本：

<!-- patch:src/entry.js:cancelPick -->
old:
```js
  try {
    eda.pcb_Event.removeEventListener('bgaPick');
  } catch (e) { /* 忽略 */ }
  if (st.phase === 'picking') {
    st.phase = st.component ? 'loaded' : 'idle';
    hadPick = true;
  }
  // Task 6 才安装 actions；已经安装过就把取消入口挂上去（幂等）。
  if (st.actions) { st.actions.cancelPick = bgaCancelPick; }
  if (hadPick) { bgaBump(); }
}
```
new:
```js
  try {
    eda.pcb_Event.removeEventListener('bgaPick');
  } catch (e) { /* 忽略 */ }
  // 序号加一：在途的拾取结果（读选中集 / 读器件的 promise）回来时靠它认出"已取消"。
  st.pickSeq = (st.pickSeq || 0) + 1;
  if (st.phase === 'picking') {
    st.phase = st.component ? 'loaded' : 'idle';
    hadPick = true;
  }
  // Task 6 才安装 actions；已经安装过就把取消入口挂上去（幂等）。
  if (st.actions) { st.actions.cancelPick = bgaCancelPickFromUi; }
  if (hadPick) { bgaBump(); }
}

// 弹窗发起的取消（右键 / 「取消选择」按钮）：除了收口，再给用户一句明确的反馈。
function bgaCancelPickFromUi() {
  bgaCancelPick();
  bgaToast('已取消选择器件', 'info');
}
```
<!-- /patch -->

3c. `bgaRequestPick` 不再隐藏弹窗：

<!-- patch:src/entry.js:requestPick -->
old:
```js
function bgaRequestPick() {
  var st = bgaState();
  var prevPhase = st.phase;
  try {
    st.phase = 'picking';
    st.error = null;
    bgaBump();
    bgaHideFrame().then(function () {
      bgaToast('请在画布上点击目标 BGA', 'info');
      try {
        eda.pcb_SelectControl.clearSelected();
      } catch (e) { /* 忽略 */ }
      if (!eda.pcb_Event.isEventListenerAlreadyExist('bgaPick')) {
        eda.pcb_Event.addMouseEventListener('bgaPick', 'selected', bgaOnCanvasPick, true);
      }
    }).catch(function () {
      st.phase = prevPhase;
      bgaToast('无法进入拾取模式', 'error');
    });
  } catch (e) {
    // 同步抛（sys_IFrame / pcb_Event 缺失或形状不符）也必须收口，不能冒到菜单处理器。
    st.phase = prevPhase;
    bgaToast('无法进入拾取模式', 'error');
  }
}
```
new:
```js
function bgaRequestPick() {
  var st = bgaState();
  var prevPhase = st.phase;
  try {
    st.phase = 'picking';
    st.error = null;
    st.pickSeq = (st.pickSeq || 0) + 1;
    bgaBump();
    // 拾取期间弹窗只折叠、不隐藏：顶栏留着「取消选择」，画布上右键也能取消。
    bgaToast('请在画布上点击目标 BGA（右键取消）', 'info');
    try {
      eda.pcb_SelectControl.clearSelected();
    } catch (e) { /* 忽略 */ }
    if (!eda.pcb_Event.isEventListenerAlreadyExist('bgaPick')) {
      eda.pcb_Event.addMouseEventListener('bgaPick', 'selected', bgaOnCanvasPick, true);
    }
  } catch (e) {
    // 同步抛（pcb_Event / pcb_SelectControl 缺失或形状不符）也必须收口，不能冒到菜单处理器。
    st.phase = prevPhase;
    bgaToast('无法进入拾取模式', 'error');
  }
}
```
<!-- /patch -->

3d. `bgaOnCanvasPick` 判序号：

<!-- patch:src/entry.js:onCanvasPick -->
old:
```js
function bgaOnCanvasPick() {
  var st = bgaState();
  try { eda.pcb_Event.removeEventListener('bgaPick'); } catch (e) { /* 忽略 */ }
  // 平台可能在这里同步抛（监听已摘了）：必须归一化成 rejection，否则异常会冒进
  // 事件分发器，而 phase 永远停在 'picking'。
  bgaAsPromise(function () {
    return eda.pcb_SelectControl.getAllSelectedPrimitives();
  }).then(function (prims) {
    var comp = bgaPickComponent(prims || []);
```
new:
```js
function bgaOnCanvasPick() {
  var st = bgaState();
  var seq = st.pickSeq || 0;
  try { eda.pcb_Event.removeEventListener('bgaPick'); } catch (e) { /* 忽略 */ }
  // 平台可能在这里同步抛（监听已摘了）：必须归一化成 rejection，否则异常会冒进
  // 事件分发器，而 phase 永远停在 'picking'。
  bgaAsPromise(function () {
    return eda.pcb_SelectControl.getAllSelectedPrimitives();
  }).then(function (prims) {
    // 期间用户已取消（右键 / 按钮）：迟到的结果直接丢弃，不载入、不报错。
    if (st.pickSeq !== seq) { return null; }
    var comp = bgaPickComponent(prims || []);
```
<!-- /patch -->

<!-- patch:src/entry.js:onCanvasPickFail -->
old:
```js
  }, function (e) {
    // 第二参数只盖住"读选中集"这一步：消息才能和"读器件/焊盘"失败区分开，
    // 用户看到"读取选中对象失败"知道该重选，看到"读取选中器件失败"知道是板数据读不出。
    bgaPickFailed(st, '读取选中对象失败：' + (e && e.message ? e.message : e), 'error');
  }).catch(function (e) {
    bgaPickFailed(st, '读取选中器件失败：' + (e && e.message ? e.message : e), 'error');
  });
}
```
new:
```js
  }, function (e) {
    if (st.pickSeq !== seq) { return; }
    // 第二参数只盖住"读选中集"这一步：消息才能和"读器件/焊盘"失败区分开，
    // 用户看到"读取选中对象失败"知道该重选，看到"读取选中器件失败"知道是板数据读不出。
    bgaPickFailed(st, '读取选中对象失败：' + (e && e.message ? e.message : e), 'error');
  }).catch(function (e) {
    if (st.pickSeq !== seq) { return; }
    bgaPickFailed(st, '读取选中器件失败：' + (e && e.message ? e.message : e), 'error');
  });
}
```
<!-- /patch -->

3e. `bgaInstallActions` 的取消入口：

<!-- patch:src/entry.js:installCancelPick -->
old:
```js
    cancelPick: bgaCancelPick,
```
new:
```js
    cancelPick: bgaCancelPickFromUi,
```
<!-- /patch -->

- [ ] **Step 4: 打包并跑测试确认通过**

Run:
```
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: PASS，最后一行 `113 passed`，退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/entry.test.js
git commit -m "feat(entry): 拾取期间弹窗只折叠不隐藏，取消拾取丢弃迟到结果（跨窗口改动，用户要求算法窗口代改）"
```

---

### Task 3: 弹窗 —— 悬停高亮、拾取折叠、右键与按钮取消

**Files:**
- Modify: `iframe/fanout.html`
- Create: `.superpowers/sdd/conflict-locate-iframe-smoke.cjs`（冒烟脚本，不进提交）

**Interfaces:**
- Consumes: `actions.pick` / `actions.cancelPick` / `actions.locate` / `actions.resize`（Task 1、2 与既有动作）、既有的 `collapseDialog()` / `expandDialog()` / `state()` / `call()` / `render()`。
- Produces: `pickingNow(st)`、`collapsedByPick`、`parentMenuDoc`（弹窗内部）。

- [ ] **Step 1: 写冒烟脚本**

创建 `.superpowers/sdd/conflict-locate-iframe-smoke.cjs`：

<!-- smoke:conflict-locate-iframe-smoke.cjs -->
```js
'use strict';
/* 0.4.2 冒烟：冲突行悬停类、拾取折叠 / 右键取消 / 展开。用极简 DOM 桩在 Node 里跑
 * iframe/fanout.html 的内联脚本。
 *   1) 可点的冲突行有 rowItem 类，计划级行没有；
 *   2) 点逐球行 -> locate + 收起；点画布红圈 -> locate + 收起；点空白不触发；
 *   3) 没有器件时 #stats 隐藏，有器件时显示；
 *   4) 点「选择器件」-> pick + resize:52；拾取中按钮变「取消选择」、标题变提示、父文档挂上 contextmenu；
 *   5) 父文档 contextmenu -> cancelPick，随后展开（resize:660）、监听摘掉、按钮恢复；
 *   6) 拾取中再点按钮 -> cancelPick；
 *   7) locate 返回 false 时不收起。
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
['id="stats"', 'id="recBtn"', 'id="sDev"', 'rowItem'].forEach(function (needle) {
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
  // classList 必须是真集合：收起 / 展开靠 body 上的 collapsed 类，contains 恒为 false 的桩会让展开失效。
  const classes = [];
  return {
    tagName: tag, children: [], className: '', style: {}, value: '', textContent: '',
    placeholder: '', step: '', checked: false, disabled: false, title: '', width: 0, height: 0,
    _html: '', _attrs: {}, _listeners: {},
    classList: {
      add: function (c) { if (classes.indexOf(c) < 0) { classes.push(c); } },
      remove: function (c) { const i = classes.indexOf(c); if (i >= 0) { classes.splice(i, 1); } },
      contains: function (c) { return classes.indexOf(c) >= 0; }
    },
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

// 父文档桩：弹窗在父文档上挂 / 摘 contextmenu 捕获监听。
const parentDocListeners = {};
const parentDocument = {
  addEventListener: function (n, f, capture) {
    (parentDocListeners[n] = parentDocListeners[n] || []).push({ fn: f, capture: capture });
  },
  removeEventListener: function (n, f, capture) {
    const list = parentDocListeners[n] || [];
    const i = list.findIndex(function (x) { return x.fn === f && x.capture === capture; });
    if (i >= 0) { list.splice(i, 1); }
  },
  fire: function (n) { (parentDocListeners[n] || []).slice().forEach(function (x) { x.fn({}); }); },
  count: function (n) { return (parentDocListeners[n] || []).length; }
};

const document = {
  body: makeEl('body'),
  activeElement: null,
  getElementById: function (id) { return el(id); },
  createElement: function (tag) { return makeEl(tag); },
  querySelectorAll: function () { return []; }
};

const sandbox = {
  window: {
    parent: { _EXTAPI_SCRIPT_SPACES_: {}, document: parentDocument },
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
function bump() { state.revision++; }
state.actions = {
  setParams: function () {}, setNets: function () {},
  highlight: function () {}, apply: function () {}, undoLast: function () {},
  lowerRule: function () {}, writeRule: function () {}, recommend: function () {},
  resize: function (o) { calls.push('resize:' + o.height); },
  // A1 定位成功；A2 模拟失败（返回 false）。
  locate: function (o) { calls.push('locate:' + o.number); return o.number === 'A1'; },
  pick: function () { calls.push('pick'); state.phase = 'picking'; bump(); },
  cancelPick: function () { calls.push('cancelPick'); state.phase = 'loaded'; bump(); }
};
const eda = { __bgaFanout: state, __bgaFanoutAlive: 0 };
sandbox.window.parent._EXTAPI_SCRIPT_SPACES_[UUID] = { eda: eda };

vm.createContext(sandbox);
vm.runInContext(m[1], sandbox, { filename: 'fanout-inline.js' });

function rerender() { bump(); sandbox.__tick(); }
function rows() { return ids.conflicts.children; }

// 3) 统计行：有器件显示，没有器件隐藏
assert.strictEqual(ids.stats.style.display, '', '有器件时 #stats 应显示');
state.component = null;
rerender();
assert.strictEqual(ids.stats.style.display, 'none', '没有器件时 #stats 应隐藏');
state.component = { primitiveId: 'comp_1', designator: 'U1' };
rerender();
assert.strictEqual(ids.stats.style.display, '', '重新选中器件后 #stats 应显示');

// 1) rowItem 类
assert.strictEqual(rows().length, 3, '冲突行数 ' + rows().length);
assert.strictEqual(rows()[0].className, 'rowItem');
assert.strictEqual(rows()[1].className, 'rowItem');
assert.notStrictEqual(rows()[2].className, 'rowItem', '计划级行不该可点');
assert.ok(!rows()[2]._listeners.click, '计划级行不该有点击监听');

// 2) 点逐球行 -> locate + 收起
calls.length = 0;
rows()[0].fire('click');
assert.deepStrictEqual(calls, ['locate:A1', 'resize:52'], JSON.stringify(calls));
assert.strictEqual(ids.collapseBtn.textContent, '展开 ▾');
assert.ok(document.body.classList.contains('collapsed'), '收起后 body 应带 collapsed 类');

// 展开回来再点画布红圈 -> locate + 收起；点空白不触发
document.body.classList.remove('collapsed');
ids.collapseBtn.textContent = '收起 ▴';
calls.length = 0;
ids.cv._listeners.click[0]({ clientX: 26, clientY: 200 });
assert.deepStrictEqual(calls, ['locate:A1', 'resize:52'], JSON.stringify(calls));
calls.length = 0;
ids.cv._listeners.click[0]({ clientX: 300, clientY: 380 });
assert.deepStrictEqual(calls, [], '点在空白处不该触发 locate');

// 7) locate 返回 false：不收起
document.body.classList.remove('collapsed');
ids.collapseBtn.textContent = '收起 ▴';
calls.length = 0;
rows()[1].fire('click');
assert.deepStrictEqual(calls, ['locate:A2'], JSON.stringify(calls));
assert.ok(!document.body.classList.contains('collapsed'), 'locate 失败时不该收起');

// 4) 点「选择器件」-> pick + 折叠；拾取中的界面
calls.length = 0;
ids.pickBtn.fire('click');
assert.deepStrictEqual(calls, ['pick', 'resize:52'], JSON.stringify(calls));
assert.strictEqual(ids.collapseBtn.textContent, '展开 ▾');
assert.strictEqual(ids.pickBtn.textContent, '取消选择');
assert.strictEqual(ids.barTitle.textContent, '点击画布上的 BGA（右键取消）');
assert.strictEqual(parentDocument.count('contextmenu'), 1, '父文档上没挂 contextmenu 监听');

// 5) 右键 -> cancelPick，随后展开、监听摘掉、按钮恢复
calls.length = 0;
parentDocument.fire('contextmenu');
assert.deepStrictEqual(calls, ['cancelPick', 'resize:660'], JSON.stringify(calls));
assert.strictEqual(ids.collapseBtn.textContent, '收起 ▴');
assert.strictEqual(ids.pickBtn.textContent, '选择器件');
assert.strictEqual(ids.barTitle.textContent, 'BGA 自动扇出 · U1');
assert.strictEqual(parentDocument.count('contextmenu'), 0, 'contextmenu 监听没摘');

// 6) 拾取中再点按钮 -> cancelPick
calls.length = 0;
ids.pickBtn.fire('click');
assert.deepStrictEqual(calls, ['pick', 'resize:52'], JSON.stringify(calls));
calls.length = 0;
ids.pickBtn.fire('click');
assert.deepStrictEqual(calls, ['cancelPick', 'resize:660'], JSON.stringify(calls));
assert.strictEqual(ids.pickBtn.textContent, '选择器件');

console.log('conflict-locate iframe smoke ok');
```
<!-- /smoke -->

- [ ] **Step 2: 跑冒烟确认失败**

Run: `node .superpowers\sdd\conflict-locate-iframe-smoke.cjs`
Expected: FAIL，`AssertionError: HTML 缺少 rowItem`（冒烟脚本开头的 HTML 检查）。退出码 1。

- [ ] **Step 3: 实现**

3a. CSS：

<!-- patch:iframe/fanout.html:css -->
old:
```css
  #conflicts div { padding: 2px 0; }
```
new:
```css
  #conflicts div { padding: 2px 0; }
  /* 可点的冲突行：悬停整行浅红底，一眼看出鼠标落在哪一行。 */
  #conflicts div.rowItem { cursor: pointer; padding: 2px 4px; border-radius: 3px; }
  #conflicts div.rowItem:hover { background: #ffebe9; }
```
<!-- /patch -->

3b. 冲突行加类：

<!-- patch:iframe/fanout.html:rowClass -->
old:
```js
      if (c.number !== '*') {
        row.style.cursor = 'pointer';
        row.title = '点击在画布上定位并高亮';
```
new:
```js
      if (c.number !== '*') {
        row.className = 'rowItem';
        row.title = '点击在画布上定位并选中该焊盘';
```
<!-- /patch -->

3c. 折叠自愈在拾取期间停用，并加拾取相关的状态与函数：

<!-- patch:iframe/fanout.html:pickingBlock -->
old:
```js
  function syncCollapsedWithHeight() {
    if (!collapsedNow()) { sawCollapsedH = false; return; }
    if (window.innerHeight < OPEN_MIN_H) { sawCollapsedH = true; return; }
    if (!sawCollapsedH) { return; }
    // 调用方就是 render()：这里只改状态与高度，画由它接着画（不递归）。
    applyCollapsed(false);
    sawCollapsedH = false;
    invalidateSize();
    call('resize', { height: OPEN_HEIGHT });
  }
```
new:
```js
  function syncCollapsedWithHeight() {
    // 拾取期间弹窗就该是收起的：用户把窗口拉高也不自愈展开。
    if (pickingNow(state())) { return; }
    if (!collapsedNow()) { sawCollapsedH = false; return; }
    if (window.innerHeight < OPEN_MIN_H) { sawCollapsedH = true; return; }
    if (!sawCollapsedH) { return; }
    // 调用方就是 render()：这里只改状态与高度，画由它接着画（不递归）。
    applyCollapsed(false);
    sawCollapsedH = false;
    invalidateSize();
    call('resize', { height: OPEN_HEIGHT });
  }

  /* ---------------- 拾取器件（0.4.2） ----------------
   * 点「选择器件」后弹窗折叠成顶栏：按钮变「取消选择」，画布上右键也能取消。
   * 平台没有右键事件，但弹窗与客户端同源，可以在父文档上挂 contextmenu 捕获监听。 */
  var collapsedByPick = false;
  var parentMenuDoc = null;

  function pickingNow(st) {
    return !!(st && st.phase === 'picking');
  }

  function onParentContextMenu() {
    if (!pickingNow(state())) { detachParentMenu(); return; }
    call('cancelPick');
    render();
  }

  function attachParentMenu() {
    if (parentMenuDoc) { return; }
    try {
      var doc = window.parent && window.parent.document;
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('contextmenu', onParentContextMenu, true);
        parentMenuDoc = doc;
      }
    } catch (e) { parentMenuDoc = null; }
  }

  function detachParentMenu() {
    if (!parentMenuDoc) { return; }
    try { parentMenuDoc.removeEventListener('contextmenu', onParentContextMenu, true); } catch (e) { /* 忽略 */ }
    parentMenuDoc = null;
  }
```
<!-- /patch -->

3d. 「选择器件」按钮：

<!-- patch:iframe/fanout.html:pickBtn -->
old:
```js
  el.pickBtn.addEventListener('click', function () { call('pick'); });
```
new:
```js
  el.pickBtn.addEventListener('click', function () {
    if (pickingNow(state())) { call('cancelPick'); render(); return; }
    collapsedByPick = true;
    // 先让沙箱进入拾取态再折叠：collapseDialog 自己会 render()，那时 phase 还没变，
    // "因拾取而收起"的标记会被当成"拾取已结束"，弹窗立刻弹回去。
    call('pick');
    collapseDialog();
    render();
  });
```
<!-- /patch -->

3e. `render()`：拾取中的按钮、标题、收起/展开与监听挂摘：

<!-- patch:iframe/fanout.html:renderPick -->
old:
```js
    // 顶栏标题带位号：选了器件才算「BGA 自动扇出 · U1」，没选就保持纯标题。
    var devName = comp ? (comp.designator || comp.primitiveId || '') : '';
    el.barTitle.textContent = devName ? ('BGA 自动扇出 · ' + devName) : 'BGA 自动扇出';
```
new:
```js
    // 顶栏标题带位号：选了器件才算「BGA 自动扇出 · U1」，没选就保持纯标题。
    // 拾取中改成操作提示：顶栏只剩这一条，用户不用猜怎么退出。
    var picking = pickingNow(st);
    var devName = comp ? (comp.designator || comp.primitiveId || '') : '';
    el.barTitle.textContent = picking ? '点击画布上的 BGA（右键取消）'
      : (devName ? ('BGA 自动扇出 · ' + devName) : 'BGA 自动扇出');
    el.pickBtn.textContent = picking ? '取消选择' : '选择器件';
    el.pickBtn.title = picking ? '取消选择器件，弹窗展开' : '在画布上点选目标 BGA';
    if (collapsedByPick && !picking) { collapsedByPick = false; expandDialog(); }
    if (picking) { attachParentMenu(); } else { detachParentMenu(); }
```
<!-- /patch -->

- [ ] **Step 4: 跑冒烟与入口套件确认通过**

Run:
```
node .superpowers\sdd\conflict-locate-iframe-smoke.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: 冒烟输出 `conflict-locate iframe smoke ok`；入口套件最后一行 `113 passed`；退出码均为 0。

- [ ] **Step 5: 提交**

```bash
git add iframe/fanout.html
git commit -m "feat(ui): 冲突行悬停高亮；拾取时折叠弹窗，右键或按钮取消并展开（跨窗口改动，用户要求算法窗口代改）"
```

---

### Task 4: 全量回归与收尾

**Files:**
- 无改动。

**Interfaces:**
- Consumes: Task 1–3。
- Produces: 无。

- [ ] **Step 1: 跑四个套件**

Run:
```
node test\geometry.test.js
node test\rule.test.js
node test\units.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
node test\entry.test.js
```
Expected: `60 passed` / `14 passed` / `13 passed` / `113 passed`，退出码均为 0。

- [ ] **Step 2: 冒烟与语法检查**

Run:
```
node .superpowers\sdd\conflict-locate-iframe-smoke.cjs
node --check src\entry.js
node --check js\index.js
```
Expected: `conflict-locate iframe smoke ok`；两个 `--check` 无输出；退出码均为 0。

- [ ] **Step 3: 确认工作区干净**

Run: `git status --short`
Expected: 无输出（`js/`、`dist/`、`.superpowers/` 被忽略）。

Run: `git log --oneline -4`
Expected: 顶上三条是 Task 1–3 的 `feat(entry)` / `feat(entry)` / `feat(ui)` 提交，下面是 `docs: 冲突悬停高亮、只选中焊盘与拾取流程设计规格`。
