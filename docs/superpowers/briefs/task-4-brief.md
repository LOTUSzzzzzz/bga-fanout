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

### Task 4: 纯几何 - 扇出计划与冲突判定

**Files:**
- Modify: `src/geometry.js`
- Modify: `test/geometry.test.js`

**Interfaces:**
- Consumes: `geoClassifyNet`
- Produces:
  - `geoPlan(pads, opts): {items: PlanItem[], conflicts: Conflict[], skipped: {power:number, none:number}}`
  - `PlanItem = {number:string, net:string, pad:{x,y}, via:{x,y}, trace:{x1,y1,x2,y2}}`
  - `Conflict = {number:string, kind:string, gap:number, required:number, detail:string}`
  - `opts = {pitch:number, direction?:'ne'|'nw'|'se'|'sw', allowedNets?:{[net:string]:true}, skipPower?:boolean, skipNC?:boolean, viaDiameter:number, trackWidth:number, clearance:number, obstacles?:{pads?:Circle[], vias?:Circle[], tracks?:Segment[]}}`
  - `allowedNets` 存在时**完全决定**哪些网络扇出（用户在弹窗里勾选的结果）；不存在时退回「自动分类 + skipPower/skipNC」的默认策略
  - `Circle = {x,y,r,net}`，`Segment = {x1,y1,x2,y2,width,net}`

- [ ] **Step 1: 追加失败测试**

在 `console.log('\n' + passed + ' passed');` 之前插入：

```js
console.log('\ngeoPlan');

function pad(x, y, net, number) {
  return { x: x, y: y, net: net, number: number, r: 0.195 };
}

test('信号球每球一孔，孔在对角 +pitch/2', () => {
  const pads = makeGrid(3, 3, 0.8).map((p, i) => pad(p.x, p.y, 'SIG' + i, 'A' + i));
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.items.length, 9);
  const it = r.items[0];
  assert.ok(Math.abs(it.via.x - (it.pad.x + 0.4)) < 1e-9);
  assert.ok(Math.abs(it.via.y - (it.pad.y + 0.4)) < 1e-9);
});

test('电源/地和空网络默认跳过', () => {
  const pads = [
    pad(0, 0, 'GND', 'A1'),
    pad(0.8, 0, '+3V3', 'A2'),
    pad(1.6, 0, '', 'A3'),
    pad(2.4, 0, 'SIG', 'A4')
  ];
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.skipped.power, 2);
  assert.strictEqual(r.skipped.none, 1);
});

test('allowedNets 完全覆盖自动分类', () => {
  const pads = [
    pad(0, 0, 'GND', 'A1'),
    pad(0.8, 0, 'SIG', 'A2'),
    pad(1.6, 0, '+3V3', 'A3')
  ];
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
    allowedNets: { GND: true, '+3V3': true }
  });
  assert.strictEqual(r.items.length, 2);
  assert.ok(r.items.every((it) => it.net !== 'SIG'));
});

test('已有过孔压住计划孔 -> 报 via-via 冲突', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { vias: [{ x: 0.4, y: 0.4, r: 0.2, net: 'OTHER' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 1);
  assert.strictEqual(r.conflicts[0].kind, 'via-via');
});

test('同网络障碍不算冲突', () => {
  const pads = [pad(0, 0, 'SIG', 'A1')];
  const obstacles = { vias: [{ x: 0.4, y: 0.4, r: 0.2, net: 'SIG' }] };
  const r = g.geoPlan(pads, {
    pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15, obstacles: obstacles
  });
  assert.strictEqual(r.conflicts.length, 0);
});

test('相邻焊盘压线 -> 报 trace-pad 冲突', () => {
  const pads = [
    { x: 0, y: 0, net: 'SIG', number: 'A1', r: 0.195 },
    { x: 0.4, y: 0.4, net: 'OTHER', number: 'A2', r: 0.195 }
  ];
  const r = g.geoPlan(pads, { pitch: 0.8, viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15 });
  assert.ok(r.conflicts.some((c) => c.kind === 'via-pad' || c.kind === 'trace-pad'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/geometry.test.js`

Expected: `TypeError: g.geoPlan is not a function`

- [ ] **Step 3: 追加实现**

在 `src/geometry.js` 的 `geoClassifyNet` 之后、`module.exports` 之前插入：

```js
function geoDistancePointSegment(px, py, x1, y1, x2, y2) {
  var vx = x2 - x1;
  var vy = y2 - y1;
  var len2 = vx * vx + vy * vy;
  var t = len2 === 0 ? 0 : (((px - x1) * vx + (py - y1) * vy) / len2);
  if (t < 0) { t = 0; } else if (t > 1) { t = 1; }
  var cx = x1 + t * vx;
  var cy = y1 + t * vy;
  return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
}

function geoGapCircles(a, b) {
  var dx = a.x - b.x;
  var dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy) - a.r - b.r;
}

function geoPlan(pads, opts) {
  opts = opts || {};
  var dir = GEO_DIRS[opts.direction || 'ne'] || GEO_DIRS.ne;
  var half = (opts.pitch || 0.8) / 2;
  var viaR = (opts.viaDiameter || 0.4) / 2;
  var halfTrack = (opts.trackWidth || 0.15) / 2;
  var clearance = opts.clearance || 0.15;
  var skipPower = opts.skipPower !== false;
  var skipNC = opts.skipNC !== false;
  var obstacles = opts.obstacles || {};
  // BGA 自身的焊盘也是障碍物：每个球都要和相邻球比间距
  var obsPads = (obstacles.pads || []).concat(pads);
  var obsVias = obstacles.vias || [];
  var obsTracks = obstacles.tracks || [];

  var items = [];
  var conflicts = [];
  var skipped = { power: 0, none: 0 };

  function pushConflict(item, kind, gap, detail) {
    conflicts.push({
      number: item.number,
      kind: kind,
      gap: gap,
      required: clearance,
      detail: detail
    });
  }

  for (var i = 0; i < pads.length; i++) {
    var p = pads[i];
    var cls = geoClassifyNet(p.net);
    var take;
    if (opts.allowedNets) {
      take = !!opts.allowedNets[p.net];
    } else if (cls === 'none') {
      take = !skipNC;
    } else if (cls === 'power' || cls === 'ground') {
      take = !skipPower;
    } else {
      take = true;
    }
    if (!take) {
      if (cls === 'none') { skipped.none++; } else { skipped.power++; }
      continue;
    }
    var padR = p.r || 0.195;
    var via = { x: p.x + dir.x * half, y: p.y + dir.y * half, r: viaR, net: p.net };
    var trace = { x1: p.x, y1: p.y, x2: via.x, y2: via.y, width: opts.trackWidth || 0.15, net: p.net };
    var item = { number: p.number, net: p.net, pad: { x: p.x, y: p.y }, via: via, trace: trace };
    items.push(item);

    var k;
    for (k = 0; k < obsPads.length; k++) {
      var op = obsPads[k];
      if (op.net === p.net) { continue; }
      var g1 = geoGapCircles(via, op);
      if (g1 < clearance) { pushConflict(item, 'via-pad', g1, 'via vs pad ' + (op.number || '')); }
      var g2 = geoDistancePointSegment(op.x, op.y, trace.x1, trace.y1, trace.x2, trace.y2) - op.r - halfTrack;
      if (g2 < clearance) { pushConflict(item, 'trace-pad', g2, 'trace vs pad ' + (op.number || '')); }
    }
    for (k = 0; k < obsVias.length; k++) {
      var ov = obsVias[k];
      if (ov.net === p.net) { continue; }
      var g3 = geoGapCircles(via, ov);
      if (g3 < clearance) { pushConflict(item, 'via-via', g3, 'via vs via'); }
    }
    for (k = 0; k < obsTracks.length; k++) {
      var ot = obsTracks[k];
      if (ot.net === p.net) { continue; }
      var g4 = geoDistancePointSegment(via.x, via.y, ot.x1, ot.y1, ot.x2, ot.y2) - viaR - (ot.width || 0.1) / 2;
      if (g4 < clearance) { pushConflict(item, 'via-track', g4, 'via vs track'); }
    }
  }

  return { items: items, conflicts: conflicts, skipped: skipped };
}
```

导出追加：

```js
  module.exports = {
    GEO_DIRS: GEO_DIRS,
    geoClusters: geoClusters,
    geoMedianStep: geoMedianStep,
    geoDetectArray: geoDetectArray,
    geoClassifyNet: geoClassifyNet,
    geoDistancePointSegment: geoDistancePointSegment,
    geoPlan: geoPlan
  };
```

- [ ] **Step 4: 运行确认通过**

Run: `node test/geometry.test.js`

Expected: `13 passed`

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat(geo): 扇出计划与冲突判定"
```

---

