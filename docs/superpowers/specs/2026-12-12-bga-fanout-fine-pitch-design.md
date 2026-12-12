# BGA 自动扇出 · 0.65 / 0.5 mm pitch 狗骨支持 设计规格

- 日期：2026-12-12
- 状态：设计已确认，待实现
- 目标平台：嘉立创EDA专业版（JLCEDA Pro），扩展（`.eext`）形态
- 基线：`main` @ `54eef62`（v0.3.2）
- 上一版规格：`2026-12-11-bga-fanout-design.md`（v1，0.8 mm）

---

## 1. 背景

插件目前只对 0.8 mm pitch 验证过。0.65 mm 与 0.5 mm pitch 的 BGA 在实际工程里远比 0.4 mm 常见，而这两档仍然可以用对角狗骨扇出，只是过孔、间距、线宽要跟着收小。

本轮把引擎做成与 pitch 无关：按识别到的 pitch 与焊盘尺寸自动给出放得下的推荐参数，并把"计划孔之间"的冲突纳入检查。0.4 mm pitch 需要盘中孔（孔盘大于焊盘），机制不同，留到下一轮。

### 1.1 工艺依据

以下数值来自嘉立创公开工艺能力页（2026-12-12 查阅）：

| 项目 | 数值 |
|---|---|
| 多层板最小过孔 | 0.15 mm 孔 / 0.25 mm 盘（0.15 mm 孔属非常规，费用高） |
| 过孔外径与内径 | 外径须比内径大 0.1 mm，推荐大 0.15 mm 以上 |
| 最小线宽/线距（1oz 多层板） | 0.09 / 0.09 mm，BGA 处局部可 0.076 mm |
| 焊盘边到线边 | ≥0.10 mm，BGA 处最小 0.09 mm |
| 过孔孔边到孔边 | ≥0.20 mm |
| BGA 焊盘直径 | ≥0.20 mm |

来源：

- https://www.jlc.com/portal/vtechnology.html
- https://www.jlc.com/portal/server_guide_10221.html

### 1.2 四档几何

对角狗骨的均匀间隙（`p` 为 pitch，`r_pad` 为焊盘半径，`r_via` 为孔盘半径，`w` 为线宽）：

| 量 | 公式 |
|---|---|
| 焊盘到孔盘 | p/√2 − r_pad − r_via |
| 焊盘到线 | p/√2 − r_pad − w/2 |
| 孔盘到线 | p/√2 − r_via − w/2 |
| 线到线 | p/√2 − w |
| 孔盘到孔盘 | p − 2·r_via |

典型焊盘下的结果：

| pitch / 焊盘 | 狗骨孔（盘/孔） | 间距 | 焊盘到孔盘 | 结论 |
|---|---|---|---|---|
| 0.8 / 0.39 | 0.4 / 0.2 | 0.15 | 0.171 | 现行默认 |
| 0.65 / 0.35 | 0.35 / 0.2 | 0.10 | 0.110 | 可行 |
| 0.5 / 0.25 | 0.25 / 0.15 | 0.10 | 0.104 | 可行，已是极限 |
| 0.4 / 0.20 | 0.25 / 0.15 | 0.10 | 0.058 | 低于 0.09，狗骨不可行 |

---

## 2. 目标与非目标

### 2.1 目标

1. 载入器件后，按识别到的 pitch 与焊盘直径自动套用一组放得下的推荐参数（用户未手动改过参数时）。
2. 提供"采用推荐参数"动作，随时一键回到推荐值。
3. 把计划孔之间的均匀间隙纳入冲突检查（当前只查计划孔对已有孔）。
4. 规则冲突提示补上孔径下限。
5. 狗骨模式下给出板厂下限相关的软提示。
6. 0.8 mm pitch 的行为与今天完全一致（不回归）。
7. 在 0.5 mm pitch 夹具上真机跑通：预览 → 应用 → 平台 DRC 0 违规 → 撤销干净。

### 2.2 非目标

| 不做 | 原因 |
|---|---|
| 0.4 mm pitch 盘中孔 | 机制不同（孔盘大于焊盘），单独一轮 |
| 0.65 mm 真机验收 | 机制与 0.5 相同，只进单测 |
| 内层逃逸、外圈表层直逃 | 沿用 v1 的范围，只做 pad→via |
| 板上已有走线/铺铜的避让 | 仍是路线图项 |
| 0.1 mm 微孔、HDI 盲孔 | 不在本轮工艺路线内 |

---

## 3. 架构

沿用三层，不加文件、不改 `pack.ps1`：

```
geometry.js（纯函数，不引用 eda）
  ├─ 现有：阵列识别、网络分类、geoPlan
  └─ 新增：geoDogBoneFit、geoRecommend
entry.js（沙箱：读 / 算 / 写）
  ├─ bgaLoadComponent：未手动改过时套用推荐参数
  ├─ bgaSetParams：置 paramsDirty
  ├─ bgaComputePlan：计划级冲突 + 软提示
  ├─ bgaUpdateRuleCheck：补孔径冲突
  └─ 新增动作 recommend
iframe/fanout.html
  ├─ 统计条：pitch + 参数来源
  ├─ 按钮：采用推荐参数
  └─ 冲突表：'*' 显示为"全部"
```

---

## 4. 纯函数（geometry.js）

所有长度单位为 mm。

### 4.1 `geoDogBoneFit(pitch, padDia, viaPad, trackWidth, clearance)`

入参不是有限正数时返回 `null`。

返回：

```js
{
  ok: boolean,            // 五项全部 >= clearance
  gaps: {
    padToVia: number,     // p/√2 − padDia/2 − viaPad/2
    padToTrack: number,   // p/√2 − padDia/2 − trackWidth/2
    viaToTrack: number,   // p/√2 − viaPad/2 − trackWidth/2
    trackToTrack: number, // p/√2 − trackWidth
    viaToVia: number      // pitch − viaPad
  },
  limiting: string,       // gaps 里最小的那个键
  shortfalls: [ { pair: string, gap: number } ]   // 所有 < clearance 的项，按 gap 升序
}
```

`pair` 取中文短语：焊盘到孔盘 / 焊盘到线 / 孔盘到线 / 线到线 / 相邻孔盘。

### 4.2 `geoRecommend(pitch, padDia)`

按固定候选表搜索第一组五项全部达标的参数。搜索顺序：过孔从大到小，间距从大到小，线宽从大到小。

| 候选 | 取值（从优到劣） |
|---|---|
| 过孔（盘/孔） | 0.4/0.2 → 0.35/0.2 → 0.3/0.15 → 0.25/0.15 |
| 安全间距 | 0.15 → 0.10 |
| 线宽 | 0.15 → 0.09 |

返回：

```js
{
  ok: boolean,
  params: { direction: 'ne', viaDiameter, viaDrill, trackWidth, clearance } | null,
  gaps: { ... } | null,     // geoDogBoneFit 的 gaps
  notes: string[]
}
```

`ok: false` 时 `params` 为 `null`，`notes` 含一句"这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）"。

预期结果（典型焊盘）：

| pitch / 焊盘 | 结果 | 焊盘到孔盘 |
|---|---|---|
| 0.8 / 0.39 | 0.4/0.2，间距 0.15，线宽 0.15 | 0.171 |
| 0.65 / 0.35 | 0.35/0.2，间距 0.10，线宽 0.15 | 0.110 |
| 0.5 / 0.25 | 0.25/0.15，间距 0.10，线宽 0.15 | 0.104 |
| 0.4 / 0.20 | 无解 | 0.058 |

0.8 档的结果必须与 `BGA_DEFAULTS` 完全一致。

### 4.3 `geoPlan` 的计划级冲突

生成全部 items 后检查"计划图元之间"的均匀间隙：

- 狗骨模式：`viaToVia`、`viaToTrack`、`trackToTrack` 三项。
- 盘中孔模式：只查 `pitch − viaPad >= clearance`。
- 没有任何 item 时不检查。

**只报这三项的原因**：焊盘到孔盘、焊盘到线已由逐球的 `via-pad` / `trace-pad` 检查覆盖，计划级再报会重复。

不达标的每一项压入一条冲突：

```js
{ number: '*', kind: 'plan-gap', gap, required: clearance, detail }
```

`detail` 取 `pair` 的中文短语。现有的逐球冲突检查（`via-pad` / `trace-pad` / `via-via` / `via-track`）保持不变。

计划级冲突影响每一个球，不能逐球跳过：只要存在 `plan-gap`，`bgaApply` 一律拒绝写入，不受「允许跳过冲突球」影响。

---

## 5. 入口层（entry.js）

### 5.1 状态

新增两个字段：

| 字段 | 类型 | 含义 |
|---|---|---|
| `paramsDirty` | boolean | 用户手动改过参数（默认 false） |
| `recommend` | `{ ok, params, gaps, notes }` \| null | 当前器件的推荐结果；没有器件时为 null |

### 5.2 `bgaLoadComponent`

在提交 `component / pads / array / netClasses` 之后、`bgaReadViaRule()` 与 `bgaComputePlan()` 之前：

1. `padDia = bgaPadDiaMm(st)`（取最小焊盘直径，已有函数）。
2. `st.recommend = geoRecommend(arr.pitch, padDia)`；`arr.ok` 为假或 `padDia` 为 null 时置 null。
3. `if (!st.paramsDirty && st.recommend.ok)`：把 `st.recommend.params` 写进 `st.params`，只写 `direction / viaDiameter / viaDrill / trackWidth / clearance`，不动 `skipPower / skipNC / allowSkipConflict`。

### 5.3 `bgaSetParams`

调用里带有 `viaDrill / viaDiameter / trackWidth / clearance / direction` 中任何一个的有效值时，`st.paramsDirty = true`。

- 数值项"有效"指 `parseFloat` 后有限且大于 0。
- `direction`"有效"指属于 `ne / nw / se / sw / center`。
- `skipPower / skipNC / allowSkipConflict` 的变化不算。

### 5.4 新增动作 `recommend`

- 没有器件或 `st.recommend` 为 null：toast 提示，不改任何东西。
- `st.recommend.ok`：套用推荐参数，`st.paramsDirty = false`，`st.vipNotes = []`，重算提示与计划。
- `st.recommend.ok === false`：toast 提示"这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）"，不改参数。

### 5.5 `bgaComputePlan`

- `geoPlan` 的返回值里已含计划级冲突。
- `st.warning` 在任何模式下都重算（见 5.7）。
- 不新增硬错误。

### 5.6 `bgaUpdateRuleCheck`

`ruleCheck` 增加 `holeCeilingMm` 与 `holeConflict`：

```
holeCeilingMm = ceilingMm − 2 × BGA_VIP_RING        // 孔径上限，环宽取 0.05
holeConflict  = viaRule.ok && holeCeilingMm !== null && viaRule.minHoleMm > holeCeilingMm
```

现有 `conflict`（盘径下限 > 几何上限）语义不变。

### 5.7 软提示 `bgaUpdatePlanWarning`

改成任何模式都产出提示（没有提示时为 null）。按顺序拼接，用 `；` 分隔：

1. center 模式原有三条（收敛说明、孔环溢出、POFV 工艺要求），原样保留。
2. 孔径 < 0.2 mm：`孔径 0.15 mm 属非常规工艺，费用较高（嘉立创建议 ≥0.2 mm）`，数值按实际孔径。
3. 间距 < 0.10 mm：`间距 0.09 mm 已是 BGA 处下限`，数值按实际间距。
4. `st.recommend && !st.recommend.ok`：`这档 pitch 狗骨放不下，需要盘中孔（本轮不支持）`。

这些提示是软提示，不阻止应用。

---

## 6. 弹窗（iframe/fanout.html）

| 位置 | 改动 |
|---|---|
| 统计条 | 新增一行：识别到的 pitch（mm，3 位小数）；参数来源："已套用推荐参数"或"已手动修改" |
| 参数面板 | 新增按钮"采用推荐参数"，调用 `actions.recommend`；没有器件或推荐无解时禁用 |
| 冲突表 | `number === '*'` 显示为"全部"；`kind === 'plan-gap'` 的类型列显示"计划级" |
| 规则区 | `ruleCheck.holeConflict` 为真时，在现有盘径提示旁并列孔径提示 |

预览画布、参数输入、网络清单、六项规则表不改。

---

## 7. 错误处理

| 场景 | 行为 |
|---|---|
| 阵列识别失败 | 沿用现状：拒绝并写 `st.error` |
| `geoRecommend` 无解（如 0.4 mm） | 软提示；不自动改参数；用户手动填的参数照常参与冲突检查 |
| 没有器件就点"采用推荐参数" | 按钮禁用；动作被直接调用时 toast 提示，不改状态 |
| 计划级冲突存在 | 一律禁止应用，「允许跳过冲突球」不能绕过 |
| 规则读不到 | 沿用现状：规则区隐藏，`holeConflict` 恒为 false |

---

## 8. 测试

### 8.1 `test/geometry.test.js`

1. `geoDogBoneFit(0.8, 0.39, 0.4, 0.15, 0.15)`：五项数值正确，`ok === true`，`limiting === 'padToVia'`。
2. `geoDogBoneFit(0.5, 0.25, 0.25, 0.15, 0.10)`：`ok === true`，`padToVia ≈ 0.1036`。
3. `geoDogBoneFit(0.4, 0.2, 0.25, 0.15, 0.10)`：`ok === false`，`shortfalls` 含"焊盘到孔盘"与"孔盘到线"。
4. 非法入参（NaN / 0 / 负数）→ `null`。
5. `geoRecommend` 四档结果与 4.2 的表一致；0.8 档与 `BGA_DEFAULTS` 逐项相等。
6. `geoPlan`：0.5 mm 阵列 + 盘径 0.45 + 间距 0.10 → 恰有两条 `plan-gap`（相邻孔盘 gap≈0.05、孔盘到线 gap≈0.054），另有逐球 `via-pad` 冲突。
7. `geoPlan`：0.8 mm 阵列 + 默认参数 → `conflicts` 为空（不新增冲突）。
8. `geoPlan`：没有任何球被选中 → 不产生计划级冲突。
9. `geoPlan`：center 模式 0.5 mm 阵列 + 盘径 0.45 → 恰有一条 `plan-gap`（相邻孔盘）。

### 8.2 `test/entry.test.js`

1. 载入 0.5 mm 夹具（14×14、焊盘 0.25 mm）→ `params` 为 0.25/0.15、0.10、0.15、`ne`；`paramsDirty === false`；`recommend.ok === true`。
2. 载入 0.8 mm 夹具 → `params` 与 `BGA_DEFAULTS` 相同。
3. `bgaSetParams({ viaDiameter: 0.3 })` → `paramsDirty === true`；再载入 0.5 mm 夹具 → 参数保持 0.3。
4. `actions.recommend()` → 回到推荐值，`paramsDirty === false`。
5. `actions.recommend()` 无器件 → 参数不变。
6. `bgaSetParams({ skipPower: false })` → `paramsDirty` 不变。
7. 0.4 mm 夹具 → `recommend.ok === false`，`st.warning` 含"盘中孔"，`params` 不被自动改。
8. 0.5 mm 夹具 + 盘径 0.45 → `plan.conflicts` 含 `plan-gap`，应用被拒绝。
9. `ruleCheck.holeConflict`：规则最小孔径 0.3、几何上限 0.257 → `true`；最小孔径 0.15 → `false`。
10. 0.5 mm 夹具 + 盘径 0.45 + `allowSkipConflict: true` → 仍然拒绝写入，一条图元都不写。

### 8.3 `test/rule.test.js`

`holeCeilingMm` 与 `holeConflict` 的判定（复用现有 `bgaUpdateRuleCheck` 的抽离方式）。

### 8.4 iframe 冒烟

统计条新行、按钮禁用态、点击后参数刷新、冲突表 `*` 显示"全部"。

### 8.5 真机验收（0.5 mm 夹具）

1. 载入器件：统计条显示 pitch 0.5 与"已套用推荐参数"；参数为 0.25/0.15、0.10、0.15、右上；提示含"孔径 0.15 非常规"。
2. 冲突表为空；几何上限 0.257；板规则为默认时，盘径与孔径两条规则冲突提示都在。
3. "一键降下限" → 规则降到 0.25/0.15。
4. 应用 → N 个孔 + N 段线；平台 DRC 0 违规（记录实际结果）。
5. 撤销 → 干净还原。
6. 盘径改 0.45 → 计划级冲突"相邻孔盘"，应用禁用。
7. "采用推荐参数" → 冲突消失。

### 8.6 真机回归（0.8 mm）

PEX88048 板：参数与今天一致，冲突数不变，DRC 结果与改动前一致。

---

## 9. 夹具

`tools/` 下新增开发期脚本，造一块带 0.5 mm pitch BGA 的板子：

- 器件：14×14 规则方阵，pitch 0.5 mm，焊盘直径 0.25 mm。
- 网络：每球一个独立信号网，夹少量 `GND`、`VCC_3V3` 与空脚（沿用 `makeGridPins` 的 `netOf` 思路）。
- 板子过孔规则由插件的"一键降下限"降到 0.25/0.15。

**前置探针**：确认扩展 API 能否创建带自定义封装的器件。探针不通时，退到"从元件库放一颗真实的 0.5 mm pitch BGA"，由用户指定型号。

---

## 10. 风险

| 风险 | 应对 |
|---|---|
| 夹具 API 不可用 | 先探针；不通改用元件库真实器件 |
| 平台 DRC 对 0.15 mm 孔径 / 0.10 间距的判定与板规则不同步 | 真机记录实际结果；如有差异，写进 README 的已知限制 |
| 自动套用推荐值改变用户预期 | 只在未手动改过时套用；统计条明示来源；随时可一键回到推荐值 |
| `geoRecommend` 的焊盘尺寸是典型值 | 实际以读到的焊盘为准；`ok: false` 时不套用 |
| 0.5 mm 档的狗骨间隙 0.104 mm 贴近 0.10 下限 | 冲突检查按实测值判定；低于 0.10 即报，不静默放过 |

---

## 11. 版本

建议 0.4.0（新增功能，不破坏现有行为）。版本号由实施计划最终确定，需与 `extension.json` 和 `BGA.version` 同步。

---

## 12. 下一轮（不在本规格范围）

0.4 mm pitch 盘中孔：盘中孔收敛逻辑重写（孔径下限 0.15、盘径下限 0.25、允许孔盘大于焊盘）、规则上限按模式区分（盘中孔用 pitch − 间距）、沉金与塞树脂提示、放不下时明确报错。
