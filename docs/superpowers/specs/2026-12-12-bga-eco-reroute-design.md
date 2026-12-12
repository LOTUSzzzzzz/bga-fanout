# 约束驱动的 ECO 局部重布线引擎 设计规格（v2）

- 日期：2026-12-12
- 状态：v2 —— 与 `feat/eco-reroute` 分支上的实现一致（v1 是开工前的设计稿，接口名与输出结构以本稿为准）
- 分支 / 目录：`feat/eco-reroute` / `E:\deepseek harness\bga-fanout-eco`（独立 worktree，基线 `algorithm` @ `173ad26`）
- 目标平台：嘉立创EDA专业版扩展 `bga-fanout`

---

## 1. 背景

插件已经能为 0.5–0.8 mm pitch 的 BGA 生成对角狗骨扇出，并检查计划孔之间的冲突。但它只看被选器件自己的焊盘：

- 板上已有的走线、过孔、铺铜不会让路；
- 换型（小改版）时，新封装的扇出会压在旧走线上，只能人工拆线重连。

本引擎做这件事：**锁死周边所有已有走线与铺铜，只在受影响的局部区域自动让路、拆线重连，并满足等长与安全间距。**

## 2. 范围

### 2.1 做什么

1. 纯函数引擎（不引用 `eda`，可在 Node 里跑）：
   - 给新扇出的铜皮划一个窗口，窗口外的一切逐位不变；
   - 找出窗口内与新扇出（或新器件焊盘）违反间距的既有图元，把它们的网络列为牺牲者；
   - 在窗口边界把牺牲者网络切断成端口，只拆窗口内的那一段；
   - 在窗口内把牺牲者网络重新连回去（栅格 A*，45° 走线，间距膨胀），必要时拆掉别的牺牲者再协商；
   - 对等长组做长度补偿；
   - 校验：窗口内间距、连通性、等长、窗口外零改动、新增图元不越界。
2. Node 测试：合成板 + 随机种子的性质测试；端到端测试里的间距 / 连通 / 窗口外不变用测试文件自己写的几何独立重算。
3. 接入扩展：读板上图元 → 预览 → 应用 → 撤销。

### 2.2 不做什么，以及遇到时怎么办

| 情况 | v1 的处理 | 原因 |
|---|---|---|
| 几何"推挤"（保持连通地平移未冲突的走线） | 不做。只重布冲突网络，代价函数偏向原路径 | 近似为"拆线 + 最小位移重布" |
| 重布时换层 / 新打过孔 | 不做。窗口内跨层换线的牺牲者网络 → `multi-layer` 拒绝 | 保持原走线的层，最小扰动 |
| 改铺铜 | 不做。铺铜当固定障碍；新铜皮落在铺铜边框内只报告（`pourTouch`），应用后由用户重新铺铜 | 插件不触发重铺 |
| 弧线 / 折线 / 平台锁定的走线与过孔 / 填充 / 禁止走线的区域 | 一律不拆。与计划铜皮冲突、或属于牺牲者网络且在窗口内 → `locked` 拒绝 | 平台没有"改一段弧线 / 折线"的接口 |
| 无网络的铜皮（自由走线、未连网络的过孔 / 焊盘）压到新扇出 | `no-net` 拒绝 | 不能拆，也不知道该连到哪 |
| 牺牲者网络在窗口里有悬空的铜皮（不足 2 个端子） | `dangling` 拒绝 | 重布接不回去；悄悄删掉用户的铜皮不可接受 |
| 差分对 | 默认不拆（按网络名识别 P/N、+/- 配对）→ `protected-net`；可在 ECO 面板取消勾选，取消后按单端重布 | 拆开按单端重布会破坏耦合与阻抗，所以默认保护、但留出口 |
| 把旧器件的走线改接到新器件的球（网表适配） | 不做 | 核心稳定后再做 |
| 0.4 mm 盘中孔 | 不做 | 另一条线，不在本分支 |

## 3. 输入

所有长度单位 mm。引擎是纯函数：板模型由接入层从平台读出来。

```js
board = {
  layers: [1, 2, ...],                       // 可布线的信号层 id
  pads:  [{ id, x, y, r, net, comp, layer, shape:'circle'|'rect', hw, hh }],   // rect 为轴对齐；layer=null 表示通孔焊盘
  vias:  [{ id, x, y, r, drill, net, locked? }],                              // 通孔：存在于所有层
  segs:  [{ id, net, layer, x1, y1, x2, y2, w, locked? }],                     // locked：不能拆、不能按窗口切
  pours: [{ id, net, layer, pts: [[x, y], ...], locked? }]                     // 简单多边形，不重复首点；locked = 填充 / 禁布区
}
```

```js
fanout = {
  componentId,
  pads:  [ ...新器件的焊盘（同 board.pads 的形状） ],
  items: [ { padNumber, net, via: { x, y, r, drill }, trace: { x1, y1, x2, y2, w } | null } ]
}
```

```js
opts = {
  margin: 3,                       // 窗口外扩（mm），缺省 max(3, 6 × opts.pitch)；没有 pitch 时取 3
  pitch: undefined,
  rules: { clearance: 0.15, trackWidth: 0.15 },
  perNet: { [net]: { width, clearance, protected } },   // protected = 不许拆；clearance = 这个网络自己的间距
  matchGroups: [ { name, nets: [...], tolerance } ],
  grid: 0.05,                      // 路由栅格；格数超过 250 万时自动放粗
  maxRounds: 8,                    // 拆线重连的轮数上限
  maxExpand: undefined,            // 单次 A* 展开上限，缺省 max(20 万, 2 × 格数)
  maxExpandTotal: 1200000,         // 全部重布的搜索量预算（按 A* 展开格数计），用尽报 budget
  heuristicWeight: 1.3,            // 加权 A* 的启发式权重
  topLayer: 1
}
```

## 4. 输出

```js
result = {
  ok,                               // 只有 true 才带"可以写进板子"的改动
  window: { x0, y0, x1, y1 },       // 向外取整到 0.01 mm
  grid,                             // 实际使用的栅格步长
  victims: [ net, ... ],
  removed: [ { kind: 'seg', id, net, layer, w, x1, y1, x2, y2, keep: [ {x1,y1,x2,y2} ] | null },
             { kind: 'via', id, net, x, y, r, drill } ],
  added:   [ { kind: 'seg', net, layer, w, x1, y1, x2, y2 }, { kind: 'via', net, x, y, r, drill } ],
  length: { ok, groups: [ { name, target, tolerance, entries: [ { net, len, added, residual, preexisting } ] } ] },
  drc:     [ { a, b, layer, gap, required } ],          // 只含这次 ECO 新造成的违例
  broken:  [ { net, pads: [padId...] } ],               // 连通性被破坏的网络
  outside: { changed, details: [ { key, why } ] },      // 窗口外零改动的核对结果
  contain: [ key, ... ],                                // 越出窗口的新增图元
  pourTouch: [ { pourId, layer, net, hits } ],          // 计划铜皮落在铺铜边框内的位置（只报告）
  unroutable: [ { net, reason } ] | null,
  lockedNets / danglingNets / multiLayerNets: [ net, ... ] | undefined,
  stats:   { rippedNets, removedSegs, removedVias, addedSegs, addedVias, movedLen, rounds },
  reason:  null | 'input' | 'plan-conflict' | 'locked' | 'no-net' | 'protected-net' | 'dangling'
                 | 'multi-layer' | 'unroutable' | 'budget' | 'drc' | 'broken' | 'outside' | 'contain' | 'length'
}
```

`ok=false` 时 `removed` / `added` 可能是校验阶段的草稿（供排查与显示），**调用方绝不能应用**。

## 5. 模块与接口

打包时按此顺序拼成一个作用域（`pack.ps1`）：`geometry.js` → `eco-geom.js` → `eco-window.js` → `eco-route.js` → `eco-length.js` → `eco-verify.js` → `eco.js` → `entry.js`。

每个文件只写 ES5（`var` / `function`），顶层名字一律 `eco` 前缀，文件末尾用导出块登记：

```js
if (typeof ECO_EXPORT === 'function') { ECO_EXPORT('geom', { ecoGap: ecoGap, ... }); }
```

沙箱里 `ECO_EXPORT` 不存在，整块跳过；Node 里由 `test/eco-harness.js` 定义它并把各文件的导出收进一个对象。

### 5.1 `src/eco-geom.js` —— 形状与距离

形状（纯对象）：`{t:'c',x,y,r}` 圆；`{t:'s',x1,y1,x2,y2,r}` 胶囊；`{t:'r',x,y,hw,hh}` 轴对齐矩形；`{t:'p',pts}` 多边形。

| 函数 | 作用 |
|---|---|
| `ecoShapeOfSeg / ecoShapeOfVia / ecoShapeOfPad / ecoShapeOfPour` | 板图元 → 形状 |
| `ecoBBox(shape)` | `{x0,y0,x1,y1}` |
| `ecoDistPointSeg` / `ecoDistSegSeg` / `ecoPointInPoly` | 基础距离 |
| `ecoDist(a, b)` / `ecoGap(a, b)` | 骨架距离 / 边缘间隙（重叠为负） |
| `ecoSegRectCross(x1,y1,x2,y2,rect)` | 线段与矩形边界的有序交点参数 `{ ts, inA, inB }` |
| `ecoHashNew(cell)` | 空间哈希 `{ insert, remove, query, get, keys, size }` |

### 5.2 `src/eco-window.js` —— 窗口、切割、连通

| 函数 | 作用 |
|---|---|
| `ecoWindowOf(shapes, margin)` | 包围盒外扩 margin，向外取整到 0.01 mm；空数组返回 `null` |
| `ecoClassify(board, window)` | 每个图元标 `outside` / `inside` / `crossing`（按包围盒） |
| `ecoCutSeg(seg, window)` | 跨窗口的线段 → `{ keep, drop, ports:[{x,y,nx,ny}] }`；原端点逐位保留 |
| `ecoTouch(a, b, layersA, layersB)` | 同网图元是否电气接触 |
| `ecoNetGroups(board, nets)` | 对给定网络做并查集，返回 `{ [net]: { [key]: groupId } }` |
| `ecoInsideGraph(board, window, victimNets)` | 窗口内每个牺牲者网络的端口、焊盘、端子过孔、被拆图元、切割结果、锁定线段、悬空图元与要重新连通的块 |

### 5.3 `src/eco-route.js` —— 栅格路由（核心）

```js
ecoRoute(obstacles, src, dst, o) → { ok, segs:[{layer,x1,y1,x2,y2}], cells, cost, retries } | { ok:false, reason }
ecoRouteTree(obstacles, tree, dst, o) → 同上（多源：tree 是已连通的端子 / 路径格点）
```

- `obstacles`：`[{ shape, layers:[...] | null, net, clearance? }]`，与 `dst.net` 同网的会被忽略；障碍自带更大的 `clearance` 时按它的来。
- `src` / `dst`：`{ x, y, r, net }`（r 为端子半径）。
- `o`：`{ window, grid, layer, width, clearance, fixed?: { mask, hash }, hint?, maxExpand?, bendCost?, hintWeight? }`。
- 栅格步长 `o.grid`；障碍按 `width/2 + 间距` 膨胀后在格心判定；A* 八方向、同层、斜走不擦角；启发式为八方向距离（可加权，缺省 1.3）；`hint` 让代价偏向原路径。
- 搜索前先做一次 BFS 可达性预检（同一套邻接规则，类型化数组队列）：无路可走时直接返回，不必让 A* 把整片可达区域搜完。
- 返回前把格点路径合并成折线，并对每一段做精确间距校验；不通过就把出错的格点屏蔽后重搜（最多 5 次，**不屏蔽起点格与终点格**）。
- `reason`：`'no-path'` / `'dst-blocked'` / `'src-blocked'` / `'max-expand'` / `'validate'`。

### 5.4 `src/eco-length.js` —— 等长补偿

| 函数 | 作用 |
|---|---|
| `ecoNetLen(segs)` | 总长 |
| `ecoTrombone(seg, extra, o)` | 把一段直线换成 U 形绕行，长度增加 `extra`；`o = { clearance, bumpWidth?, margin?, candidates }`，放不下返回 `{ ok:false }` |
| `ecoTuneGroups(groups, segsByNet, newSegsByNet, candByNet, o)` | 逐组把短的线补到组内最长；只改 `newSegsByNet` 里的网络 |

### 5.5 `src/eco-verify.js` —— 校验

| 函数 | 作用 |
|---|---|
| `ecoVerifyDrc(board, window, rules, perNet)` | 与窗口有重叠的图元两两比较（异网、同层），间隙不足记一条 `{ a, b, layer, gap, required }` |
| `ecoOutsideDiff(before, after, window, removed)` | 窗口外（含跨窗口的保留段）逐位比较，返回 `{ changed, details }` |
| `ecoVerifyConnectivity(before, after, nets, groupsFn)` | 改动前同组的焊盘改动后必须仍同组 |
| `ecoVerifyContainment(added, window)` | 新增图元是否越出窗口（线段按中心线，过孔按半径） |

### 5.6 `src/eco.js` —— 编排

`ecoRun(board, fanout, opts)` 按 §6 的顺序跑完，返回 §4 的结果。另有 `ecoEmptyResult(reason)`、`ecoFindConflicts`、`ecoFixedObstacles`、`ecoRouteBlock`、`ecoApplyChanges`、`ecoNetSegsAfter`、`ecoNetLenBefore` 供测试与接入层使用。

## 6. 算法要点

1. **窗口**：`fanout.via` ∪ `fanout.trace` ∪ 新器件焊盘的包围盒外扩 `margin`，向外取整到 0.01 mm。窗口外的一切不读也不写。
2. **冲突**：计划铜皮（孔、短线）与新焊盘对窗口内及跨窗口（只算窗口内那一段）既有图元做间距检查：
   - 计划铜皮之间互相违例 → `plan-conflict`；
   - 压到锁定图元 / 锁定多边形 → `locked`；
   - 压到无网络铜皮 → `no-net`；
   - 压到铺铜边框 → 记进 `pourTouch`（不拆、不拒绝）；
   - 其余 → 牺牲者网络；`perNet[net].protected` → `protected-net`。
3. **窗口内连通图**：每个牺牲者网络得到端口、焊盘、端子过孔、被拆图元、切割结果与"要重新连通的块"（≥2 个端子）。
   - 窗口内有锁定线段 → `locked`；有不足 2 个端子的被拆图元 → `dangling`；块跨层 → `multi-layer`。
4. **固定障碍**：重布后仍留在板上的铜皮 + 计划中的扇出铜皮。牺牲者自己的铜皮不进屏蔽图（否则端口被自己堵死），按网络放进动态障碍。每个障碍带自己网络的间距。
5. **重布**：每个块增量多源 A* 连成一棵树。任务按跨度从小到大排；失败时把"离它端子近的已布网络"（没有则最近刚布的那条）拆掉，记历史代价 `rips`，下一轮 `rips` 多的先布；发生了拆线就算有进展；没有可拆或 `rips` 超过 2 → `unroutable`。全部重布的搜索量有预算（`maxExpandTotal`），用尽 → `budget`。
6. **等长**：前后口径一致（板上原有线段 + 保留段 + 新布段，不含新器件的扇出短线）。短的用 U 形绕行补到组内最长。被重布的网络必须补到容差内；没动的网络若改动前就在容差外，允许保持原偏差。补不到 → `length`。
7. **校验**：
   - 间距：改动前后各算一次，只报新造成的违例；保留段（`#`）几何没动，涉及它们的违例不算；铺铜违例只豁免"计划铜皮压到铺铜"；
   - 连通性：改动前同组的焊盘改动后仍同组；
   - 窗口外零改动：逐位比较；
   - 新增图元不越界。
   任何一项不过，`ok=false`。

## 7. 测试

- `test/eco-harness.js`：按顺序加载 `src/eco-*.js` 与 `src/eco.js`，收集导出。`loadEco` 在 vm 上下文里跑（隔离；那里的类型化数组访问慢一个量级，**不能用来量耗时**）；`loadEcoMain` 在主 realm 跑，只给性能试跑用。
- `test/eco-geom.test.js`（17）、`eco-route.test.js`（28）、`eco-length.test.js`（18）、`eco-window.test.js`（37）、`eco-verify.test.js`（36）、`eco.test.js`（28，含 60 个随机种子的性质测试）。
- 端到端测试里的间距 / 连通 / 窗口外不变用测试文件自己写的几何与重建逻辑独立重算，不调用引擎的 `ecoGap` / `ecoApplyChanges`。
- `test/entry.test.js`：接入层 27 条 ECO 用例（读板、预览、应用、撤销、各失败路径）。测试优先加载 `js/index.js`，**跑之前必须先 `.\pack.ps1`**，否则测的是旧产物。
- `.superpowers/sdd/eco-iframe-smoke.cjs`：弹窗 ECO 面板冒烟（不提交，`.superpowers/` 已 ignore）。

## 8. 接入扩展

- `pack.ps1` 按 §5 的顺序拼入六个 `eco-*.js`（缺失的文件跳过并提示）。
- 入口动作 `ecoPreview` / `ecoApply` / `ecoUndo` / `ecoOption`（差分对是否受保护，改了选项旧的预览结果失效）/ `ecoForget`（放弃撤销账本）；面板在弹窗左下角，叠加层画窗口、已有走线 / 过孔 / 焊盘、铺铜、被拆图元、保留段、新线段。
- **读板**（`bgaReadBoardModel`）：走线、过孔、覆铜边框、折线、弧线、填充、区域、焊盘（`pcb_PrimitivePad.getAll`，老客户端退回逐器件读引脚）。弧线按弦 + 弓高加粗当锁定线段（弓高不超过半根弦）；折线拆成锁定线段；填充与"禁止走线 / 禁止内电层 / 跟随区域规则"的区域当锁定多边形；`primitiveLock` 为真的走线 / 过孔标 `locked`。
  - 铜皮类图元（走线 / 过孔 / 折线 / 弧线 / 填充 / 焊盘）接口缺失或读不到（超时 / 抛错 / 返回值不是数组 / 坐标或层读不到）→ `read-failed`，整个 ECO 拒绝：看不见板子却去改板子比不做危险；
  - 铺铜 / 禁布区读不到 → 不拒绝，但标记 `blind`，面板红字要求应用后重新铺铜并跑 DRC；
  - 读不到外形的焊盘：离窗口 5 mm 以内 → 拒绝；更远 → 只记备注。
- **预览**：不写板子；结果随计划失效（`bgaComputePlan` 置空 `st.eco`）；不碰撤销账本；板上有普通「应用」写出的扇出时拒绝；引擎抛异常时清掉旧结果。
- **应用**（`bgaEcoApply`）：
  - 先读走线 / 过孔的图元 ID 列表，读不到就不动板子；
  - 每一步动手之前先核对要动的图元还是预览时的样子（板子变了就停手，要求重新预览）；
  - 写前落账：账本条目在每一次破坏性写入发出之前就记，结果核对不上时也留着；
  - 顺序：删窗口内线段 → 删窗口内过孔 → 跨窗口线段改短（读回端点核对）并补建其余保留段 → 新建扇出孔 → 新建线段；
  - 前三步任何一条没核对上就停手，不再新建铜皮；新建两步尽力而为；
  - 新建了哪些图元按图元 ID 的前后差集确定（中断后也补记，撤销才不会留下孤儿图元）；
  - 与普通「应用」互斥；`ecoBusy` / `applyBusy` 挡住并发。
- **撤销**（`bgaEcoUndo`）：删新建的 → 把跨窗口线段改回 mil 原值（幂等，读回核对）→ 用 mil 原值重建删掉的线 / 孔（含过孔类型、阻焊扩展、锁定状态；"不知道建没建成"时用图元 ID 数量差来判）。失败项留在账本里可再点一次；账本不完整（新建图元的 ID 没记下）时放弃账本并提示手动清理；撤销卡住时面板给「放弃撤销」出口。

## 9. 风险与限制

| 风险 | 应对 |
|---|---|
| 栅格步长与真实间距：格心判定不保守 | 每段路径精确校验，失败则屏蔽格点重搜（不屏蔽端点） |
| 密集区搜不到路 | 带历史代价的拆线重连；仍失败则整体不输出改动 |
| 沙箱性能（上千个图元） | 空间哈希 + 窗口裁剪；A* 展开上限随格数放大；栅格上限保护 |
| 铺铜边框是实际铺铜的超集 | `pourTouch` 只说"落在边框内"，并要求应用后重新铺铜 |
| 弧线角度单位（度 / 弧度）未在真机确认 | 弓高取两种解释里较大的那个，保守不漏报 |
| 入口没有事务 | 写前落账 + 每步核对 + 失败即停 + 撤销保留失败项；提示里说清"请点撤销" |
| 差分对识别是按网络名的启发式 | 宁可多保护一条普通网络；`perNet.protected` 可显式指定 |
| 窗口外零改动是数据层的 | 新线段从窗口边界上的端口出发，端口处半个线宽天然在窗口外（与原走线同位置） |

## 10. 实现状态（2026-12-12）

- 提交：`afe5319` 规格 v1 → `f80ac8d` 几何 → `f704dec` 路由 → `e2f6062` 等长 → `46f9674` 校验 → `db0aa07` 窗口 → `6bf3238` 编排与接入 → `959f430` 按两轮评审收紧 → `7e85884` 性能与预算 → `cbba569` 差分对开关 → 复核评审后的修复（真正的写前落账、写前核对板子、端子过孔下标错配、跨层判据、保留段违例过滤）。
- 测试：396 条（geometry 60、rule 14、units 13、entry 145、eco 六套 164）+ 弹窗冒烟，全绿。
- 规模试跑（主 realm，`.superpowers/sdd/eco-scale-run.cjs`，不提交）：20×20 0.8 mm BGA + 4 条穿阵总线 0.4 s 通过；8 条横线 0.7 s 报 `unroutable`（单层上只有最外侧两条能绕行）；同层横竖交叉 0.9 s 报 `budget`；30×30 + 8 条 0.9 s 报 `budget`；20×20 0.5 mm + 4 条 0.17 s 通过。搜索预算把最坏情况压在 1 s 左右。
- 未经真机验证：平台写入接口的真实返回形状、`getAllPinsByPrimitiveId` / `pcb_PrimitivePad.getAll` 的字段、`IPCB_Polygon.discretize()` 在运行时的可用性、沙箱里的 TypedArray 与整体速度、弧线角度单位。
