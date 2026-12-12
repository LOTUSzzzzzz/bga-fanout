# 约束驱动的 ECO 局部重布线引擎 设计规格（v1）

- 日期：2026-12-12
- 状态：设计已定（用户授权自主决策，不再逐项确认）
- 分支 / 目录：`feat/eco-reroute` / `E:\deepseek harness\bga-fanout-eco`（独立 worktree，基线 `algorithm` @ `173ad26`）
- 目标平台：嘉立创EDA专业版扩展 `bga-fanout`

---

## 1. 背景

插件已经能为 0.5–0.8 mm pitch 的 BGA 生成对角狗骨扇出，并检查计划孔之间的冲突。但它只看被选器件自己的焊盘：

- 板上已有的走线、过孔、铺铜不会让路；
- 换型（小改版）时，新封装的扇出会压在旧走线上，只能人工拆线重连。

题目里的另一半"约束驱动的 ECO 局部重布线"就是这件事：**锁死周边所有已有走线与铺铜，只在受影响的局部区域自动让路、拆线重连，并满足等长与安全间距。**

## 2. 范围

### 2.1 v1 做什么

1. 纯函数引擎（不引用 `eda`，可在 Node 里跑）：
   - 给新扇出的铜皮划一个窗口，窗口外的一切逐位不变；
   - 找出窗口内与新扇出（或新器件焊盘）违反间距的既有图元，把它们的网络列为牺牲者；
   - 在窗口边界把牺牲者网络切断成端口，只拆窗口内的那一段；
   - 在窗口内把牺牲者网络重新连回去（栅格 A*，45° 走线，间距膨胀），必要时拆掉别的牺牲者再协商；
   - 对等长组做长度补偿；
   - 校验：窗口内间距、连通性、等长、窗口外零改动、新增图元不越界。
2. Node 测试：合成板 + 随机种子的性质测试。
3. 接入扩展：读板上图元 → 预览 → 应用 → 撤销。

### 2.2 v1 不做什么

| 不做 | 原因 |
|---|---|
| 几何"推挤"（保持连通地平移未冲突的走线） | v1 用"拆线 + 最小位移重布"近似：只有冲突网络在窗口内重布，代价函数偏向原路径 |
| 重布时换层 / 新打过孔 | 保持原走线的层，最小扰动 |
| 改铺铜 | 铺铜按冻结障碍处理；新铜皮压到铺铜上只报告，由 EDA 自己的动态铺铜去避让 |
| 把旧器件的走线改接到新器件的球（网表适配） | 里程碑 M3，核心稳定后再做 |
| 差分对整体走线 | v1 把差分对当作普通网络，只保证不被拆（默认受保护） |
| 0.4 mm 盘中孔 | 另一条线，不在本分支 |

## 3. 输入

所有长度单位 mm。

```js
board = {
  layers: [1, 2, ...],                       // 可布线的信号层 id
  pads:  [{ id, x, y, r, net, comp, layer, shape:'circle'|'rect', hw, hh }],   // rect 为轴对齐（hw/hh 半宽高）
  vias:  [{ id, x, y, r, drill, net }],      // 通孔：存在于所有层
  segs:  [{ id, net, layer, x1, y1, x2, y2, w }],
  pours: [{ id, net, layer, pts: [[x, y], ...] }]   // 简单多边形，不重复首点
}
```

```js
fanout = {
  componentId,
  pads:  [ ...新器件的焊盘（同 board.pads 的形状） ],
  items: [ { padNumber, net, via: { x, y, r }, trace: { x1, y1, x2, y2, w } | null } ]
}
```

```js
opts = {
  margin: 3,                       // 窗口外扩（mm），缺省 max(3, 6 × pitch)
  rules: { clearance: 0.15, trackWidth: 0.15 },
  perNet: { [net]: { width, clearance, protected } },   // protected = 不许拆
  matchGroups: [ { name, nets: [...], tolerance } ],
  grid: 0.05,                      // 路由栅格
  maxRounds: 20,
  retarget: false
}
```

## 4. 输出

```js
result = {
  ok,                               // 全部重布成功且校验通过
  window: { x0, y0, x1, y1 },
  victims: [ net, ... ],
  removed: [ { kind: 'seg', id, net, layer, x1, y1, x2, y2, w, keep: [ {x1,y1,x2,y2} ] | null } ,
             { kind: 'via', id, net, x, y, r, drill } ],
  added:   [ { kind: 'seg', net, layer, x1, y1, x2, y2, w }, { kind: 'via', ... } ],
  length:  { groups: [ { name, target, entries: [ { net, len, residual, added } ] } ] },
  drc:     [ { a, b, gap, required } ],
  broken:  [ { net, detail } ],     // 连通性被破坏的网络
  outside: { changed: 0, details: [] },
  pourTouch: [ { pourId, layer, net, area } ],   // 新铜皮压在铺铜上的位置（只报告）
  stats:   { rippedNets, removedSegs, addedSegs, movedLen, rounds },
  reason:  null | 'protected-net' | 'unroutable' | 'drc' | 'broken' | 'outside'
}
```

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
| `ecoShapeOfSeg(seg)` / `ecoShapeOfVia(via)` / `ecoShapeOfPad(pad)` / `ecoShapeOfPour(pour)` | 板图元 → 形状 |
| `ecoBBox(shape)` | `{x0,y0,x1,y1}` |
| `ecoDistPointSeg(px,py,x1,y1,x2,y2)` | 点到线段距离 |
| `ecoDistSegSeg(ax1,ay1,ax2,ay2,bx1,by1,bx2,by2)` | 线段到线段距离（相交为 0） |
| `ecoPointInPoly(px,py,pts)` | 点在多边形内 |
| `ecoGap(a,b)` | 两个形状的边缘距离；重叠为负 |
| `ecoSegRectCross(x1,y1,x2,y2,rect)` | 线段与矩形边界的有序交点参数 `{ ts:[t...], inA, inB }` |
| `ecoHashNew(cell)` | 空间哈希 `{ insert(key,shape), query(bbox) → [key...], remove(key), keys() }` |

### 5.2 `src/eco-window.js` —— 窗口、切割、连通

| 函数 | 作用 |
|---|---|
| `ecoWindowOf(shapes, margin)` | 一组形状的包围盒外扩 margin，四舍五入到 0.01 mm |
| `ecoClassify(board, window)` | 每个图元标 `outside` / `inside` / `crossing`（按包围盒） |
| `ecoCutSeg(seg, window)` | 跨窗口的线段 → `{ keep:[seg...], drop:[seg...], ports:[{x,y,nx,ny}] }` |
| `ecoTouch(a, b, layersA, layersB)` | 同网图元是否电气接触 |
| `ecoNetGroups(board, nets)` | 对给定网络做并查集，返回 `{ [net]: { [key]: groupId } }`，key 形如 `p1` / `v3` / `s7` |
| `ecoInsideGraph(board, window)` | 窗口内每个网络的端口、焊盘、保留过孔与被拆图元 |

### 5.3 `src/eco-route.js` —— 栅格路由（核心）

```js
ecoRoute(obstacles, src, dst, o) → { ok, segs:[{layer,x1,y1,x2,y2}], cost, reason }
```

- `obstacles`：`[{ shape, layers:[...], net }]`，与 `src.net` 同网的不算障碍。
- `src` / `dst`：`{ x, y, layer, r, net }`（r 为端子半径：焊盘或过孔）。
- `o`：`{ width, clearance, grid, window, maxExpand, hint:[{x,y}] }`。
- 栅格步长 `o.grid`；障碍按 `width/2 + clearance` 膨胀后在格心做精确判定；A* 八方向，同层；启发式为八方向距离；`hint` 让代价偏向原路径（最小位移）。
- 返回前把格点路径合并成折线，并对每一段做精确间距校验；不通过就把出错的格点加入屏蔽后重搜（最多 5 次）。

`ecoRouteTree(obstacles, tree, dst, o)`：多源版本，`tree` 为已连通的格点/端子集合，用于把一个网络的多个端子增量连成一棵树。

### 5.4 `src/eco-length.js` —— 等长补偿

| 函数 | 作用 |
|---|---|
| `ecoSegLen(seg)` / `ecoNetLen(segs)` | 长度 |
| `ecoTrombone(seg, extra, o)` | 把一段直线换成 U 形绕行，长度增加 `2h`（`h = extra/2`）；`o = { width, clearance, obstacles }`，放不下返回 `{ ok:false }` |
| `ecoTuneGroups(groups, segsByNet, newSegsByNet, obstaclesByNet, o)` | 逐组把短的线补到组内最长，残差写进报告 |

### 5.5 `src/eco-verify.js` —— 校验

| 函数 | 作用 |
|---|---|
| `ecoVerifyDrc(boardAfter, window, rules, perNet)` | 窗口内所有异网铜皮对的间距（至少一方是窗口内或新增的） |
| `ecoOutsideDiff(boardBefore, boardAfter, window)` | 窗口外（含跨窗口的保留段）逐位比较，返回 `{changed, details}` |
| `ecoVerifyConnectivity(boardBefore, boardAfter, nets)` | 牺牲者网络在改动前连通的焊盘/端口，改动后仍连通 |
| `ecoVerifyContainment(added, window)` | 新增图元全部落在窗口内 |

### 5.6 `src/eco.js` —— 编排

`ecoRun(board, fanout, opts)` 按 §6 的顺序跑完，返回 §4 的结果。

## 6. 算法要点

1. **窗口**：`fanout.via` ∪ `fanout.trace` ∪ 新器件焊盘的包围盒外扩 `margin`。窗口外的一切不读也不写。
2. **冲突**：计划铜皮（孔、短线）与新焊盘对窗口内及跨窗口（只算窗口内那一段）既有图元做间距检查，`< clearance` 的记为冲突。
3. **牺牲者**：冲突图元所属网络；`perNet[net].protected` 的网络不拆，直接 `ok=false, reason='protected-net'`，一个图元都不改。铺铜不拆。
4. **切割**：跨窗口的牺牲者线段在边界处切成"保留段"（窗口外）与"拆掉段"（窗口内），切点是端口。
5. **端子**：端口、窗口内焊盘、窗口内过孔（与保留段或焊盘相连的过孔保留为端子）。
6. **重连目标**：对每个牺牲者网络，按"被拆图元 + 端子"做并查集，每个含 ≥2 个端子的连通块要重新连成一棵树（增量多源 A*）。
7. **协商**：牺牲者按"先短后长"排序逐个重布，障碍 = 固定铜皮 + 其它牺牲者的新路径。某个网络搜不到路时，把它挡路的其它牺牲者挪到队尾并记历史代价，重试，最多 `maxRounds` 轮；仍失败则 `reason='unroutable'`，不输出任何改动。
8. **等长**：重布后按组计算全长（窗口外保留段 + 窗口内新段），短的用 U 形绕行补到组内最长；补不到的把残差写进报告。
9. **校验**：间距、连通性、等长、窗口外零改动、新增图元不越界。任何一项不过，`ok=false`。

## 7. 测试

- `test/eco-harness.js`：按顺序加载 `src/eco-*.js` 与 `src/eco.js`，收集导出。
- `test/eco-geom.test.js`、`test/eco-window.test.js`、`test/eco-route.test.js`、`test/eco-length.test.js`、`test/eco-verify.test.js`、`test/eco.test.js`。
- 合成板：N×N BGA + 狗骨扇出 + 从 BGA 区域穿出窗口的若干总线走线 + 一块铺铜。
- 性质测试（固定种子循环）：
  - 窗口外图元 JSON 逐位相同；
  - 窗口内异网间距 ≥ clearance；
  - 牺牲者网络改动前连通的端子改动后仍连通；
  - 新增图元全部在窗口内；
  - 等长组残差 ≤ tolerance；
  - 无冲突时 `removed` 与 `added` 为空。

## 8. 接入扩展（里程碑 M2）

- `pack.ps1` 拼入五个 `eco-*.js` 与 `eco.js`（跨窗口改动，提交信息写明）。
- 入口新增动作 `ecoPreview` / `ecoApply` / `ecoUndo`；菜单「BGA 扇出 → ECO 局部重布线…」；读板上焊盘 / 线 / 过孔 / 铺铜转成板模型，跑 `ecoRun`，弹窗预览（窗口、冻结、拆掉、新增、铺铜压点、统计与校验结论），确认后应用。

## 9. 风险与限制

| 风险 | 应对 |
|---|---|
| 栅格步长与真实间距：格心判定不保守 | 每段路径精确校验，失败则屏蔽格点重搜 |
| 密集区搜不到路 | 协商重排；仍失败则整体不输出改动 |
| 沙箱性能（上千个图元） | 空间哈希 + 窗口裁剪；A* 设展开上限 |
| 跨窗口线段的"保留段"在应用时如何落地 | M2 里先查平台能否改线段端点；不能则删除后按原坐标重建 |
| 铺铜静态时不会被插件重铺 | 报告里列出压点 |
