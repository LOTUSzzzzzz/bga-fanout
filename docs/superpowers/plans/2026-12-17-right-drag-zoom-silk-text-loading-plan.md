# 右键拖动缩放 + 丝印文字 + 读外框的加载动画 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 画布支持按住右键拖动平移（和 PCB 画布一样）；预览画出丝印文字；读封装外框期间显示转圈。

> 执行中的修正（2026-12-17）：本计划原本写的是"右键拖动缩放"，用户指出理解错了——右键拖动是平移，缩放只靠滚轮。另一处修正：加载转圈不是右上角的小图标，而是盖住整个预览区、居中的大 loading，加载期间不画焊盘。Task 3 按修正后的行为实现。

**Architecture:** `src/geometry.js` 的 `geoParseFootprintSource` 多返回文字项；`src/entry.js` 的 `bgaReadOutline` 维护 `outlineLoading` / `outlineTexts` 并丢弃过期结果；`iframe/fanout.html` 画文字、显示转圈、处理右键拖动。

**Tech Stack:** 纯 JS；Node 单测 `node test\*.test.js`（entry 单测跑打包后的 `js/index.js`，改完 `src` 先跑 `pack.ps1`）；Playwright + Edge 渲染检查 `tools\*.cjs`。

## Global Constraints

- 版本号保持 0.4.2；不推送；不改根 `README.md`。
- 跨所有权文件（`src/entry.js`、`iframe/fanout.html`）的改动要在提交信息里写明原因。
- 只 `git add` 明确的文件；提交信息写临时文件，`git commit -F`。
- 渲染检查用 `Start-Process` + `WaitForExit(180000)`，结束后清掉残留的 Playwright Edge 进程。
- 设计文档：`docs/superpowers/specs/2026-12-17-right-drag-zoom-silk-text-loading-design.md`。
- 不做孔偏移；扇出算法、写入、撤销 / 重做、紧焊盘流程不动。
- 本计划由作者在同一会话内按 TDD 执行；代码块是改动要点，完整实现以源码为准。

---

### Task 1: 封装源文件解析出文字项

**Files:** Modify `src/geometry.js`；Test `test/geometry.test.js`

**Interfaces:** Produces `geoParseFootprintSource(...)` 返回值新增 `texts: [{ layer, x, y, angle, text, size, bold, italic, origin, reverse, mirror, family }]`（位置已换算到板坐标 mm，角度 = 封装角度 + 器件旋转，上限 500 条）。

- [ ] **Step 1: 写失败的测试**

```js
test('geoParseFootprintSource：文字项也解析出来（位置换算到板坐标，角度加器件旋转）', () => {
  const src = [
    '{"type":"STRING","ticket":1,"id":"t"}||{"layerId":3,"x":-962.6,"y":-599.7,"text":"BD","fontFamily":"得意黑","fontSize":30,"strokeWidth":8,"bold":false,"italic":false,"origin":"LEFT_BOTTOM","angle":270,"reverse":false,"mirror":false}|',
    '{"type":"STRING","ticket":2,"id":"u"}||{"layerId":1,"x":0,"y":0,"text":"铜层不要"}|'
  ].join('\n');
  const r = g.geoParseFootprintSource(src, 1245, 60, 90, 0.0254);
  assert.strictEqual(r.texts.length, 1);
  const t = r.texts[0];
  assert.strictEqual(t.text, 'BD');
  assert.strictEqual(t.layer, 3);
  assert.strictEqual(t.angle, 360);
  assert.ok(Math.abs(t.x - (599.7 + 1245) * 0.0254) < 1e-9 && Math.abs(t.y - (-962.6 + 60) * 0.0254) < 1e-9, JSON.stringify(t));
  assert.ok(Math.abs(t.size - 30 * 0.0254) < 1e-12);
  assert.strictEqual(t.origin, 'LEFT_BOTTOM');
  assert.strictEqual(t.reverse, false);
  assert.strictEqual(t.mirror, false);
  assert.strictEqual(t.family, '得意黑');
});
```

- [ ] **Step 2: 跑测试确认失败** — `node test\geometry.test.js` → FAIL（`r.texts` 为 undefined）。
- [ ] **Step 3: 实现** — 返回值加 `texts: []`；循环里 `head.type === 'STRING'` 且层 ∈ {3,4,9,10} 时 push 一项；超过 500 条停。
- [ ] **Step 4: 跑测试确认通过** — `117 + 1 passed`。
- [ ] **Step 5: 提交** — `git add src/geometry.js test/geometry.test.js`。

---

### Task 2: 入口：转圈状态与文字

**Files:** Modify `src/entry.js`；Test `test/entry.test.js`

**Interfaces:** Consumes `geoParseFootprintSource` 的 `texts`；Produces 状态 `outlineTexts`、`outlineLoading`。

- [ ] **Step 1: 写失败的测试**

```js
  await test('读封装外框：读的过程中 outlineLoading 为 true，读完变 false；文字进 st.outlineTexts', async function () {
    const src = '{"type":"POLY","ticket":1,"id":"a"}||{"layerId":3,"width":6,"path":[0,0,"L",100,0]}|\n' +
      '{"type":"STRING","ticket":2,"id":"t"}||{"layerId":3,"x":10,"y":20,"text":"BD","fontSize":30,"angle":0,"origin":"LEFT_BOTTOM"}|\n';
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3), footprint: { libraryUuid: 'L', uuid: 'F' }, footprintSource: src });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.outlineLoading, true, '读的时候要显示转圈');
    await settle();
    assert.strictEqual(st.outlineLoading, false);
    assert.strictEqual(st.outline.length, 1);
    assert.strictEqual(st.outlineTexts.length, 1);
    assert.strictEqual(st.outlineTexts[0].text, 'BD');
  });

  await test('读封装外框失败：转圈也要结束', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3), footprint: { libraryUuid: 'L', uuid: 'F' }, footprintSourceReject: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    assert.strictEqual(fake.eda.__bgaFanout.outlineLoading, true);
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.outlineLoading, false);
    assert.strictEqual(fake.eda.__bgaFanout.outline.length, 0);
  });
```

- [ ] **Step 2: 跑测试确认失败** — `powershell -File .\pack.ps1; node test\entry.test.js` → FAIL。
- [ ] **Step 3: 实现** — 状态加 `outlineTexts: []`、`outlineLoading: false`；`bgaReadOutline` 读之前置 true 并重画，读完（成功 / 失败 / 异常）置 false 并重画；器件换了就丢弃结果。
- [ ] **Step 4: 跑测试确认通过**。
- [ ] **Step 5: 提交** — `git add src/entry.js test/entry.test.js`。

---

### Task 3: 弹窗：文字、转圈、右键拖动缩放

**Files:** Modify `iframe/fanout.html`；Test 冒烟、`tools/pad-info-check.cjs`

**Interfaces:** Consumes `st.outlineTexts`、`st.outlineLoading`；Produces `#cvLoading`（转圈）、右键拖动缩放、画布禁用右键菜单。

- [ ] **Step 1: 写失败的测试**

冒烟新增：HTML 里有 `id="cvLoading"`；`state.outlineTexts` 有文字时 `draw()` 不抛错；画布有 `contextmenu` 监听（调用后 `preventDefault` 被调用）；右键按下（button 2）→ 移动 → 松开不抛错。
渲染检查新增 N 段：

```js
  console.log('\n=== N. 丝印文字、加载转圈、右键拖动缩放 ===');
  // 1) 文字：在外框线上方放一条大字，统计它周围出现丝印色的像素
  // 2) 转圈：st.outlineLoading = true -> #cvLoading 显示；false -> 隐藏
  // 3) 右键拖动：向上拖 120px 放大（按下点下的焊盘不动，原来在焊盘外的点落进焊盘）；向下拖 120px 缩回；向右拖放大
  // 4) 右键菜单：dispatchEvent(new MouseEvent('contextmenu', { cancelable: true })) 返回 false
```

- [ ] **Step 2: 跑测试确认失败** — 冒烟 + `tools\pad-info-check.cjs`。
- [ ] **Step 3: 实现**

```js
    // 丝印 / 装配层的文字：锚点 + 角度（已含器件旋转），reverse / mirror 按数据来。
    (st.outlineTexts || []).forEach(function (t) {
      if (!t.text) { return; }
      ctx.save();
      ctx.translate(tx(t.x), ty(t.y));
      ctx.rotate(-(t.angle || 0) * Math.PI / 180);
      if (t.reverse) { ctx.scale(-1, 1); }
      if (t.mirror) { ctx.scale(1, -1); }
      ctx.font = (t.bold ? 'bold ' : '') + (t.italic ? 'italic ' : '') + Math.max(4, (t.size || 0.5) * s) + 'px ' +
        (t.family ? '"' + t.family + '", ' : '') + '"Microsoft YaHei", system-ui, sans-serif';
      ctx.textAlign = (t.origin && t.origin.indexOf('RIGHT') >= 0) ? 'right' : 'left';
      ctx.textBaseline = (t.origin && t.origin.indexOf('TOP') >= 0) ? 'top' : 'bottom';
      ctx.fillStyle = (t.layer === 3 || t.layer === 4) ? OUTLINE_SILK : OUTLINE_ASSY;
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    });
```

转圈：`#canvasWrap` 里加 `<div id="cvLoading"><span class="spin"></span>正在读取封装外框…</div>`，CSS 用 `@keyframes bgaSpin`；`render()` 里 `el.cvLoading.className = (st && st.outlineLoading) ? 'on' : ''`。

右键拖动：`contextmenu` 监听 `preventDefault`；`mousedown` 记下右键按下点；`mousemove` 里 `cum = exp((dx − dy) × 0.005)`，`zoomAt(按下点, cum / 上次的 cum)`；`mouseup` 结束。

- [ ] **Step 4: 跑测试确认通过** — 冒烟 + 三个渲染检查。
- [ ] **Step 5: 提交** — `git add iframe/fanout.html tools/pad-info-check.cjs`。

---

### Task 4: 文档、全量回归、打包

**Files:** Modify `docs/readme.md`

- [ ] **Step 1: 更新 `docs/readme.md`**：预览一节补上"按住右键拖动缩放"和"丝印文字"。
- [ ] **Step 2: 全量回归**：先 `pack.ps1`，再五个单测、冒烟、三个渲染检查（带超时）。
- [ ] **Step 3: 打包并复制到 `E:\桌面\bga-fanout 各版本`**，核对 SHA256。
- [ ] **Step 4: 提交**。

---

## 自查

- 规格覆盖：右键拖动 → Task 3；丝印文字 → Task 1、2、3；加载动画 → Task 2、3；文档与打包 → Task 4。
- 占位符：Task 3 Step 1 的 N 段断言在实现时补全（依赖最终 DOM）。
- 命名一致：`texts` / `outlineTexts` / `outlineLoading` 在 Task 1–2 定义，Task 3 消费。
