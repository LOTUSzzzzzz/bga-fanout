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

### Task 5: 沙箱入口 - 拾取器件与读焊盘

**Files:**
- Modify: `src/entry.js`

**Interfaces:**
- Consumes: `eda.pcb_Event.addMouseEventListener` / `removeEventListener`、`eda.pcb_SelectControl.getAllSelectedPrimitives`、`eda.pcb_PrimitiveComponent.get`、`eda.pcb_Primitive.getPrimitiveTypeByPrimitiveId`、`eda.pcb_PrimitivePad.getAll`、`eda.sys_Unit.milToMm`、`eda.sys_IFrame.*`
- Produces: 全局对象 `eda.__bgaFanout`；函数 `openFanoutDialog()`、`bgaRequestPick()`；内部 `readBoard(componentId)`

- [ ] **Step 1: 在 `src/entry.js` 顶部补常量与状态**

替换掉 Task 1 的 `BGA` 常量段为：

```js
var BGA = {
  iframeId: 'bgaFanout',
  html: '/iframe/fanout.html',
  width: 820,
  height: 660,
  uuid: '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b',
  aliveKey: '__bgaFanoutAlive',
  stateKey: '__bgaFanout',
  aliveTtl: 2000
};

var BGA_DEFAULTS = {
  viaDrill: 0.2,
  viaDiameter: 0.4,
  trackWidth: 0.15,
  clearance: 0.15,
  direction: 'ne',
  skipPower: true,
  skipNC: true,
  allowSkipConflict: false
};

function bgaState() {
  if (!eda[BGA.stateKey]) {
    eda[BGA.stateKey] = {
      phase: 'idle',
      component: null,
      pads: [],
      array: null,
      plan: null,
      params: JSON.parse(JSON.stringify(BGA_DEFAULTS)),
      error: null,
      revision: 0
    };
  }
  return eda[BGA.stateKey];
}

function bgaBump() {
  var st = bgaState();
  st.revision++;
}
```

- [ ] **Step 2: 写 `openFanoutDialog`（弹窗先行）**

```js
function openFanoutDialog() {
  var st = bgaState();
  st.error = null;
  bgaShowFrame().then(function () {
    bgaBump();
  }, function () {
    bgaToast('打开 BGA 扇出窗口失败', 'error');
  });
}

function bgaShowFrame() {
  return eda.sys_IFrame.showIFrame(BGA.iframeId).then(function (ok) {
    if (ok) { return true; }
    return eda.sys_IFrame.openIFrame(BGA.html, BGA.width, BGA.height, BGA.iframeId, {
      title: 'BGA 自动扇出'
    });
  }).then(function (ok) {
    if (ok === false) { throw new Error('openIFrame returned false'); }
    return true;
  });
}

function bgaHideFrame() {
  return eda.sys_IFrame.hideIFrame(BGA.iframeId).catch(function () { return false; });
}
```

- [ ] **Step 3: 写拾取流程**

```js
function bgaRequestPick() {
  var st = bgaState();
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
  });
}

function bgaOnCanvasPick() {
  try { eda.pcb_Event.removeEventListener('bgaPick'); } catch (e) { /* 忽略 */ }
  eda.pcb_SelectControl.getAllSelectedPrimitives().then(function (prims) {
    var comp = bgaPickComponent(prims || []);
    if (!comp) {
      bgaToast('请点在器件本体上（当前选中的不是器件）', 'warn');
      bgaRequestPick();
      return;
    }
    return bgaLoadComponent(comp).then(function () {
      var st = bgaState();
      st.phase = 'loaded';
      bgaBump();
      return bgaShowFrame();
    });
  }).catch(function (e) {
    bgaToast('读取选中器件失败：' + (e && e.message ? e.message : e), 'error');
  });
}

function bgaPickComponent(prims) {
  for (var i = 0; i < prims.length; i++) {
    var p = prims[i];
    if (!p) { continue; }
    if (p.primitiveType === 'Component' || p.primitiveType === 'COMPONENT') { return p; }
    if (p.componentId) { return { primitiveId: p.componentId }; }
  }
  return null;
}
```

- [ ] **Step 4: 写读板逻辑（含字段探测兜底）**

```js
function bgaLoadComponent(comp) {
  var st = bgaState();
  return eda.pcb_PrimitiveComponent.get(comp.primitiveId).then(function (full) {
    if (!full) { throw new Error('器件不存在'); }
    st.component = {
      primitiveId: comp.primitiveId,
      designator: full.getState_Designator ? full.getState_Designator() : (full.designator || ''),
      x: full.getState_X ? full.getState_X() : full.x,
      y: full.getState_Y ? full.getState_Y() : full.y,
      rotation: full.getState_Rotation ? full.getState_Rotation() : full.rotation
    };
    return eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(comp.primitiveId);
  }).then(function (pins) {
    if (!pins || !pins.length) { throw new Error('该器件读不到焊盘'); }
    var mm = function (v) { return eda.sys_Unit.milToMm(v); };
    var pads = pins.map(function (pin) {
      var dia = (pin.diameter || pin.padSize || pin.size || 0);
      return {
        number: pin.padNumber || pin.number || pin.pinNumber || '',
        x: mm(pin.x),
        y: mm(pin.y),
        net: pin.net || pin.netName || '',
        r: mm(dia) / 2
      };
    });
    st.pads = pads;
    st.array = geoDetectArray(pads, { minPads: 40 });
    return st;
  });
}
```

- [ ] **Step 5: 写诊断日志（字段探测）**

在 `bgaLoadComponent` 之后追加：

```js
function bgaInspect() {
  eda.pcb_SelectControl.getAllSelectedPrimitives().then(function (prims) {
    var first = prims && prims[0];
    bgaToast('首图元字段：' + (first ? Object.keys(first).join(',') : '无选中'), 'info');
    if (typeof console !== 'undefined') {
      console.log('[bga-fanout] primitive keys:', first ? Object.keys(first) : null, first);
    }
  });
}
```

- [ ] **Step 6: 打包**

Run: `.\pack.ps1`
Expected: `packed: ...`

- [ ] **Step 7: 真机验证（人工）**

1. 导入新 `.eext`，打开 PCB，点菜单 → 应弹出空窗口（此时还没有 fanout.html，允许失败，记录实际行为）
2. 若 `openIFrame` 报错，确认 `iframe/fanout.html` 在 Task 6 建好后再验

Expected: 不崩、有明确 toast，不静默失败。

- [ ] **Step 8: 提交**

```bash
git add -A
git commit -m "feat(entry): 拾取器件与读焊盘"
```

---

