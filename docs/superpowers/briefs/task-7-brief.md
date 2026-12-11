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

### Task 7: 写入图元

**Files:**
- Modify: `src/entry.js`

**Interfaces:**
- Consumes: `eda.pcb_PrimitiveVia.create(net,x,y,holeDiameter,diameter)`、`eda.pcb_PrimitiveLine.create(net,layer,startX,startY,endX,endY,lineWidth)`
- Produces: `bgaApply()`

- [ ] **Step 1: 写 `bgaApply`**

```js
function bgaApply() {
  var st = bgaState();
  if (!st.plan || !st.plan.items.length) { bgaToast('没有可写入的扇出项', 'warn'); return; }
  if (st.plan.conflicts.length && !st.params.allowSkipConflict) {
    bgaToast('存在冲突，已禁止写入（可勾选「允许跳过冲突球」）', 'error');
    return;
  }
  var bad = {};
  st.plan.conflicts.forEach(function (c) { bad[c.number] = true; });

  var toMil = function (v) { return eda.sys_Unit.mmToMil(v); };
  var viaOk = 0, lineOk = 0, fail = 0;
  var chain = Promise.resolve();

  st.plan.items.forEach(function (it) {
    if (bad[it.number]) { return; }
    chain = chain.then(function () {
      return eda.pcb_PrimitiveVia.create(it.net, toMil(it.via.x), toMil(it.via.y), toMil(st.params.viaDrill), toMil(st.params.viaDiameter))
        .then(function (v) { if (v) { viaOk++; } else { fail++; } })
        .then(function () {
          return eda.pcb_PrimitiveLine.create(it.net, 1, toMil(it.trace.x1), toMil(it.trace.y1), toMil(it.trace.x2), toMil(it.trace.y2), toMil(st.params.trackWidth))
            .then(function (l) { if (l) { lineOk++; } else { fail++; } });
        })
        .catch(function () { fail++; });
    });
  });

  chain.then(function () {
    bgaToast('已生成 ' + viaOk + ' 个过孔、' + lineOk + ' 段短线' + (fail ? '，失败 ' + fail : ''), fail ? 'warn' : 'success');
    bgaBump();
  });
}

/* Task 6 只注册了 pick / setParams，这里补上 apply */
function bgaRegisterApplyAction() {
  var st = bgaState();
  if (st.actions) { st.actions.apply = bgaApply; }
}
```

- [ ] **Step 2: 打包并真机验证写入与撤销**

Run: `.\pack.ps1`

人工：
1. 选 U1 → 预览 → 应用 → toast 报数量
2. `Ctrl+Z` → 图元消失，板子回到写入前
3. 跑一次 EDA 自带 DRC → 记录违规数（v1 目标 0）

- [ ] **Step 3: 提交**

```bash
git add -A
git commit -m "feat(entry): 写入过孔与短线"
```

---

