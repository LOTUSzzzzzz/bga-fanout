# BGA 扇出弹窗：统计行下移与冲突点击定位 设计规格

- 日期：2026-12-12
- 状态：设计已确认，待实现
- 目标平台：嘉立创EDA专业版扩展 `bga-fanout`（v0.4.0 之后）
- 涉及文件：`iframe/fanout.html`、`src/entry.js`、`test/entry.test.js`
- 所有权说明：`iframe/fanout.html` 与 `src/entry.js` 按 `CONTRIBUTING.md` 归 UI 窗口；本次由用户要求算法窗口代改，提交信息里写明原因

---

## 1. 背景

蓝色顶栏 `#bar`（52px）里排了标题、七项统计和五个按钮。820px 宽的弹窗放不下，"应用"被截断，"撤销""收起"完全看不见。

冲突在两处显示：预览画布上的红圈、底部冲突列表里的红字。两处都只能看，不能定位到画布上。

## 2. 目标

1. 统计信息从蓝色顶栏移到顶栏下面单独一行；顶栏只留标题与按钮。
2. 统计行只在已载入器件时显示；首次打开或没有器件时隐藏。
3. 点击预览画布上的红圈，或底部冲突列表里的逐球冲突行：画布上高亮该球所在的网络，视图移到这颗球，弹窗自动收起。

## 3. 非目标

| 不做 | 原因 |
|---|---|
| 取消高亮、记忆上一次高亮 | 不在本次范围 |
| 计划级冲突（`number: '*'`）的定位 | 它影响整片阵列，没有可定位的球 |
| 改冲突判定、推荐参数、规则区、网络清单 | 与本次无关 |

## 4. 布局

### 4.1 `#stats` 行

- 位置：`<div id="bar">` 之后、`<div id="main">` 之前。
- 内容：器件、间距、参数、信号球、电源地、计划孔、冲突七项，沿用现有的 `sDev / sPitch / sSrc / sSig / sPwr / sVia / sCon`。
- 样式：浅灰底、约 30px 高、`flex: none`、单行不换行、溢出隐藏、深色文字。
- `#bar`：只留 `#barTitle`、弹性空白、五个按钮（`hlBtn / pickBtn / applyBtn / undoBtn / collapseBtn`）；去掉 `.barDiv` 和统计项。
- 显示规则：`render()` 按 `st.component` 设置 `el.stats.style.display`，有器件显示、没有器件隐藏。
- 收起态：`body.collapsed #stats { display: none !important; }`，与内容一起隐藏。
- 窗口高度不变：`OPEN_HEIGHT = 660`、`COLLAPSE_HEIGHT = 52`。

## 5. 点击冲突定位

### 5.1 入口（iframe）

- 画布：`cv` 的 `click` 事件。用 `draw()` 最近一次的坐标变换把点击位置换回数据坐标，在冲突球里找最近的一个，命中半径 `max(badge + 4, 10)` 像素。鼠标悬停在红圈上时画布 `cursor: pointer`。
- 列表：`renderConflicts` 里 `c.number !== '*'` 的行可点（`cursor: pointer`，`title` 写"点击在画布上定位并高亮"）；计划级行不可点。
- 触发：`if (call('locate', { number })) { collapseDialog(); }`。`call` 改为返回动作自己的返回值；`locate` 成功返回 `true` 才收起，失败只提示、不收起。

### 5.2 `locate` 动作（entry.js）

`bgaLocateConflict(arg)`，安装为 `actions.locate`：

1. 没有器件、`number` 为空或为 `'*'`：toast，不移动视图，返回 `false`。
2. 在 `st.pads` 里按 `number` 找焊盘；找不到：toast，不移动视图，返回 `false`。
3. 焊盘有网络：调 `eda.pcb_Net.highlightNet(net)`。
4. 视图：以焊盘为中心、±20 × pitch 的窗口，mm 转 mil 用 `eda.sys_Unit.mmToMil`：
   - 有 `eda.dmt_EditorControl.zoomToRegion`：调它；
   - 否则有 `eda.pcb_Document.navigateToRegion`：调它；
   - 都没有：跳过视图移动。
5. toast 报结果，返回 `true`。

### 5.3 文案

| 场景 | 文案 | 类型 |
|---|---|---|
| 成功，有网络 | `已定位到球 A1（网络 NET_A）` | info |
| 成功，无网络 | `已定位到球 A1` | info |
| 找不到球 | `找不到球 A1` | warn |
| 计划级冲突 | `计划级冲突没有可定位的球` | info |
| 没有器件 | `请先选择器件` | warn |

## 6. 错误处理

- 平台接口缺失或同步抛：一律 `try / catch` 吞掉，继续后续步骤；两个视图接口都没有时只做高亮。
- `bgaLocateConflict` 永不抛。

## 7. 测试

### 7.1 `test/entry.test.js`

1. 载入 0.5mm 器件后 `actions.locate({ number: 'P0' })`：`highlightNet` 收到该球网络；`zoomToRegion` 收到以该球为中心、±20 × pitch 的 mil 坐标；toast 含"已定位到球"。
2. 假 `eda` 没有 `dmt_EditorControl`、有 `pcb_Document.navigateToRegion`：调后者。
3. 球无网络：不调 `highlightNet`，仍调 `zoomToRegion`。
4. 找不到球号：toast"找不到球"，不调任何画布接口。
5. `number: '*'`：toast"计划级冲突"，不调任何画布接口。
6. 没有器件：toast"请先选择器件"。
7. HTML 结构：`id="stats"` 存在；`#bar` 内不再有 `id="sDev"`。

### 7.2 弹窗冒烟（不进提交）

- 点逐球冲突行：调 `actions.locate`，且 body 进入收起态。
- 点画布上的红圈：同上。
- 计划级行不可点。
- `st.component` 为空时 `#stats` 隐藏；有器件时显示。

## 8. 风险

| 风险 | 应对 |
|---|---|
| `zoomToRegion` / `navigateToRegion` 的单位或 Y 方向与预期不符 | 真机看一次；窗口取 ±20 pitch 的对称范围，方向错了球仍在中间 |
| 画布命中半径太小 | 至少 10px |
| UI 窗口同时改 `fanout.html` | 只追加 `#stats` 与点击处理，不动顶栏以外的既有结构 |
