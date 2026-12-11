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

### Task 6: 弹窗 - 参数面板与预览

**Files:**
- Create: `iframe/fanout.html`

**Interfaces:**
- Consumes: `window.parent._EXTAPI_SCRIPT_SPACES_['7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'].eda.__bgaFanout`
- Produces: 参数表单写回 `state.params`；「选择器件」「应用」按钮；canvas 预览

- [ ] **Step 1: 写 `iframe/fanout.html`**

```html
<!DOCTYPE html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<title>BGA 自动扇出</title>
<style>
  html, body { margin: 0; height: 100%; font-family: "Microsoft YaHei", system-ui, sans-serif; background: #1e1f24; color: #d5d7de; }
  * { box-sizing: border-box; }
  body { display: flex; flex-direction: column; }
  #bar { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid #33353d; font-size: 13px; flex-wrap: wrap; }
  #bar .stat { color: #9aa0ab; }
  #bar .stat b { color: #e6e8ee; font-weight: 600; }
  #main { flex: 1; display: flex; min-height: 0; }
  #side { width: 260px; padding: 10px 12px; border-right: 1px solid #33353d; overflow-y: auto; font-size: 13px; }
  #side label { display: block; margin: 8px 0 3px; color: #9aa0ab; font-size: 12px; }
  #side input, #side select { width: 100%; background: #2b2d35; color: #e6e8ee; border: 1px solid #44464f; border-radius: 4px; padding: 4px 6px; font-size: 13px; }
  #side .row { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
  #side .row input[type=checkbox] { width: auto; }
  #canvasWrap { flex: 1; position: relative; background: #14151a; }
  canvas { display: block; width: 100%; height: 100%; }
  #empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #6b7280; font-size: 14px; }
  button { background: #2b2d35; color: #e6e8ee; border: 1px solid #44464f; border-radius: 4px; padding: 5px 12px; font-size: 13px; cursor: pointer; }
  button:hover { background: #34373f; }
  button:disabled { opacity: .4; cursor: default; }
  #applyBtn { background: #2563eb; border-color: #2563eb; }
  #applyBtn:disabled { background: #2b2d35; border-color: #44464f; }
  #conflicts { max-height: 120px; overflow-y: auto; border-top: 1px solid #33353d; padding: 6px 12px; font-size: 12px; color: #f87171; }
  #conflicts div { padding: 2px 0; }
</style>
</head>
<body>
  <div id="bar">
    <span class="stat">器件 <b id="sDev">—</b></span>
    <span class="stat">信号球 <b id="sSig">0</b></span>
    <span class="stat">电源地 <b id="sPwr">0</b></span>
    <span class="stat">计划孔 <b id="sVia">0</b></span>
    <span class="stat">冲突 <b id="sCon">0</b></span>
    <span style="flex:1"></span>
    <button id="pickBtn">选择器件</button>
    <button id="applyBtn" disabled>应用</button>
  </div>
  <div id="main">
    <div id="side">
      <label>过孔孔径 (mm)</label><input id="pDrill" type="number" step="0.01">
      <label>过孔盘径 (mm)</label><input id="pVia" type="number" step="0.01">
      <label>线宽 (mm)</label><input id="pWidth" type="number" step="0.01">
      <label>安全间距 (mm)</label><input id="pClear" type="number" step="0.01">
      <label>出线方向</label>
      <select id="pDir">
        <option value="ne">右上</option><option value="nw">左上</option>
        <option value="se">右下</option><option value="sw">左下</option>
      </select>
      <div class="row"><input id="pSkipPower" type="checkbox" checked><span>跳过电源/地</span></div>
      <div class="row"><input id="pSkipNC" type="checkbox" checked><span>跳过无网络球</span></div>
      <div class="row"><input id="pAllowSkip" type="checkbox"><span>允许跳过冲突球</span></div>
    </div>
    <div id="canvasWrap">
      <canvas id="cv"></canvas>
      <div id="empty">请点「选择器件」，然后在画布上点击目标 BGA</div>
    </div>
  </div>
  <div id="conflicts"></div>
<script>
(function () {
  'use strict';
  var UUID = '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b';
  var el = {};
  ['sDev','sSig','sPwr','sVia','sCon','pickBtn','applyBtn','pDrill','pVia','pWidth','pClear','pDir',
   'pSkipPower','pSkipNC','pAllowSkip','cv','empty','conflicts'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });

  function space() {
    var sp = window.parent._EXTAPI_SCRIPT_SPACES_;
    return sp && sp[UUID];
  }
  function state() {
    var s = space();
    if (!s || !s.eda) { return null; }
    s.eda.__bgaFanoutAlive = Date.now();
    return s.eda.__bgaFanout || null;
  }
  function call(name, arg) {
    var st = state();
    if (!st || !st.actions || typeof st.actions[name] !== 'function') { return; }
    try { st.actions[name](arg); } catch (e) { console.error(e); }
  }

  var lastRev = -1;
  function render() {
    var st = state();
    if (!st) { return; }
    if (st.revision === lastRev) { return; }
    lastRev = st.revision;

    if (st.component) {
      el.sDev.textContent = st.component.designator || st.component.primitiveId;
      el.empty.style.display = 'none';
      el.applyBtn.disabled = !st.plan || (st.plan.conflicts.length > 0 && !st.params.allowSkipConflict);
    } else {
      el.sDev.textContent = '—';
      el.empty.style.display = 'flex';
      el.applyBtn.disabled = true;
    }

    if (st.params) {
      el.pDrill.value = st.params.viaDrill;
      el.pVia.value = st.params.viaDiameter;
      el.pWidth.value = st.params.trackWidth;
      el.pClear.value = st.params.clearance;
      el.pDir.value = st.params.direction;
      el.pSkipPower.checked = st.params.skipPower;
      el.pSkipNC.checked = st.params.skipNC;
      el.pAllowSkip.checked = st.params.allowSkipConflict;
    }

    var plan = st.plan;
    el.sSig.textContent = plan ? plan.items.length : 0;
    el.sPwr.textContent = plan ? (plan.skipped.power + plan.skipped.none) : 0;
    el.sVia.textContent = plan ? plan.items.length : 0;
    el.sCon.textContent = plan ? plan.conflicts.length : 0;

    el.conflicts.innerHTML = '';
    if (plan && plan.conflicts.length) {
      plan.conflicts.slice(0, 40).forEach(function (c) {
        var d = document.createElement('div');
        d.textContent = '球 ' + c.number + ' · ' + c.kind + ' · 实测 ' + c.gap.toFixed(3) +
                        ' / 要求 ' + c.required.toFixed(3) + ' mm';
        el.conflicts.appendChild(d);
      });
    }
    draw(st);
  }

  function draw(st) {
    var cv = el.cv;
    var rect = cv.parentElement.getBoundingClientRect();
    cv.width = rect.width; cv.height = rect.height;
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!st || !st.pads || !st.pads.length) { return; }

    var xs = st.pads.map(function (p) { return p.x; });
    var ys = st.pads.map(function (p) { return p.y; });
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    var pad = 24;
    var sx = (cv.width - pad * 2) / Math.max(maxX - minX, 1e-6);
    var sy = (cv.height - pad * 2) / Math.max(maxY - minY, 1e-6);
    var s = Math.min(sx, sy);
    var ox = pad + (cv.width - pad * 2 - (maxX - minX) * s) / 2;
    var oy = pad + (cv.height - pad * 2 - (maxY - minY) * s) / 2;
    function tx(x) { return ox + (x - minX) * s; }
    function ty(y) { return cv.height - (oy + (y - minY) * s); }

    var radius = Math.max(1, (st.pads[0].r || 0.195) * s);

    st.pads.forEach(function (p) {
      ctx.beginPath();
      ctx.arc(tx(p.x), ty(p.y), radius, 0, Math.PI * 2);
      ctx.fillStyle = '#4b5563';
      ctx.fill();
    });

    if (st.plan) {
      st.plan.items.forEach(function (it) {
        ctx.beginPath();
        ctx.moveTo(tx(it.trace.x1), ty(it.trace.y1));
        ctx.lineTo(tx(it.trace.x2), ty(it.trace.y2));
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tx(it.via.x), ty(it.via.y), Math.max(1.5, (it.via.r || 0.2) * s), 0, Math.PI * 2);
        ctx.strokeStyle = '#93c5fd';
        ctx.stroke();
      });
    }
  }

  el.pickBtn.addEventListener('click', function () { call('pick'); });
  el.applyBtn.addEventListener('click', function () { call('apply'); });

  function pushParams() {
    call('setParams', {
      viaDrill: parseFloat(el.pDrill.value),
      viaDiameter: parseFloat(el.pVia.value),
      trackWidth: parseFloat(el.pWidth.value),
      clearance: parseFloat(el.pClear.value),
      direction: el.pDir.value,
      skipPower: el.pSkipPower.checked,
      skipNC: el.pSkipNC.checked,
      allowSkipConflict: el.pAllowSkip.checked
    });
  }
  ['pDrill','pVia','pWidth','pClear','pDir','pSkipPower','pSkipNC','pAllowSkip'].forEach(function (id) {
    el[id].addEventListener('change', pushParams);
  });

  render();
  setInterval(render, 250);
  window.addEventListener('resize', function () { draw(state()); });
})();
</script>
</body>
</html>
```

- [ ] **Step 2: 在 `src/entry.js` 补三个被 iframe 调用的函数**

```js
function bgaSetParams(params) {
  var st = bgaState();
  var p = st.params;
  ['viaDrill', 'viaDiameter', 'trackWidth', 'clearance'].forEach(function (k) {
    var v = parseFloat(params[k]);
    if (isFinite(v) && v > 0) { p[k] = v; }
  });
  if (params.direction) { p.direction = params.direction; }
  p.skipPower = !!params.skipPower;
  p.skipNC = !!params.skipNC;
  p.allowSkipConflict = !!params.allowSkipConflict;
  if (st.component) { bgaComputePlan(); }
  bgaBump();
}

function bgaComputePlan() {
  var st = bgaState();
  if (!st.component || !st.pads.length) { st.plan = null; return; }
  var arr = st.array;
  if (!arr || !arr.ok) { st.error = arr ? arr.reason : 'no-array'; st.plan = null; return; }
  st.plan = geoPlan(st.pads, {
    pitch: arr.pitch,
    direction: st.params.direction,
    skipPower: st.params.skipPower,
    skipNC: st.params.skipNC,
    viaDiameter: st.params.viaDiameter,
    trackWidth: st.params.trackWidth,
    clearance: st.params.clearance,
    obstacles: {}
  });
  st.error = null;
}

/* iframe 只能通过 eda.__bgaFanout.actions 调用沙箱函数（batch-import 已验证的通路）。
 * 顶层函数不会暴露到 script space 上，所以必须挂到 state 对象里。 */
function bgaInstallActions() {
  var st = bgaState();
  st.actions = {
    pick: bgaRequestPick,
    setParams: bgaSetParams
    /* apply 在 Task 7 定义，届时补上 actions.apply */
  };
}
```

- [ ] **Step 2.5: 在 `openFanoutDialog` 里安装 actions**

把 Task 5 的 `openFanoutDialog` 改成：

```js
function openFanoutDialog() {
  var st = bgaState();
  bgaInstallActions();
  st.error = null;
  bgaShowFrame().then(function () {
    bgaBump();
  }, function () {
    bgaToast('打开 BGA 扇出窗口失败', 'error');
  });
}
```

- [ ] **Step 2.5: 在网络选择区渲染「网络清单」（用户决定扇不扇）**

在 `iframe/fanout.html` 的 `#side` 末尾追加：

```html
      <div id="netBox" style="margin-top:12px;">
        <label style="display:flex;gap:6px;align-items:center;">
          网络选择 <input id="netSearch" placeholder="搜索网络" style="flex:1;">
        </label>
        <div style="display:flex;gap:6px;margin:6px 0;">
          <button id="netAll" type="button">全选</button>
          <button id="netNone" type="button">全不选</button>
        </div>
        <div id="netList" style="max-height:260px;overflow-y:auto;font-size:12px;"></div>
      </div>
```

在脚本里加渲染与交互（放 `render()` 之前）：

```js
  var netSelection = {};          // { net: true }
  function buildNetList(st) {
    var groups = { signal: [], power: [], ground: [], none: [] };
    var byNet = {};
    (st.pads || []).forEach(function (p) {
      var key = p.net || '';
      var cls = st.netClasses && st.netClasses[key] ? st.netClasses[key] : 'signal';
      if (!byNet[key]) { byNet[key] = { net: key, cls: cls, count: 0 }; groups[cls] ? groups[cls].push(byNet[key]) : groups.signal.push(byNet[key]); }
      byNet[key].count++;
    });
    return groups;
  }

  function renderNets(st) {
    var groups = buildNetList(st);
    var q = (el.netSearch.value || '').toLowerCase();
    var html = '';
    ['signal', 'power', 'ground', 'none'].forEach(function (cls) {
      var list = groups[cls].filter(function (g) { return !q || String(g.net).toLowerCase().indexOf(q) >= 0; });
      if (!list.length) { return; }
      var total = groups[cls].reduce(function (a, g) { return a + g.count; }, 0);
      html += '<div style="margin-top:6px;color:#9aa0ab;">' + cls + ' · ' + groups[cls].length + ' 网 / ' + total + ' 球</div>';
      list.forEach(function (g) {
        var checked = netSelection[g.net] === true;
        html += '<label style="display:flex;gap:6px;align-items:center;padding:1px 0;">' +
          '<input type="checkbox" data-net="' + encodeURIComponent(g.net) + '"' + (checked ? ' checked' : '') + '>' +
          '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;">' + (g.net || '(未连接)') + '</span>' +
          '<span style="color:#6b7280;">' + g.count + '</span></label>';
      });
    });
    el.netList.innerHTML = html || '<div style="color:#6b7280;">无网络</div>';
  }

  el.netList.addEventListener('change', function (ev) {
    var n = ev.target && ev.target.getAttribute('data-net');
    if (!n) { return; }
    netSelection[decodeURIComponent(n)] = ev.target.checked;
    call('setNets', netSelection);
  });
  el.netSearch.addEventListener('input', function () { renderNets(state()); });
  el.netAll.addEventListener('click', function () {
    (state().pads || []).forEach(function (p) { netSelection[p.net || ''] = true; });
    call('setNets', netSelection);
    renderNets(state());
  });
  el.netNone.addEventListener('click', function () {
    netSelection = {};
    call('setNets', {});
    renderNets(state());
  });
```

在 `render()` 里、`draw(st)` 之前调用 `renderNets(st)`；`el` 的 id 列表追加 `'netBox','netSearch','netList','netAll','netNone'`。

沙箱侧新增 `bgaSetNets(map)`：把 `map` 存进 `state.allowedNets`，调用 `bgaComputePlan()`，`bgaBump()`；并在 `bgaLoadComponent` 里用 `geoClassifyNet` 生成初始 `netClasses` 与默认勾选（signal=true，其余 false）。

- [ ] **Step 2.6: 接入「高亮将扇出的网络」**

在 `src/entry.js` 加：

```js
function bgaHighlightNets() {
  var st = bgaState();
  var used = {};
  (st.plan && st.plan.items ? st.plan.items : []).forEach(function (it) {
    if (it.net && !used[it.net]) { used[it.net] = true; }
  });
  var names = Object.keys(used);
  if (!names.length) { bgaToast('当前没有勾选任何网络', 'warn'); return; }
  if (eda.pcb_Net && eda.pcb_Net.highlightNet) {
    names.forEach(function (n) { try { eda.pcb_Net.highlightNet(n); } catch (e) { /* 忽略 */ } });
    bgaToast('已高亮 ' + names.length + ' 个网络', 'info');
  } else {
    bgaToast('当前版本不支持网络高亮', 'warn');
  }
}
```

并注册到 actions：`highlight: bgaHighlightNets`，在 iframe 顶部加一个「高亮将扇出的网络」按钮调用 `call('highlight')`。

- [ ] **Step 3: 在 `bgaLoadComponent` 末尾调用一次 `bgaComputePlan()`**

在 `st.array = geoDetectArray(pads, { minPads: 40 });` 之后加一行：

```js
    bgaComputePlan();
```

- [ ] **Step 4: 打包并真机验证**

Run: `.\pack.ps1`

人工：装扩展 → 打开 PCB → 菜单 → 弹窗出现 → 点「选择器件」→ 点 U1 → 弹窗回来，统计条出现数字、canvas 有图。

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat(ui): 参数面板与扇出预览"
```

---

