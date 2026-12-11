# BGA 自动扇出插件（专业版）设计规格 v1

- 日期：2026-12-11
- 状态：设计已确认，待实现
- 目标平台：嘉立创EDA专业版（JLCEDA Pro），扩展（`.eext`）形态
- 首个验证对象：`PEX88048_8NGFF_GEN4_EVM` 工程中的 `maggie` 封装（956 球，0.8 mm pitch）

---

## 1. 目标与非目标

### 1.1 目标（v1）

插件打开后先出弹窗列出参数；用户点「选择器件」在画布上点一颗 BGA，弹窗带着这颗器件重新打开，然后生成"每球一孔"的对角狗骨扇出：

1. 点菜单 → 弹窗打开，先展示参数面板（此时还没有器件）
2. 点「选择器件」→ 弹窗隐藏 → 用户在画布上点击目标 BGA → 弹窗自动重新打开并载入该器件
3. 读出该 BGA 的焊盘、网络、位置、尺寸
4. 识别电源/地球并从扇出中排除
5. 为每个信号球计算一个过孔位置与一段 pad→via 短线
6. 在弹窗里可视化预览并统计，用户确认后才写入图元
7. 写入后可通过 `Ctrl+Z` 整体撤销

### 1.2 非目标（v1 明确不做）

| 不做 | 原因 |
|---|---|
| 内层逃逸布线（BGA 下方的内层走线） | 逃逸布线是独立难题，v1 只做 pad→via |
| 0.4 mm pitch 的盘中孔（POFV） | 需先解决环宽 0.05 与嘉立创公开要求 0.075 的冲突 |
| 电源/地多孔并联、缝合孔 | 属于平面处理阶段 |
| 等差/等长/差分对扇出 | 需要约束管理，v1 不含 |
| 混排、交错、非方阵 BGA | v1 只认规则方阵，识别不到就明确拒绝 |
| 自动绕开已有走线（推挤） | v1 只做"检测到冲突就报错"，不做自动避让 |

---

## 2. 架构

```
菜单 PCB ▸ BGA 扇出
        │
        ▼
沙箱入口 js/index.js
  ├─ 读：选中器件、焊盘、网络、区域内已有图元、设计规则
  ├─ 算：几何引擎（纯函数，可 Node 单测）
  └─ 写：PCB_PrimitiveVia.create / PCB_PrimitiveLine.create
        │  共享空间 eda.__bgaFanout
        ▼
iframe 弹窗 iframe/fanout.html
  ├─ canvas 按真实坐标画预览
  ├─ 参数面板（可改，改完请求重算）
  └─ 应用按钮（仅无冲突时可用）
```

### 2.1 为什么这样切

- **沙箱做读/算/写**：图元 API 在沙箱里最稳（`batch-import`、`pcb-perf-monitor` 已验证）
- **iframe 做展示**：沙箱内没有 DOM，无法画图；canvas 预览是"看得懂"的必要条件
- **纯函数可单测**：几何计算不依赖 `eda`，可直接在 Node 里跑回归

### 2.2 通信机制

沿用 `batch-import` 已验证的通路：

- 沙箱侧：把数据与动作挂到 `eda.__bgaFanout = { data, actions }`
- iframe 侧：`window.parent._EXTAPI_SCRIPT_SPACES_[EXT_UUID].eda.__bgaFanout`
- 心跳：iframe 每 300 ms 写 `eda.__bgaFanoutAlive = Date.now()`，沙箱用 2 s 判活决定 show / open

---

## 3. 数据模型

### 3.1 输入（从 EDA 读出）

```js
{
  component: { primitiveId, designator, x, y, rotation, layer },
  pads: [
    { number, x, y, width, height, shape, net, layer, r }
  ],
  obstacles: {
    vias:    [ { x, y, diameter, drill } ],
    tracks:  [ { net, layer, points: [[x,y],...], width } ],
    pads:    [ ... 其他器件的焊盘 ]
  },
  rules: {
    minClearance,          // 规则或默认
    minTrackWidth,
    viaDrill, viaDiameter,
    sources: { ... }        // 每个值来自"规则/推荐/手动"
  }
}
```

> **半径必须先归一化**：`r` 优先；无 `r` 时用 `width/2` 或 `height/2`；再无才退回默认值（焊盘 0.195、过孔取 viaR）。绝不允许未归一化就把半径带进间距计算——缺半径会让差值为 `NaN`，而 `NaN < 间距` 恒为 `false`，冲突检查会**静默失效**并报 0 冲突。

### 3.2 单位问题（实现时必须先解决）API 返回的坐标单位随文档单位设置变化（实测该 BGA 焊盘为 `15.3543`，对应 0.39 mm 说明是 **mil**）。因此：

- 启动时做**单位探测**：用板子上已知尺寸（焊盘/过孔直径）与文档单位比对，得到一个 `scale`（mil→mm = 0.0254）
- 所有内部计算统一用 **mm**，只在写图元时乘 `scale` 换回文档单位
- 探测失败（量级明显不对）→ 直接报错，不猜（这是 `pcb-auto` 踩过的坑）

### 3.3 输出

```js
{
  ok: true,
  pitch: 0.8,                 // mm
  rows: 33, cols: 29,         // 识别到的阵列
  stats: { signal: N, power: M, nc: K, plannedVias: N, conflicts: C },
  // skipped 分桶：{ power, none, deselected }
  // 用户在弹窗里取消勾选而跳过的球计入 deselected，不要混进 power
  items: [
    { padNumber: 'A1', net: 'PCIE_TX0P', pad: {x,y}, via: {x,y}, trace: {...} }
  ],
  conflicts: [
    { padNumber, kind: 'via-via'|'via-pad'|'trace-pad'|'via-edge'|'existing', object, overflow }
  ]
}
```

---

## 4. 几何算法

### 4.1 阵列识别

1. 取选中器件的全部焊盘，按坐标聚类得到 X 列、Y 行
2. 计算相邻间距众数 → `pitchX`、`pitchY`
3. 校验：
   - `pitchX` 与 `pitchY` 相差 < 1% 才视为方阵
   - 全部焊盘尺寸一致（允许 ±2%）
   - 排布占位率 `pads / (cols*rows)` 允许缺球，但缺球数 > 5% 时报"非规则阵列"警告（仍可继续，需用户确认）
4. 支持目标 pitch：**0.8 mm**（v1 只保证这个档位；其他 pitch 允许试跑但标注"未验证"）

### 4.2 过孔位置

对每个**信号球**（有网络且非电源/地）：

```
via.x = pad.x + pitchX / 2
via.y = pad.y + pitchY / 2
```

即对角"口袋"中心。方向由参数 `出线方向` 决定（右上/右下/左上/左下）。

**为什么必须是 45° 对角**（0.8 mm / 0.39 mm 焊盘 / 0.4 mm 盘径）：

| 放法 | 孔边到焊盘边的距离 | 结论 |
|---|---|---|
| 两焊盘正中间（水平狗骨） | 0.4 − 0.195 − 0.2 = **0.005 mm** | 不可行 |
| 对角口袋（距 4 个焊盘中心 0.566 mm） | 0.566 − 0.195 − 0.2 = **0.171 mm** | 通过 0.15 间距 |

每个球对应的口袋互不重复（(i,j) → (i+0.5, j+0.5) 是一一映射），因此**球与球之间天然不冲突**。

### 4.3 短线

- 从焊盘中心到过孔中心的一条直线段，45°
- 实际几何从焊盘边缘起算（避免铜与焊盘重叠带来的 DRC 歧义），实现时可用焊盘半径裁掉两端
- 线宽取参数

### 4.4 冲突判定

对每个计划图元，与下列对象做几何距离判定：

1. 其他焊盘（含本 BGA 的相邻球）
2. 其他计划过孔（理论上不会冲突，仍检查，防参数被改坏）
3. 区域内已有过孔/走线（`PCB_Document.getPrimitivesInRegion` 取）
4. 板框（超过边界即冲突）

判定公式统一用"圆心距 − 半径和 ≥ 间距"（走线用线段到圆/线段距离）。任一不满足即记入 `conflicts`。

### 4.5 网络选择（用户勾选，自动分类只做默认建议）

**自动分类只是"默认勾选建议"，最终决定权在用户。** 正则永远穷举不完真实网络名（`VDD_MON`、`VCC_EN2`、`SYS_1V8`、`PGOOD`…），所以不做"自动判断后直接执行"，而是把清单摊开让人改。

弹窗里的「网络选择」区：

- 列出该 BGA 上出现的**全部网络**，按 `信号 / 电源 / 地 / 未连接(NC)` 分组，每组显示网络数与球数
- **默认勾选**：信号 ✅、电源 ❌、地 ❌、NC ❌
- 每个网络可单独勾/取消；支持搜索过滤、全选/反选
- 点击某个网络 → 调 `pcb_Net.highlightNet` 在画布上高亮，便于确认是哪批球
- NC（无网络）单独一行，可整体选择是否扇出

自动分类规则（仅用于生成默认值）：

优先级 `信号提示词 → 地 → 电源 → 默认信号`。信号提示词（`DET/SENSE/MON/FAULT/PG/EN/STAT/ALERT/INT`，边界匹配）优先，因为把引用电源名的信号判成电源会导致漏扇，而多扇一个电源球只是浪费一个过孔——**宁可多扇，不可漏扇**。

---

## 5. 参数

| 参数 | 默认值（0.8 pitch） | 来源优先级 |
|---|---|---|
| 过孔孔径 | 0.2 mm | 规则 → 推荐 |
| 过孔盘径 | 0.4 mm | 规则 → 推荐 |
| 线宽 | 0.15 mm | 规则最小线宽 → 推荐（取较大者） |
| 安全间距 | 0.15 mm | 规则 → 推荐 |
| 对角偏移 | pitch/2 | 计算，不可改 |
| 出线方向 | 右上 | 用户 |
| 跳过电源/地 | 是 | 用户 |
| 跳过无网络球 | 是 | 用户 |
| 允许跳过冲突球 | 否 | 用户（默认关闭＝有冲突就禁止应用） |

面板每个参数旁显示来源徽标：`规则` / `推荐` / `手动`。

参数保存为扩展用户配置（`sys_Storage.setExtensionUserConfig`），下次打开自动带出。

---

## 6. 交互流程

状态机：`无器件（参数面板）→ 拾取中 → 已载入器件 → 预览 → 写入`

1. 点菜单「BGA 扇出」→ 弹窗打开，处于**无器件**状态：显示参数面板 + 「选择器件」按钮，预览区提示"请选择器件"
2. 点「选择器件」→ `hideIFrame` 隐藏弹窗 → 注册一次性鼠标监听 → toast「请在画布上点击目标 BGA」
3. 用户在画布点击：
   - 命中器件 → `showIFrame` 重新打开弹窗 → 载入该器件 → 自动算首轮方案并渲染
   - 点空白（`clearSelected`）→ 保持拾取态继续等待，不报错
   - 命中焊盘/走线等子图元 → 向上找所属器件；找不到则 toast「请点在器件本体上」并留在拾取态
4. 弹窗显示：canvas 预览 + 统计条 + 参数面板 + 冲突表
5. 改参数 → iframe 调沙箱重算 → 重绘（300 ms 内，1000 球量级）
6. 「应用」无冲突时可用 → 写入 → toast 报数量 → 可再点「选择器件」换一颗，弹窗不关

### 6.1 拾取机制（API 依据）

| 动作 | API |
|---|---|
| 隐藏 / 恢复弹窗 | `sys_IFrame.hideIFrame(id)` / `showIFrame(id)` |
| 监听画布点击 | `pcb_Event.addMouseEventListener(id, 'selected', cb, true)`；`EPCB_MouseEventType` = `selected` / `clearSelected` / `move` |
| 读选中对象 | `pcb_SelectControl.getAllSelectedPrimitives()` → `IPCB_Primitive[]` |
| 判断图元类型 | `pcb_Primitive.getPrimitiveTypeByPrimitiveId(id)` |
| 注销监听 | `pcb_Event.removeEventListener(id)` |
| 备用定位 | `pcb_Document.getPrimitiveAtPoint(x, y)` 或 `pcb_SelectControl.getCurrentMousePosition()` |

约束：
- 监听必须 `onlyOnce = true` 或用完即 `removeEventListener`，否则多次点菜单会叠加监听
- 弹窗隐藏期间 iframe 心跳继续，沙箱据此区分"被隐藏"与"被关闭"

### 6.2 预览的视觉约定

**预览分两层，各有分工：**

| 层 | 内容 | 是否改动板子数据 |
|---|---|---|
| **弹窗 canvas（主）** | 按真实坐标画焊盘、计划过孔、计划短线；改参数即时重绘 | 否 |
| **画布高亮（辅）** | 点某个网络 → `pcb_Net.highlightNet` 高亮该网络在板上的实际位置 | 否 |

**v1 明确不做「把临时图元画到板上」的预览。** 原因：那需要往用户的设计里写入真实过孔/走线，取消或崩溃时会残留，代价不对称（写对一次收益小，残留一次要手工清理 956 个对象）。若日后实测证明"必须画在板上看"，再加一个可撤销的【画到板上预览】按钮。

- 焊盘：灰色实心圆
- 计划过孔：蓝色空心圆 + 十字
- 计划短线：蓝色细线
- 冲突项：红色，并在表格里按严重度排序
- 背景网格：0.8 mm 栅格，帮助核对

---

## 7. 写入实现

```js
// 过孔
eda.pcb_PrimitiveVia.create(x, y)
  .then(v => v.setState_Net(net).setState_HoleDiameter(d).setState_Diameter(D).done())

// 短线
eda.pcb_PrimitiveLine.create(startX, startY, endX, endY, layer, width)
  .then(l => l.setState_Net(net).done())
```

> 具体签名以实现时的 `api-types.schema.json` 为准（工作区已有该 schema，可直接查）。若 create 返回的是 builder 对象，按 builder 链式设值后 `done()`。

写入策略：
- 逐个创建，收集失败项；**不做"写一半就回滚"的假事务**（EDA 没有事务 API），改为：失败项列进结果报告，用户自行决定是否重跑
- 全部成功后 toast：`已生成 812 个过孔、812 段短线`

---

## 8. 错误处理

| 场景 | 行为 |
|---|---|
| 未选器件就点预览/应用 | 弹窗里提示「请先点『选择器件』」，按钮禁用 |
| 拾取时点在空白处 | 保持拾取态，不报错；弹窗未恢复前不产生任何图元 |
| 拾取时点在焊盘/走线上 | 向上找所属器件；找不到则提示「请点在器件本体上」 |
| 选中器件焊盘 < 40 个 | toast「选中的器件不像 BGA」并拒绝 |
| 阵列非方阵（pitchX ≠ pitchY） | 报检测到的两个 pitch，拒绝执行 |
| 缺球 > 5% | 警告，需用户勾选「确认继续」 |
| 单位探测失败 | 报错并给"实际焊盘尺寸"提示，拒绝执行 |
| 图元创建失败 | 该项进失败清单，其余继续，最后汇总 |
| iframe 被用户关掉 | 沙箱状态保留，再次点菜单恢复 |

---

## 9. 测试

### 9.1 纯逻辑单测（`node test/geometry.test.js`）

夹具用 U1 的真实数据（29 列 × 33 行、956 球、pitch 31.496 mil、pad 15.3543 mil）：

1. 阵列识别：pitch 判定 = 31.496 mil，行列数 = 29×33
2. 非方阵输入 → 返回拒绝
3. 过孔位置：任取球，`via = pad + (pitch/2, pitch/2)`
4. 冲突判定：人工构造一个压在计划孔上的已有过孔 → 必须报冲突
5. 电源/地识别：`GND`/`+3V3`/`VCC_1V2` → 识别为电源；`PCIE_TX0P` → 信号
6. 单位换算：mil 与 mm 双向换算误差 < 1e-6

### 9.2 真机验收

在 `PEX88048_8NGFF_GEN4_EVM` 工程上：

1. 点菜单 → 弹窗打开（无器件）→ 点「选择器件」→ 在画布点 U1 → 弹窗重新打开并显示 `信号球 N / 电源地 M`
2. 应用 → EDA 自带 DRC 跑一遍，**要求 0 违规**
3. `Ctrl+Z` → 对比写入前后快照（用工作区已有的快照脚本）确认干净还原
4. 换一个非 BGA 器件 → 必须拒绝，不产生任何图元

---

## 10. 目录结构

```
bga-fanout/
├─ extension.json
├─ js/index.js            # 入口 + 纯逻辑（几何/识别/判定）
├─ iframe/fanout.html     # 预览与参数
├─ locales/zh-Hans.json
├─ assets/logo.png
├─ pack.ps1
├─ test/geometry.test.js
└─ README.md
```

菜单挂载：`headerMenus.pcb` → 一级「BGA 扇出」→「自动扇出（0.8 pitch）」

---

## 11. 里程碑

| 阶段 | 交付 | 验收 |
|---|---|---|
| M1 | 菜单 + 弹窗骨架 + 拾取器件（隐藏→点击→恢复）+ 读焊盘 + 单位探测 | 点菜单出窗、点「选择器件」后能带回 U1 并打印 956/29×33/31.496 |
| M2 | 几何引擎 + 冲突判定 + 单测 | `node test/geometry.test.js` 全绿 |
| M3 | iframe 预览 + 参数面板 + 重算 | 改参数后 1 s 内重绘 |
| M4 | 写入 + DRC 验收 + 撤销验证 | DRC 0 违规、撤销干净 |
| M5 | 打包 `.eext` + README 使用说明 | 干净环境导入可用 |

---

## 12. 已知风险

| 风险 | 应对 |
|---|---|
| API 单位/字段名随版本变 | 单位探测 + INSPECT 诊断模式（打印字段名） |
| `pcb_PrimitiveVia.create` 签名与文档不符 | 先做一次最小写入试验（1 孔 1 线），验证后再批量 |
| 956 个图元写入慢 | 先测速；若过慢则在弹窗里加进度条（`sys_LoadingAndProgressBar`） |
| 弹窗 canvas 与画布坐标对不上 | 用 `navigateToRegion` 跳转 + 在预览里标注 BGA 包围盒四角坐标供核对 |
| 冲突判定漏检（走线是折线） | 走线按折线逐段求距离，不按包围盒 |
