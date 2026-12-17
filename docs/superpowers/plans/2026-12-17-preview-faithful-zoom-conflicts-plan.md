# 预览按真实外形 + 缩放 + 冲突列表全显示 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 预览按焊盘真实外形画（多边形、孔、丝印外框），滚轮缩放 / 拖动平移；底部冲突全部列出并带固定搜索框。

**Architecture:** `src/geometry.js` 加两个纯函数（多边形路径 → 折线点；封装源文件 → 外框图形）。`src/entry.js` 读焊盘时带上多边形点与孔径，并读封装源文件得到外框。`iframe/fanout.html` 负责画法、缩放与冲突列表。

**Tech Stack:** 纯 JS；Node 单测 `node test\*.test.js`（entry 单测跑打包后的 `js/index.js`，改完 `src` 先跑 `pack.ps1`）；Playwright + Edge 渲染检查 `tools\*.cjs`。

## Global Constraints

- 版本号保持 0.4.2；不推送；不改根 `README.md`。
- 跨所有权文件（`src/entry.js`、`iframe/fanout.html`）的改动要在提交信息里写明原因。
- 只 `git add` 明确的文件；提交信息写临时文件，`git commit -F`。
- 渲染检查用 `Start-Process` + `WaitForExit(180000)`，结束后清掉残留的 Playwright Edge 进程。
- 设计文档：`docs/superpowers/specs/2026-12-17-preview-faithful-zoom-conflicts-design.md`。
- 扇出算法、写入、撤销 / 重做、紧焊盘流程不动。
- 本计划由作者在同一会话内按 TDD 执行；大函数的代码块是改动要点，完整实现以源码为准。

---

### Task 1: 多边形路径与封装源文件解析（纯函数）

**Files:**
- Modify: `src/geometry.js`
- Test: `test/geometry.test.js`

**Interfaces:**
- Produces:
  - `geoArcPoints(sx, sy, ex, ey, sweepDeg)` → 圆弧上的点 `[[x, y], …]`（不含起点、含终点）。
  - `geoPolyPoints(path)` → 折线点 `[[x, y], …]`。接受 `["POLYGON", [ … ]]`（板上焊盘）与 `[x0, y0, "L", …]`（封装源文件里的 `path`）。
  - `geoPolyBBox(pts)` → `{ minX, maxX, minY, maxY }`。
  - `geoParseFootprintSource(src, cx, cy, rotDeg, mmPerUnit)` → `{ shapes: [{ kind: 'line'|'fill', layer, width, pts }], records, bad, truncated }`；`pts` 已换算到板坐标（mm）。

- [ ] **Step 1: 写失败的测试**

```js
console.log('\ngeoPolyPoints / geoParseFootprintSource（真实外形）');

// CPU1 板上 A3 焊盘的真实路径（mil，绝对坐标）：两端半圆的长圆形
const BOARD_PATH = ["POLYGON", [541.5181, -709.2682, "L", 544.35, -706.44, 541.52, -709.27, 544.3481, -706.4381,
  "ARC", -179.9841, 555.6618, -717.7518, "L", 555.66, -717.75, 552.83, -720.58, 552.8318, -720.5818,
  "ARC", -179.9841, 541.5181, -709.2682]];

test('geoPolyPoints：直线按点连，圆弧采样成折线，首尾闭合', () => {
  const pts = g.geoPolyPoints(BOARD_PATH);
  assert.deepStrictEqual(pts[0], [541.5181, -709.2682]);
  assert.deepStrictEqual(pts[pts.length - 1], [541.5181, -709.2682]);
  // 四个直线点之后是 18 段半圆（每 10° 一段），两段半圆共 36 个点
  assert.strictEqual(pts.length, 1 + 4 + 18 + 3 + 18);
  const bb = g.geoPolyBBox(pts);
  assert.ok(bb.maxX - bb.minX > 13 && bb.maxX - bb.minX < 20 && bb.maxY - bb.minY > 13 && bb.maxY - bb.minY < 20, JSON.stringify(bb));
  // 半圆上的点到圆心的距离都是 8 mil
  const mx = (544.3481 + 555.6618) / 2, my = (-706.4381 - 717.7518) / 2;
  for (let i = 5; i < 23; i++) {
    assert.ok(Math.abs(Math.hypot(pts[i][0] - mx, pts[i][1] - my) - 8) < 1e-6, 'i=' + i + ' ' + JSON.stringify(pts[i]));
  }
});

test('geoPolyPoints：封装源文件里的 path（没有 POLYGON 前缀）与非法输入', () => {
  assert.deepStrictEqual(g.geoPolyPoints([-1439.4, -1104.5, "L", -1870, -1535.1]), [[-1439.4, -1104.5], [-1870, -1535.1]]);
  assert.deepStrictEqual(g.geoPolyPoints(null), []);
  assert.deepStrictEqual(g.geoPolyPoints(["POLYGON", []]), []);
});

test('geoParseFootprintSource：取丝印 / 装配层的线条与填充，并换算到板坐标', () => {
  const src = [
    '{"type":"POLY","ticket":1,"id":"a"}||{"layerId":3,"width":6,"path":[-1439.4,-1104.5,"L",-1870,-1535.1]}|',
    '{"type":"POLY","ticket":2,"id":"b"}||{"layerId":1,"width":6,"path":[0,0,"L",10,0]}|',
    '{"type":"FILL","ticket":3,"id":"c"}||{"layerId":3,"width":0.2,"path":[[-1470,1035,"L",-1270,1035,-1470,835,-1470,1035]]}|',
    '{"type":"STRING","ticket":4,"id":"d"}||{"layerId":3,"x":1,"y":2,"text":"BD"}|',
    '坏记录||{'
  ].join('\n');
  // 器件在 (1245, 60) mil、旋转 90°：(x, y) -> (-y + 1245, x + 60)
  const r = g.geoParseFootprintSource(src, 1245, 60, 90, 0.0254);
  assert.strictEqual(r.bad, 1);
  assert.strictEqual(r.shapes.length, 2, '铜层的线与文字都不取');
  assert.strictEqual(r.shapes[0].kind, 'line');
  assert.strictEqual(r.shapes[0].layer, 3);
  assert.ok(Math.abs(r.shapes[0].width - 6 * 0.0254) < 1e-12);
  assert.ok(Math.abs(r.shapes[0].pts[0][0] - (1104.5 + 1245) * 0.0254) < 1e-9, JSON.stringify(r.shapes[0].pts[0]));
  assert.ok(Math.abs(r.shapes[0].pts[0][1] - (-1439.4 + 60) * 0.0254) < 1e-9);
  assert.strictEqual(r.shapes[1].kind, 'fill');
  assert.strictEqual(r.shapes[1].pts.length, 4);
  assert.deepStrictEqual(g.geoParseFootprintSource('', 0, 0, 0, 0.0254).shapes, []);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node test\geometry.test.js`
Expected: FAIL —— `g.geoPolyPoints is not a function`。

- [ ] **Step 3: 实现**

```js
// 圆弧（起点、终点、扫掠角）上的点：圆心在弦的中垂线上，d = (c/2) / tan(θ/2)，逆时针为正在左。
function geoArcPoints(sx, sy, ex, ey, sweepDeg) {
  var th = sweepDeg * Math.PI / 180;
  var dx = ex - sx;
  var dy = ey - sy;
  var c = Math.sqrt(dx * dx + dy * dy);
  if (!(c > 0) || !isFinite(th) || Math.abs(Math.sin(th / 2)) < 1e-9) { return [[ex, ey]]; }
  var r = c / (2 * Math.sin(Math.abs(th) / 2));
  var d = (c / 2) / Math.tan(th / 2);
  var cx = (sx + ex) / 2 + (-dy / c) * d;
  var cy = (sy + ey) / 2 + (dx / c) * d;
  var a0 = Math.atan2(sy - cy, sx - cx);
  var steps = Math.max(4, Math.ceil(Math.abs(th) / (Math.PI / 18)));
  var out = [];
  for (var k = 1; k <= steps; k++) {
    var a = a0 + th * k / steps;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}
```
`geoPolyPoints` / `geoPolyBBox` / `geoParseFootprintSource` 按 Interfaces 实现（解析规则：`"L"` 后跟若干点直到下一个命令；`"ARC"` 后是 角度、终点；记录按 `|\n` 切、头与体按第一个 `||` 切；只取层 3 / 4 / 9 / 10 的 `POLY` 与 `FILL`；图形上限 2000）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node test\geometry.test.js`
Expected: `114 + 3 passed`。

- [ ] **Step 5: 提交**

```bash
git add src/geometry.js test/geometry.test.js
git commit -F <msg>   # feat: 多边形路径与封装源文件解析
```

---

### Task 2: 入口：焊盘带多边形点与孔径，读封装外框

**Files:**
- Modify: `src/entry.js`
- Test: `test/entry.test.js`

**Interfaces:**
- Consumes: `geoPolyPoints`、`geoPolyBBox`、`geoParseFootprintSource`。
- Produces: 焊盘投影新增 `poly`（相对焊盘中心的点，mm；仅 POLYGON）、`holeDiameter`（mm，无孔为 0）；状态新增 `outline`（外框图形数组）、`outlineInfo`。

- [ ] **Step 1: 写失败的测试**

```js
  await test('POLYGON 焊盘：带多边形点，宽高取包围盒；通孔焊盘带孔径', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: [
      { padNumber: 'A3', x: 550, y: -712.1, pad: ['POLYGON', [541.5181, -709.2682, 'L', 544.35, -706.44, 541.52, -709.27, 544.3481, -706.4381, 'ARC', -179.9841, 555.6618, -717.7518, 'L', 555.66, -717.75, 552.83, -720.58, 552.8318, -720.5818, 'ARC', -179.9841, 541.5181, -709.2682]], net: 'N1', layer: 1 },
      { padNumber: 'A4', x: 0, y: 0, pad: ['ELLIPSE', 159, 159], hole: ['ROUND', 159], net: '', layer: 12 },
      { padNumber: 'A5', x: 100, y: 0, pad: ['OVAL', 12, 18], net: 'N2', layer: 1 }
    ] });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const pads = fake.eda.__bgaFanout.pads;
    const a3 = pads.filter(function (p) { return p.number === 'A3'; })[0];
    assert.strictEqual(a3.shape, 'POLYGON');
    assert.ok(a3.poly && a3.poly.length > 10, 'poly=' + (a3.poly ? a3.poly.length : null));
    assert.ok(Math.abs(a3.poly[0][0] - (541.5181 - 550) * MIL2MM) < 1e-9, JSON.stringify(a3.poly[0]));
    assert.ok(a3.width > 0.3 && a3.width < 0.6 && a3.height > 0.3 && a3.height < 0.6, a3.width + ' x ' + a3.height);
    const a4 = pads.filter(function (p) { return p.number === 'A4'; })[0];
    assert.ok(Math.abs(a4.holeDiameter - 159 * MIL2MM) < 1e-9, 'hole=' + a4.holeDiameter);
    const a5 = pads.filter(function (p) { return p.number === 'A5'; })[0];
    assert.strictEqual(a5.poly, null);
    assert.strictEqual(a5.holeDiameter, 0);
  });

  await test('读封装外框：st.outline 是换算到板坐标的线条与填充；读不到时为空数组', async function () {
    const src = '{"type":"POLY","ticket":1,"id":"a"}||{"layerId":3,"width":6,"path":[0,0,"L",100,0]}|\n';
    const withFp = load({ frame: 'show', pins: makeGridPins(3), footprintSource: src, compX: 1000, compY: 2000, compRotation: 0 });
    await withFp.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    await settle();
    const st = withFp.fake.eda.__bgaFanout;
    assert.strictEqual(st.outline.length, 1);
    assert.ok(Math.abs(st.outline[0].pts[0][0] - 1000 * MIL2MM) < 1e-9 && Math.abs(st.outline[0].pts[0][1] - 2000 * MIL2MM) < 1e-9, JSON.stringify(st.outline[0].pts[0]));
    const noFp = load({ frame: 'show', pins: makeGridPins(3) });
    await noFp.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    await settle();
    assert.deepStrictEqual(noFp.fake.eda.__bgaFanout.outline, []);
  });
```

（假 eda 要支持 `lib_Footprint.getDocumentSource` 与器件对象上的 `footprint`；`settle()` 在测试文件里已有。）

- [ ] **Step 2: 跑测试确认失败**

Run: `powershell -File .\pack.ps1; node test\entry.test.js`
Expected: FAIL —— `a3.poly` 为 undefined。

- [ ] **Step 3: 实现**

焊盘投影（`bgaLoadComponent` 的 `pins.map`）：

```js
        var shape = isArr(pin.pad) ? pin.pad : gs(pin, 'Pad');
        var hasShape = isArr(shape) && shape.length >= 3;
        var isPoly = hasShape && String(shape[0]) === 'POLYGON';
        // POLYGON：路径是板上绝对坐标（mil），换成相对焊盘中心的点（mm）；宽高取包围盒。
        var poly = isPoly ? geoPolyPoints(shape).map(function (q) { return [mm(q[0] - x), mm(q[1] - y)]; }) : null;
        var polyBox = (poly && poly.length) ? geoPolyBBox(poly) : null;
        var sw = isPoly ? (polyBox ? polyBox.maxX - polyBox.minX : 0) : (hasShape ? shape[1] : (w || dia));
        var sh = isPoly ? (polyBox ? polyBox.maxY - polyBox.minY : 0) : (hasShape ? shape[2] : (h || dia));
        // 孔：["ROUND", 直径]（mil）。
        var hole = pin.hole;
        var holeDiameter = (isArr(hole) && hole.length >= 2 && typeof hole[1] === 'number') ? mm(hole[1]) : 0;
```
返回对象加 `poly: poly, holeDiameter: holeDiameter`；`r` 对 POLYGON 取包围盒长边的一半。

外框（器件提交之后）：

```js
function bgaReadOutline(full, component) {
  var st = bgaState();
  st.outline = [];
  st.outlineInfo = null;
  try {
    var fp = full && full.footprint;
    var lib = (typeof eda === 'undefined') ? null : eda.lib_Footprint;
    if (!fp || !fp.uuid || !lib || typeof lib.getDocumentSource !== 'function') { return Promise.resolve(null); }
    return Promise.resolve(lib.getDocumentSource(fp.uuid, fp.libraryUuid)).then(function (src) {
      var res = geoParseFootprintSource(src, component.xMil, component.yMil, component.rotation, 0.0254);
      st.outline = res.shapes;
      st.outlineInfo = { records: res.records, bad: res.bad, shapes: res.shapes.length, truncated: res.truncated };
      bgaBump();
      return st.outline;
    }, function () { return null; });
  } catch (e) { return Promise.resolve(null); }
}
```
状态加 `outline: []`、`outlineInfo: null`；换器件时清空。

- [ ] **Step 4: 跑测试确认通过**

Run: `powershell -File .\pack.ps1; node test\entry.test.js`
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add src/entry.js test/entry.test.js
git commit -F <msg>   # 说明为何动 entry.js（跨所有权：读数据）
```

---

### Task 3: 弹窗：真实外形画法 + 缩放

**Files:**
- Modify: `iframe/fanout.html`
- Test: `.superpowers\sdd\conflict-locate-iframe-smoke.cjs`、`tools\pad-info-check.cjs`

**Interfaces:**
- Consumes: 焊盘的 `poly` / `holeDiameter`、状态的 `outline`。
- Produces: 视图状态 `{ zoom, panX, panY }`；`lastView` 始终是当前变换（命中测试沿用）。

- [ ] **Step 1: 写失败的测试**

渲染检查新增 M 段（真实浏览器）：

```js
  console.log('\n=== M. 真实外形与缩放 ===');
  // 一颗多边形焊盘 + 一颗带孔的焊盘 + 一条外框线
  await page.evaluate(function () {
    var st = window._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout;
    var p = st.pads[0];
    p.shape = 'POLYGON'; p.poly = [[-0.25, -0.1], [0.25, -0.1], [0.25, 0.1], [-0.25, 0.1]]; p.width = 0.5; p.height = 0.2; p.r = 0.25;
    var q = st.pads[1];
    q.holeDiameter = 0.2;
    st.outline = [{ kind: 'line', layer: 3, width: 0.15, pts: [[-0.6, 0.6], [0.6, 0.6]] }];
    st.revision++;
  });
  await page.waitForTimeout(400);
  // 多边形内部是焊盘填充色；孔是白色；外框线上是丝印色
  // 滚轮缩放：光标下的焊盘不动；拖动平移；双击空白复位
  // 缩放后点选仍然命中
```

具体断言在实现时补全（像素取样 + 位置比较）。冒烟里加：多边形焊盘、带孔焊盘、外框存在时 `draw()` 不抛错；`view` 复位逻辑。

- [ ] **Step 2: 跑测试确认失败**

Run: 冒烟 + `tools\pad-info-check.cjs`（带超时）。
Expected: FAIL —— 多边形没按路径画 / 滚轮不缩放。

- [ ] **Step 3: 实现**

`draw()`：换器件复位视图；取景范围加上外框点与多边形点；按 `view` 变换；先画外框（丝印层 3 / 4 用 `#b59a00`，装配层 9 / 10 用 `#9aa0a6`，线宽 `max(1, width × s)`；填充用同色半透明），再画焊盘（多边形按 `poly` 画；尺寸不再抬到 2 px；宽高为 0 不画；孔画白底灰边），再画计划与冲突圈。

事件：画布 `wheel`（`preventDefault`，`f = exp(-deltaY × 0.0015)`，缩放范围 0.5–40，光标下的点不动）、`mousedown` / `mousemove` / `mouseup`（拖动超过 3 px 算平移，并吞掉随后那次 click）、`dblclick`（不在冲突球上 → 复位）。

- [ ] **Step 4: 跑测试确认通过**

Run: 冒烟 + 三个渲染检查。
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add iframe/fanout.html tools/pad-info-check.cjs
git commit -F <msg>   # 说明为何动 iframe（跨所有权：渲染与交互）
```

---

### Task 4: 弹窗：冲突全部列出 + 固定搜索框

**Files:**
- Modify: `iframe/fanout.html`
- Test: `.superpowers\sdd\conflict-locate-iframe-smoke.cjs`、`tools\pad-info-check.cjs`

**Interfaces:**
- Produces: `#conflictBar`（`#conflictSearch`、`#conflictCount`）在 `#conflicts` 之上，不随列表滚动。

- [ ] **Step 1: 写失败的测试**

冒烟：60 条冲突 → 列表 60 行、没有"另有"行；搜索框输入 `A5` → 只剩匹配的；清空 → 全部回来；计数文字 `显示 X / 共 N 条`。
渲染检查新增 L 段：真实页面里 60 条冲突全部渲染；列表滚到底时搜索框位置不变；输入过滤。

- [ ] **Step 2: 跑测试确认失败**

Run: 冒烟 + `tools\pad-info-check.cjs`。
Expected: FAIL —— 只有 40 行 + "另有 20 条"。

- [ ] **Step 3: 实现**

HTML：`#conflicts` 之前加 `<div id="conflictBar"><input id="conflictSearch" type="search" placeholder="搜索焊盘编号 / 网络 / 原因"><span id="conflictCount"></span></div>`；CSS：栏固定在列表上方（列表自己滚动）。
`renderConflicts`：全部渲染（上限 5000）；每行带上网络；按搜索词（不区分大小写）过滤；计数写"显示 X / 共 N 条"；搜索框 `input` 事件重画。

- [ ] **Step 4: 跑测试确认通过**

Run: 冒烟 + 三个渲染检查。
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add iframe/fanout.html tools/pad-info-check.cjs
git commit -F <msg>
```

---

### Task 5: 文档、全量回归、打包

**Files:**
- Modify: `docs/readme.md`

- [ ] **Step 1: 更新 `docs/readme.md`**：预览一节写"按真实外形画（多边形、孔、丝印外框），滚轮缩放、拖动平移、双击空白复位"；冲突列表写"全部列出，顶部搜索框过滤"。
- [ ] **Step 2: 全量回归**：先 `pack.ps1`，再五个单测、冒烟、三个渲染检查（带超时）。Expected: 全绿。
- [ ] **Step 3: 打包并复制到 `E:\桌面\bga-fanout 各版本`**，核对 SHA256。
- [ ] **Step 4: 提交**：`git add docs/readme.md`，`git commit -F <msg>`。

---

## 自查

- 规格覆盖：焊盘真实外形 → Task 1、2、3；丝印外框 → Task 1、2、3；缩放 → Task 3；冲突列表 → Task 4；文档与打包 → Task 5。
- 占位符：Task 3 Step 1 的断言在实现时补全（依赖最终 DOM 结构），其余步骤都有代码。
- 命名一致：`poly` / `holeDiameter` / `outline` / `outlineInfo` 在 Task 2 定义，Task 3 消费。
