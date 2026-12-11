# BGA 自动扇出插件 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个嘉立创EDA专业版扩展，对选中的规则方阵 BGA（首验 0.8 mm pitch）生成"每球一孔"的对角狗骨扇出，先弹窗预览、确认后才写入图元。

**Architecture:** 沙箱入口 `src/entry.js` 负责读板/拾取/写图元；纯几何逻辑独立成 `src/geometry.js`（不引用 `eda`，可 Node 单测）；`pack.ps1` 把两者拼成 `js/index.js` 再打包成 `.eext`。弹窗 `iframe/fanout.html` 只做预览与调参，通过 `window.parent._EXTAPI_SCRIPT_SPACES_[uuid].eda.__bgaFanout` 读写沙箱状态。

**Tech Stack:** 纯 ES5 风格 JS（客户端沙箱直接 eval，无构建器、无 import）、Node `assert` 单测、PowerShell 打包脚本、HTML+Canvas。


## Global Constraints

- 坐标单位：**PCB 数据单位 = mil**（官方 `SYS_Unit` 备注明确写入；实测 BGA 焊盘 `15.3543` 对应 0.39 mm）。入口层统一转 mm：`mm = mil * 0.0254`，或直接用 `eda.sys_Unit.milToMm(v)`。
- 沙箱内**禁止** `document` / `window` / `fetch` / `eval` / `Function` / `localStorage`；一切走 `eda.*`。
- 入口文件必须**可重入**：顶层只放常量与函数声明，不放副作用（每次触发都会重新执行整个文件）。
- 菜单 `registerFn` 格式：`<uuid>.<函数名>`。
- 扩展 uuid 固定为 `7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b`，所有文件引用同一值。
- 弹窗 id 固定 `bgaFanout`（不得含 `.`、空格、`|`、`/`、`\`、`#`、`@`）。
- 图元写入顺序：先过孔后走线；任一失败只记录不中断。
- 所有几何计算使用 mm；只在调用 `eda` 写图元时转回 mil。
- v1 只支持 0.8 mm pitch 规则方阵；其他情况必须明确拒绝，不静默降级。
- 提交约定：每个任务末尾一次 `git commit`，信息用中文，形如 `feat: ...` / `test: ...`。


## File Structure

```
bga-fanout/
├─ extension.json          # 清单：uuid/菜单/激活事件
├─ pack.ps1                # 拼接 + 打 .eext
├─ src/
│  ├─ geometry.js          # 纯几何：阵列识别、网络分类、孔位、冲突判定
│  └─ entry.js             # 沙箱入口：菜单、拾取、读板、预览调用、写图元
├─ iframe/fanout.html      # 预览 + 参数面板
├─ locales/zh-Hans.json
├─ test/geometry.test.js   # Node 单测（无第三方依赖）
├─ js/index.js             # 产物（pack.ps1 生成，不手改，不进 git）
├─ dist/                   # 产物 .eext（不进 git）
└─ README.md
```

职责边界：
- `geometry.js`：输入是普通 JS 数组（mm），输出是计划和冲突表。**不知道 `eda` 存在**。
- `entry.js`：唯一接触 `eda` 的文件。读 → 调 geometry → 写。
- `fanout.html`：唯一接触 DOM 的文件。不直接调 `eda` 的图元接口，只读写共享状态。

---


---

### Task 3: 纯几何 - 网络分类

**Files:**
- Modify: `src/geometry.js`（追加 `geoClassifyNet`）
- Modify: `test/geometry.test.js`（追加用例）

**Interfaces:**
- Consumes: 无
- Produces: `geoClassifyNet(netName: string|null|undefined): 'ground'|'power'|'signal'|'none'`

- [ ] **Step 1: 追加失败测试**

在 `test/geometry.test.js` 的 `console.log('\n' + passed + ' passed');` **之前**插入：

```js
console.log('\ngeoClassifyNet');

test('地网络', () => {
  ['GND', 'AGND', 'DGND', 'PGND', 'VSS', 'VSSA', '0V'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'ground', n);
  });
});

test('电源网络', () => {
  ['VCC', 'VDD', 'VDDIO', 'VBAT', 'VIN', '+3V3', '1V2', 'VCC_1V2', 'VDD3'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'power', n);
  });
});

test('信号网络', () => {
  ['PCIE_TX0P', 'DDR_DQ0', 'CLK_100M', 'SDA'].forEach((n) => {
    assert.strictEqual(g.geoClassifyNet(n), 'signal', n);
  });
});

test('空网络', () => {
  assert.strictEqual(g.geoClassifyNet(''), 'none');
  assert.strictEqual(g.geoClassifyNet(null), 'none');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/geometry.test.js`

Expected: `TypeError: g.geoClassifyNet is not a function`

- [ ] **Step 3: 追加实现**

在 `src/geometry.js` 的 `geoDetectArray` 之后、`module.exports` 之前插入：

```js
var GEO_GROUND_RE = /^(A?GND|D?GND|P?GND|GNDA|GNDD|VSS|VSSA|VSSD|0V)$/i;
var GEO_POWER_RE = [
  /^(VCC|VDD|VBAT|VIN|VREF|AVDD|DVDD|PVDD|VDDIO|VCCIO|VDDA|VDDD)/i,
  /^[+\-]?\d+V\d*$/i
];

function geoClassifyNet(netName) {
  if (netName === null || netName === undefined) { return 'none'; }
  var n = String(netName).trim();
  if (!n) { return 'none'; }
  if (GEO_GROUND_RE.test(n)) { return 'ground'; }
  for (var i = 0; i < GEO_POWER_RE.length; i++) {
    if (GEO_POWER_RE[i].test(n)) { return 'power'; }
  }
  return 'signal';
}
```

并把导出改成：

```js
  module.exports = {
    GEO_DIRS: GEO_DIRS,
    geoClusters: geoClusters,
    geoMedianStep: geoMedianStep,
    geoDetectArray: geoDetectArray,
    geoClassifyNet: geoClassifyNet
  };
```

- [ ] **Step 4: 运行确认通过**

Run: `node test/geometry.test.js`

Expected: `8 passed`

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat(geo): 网络分类"
```

---

