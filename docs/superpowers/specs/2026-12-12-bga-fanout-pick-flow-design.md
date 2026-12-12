# 冲突悬停高亮、只选中焊盘与拾取流程 设计规格

- 日期：2026-12-12
- 状态：设计已确认，待实现
- 分支 / 目录：`algorithm` / `E:\deepseek harness\bga-fanout-algo`
- 涉及文件：`iframe/fanout.html`、`src/entry.js`、`test/entry.test.js`
- 所有权说明：`iframe/fanout.html` 与 `src/entry.js` 按 `CONTRIBUTING.md` 归 UI 窗口；本次由用户要求算法窗口代改，提交信息里写明原因
- 版本号：不改（`CONTRIBUTING.md` §4，版本号由 UI 窗口统一改）

---

## 1. 背景

0.4.1 之后，底部冲突列表与预览画布上的红圈已经可以点击定位，但有三处不足：

1. 冲突行没有悬停反馈，不知道鼠标落在哪一行。
2. 定位时高亮的是整条网络，不是这一颗球。
3. 点"选择器件"后弹窗会被整个隐藏，只能点器件；想放弃时没有明显的退路。

## 2. 目标

1. 可点的冲突行悬停时整行高亮。
2. 点击冲突后，画布上只选中这颗球的焊盘。
3. 点"选择器件"后弹窗折叠成顶栏；右键或点"取消选择"取消拾取并展开弹窗。

## 3. 非目标

| 不做 | 原因 |
|---|---|
| 选中过孔与短线 | 用户选择"只选中焊盘" |
| 拾取期间监听 `clearSelected` 事件 | 左键点空白也会触发，语义不清 |
| 注册 ESC 快捷键 | 可能与平台自身的 ESC 冲突 |
| 把右键限定在画布内 | 平台没有"鼠标是否在画布上"的事件；右键不在插件顶栏上就算 |
| 记忆上一次高亮 / 取消高亮 | 不在本次范围 |
| 改版本号 | 归 UI 窗口 |

---

## 4. 冲突列表

- 可点的冲突行（`c.number !== '*'`）加类名 `rowItem`。
- CSS：

```css
#conflicts div.rowItem { cursor: pointer; padding: 2px 4px; border-radius: 3px; }
#conflicts div.rowItem:hover { background: #ffebe9; }
```

- 计划级行（`number === '*'`）不加类、不可点，样式与现在相同。
- 点击行为沿用 0.4.1：调 `actions.locate`，返回 `true` 才收起弹窗。

## 5. 定位：只选中焊盘

### 5.1 读焊盘时存图元 ID

`bgaLoadComponent` 投影焊盘时多存一个 `primitiveId`：

```js
var pid = '';
try {
  if (typeof pin.getState_PrimitiveId === 'function') { pid = pin.getState_PrimitiveId(); }
  else if (pin.primitiveId) { pid = pin.primitiveId; }
  else if (pin.id) { pid = pin.id; }
} catch (e) { pid = ''; }
```

取不到时 `primitiveId` 为空字符串，后面走退回。

### 5.2 `bgaLocateConflict`

前置三条不变：没有器件 → `请先选择器件`（warn，false）；`number === '*'` → `计划级冲突没有可定位的球`（info，false）；找不到球 → `找不到球 X`（warn，false）。

找到焊盘后：

1. `eda.pcb_SelectControl.clearSelected()`（存在才调，try / catch）。
2. 有 `pad.primitiveId` 且 `doSelectPrimitives` 存在：
   1. `doSelectPrimitives([pad.primitiveId])`；
   2. 读 `getAllSelectedPrimitives_PrimitiveId()`，确认列表里有这个 ID；
   3. 确认选中了 → 结束；接口抛、返回失败或列表里没有 → 走退回。
3. 没有 `primitiveId` → 直接走退回。
4. 退回 = `unhighlightAllNets()`（存在才调）后 `highlightNet(net)`；`net` 为空则什么都不做。
5. 视图移动不变：`dmt_EditorControl.zoomToRegion`，缺失时退到 `pcb_Document.navigateToRegion`，都没有则跳过；窗口是以焊盘为中心、±20 × pitch 的正方形。
6. toast 不变：`已定位到球 X（网络 N）` 或 `已定位到球 X`。
7. 返回 `true`（同步返回；选中确认是异步的，失败时异步退回）。

不调 `highlightNet` 的情形：焊盘选中成功。

## 6. 拾取流程

### 6.1 弹窗侧（`iframe/fanout.html`）

- 新增 `pickingNow(st)`：`!!(st && st.phase === 'picking')`。
- 新增两个模块级变量：`collapsedByPick`（默认 false）、`parentMenuDoc`（默认 null）。
- `pickBtn` 点击：
  - 拾取中 → `call('cancelPick')`，`render()`。
  - 否则 `collapsedByPick = true` → `collapseDialog()` → `call('pick')` → `render()`。
- `render()`：
  - `pickBtn` 文案：拾取中 `取消选择`，否则 `选择器件`。
  - `pickBtn.title`：拾取中 `取消选择器件，弹窗展开`，否则 `在画布上点选目标 BGA`。
  - `barTitle`：拾取中 `点击画布上的 BGA（右键取消）`，否则沿用现在的 `BGA 自动扇出 · 位号` / `BGA 自动扇出`。
  - `if (collapsedByPick && !picking) { collapsedByPick = false; expandDialog(); }`
  - 拾取中 `attachParentMenu()`，否则 `detachParentMenu()`（幂等）。
- `syncCollapsedWithHeight()` 开头加 `if (pickingNow(state())) { return; }`：拾取期间不自愈展开。
- 右键监听：

```js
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

### 6.2 沙箱侧（`src/entry.js`）

- `bgaState()` 初始状态加 `pickSeq: 0`。
- `bgaRequestPick()`：
  - 不再调用 `bgaHideFrame()`；监听同步注册。
  - `st.pickSeq += 1`。
  - toast：`请在画布上点击目标 BGA（右键取消）`。
  - 其余不变：`phase = 'picking'`、`bgaBump()`、`clearSelected()`、注册一次性 `bgaPick` 监听。
- `bgaCancelPick()`：
  - `st.pickSeq += 1`（让在途的拾取结果失效）。
  - 其余不变：摘监听、phase 复位、bump。
  - `actions.cancelPick` 改为 `function () { bgaCancelPick(); bgaToast('已取消选择器件', 'info'); }`。
- `bgaOnCanvasPick()`：
  - 开头记下 `var seq = st.pickSeq`。
  - 读选中集的回调里先判断 `st.pickSeq !== seq` → 直接返回，不载入、不报错。
  - 两个失败分支（读选中集失败、读器件失败）同样先判断。
- `bgaPickFailed()` 不变。
- `bgaHideFrame` 保留（其它调用点可能用到），拾取不再调用它。

### 6.3 行为

| 操作 | 结果 |
|---|---|
| 点"选择器件" | 弹窗折叠成 52px；按钮变"取消选择"；标题提示；toast 提示 |
| 画布上右键（不在插件顶栏上） | 取消拾取，toast `已取消选择器件`，弹窗展开 |
| 点"取消选择" | 同上 |
| 左键点中器件 | 载入器件，弹窗展开（行为同现在） |
| 左键点空白 | `请点在器件本体上（当前选中的不是器件）`，弹窗展开（行为同现在） |
| 取消之后才返回的拾取结果 | 丢弃，不载入、不报错 |

## 7. 测试

### 7.1 `test/entry.test.js`

假 `eda` 需要补：`pcb_SelectControl.doSelectPrimitives(ids)` 与 `getAllSelectedPrimitives_PrimitiveId()`（记账到 `calls.selected` / `calls.selectedIds`）、`pcb_Net.unhighlightAllNets`（记账到 `calls.unhighlighted`）；`makeFinePins` 的每颗球带 `primitiveId`。

新增：

1. `locate`：选中焊盘 —— `doSelectPrimitives` 收到 `[pad.primitiveId]`；`clearSelected` 被调；没有 `highlightNet`；`zoomToRegion` 被调；返回 `true`。
2. `locate`：选中失败（已选列表里没有该 ID）→ `unhighlightAllNets` 一次 + `highlightNet(net)` 一次。
3. `locate`：焊盘没有 `primitiveId` → 直接退回网络高亮，不调 `doSelectPrimitives`。
4. 拾取不隐藏弹窗：`calls.iframe` 里没有 `hide`；`phase === 'picking'`；toast 含"右键取消"。
5. `actions.cancelPick()`：phase 复位、`calls.removed` 含 `bgaPick`、toast `已取消选择器件`。
6. 取消后迟到的拾取结果被丢弃：拾取 → 取消 → 触发监听回调 → `st.component` 为 null、`st.error` 为 null。

改写（现在断言"拾取时隐藏弹窗"）：

- `bgaRequestPick` 成功路径里 `calls.iframe` 为 `[['hide', 'bgaFanout']]` 的断言。
- 拾取失败路径里 `calls.iframe[0][0] === 'hide'` 的断言。
- "hideIFrame 返回裸 true：bgaRequestPick 不抛"这条用例改为"拾取不调用 hideIFrame"。

### 7.2 弹窗冒烟（不进提交）

扩展 `.superpowers/sdd/conflict-locate-iframe-smoke.cjs`：

1. 可点的冲突行有 `rowItem` 类，计划级行没有。
2. 点 `pickBtn`：`calls` 为 `['resize:52', 'pick']`；`collapseBtn` 文案 `展开 ▾`。
3. `phase = 'picking'` 后：`pickBtn` 文案 `取消选择`；父文档上已挂 `contextmenu` 监听。
4. 触发父文档的 `contextmenu`：`cancelPick` 被调；随后 `phase = 'loaded'` → `resize:660`；`pickBtn` 文案 `选择器件`；监听已摘。
5. 拾取中再点 `pickBtn` → `cancelPick` 被调。

## 8. 风险

| 风险 | 应对 |
|---|---|
| iframe 访问不到父文档（同源假设不成立） | `attachParentMenu` 吞异常；"取消选择"按钮仍可用 |
| 右键被平台在更早的阶段拦截，不产生 DOM 事件 | 真机验证；不行则只保留按钮 |
| `doSelectPrimitives` 对焊盘无效或已选列表读不到 | 自动退回网络高亮 |
| `getAllSelectedPrimitives_PrimitiveId` 返回的 ID 形式与 `pin` 给的不同 | 同上，退回网络高亮 |
| UI 窗口同时改 `entry.js` / `fanout.html` | 合并进 `main` 时可能冲突；提交信息写明原因 |
