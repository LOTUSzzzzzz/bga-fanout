# 拾取流程去掉右键取消 设计规格

- 日期：2026-12-12
- 状态：设计已确认，待实现
- 分支 / 目录：`algorithm` / `E:\deepseek harness\bga-fanout-algo`
- 涉及文件：`iframe/fanout.html`、`src/entry.js`、`test/entry.test.js`、`.superpowers/sdd/conflict-locate-iframe-smoke.cjs`（不进提交）
- 前置：`2026-12-12-bga-fanout-pick-flow-design.md`（本规格只覆盖其中"右键取消"这一项的移除，其余条目不变）

---

## 1. 背景

拾取器件期间，弹窗在父文档上监听 `contextmenu` 实现"画布上右键取消拾取"。用户要求去掉这个功能，只保留顶栏的"取消选择"按钮。

## 2. 目标

拾取期间不再有任何右键相关的监听与文案；"取消选择"按钮的行为不变。

## 3. 非目标

| 不做 | 原因 |
|---|---|
| 改"点选择器件后折叠弹窗" | 保留 |
| 改"取消选择"按钮、取消后展开 | 保留 |
| 改"取消后丢弃迟到的拾取结果" | 保留 |
| 改左键点器件 / 点空白的行为 | 保留 |
| 改版本号、改 README | 约定归 UI 窗口 |
| 改旧规格与旧计划 | `docs/` 只追加 |

## 4. 改动

### 4.1 `iframe/fanout.html`

- 删除 `parentMenuDoc`、`onParentContextMenu`、`attachParentMenu`、`detachParentMenu`。
- `render()` 里删除 `if (picking) { attachParentMenu(); } else { detachParentMenu(); }`。
- 拾取中的 `barTitle`：`点击画布上的 BGA（右键取消）` → `点击画布上的 BGA（点「取消选择」退出）`。
- `syncCollapsedWithHeight()` 里的拾取守卫、`collapsedByPick`、`pickingNow`、按钮文案与 `title` 不变。

### 4.2 `src/entry.js`

- `bgaRequestPick` 的 toast：`请在画布上点击目标 BGA（右键取消）` → `请在画布上点击目标 BGA`。
- `bgaCancelPickFromUi` 与 `bgaRequestPick` 的注释去掉"右键"字样；`bgaOnCanvasPick` 的注释里"右键 / 按钮"改为"按钮"。

### 4.3 测试

- `test/entry.test.js`：`bgaRequestPick()` 用例里 toast 断言改回 `请在画布上点击目标 BGA`。
- `.superpowers/sdd/conflict-locate-iframe-smoke.cjs`：
  - 标题文案断言改为 `点击画布上的 BGA（点「取消选择」退出）`；
  - 删除"父文档 `contextmenu` 触发 → `cancelPick`"一步；
  - 新增一条：拾取中触发父文档 `contextmenu`，`cancelPick` 不被调用、弹窗保持收起、按钮仍是"取消选择"；
  - 保留"拾取中再点按钮 → `cancelPick` 并展开"。

## 5. 行为（改动后）

| 操作 | 结果 |
|---|---|
| 点"选择器件" | 弹窗折叠成 52px；按钮变"取消选择"；标题提示；toast 提示 |
| 画布上右键 | 无反应（平台的右键菜单照常） |
| 点"取消选择" | 取消拾取，toast `已取消选择器件`，弹窗展开 |
| 左键点中器件 | 载入器件，弹窗展开 |
| 左键点空白 | `请点在器件本体上（当前选中的不是器件）`，弹窗展开 |
| 取消之后才返回的拾取结果 | 丢弃，不载入、不报错 |

## 6. 风险

| 风险 | 应对 |
|---|---|
| 删漏监听导致右键仍然取消 | 冒烟脚本断言"右键不取消" |
| 旧规格 / 旧计划仍写着右键取消 | 提交信息里说明；需要时另写文档，不改旧文件 |
