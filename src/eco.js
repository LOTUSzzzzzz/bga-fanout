/* eco.js —— ECO 局部重布线引擎的编排：把窗口、冲突、切割、路由、等长、校验串起来。
 * 纯函数，不引用 eda；长度单位 mm；只用 ES5 写法。
 *
 * ecoRun(board, fanout, opts) 的顺序（规格 §6）：
 *   窗口 -> 计划铜皮与既有图元的冲突 -> 牺牲者 -> 窗口内端子与被拆图元 -> 固定障碍
 *   -> 逐块重布（拆线重连协商）-> 等长补偿 -> 校验（间距 / 连通 / 窗口外零改动 / 不越界）
 *
 * 结果的用法：只有 ok=true 才带"可以写进板子"的改动。ok=false 时 removed / added 可能是
 * 校验阶段的草稿（供排查与显示），调用方绝不能应用 —— 入口层一律以 ok 为准。
 */
'use strict';

var ECO_TOP_LAYER = 1;

// 网络名做键：必须走 hasOwnProperty，网络名叫 toString / constructor 时不能拿到原型上的东西。
function ecoNetOpt(perNet, net) {
  return (perNet && Object.prototype.hasOwnProperty.call(perNet, net)) ? perNet[net] : {};
}

function ecoPadLayers(pad) {
  return (pad.layer === null || pad.layer === undefined) ? null : [pad.layer];
}

function ecoEmptyResult(reason) {
  return {
    ok: false,
    window: null,
    grid: null,
    victims: [],
    removed: [],
    added: [],
    length: { ok: true, groups: [] },
    drc: [],
    broken: [],
    outside: { changed: 0, details: [] },
    contain: [],
    pourTouch: [],
    unroutable: null,
    stats: { rippedNets: 0, removedSegs: 0, removedVias: 0, addedSegs: 0, addedVias: 0, movedLen: 0, rounds: 0, expanded: 0 },
    reason: reason || null
  };
}

// 计划中的扇出铜皮（孔 + 短线）与新器件焊盘，统一成"带层的形状"。
// 网络名归一成字符串：调用方漏给 net 时按"无网络"算，不让 undefined 流进按网络名建的表。
function ecoPlannedShapes(fanout, topLayer) {
  var list = [];
  var i;
  var netOf = function (n) { return (typeof n === 'string') ? n : ''; };
  for (i = 0; i < fanout.items.length; i++) {
    var it = fanout.items[i];
    list.push({ shape: { t: 'c', x: it.via.x, y: it.via.y, r: it.via.r }, layers: null, net: netOf(it.net), kind: 'via', ref: it.padNumber });
    if (it.trace) {
      list.push({ shape: ecoShapeOfSeg(it.trace), layers: [topLayer], net: netOf(it.net), kind: 'trace', ref: it.padNumber });
    }
  }
  for (i = 0; i < fanout.pads.length; i++) {
    list.push({ shape: ecoShapeOfPad(fanout.pads[i]), layers: ecoPadLayers(fanout.pads[i]), net: netOf(fanout.pads[i].net), kind: 'pad', ref: fanout.pads[i].id });
  }
  return list;
}

// 冲突：计划铜皮对窗口内 / 跨窗口（只算窗口内那一段）的既有图元做间距检查。
// 返回 { victims: [网络名], pourTouch: [{ pourId, layer, net, hits }], planConflict, locked, noNet }。
function ecoFindConflicts(board, cls, window, fanout, topLayer, clearance, gridStep) {
  var hash = ecoHashNew(Math.max(0.5, 4 * gridStep));
  var meta = Object.create(null);
  var i;
  function put(key, shape, layers, net, kind, ref) {
    var e = hash.insert(key, shape);
    meta[key] = { layers: layers, net: net, kind: kind, ref: ref, where: cls[key] };
  }
  for (i = 0; i < board.pads.length; i++) {
    var p = board.pads[i];
    put('p' + p.id, ecoShapeOfPad(p), ecoPadLayers(p), p.net, 'pad', p);
  }
  for (i = 0; i < board.vias.length; i++) {
    var v = board.vias[i];
    put('v' + v.id, ecoShapeOfVia(v), null, v.net, 'via', v);
  }
  for (i = 0; i < board.segs.length; i++) {
    var s = board.segs[i];
    put('s' + s.id, ecoShapeOfSeg(s), [s.layer], s.net, 'seg', s);
  }
  for (i = 0; i < board.pours.length; i++) {
    var g = board.pours[i];
    put('g' + g.id, ecoShapeOfPour(g), [g.layer], g.net, 'pour', g);
  }
  var planned = ecoPlannedShapes(fanout, topLayer);
  var plannedHash = ecoHashNew(Math.max(0.5, 4 * gridStep));
  for (i = 0; i < planned.length; i++) { plannedHash.insert('pl' + i, planned[i].shape); }
  // 网络名做键的表一律用 Object.create(null)：网络名叫 toString / constructor 时，
  // 普通对象会把原型上的函数当成"已存在"，叫 __proto__ 时赋值是空操作。
  var victims = Object.create(null);
  var touches = Object.create(null);
  var planConflict = false;
  var lockedHit = false;
  var noNetHit = false;
  for (i = 0; i < planned.length; i++) {
    var pl = planned[i];
    var bb = ecoBBox(pl.shape);
    var q = { x0: bb.x0 - clearance, y0: bb.y0 - clearance, x1: bb.x1 + clearance, y1: bb.y1 + clearance };
    var hits = plannedHash.query(q);
    for (var k = 0; k < hits.length; k++) {
      var other = planned[Number(hits[k].key.slice(2))];
      if (other === pl || other.net === pl.net) { continue; }
      if (!ecoLayersShare(pl.layers, other.layers)) { continue; }
      if (ecoGap(pl.shape, other.shape) < clearance - ECO_CLEAR_TOL) { planConflict = true; }
    }
    hits = hash.query(q);
    for (k = 0; k < hits.length; k++) {
      var m = meta[hits[k].key];
      if (m.net === pl.net) { continue; }
      if (!ecoLayersShare(pl.layers, m.layers)) { continue; }
      if (m.kind === 'pour') {
        if (ecoGap(pl.shape, hits[k].shape) < clearance - ECO_CLEAR_TOL) {
          // 锁定的多边形（填充、禁布区 / 约束区域）既不拆也不会被重铺：整个 ECO 拒绝。
          if (m.ref && m.ref.locked) { lockedHit = true; continue; }
          // 铺铜不拆：计划铜皮压到铺铜边框上只报告，应用后由用户重新铺铜。
          var tk = hits[k].key;
          if (!touches[tk]) { touches[tk] = { pourId: m.ref.id, layer: m.ref.layer, net: m.ref.net, hits: 0 }; }
          touches[tk].hits++;
        }
        continue;
      }
      if (m.where === 'outside') { continue; }
      var violates = false;
      if (m.kind === 'seg' && m.where === 'crossing') {
        // 跨窗口线段只算窗口内那一段
        var cut = ecoCutSeg(m.ref, window);
        for (var d = 0; d < cut.drop.length; d++) {
          if (ecoGap(pl.shape, ecoShapeOfSeg(cut.drop[d])) < clearance - ECO_CLEAR_TOL) { violates = true; }
        }
      } else {
        violates = ecoGap(pl.shape, hits[k].shape) < clearance - ECO_CLEAR_TOL;
      }
      if (!violates) { continue; }
      // 锁定的图元（例如不能按窗口切开的折线）不拆：整个 ECO 报 locked。
      if (m.ref && m.ref.locked) { lockedHit = true; continue; }
      // 无网络的铜皮（自由走线、未连网络的过孔 / 焊盘）既不能拆，也不知道该连到哪：
      // 当作不可拆，整次 ECO 报 no-net。绝不把它当成一个叫 '' 或 'undefined' 的网络去重布。
      if (typeof m.net !== 'string' || m.net === '') { noNetHit = true; continue; }
      victims[m.net] = true;
    }
  }
  var names = Object.keys(victims).sort();
  var touchList = Object.keys(touches).sort().map(function (key) { return touches[key]; });
  return { victims: names, pourTouch: touchList, planConflict: planConflict, locked: lockedHit, noNet: noNetHit };
}

function ecoLayersShare(a, b) {
  if (!a || !b) { return true; }
  for (var i = 0; i < a.length; i++) {
    if (b.indexOf(a[i]) >= 0) { return true; }
  }
  return false;
}

// 重布之后仍留在板上的铜皮 + 计划中的扇出铜皮：路由时的固定障碍。
// 每个障碍带上自己网络的间距（perNet[net].clearance，没有就不带）：路由与精确校验都按
// "两个网络各取自己的、取较大者"判，与 ecoVerifyDrc 一致。
function ecoFixedObstacles(board, graph, victims, fanout, topLayer, perNet) {
  var removedSeg = Object.create(null), cutSeg = Object.create(null), removedVia = Object.create(null);
  var i, j;
  for (i = 0; i < victims.length; i++) {
    var g = graph[victims[i]];
    if (!g) { continue; }
    for (j = 0; j < g.removedSegs.length; j++) { removedSeg[g.removedSegs[j].id] = true; }
    for (j = 0; j < g.removedVias.length; j++) { removedVia[g.removedVias[j].id] = true; }
    for (j = 0; j < g.cuts.length; j++) { cutSeg[g.cuts[j].seg.id] = g.cuts[j]; }
  }
  var clrOf = function (net) { return ecoNetOpt(perNet, net).clearance; };
  var list = [];
  for (i = 0; i < board.pads.length; i++) {
    list.push({ shape: ecoShapeOfPad(board.pads[i]), layers: ecoPadLayers(board.pads[i]), net: board.pads[i].net, clearance: clrOf(board.pads[i].net) });
  }
  for (i = 0; i < board.vias.length; i++) {
    if (removedVia[board.vias[i].id]) { continue; }
    list.push({ shape: ecoShapeOfVia(board.vias[i]), layers: null, net: board.vias[i].net, clearance: clrOf(board.vias[i].net) });
  }
  for (i = 0; i < board.segs.length; i++) {
    var s = board.segs[i];
    if (cutSeg[s.id]) {
      var keep = cutSeg[s.id].keep;
      for (j = 0; j < keep.length; j++) {
        list.push({
          shape: ecoShapeOfSeg({ x1: keep[j].x1, y1: keep[j].y1, x2: keep[j].x2, y2: keep[j].y2, w: s.w }),
          layers: [s.layer], net: s.net, clearance: clrOf(s.net)
        });
      }
      continue;
    }
    if (removedSeg[s.id]) { continue; }
    list.push({ shape: ecoShapeOfSeg(s), layers: [s.layer], net: s.net, clearance: clrOf(s.net) });
  }
  for (i = 0; i < board.pours.length; i++) {
    list.push({ shape: ecoShapeOfPour(board.pours[i]), layers: [board.pours[i].layer], net: board.pours[i].net, clearance: clrOf(board.pours[i].net) });
  }
  var planned = ecoPlannedShapes(fanout, topLayer);
  for (i = 0; i < planned.length; i++) {
    list.push({ shape: planned[i].shape, layers: planned[i].layers, net: planned[i].net, clearance: clrOf(planned[i].net) });
  }
  return list;
}

function ecoCellPoint(window, g, cell) {
  var nx = ecoGridDims(window, g).nx;
  var ix = cell % nx;
  var iy = (cell - ix) / nx;
  return { x: window.x0 + ix * g, y: window.y0 + iy * g };
}

// 把一个块（多个端子）连成一棵树：增量多源 A*，每连上一个端子就把路径上的格点并进树里。
// remain：这次调用还能花掉的搜索量（总预算减去已花掉的）；undefined = 不限。
function ecoRouteBlock(job, dyn, fixed, window, gridStep, remain) {
  var o = {
    window: window, grid: gridStep, layer: job.layer, width: job.width, clearance: job.clearance,
    fixed: fixed, hint: job.hint, maxExpand: job.maxExpand, heuristicWeight: job.heuristicWeight,
    // hint 场只与固定屏蔽图的尺寸和这个块的端子有关：一个块里多次增量路由共用一份
    hintField: ecoHintField(fixed.mask, job.hint, 12)
  };
  var left = (remain === undefined) ? Infinity : remain;
  var tree = [job.terminals[0]];
  var segs = [];
  var expanded = 0;
  for (var i = 1; i < job.terminals.length; i++) {
    o.maxExpand = Math.max(1, Math.min(job.maxExpand, left));
    var res = ecoRouteTree(dyn, tree, job.terminals[i], o);
    expanded += (res.expanded || 0);
    left -= (res.expanded || 0);
    if (!res.ok) {
      // 预算耗尽导致的中断统一报 budget，不让上层把它当成"无路可走"
      var why = (res.reason === 'max-expand' && left <= 0) ? 'budget' : res.reason;
      return { ok: false, reason: why, at: i, expanded: expanded };
    }
    for (var k = 0; k < res.segs.length; k++) {
      segs.push({
        net: job.net, layer: job.layer, w: job.width,
        x1: res.segs[k].x1, y1: res.segs[k].y1, x2: res.segs[k].x2, y2: res.segs[k].y2
      });
    }
    for (var c = 0; c < res.cells.length; c++) {
      var pt = ecoCellPoint(window, gridStep, res.cells[c]);
      tree.push({ x: pt.x, y: pt.y, r: 0, net: job.net });
    }
  }
  return { ok: true, segs: segs, expanded: expanded };
}

function ecoSegBBox(seg) {
  return ecoBBox(ecoShapeOfSeg(seg));
}

// 某个端子附近（reach 之内）有其它已布网络的走线 -> 这些网络挡了路。
function ecoBlockersOf(job, routed, reach) {
  var out = [];
  var ids = Object.keys(routed);
  for (var i = 0; i < ids.length; i++) {
    var other = routed[ids[i]];
    if (other.net === job.net) { continue; }
    var hit = false;
    for (var s = 0; s < other.segs.length && !hit; s++) {
      var bb = ecoSegBBox(other.segs[s]);
      for (var t = 0; t < job.terminals.length && !hit; t++) {
        var tm = job.terminals[t];
        if (tm.x >= bb.x0 - reach && tm.x <= bb.x1 + reach && tm.y >= bb.y0 - reach && tm.y <= bb.y1 + reach) { hit = true; }
      }
    }
    if (hit) { out.push(ids[i]); }
  }
  return out;
}

/* ---------------- 主流程 ---------------- */

function ecoRun(board, fanout, opts) {
  opts = opts || {};
  var rules = opts.rules || {};
  var clearance = (typeof rules.clearance === 'number') ? rules.clearance : 0.15;
  var defaultWidth = (typeof rules.trackWidth === 'number') ? rules.trackWidth : 0.15;
  var perNet = opts.perNet || {};
  var gridStep = opts.grid || 0.05;
  var maxRounds = opts.maxRounds || 8;
  var topLayer = opts.topLayer || ECO_TOP_LAYER;
  var i, j, k;

  if (!board || !fanout || !fanout.items || !fanout.pads) { return ecoEmptyResult('input'); }

  // 1. 窗口
  var shapes = [];
  for (i = 0; i < fanout.pads.length; i++) { shapes.push(ecoShapeOfPad(fanout.pads[i])); }
  for (i = 0; i < fanout.items.length; i++) {
    shapes.push({ t: 'c', x: fanout.items[i].via.x, y: fanout.items[i].via.y, r: fanout.items[i].via.r });
    if (fanout.items[i].trace) { shapes.push(ecoShapeOfSeg(fanout.items[i].trace)); }
  }
  // 规格 §3：外扩缺省 max(3, 6 × pitch)。pitch 由调用方给（扇出入参里没有阵列信息）。
  var margin = (opts.margin !== undefined) ? opts.margin
    : ((typeof opts.pitch === 'number' && opts.pitch > 0) ? Math.max(3, 6 * opts.pitch) : 3);
  var window = ecoWindowOf(shapes, margin);
  var res = ecoEmptyResult(null);
  res.window = window;
  // 栅格上限保护：格数超过 250 万（0.01 mm 栅格配 40 mm 窗口之类）就自动放粗。
  // 路径每一段都有精确间距校验，放粗只会少一些候选路线，不会放出违例。
  var cells = ecoGridDims(window, gridStep);
  if (cells.nx * cells.ny > 2500000) {
    gridStep = Math.ceil(Math.sqrt((window.x1 - window.x0) * (window.y1 - window.y0) / 2500000) * 100) / 100;
    cells = ecoGridDims(window, gridStep);
  }
  res.grid = gridStep;
  var maxExpand = opts.maxExpand || Math.max(200000, 2 * cells.nx * cells.ny);
  // 加权 A*：大窗口里展开的格点少得多；路径略长于最优，但每一段都有精确间距校验。
  var heuristicWeight = opts.heuristicWeight || 1.3;

  // 2. 冲突与牺牲者
  var cls = ecoClassify(board, window);
  var conf = ecoFindConflicts(board, cls, window, fanout, topLayer, clearance, gridStep);
  res.pourTouch = conf.pourTouch;
  if (conf.planConflict) { res.reason = 'plan-conflict'; return res; }
  if (conf.locked) { res.reason = 'locked'; return res; }
  if (conf.noNet) { res.reason = 'no-net'; return res; }
  for (i = 0; i < conf.victims.length; i++) {
    if (ecoNetOpt(perNet, conf.victims[i]).protected) {
      res.victims = conf.victims;
      res.reason = 'protected-net';
      return res;
    }
  }
  res.victims = conf.victims;

  // 3. 窗口内的端子与被拆图元
  var graph = conf.victims.length ? ecoInsideGraph(board, window, conf.victims) : {};
  // 下面三种情况都不拆，宁可整个 ECO 不做：
  //  - 牺牲者网络在窗口里有锁定的铜皮（弧线 / 折线 / 锁定走线）：连接有一半在拆不动的铜皮上；
  //  - 牺牲者网络在窗口里有悬空的被拆图元（不足 2 个端子，重布不会管它）：悄悄删掉用户的铜皮不可接受；
  //  - 某个块跨层（被拆线段在多层）：v1 不换层、不新打过孔，只在一层上重布会接不回另一层的端口。
  var lockedNets = [];
  var danglingNets = [];
  var multiLayerNets = [];
  for (i = 0; i < conf.victims.length; i++) {
    var lg = graph[conf.victims[i]];
    if (!lg) { continue; }
    if (lg.lockedSegs && lg.lockedSegs.length) { lockedNets.push(conf.victims[i]); }
    if (lg.dangling && lg.dangling.length) { danglingNets.push(conf.victims[i]); }
    for (j = 0; j < lg.blocks.length; j++) {
      if (lg.blocks[j].layers.length > 1 && multiLayerNets.indexOf(conf.victims[i]) < 0) {
        multiLayerNets.push(conf.victims[i]);
      }
    }
  }
  if (lockedNets.length) {
    res.reason = 'locked';
    res.lockedNets = lockedNets;
    return res;
  }
  if (danglingNets.length) {
    res.reason = 'dangling';
    res.danglingNets = danglingNets;
    return res;
  }
  if (multiLayerNets.length) {
    res.reason = 'multi-layer';
    res.multiLayerNets = multiLayerNets;
    return res;
  }

  // 4. 固定障碍 + 每层的屏蔽图缓存
  //    all：重布之后仍留在板上的全部铜皮 + 计划中的扇出铜皮（精确校验用；同网络的会被跳过）。
  //    maskList：其中不属于任何牺牲者网络的部分。牺牲者自己的铜皮（端子、跨窗口的保留段、
  //    它的扇出铜皮）不能进屏蔽图 —— 否则端口和焊盘周围会被"自己"堵死；它们按网络放进动态障碍，
  //    对别的网络照常是障碍。
  var fixedList = ecoFixedObstacles(board, graph, conf.victims, fanout, topLayer, perNet);
  var isVictim = Object.create(null);
  var victimCopper = Object.create(null);
  for (i = 0; i < conf.victims.length; i++) {
    isVictim[conf.victims[i]] = true;
    victimCopper[conf.victims[i]] = [];
  }
  var maskList = [];
  for (i = 0; i < fixedList.length; i++) {
    if (isVictim[fixedList[i].net]) { victimCopper[fixedList[i].net].push(fixedList[i]); }
    else { maskList.push(fixedList[i]); }
  }
  var fixedHash = ecoHashOf(fixedList, Math.max(0.5, 4 * gridStep));
  var fixedCache = Object.create(null);
  function fixedFor(layer, width, clr) {
    var key = layer + '|' + width + '|' + clr;
    if (!fixedCache[key]) {
      var fmask = ecoStampObstacles(ecoGridNew(window, gridStep), maskList, layer, width, clr);
      fixedCache[key] = { mask: fmask, hash: fixedHash, prox: ecoProxField(fmask) };
    }
    return fixedCache[key];
  }

  // 5. 重布任务
  var jobs = [];
  for (i = 0; i < conf.victims.length; i++) {
    var net = conf.victims[i];
    var g = graph[net];
    if (!g) { continue; }
    var width = ecoNetOpt(perNet, net).width || defaultWidth;
    var clr = ecoNetOpt(perNet, net).clearance || clearance;
    for (j = 0; j < g.blocks.length; j++) {
      var blk = g.blocks[j];
      var terms = blk.terminals.slice().sort(function (a, b) { return (a.x - b.x) || (a.y - b.y); });
      var layer = blk.layers.length ? blk.layers[0] : (terms[0].layer === null ? topLayer : terms[0].layer);
      var hint = [];
      for (k = 0; k < terms.length; k++) { hint.push({ x: terms[k].x, y: terms[k].y }); }
      jobs.push({
        id: 'j' + jobs.length, net: net, terminals: terms, layer: layer, width: width, clearance: clr,
        hint: hint, maxExpand: maxExpand, heuristicWeight: heuristicWeight, order: 0, rips: 0
      });
    }
  }
  // 短的、端子少的先布：它们最容易找到路，长的留给后面绕。
  jobs.sort(function (a, b) {
    var da = ecoTermSpan(a.terminals), db = ecoTermSpan(b.terminals);
    return (da - db) || (a.id < b.id ? -1 : 1);
  });
  for (i = 0; i < jobs.length; i++) { jobs[i].id = 'j' + i; jobs[i].order = i; }

  var routed = Object.create(null);
  // 某个网络重布时的动态障碍：其它牺牲者网络自己的铜皮（不在屏蔽图里）+ 它们已经布好的新路径。
  function dynamicFor(net) {
    var out = [];
    var v;
    for (v = 0; v < conf.victims.length; v++) {
      var vn = conf.victims[v];
      if (vn === net) { continue; }
      for (var c = 0; c < victimCopper[vn].length; c++) { out.push(victimCopper[vn][c]); }
    }
    var ids = Object.keys(routed);
    for (var a = 0; a < ids.length; a++) {
      var r = routed[ids[a]];
      if (r.net === net) { continue; }
      var rclr = ecoNetOpt(perNet, r.net).clearance;
      for (var b = 0; b < r.segs.length; b++) {
        out.push({ shape: ecoShapeOfSeg(r.segs[b]), layers: [r.segs[b].layer], net: r.net, clearance: rclr });
      }
    }
    return out;
  }

  // 拆线重连（规格 §6.7）：先布的短网络挡了后布的长网络时，把挡路的拆掉、下一轮让难的先布。
  //  - "挡路"按"已布路径离它的端子够近"判；一个都找不到时退而拆最近刚布的那条（嫌疑最大）；
  //  - 拆过的任务记历史代价（rips），下一轮 rips 多的排前面 —— 避免同一个网络被反复拆、反复按原样布回；
  //  - 发生了拆线就算有进展（否则第一轮就会退出，协商永远不会发生）；
  //  - 没有任何已布网络可拆、或 rips 超过上限：真失败，立即判 unroutable，不白跑 maxRounds 轮。
  var ECO_MAX_RIPS = 2;
  var jobById = Object.create(null);
  for (i = 0; i < jobs.length; i++) { jobById[jobs[i].id] = jobs[i]; }
  var routeOrder = [];
  var pending = jobs.slice();
  var round = 0;
  var failed = [];
  // 搜索预算：证明"无路可走"要把整片可达区域搜完，密集板上每一轮都要花掉几百毫秒。
  // 交互式工具不能把界面卡死几十秒，所以给总展开格数设上限；用尽就如实报 budget。
  var budget = opts.maxExpandTotal || 1200000;
  var spent = 0;
  var outOfBudget = false;
  while (pending.length && round < maxRounds) {
    round++;
    pending.sort(function (a, b) { return (b.rips - a.rips) || (a.order - b.order); });
    var next = [];
    var progress = false;
    for (i = 0; i < pending.length; i++) {
      var job = pending[i];
      if (spent >= budget) { job.fail = 'budget'; failed.push(job); outOfBudget = true; continue; }
      var r = ecoRouteBlock(job, dynamicFor(job.net), fixedFor(job.layer, job.width, job.clearance), window, gridStep, budget - spent);
      spent += (r.expanded || 0);
      if (r.ok) {
        routed[job.id] = { net: job.net, segs: r.segs };
        routeOrder.push(job.id);
        progress = true;
        continue;
      }
      job.fail = r.reason;
      if (r.reason === 'budget') { outOfBudget = true; }
      var blockers = ecoBlockersOf(job, routed, job.clearance + job.width + 0.3);
      if (!blockers.length && routeOrder.length) { blockers = [routeOrder[routeOrder.length - 1]]; }
      if (!blockers.length || job.rips >= ECO_MAX_RIPS) { failed.push(job); continue; }
      job.rips++;
      next.push(job);
      for (k = 0; k < blockers.length; k++) {
        var bj = jobById[blockers[k]];
        if (!bj) { continue; }
        delete routed[bj.id];
        var at = routeOrder.indexOf(bj.id);
        if (at >= 0) { routeOrder.splice(at, 1); }
        if (next.indexOf(bj) < 0) { next.push(bj); }
      }
      progress = true;
    }
    if (failed.length) { break; }
    if (!progress) { failed = next; break; }
    pending = next;
  }
  if (!failed.length && pending.length) { failed = pending; }
  res.stats.rounds = round;
  res.stats.expanded = spent;
  if (failed.length) {
    res.reason = outOfBudget ? 'budget' : 'unroutable';
    res.unroutable = failed.map(function (job) { return { net: job.net, reason: job.fail || 'no-path' }; });
    return res;
  }

  // 6. 组装改动：拆掉的图元、跨窗口线段的保留段、新增的线段
  var removed = [];
  for (i = 0; i < conf.victims.length; i++) {
    var gg = graph[conf.victims[i]];
    for (j = 0; j < gg.removedSegs.length; j++) {
      var rs = gg.removedSegs[j];
      removed.push({ kind: 'seg', id: rs.id, net: rs.net, layer: rs.layer, w: rs.w, x1: rs.x1, y1: rs.y1, x2: rs.x2, y2: rs.y2, keep: null });
    }
    for (j = 0; j < gg.removedVias.length; j++) {
      var rv = gg.removedVias[j];
      removed.push({ kind: 'via', id: rv.id, net: rv.net, x: rv.x, y: rv.y, r: rv.r, drill: rv.drill, keep: null });
    }
    for (j = 0; j < gg.cuts.length; j++) {
      var ct = gg.cuts[j];
      // 包围盒跨窗口、中心线其实没进窗口的线段：cut.drop 为空，保留段就是整条，没有东西要拆。
      if (!ct.drop.length) { continue; }
      removed.push({
        kind: 'seg', id: ct.seg.id, net: ct.seg.net, layer: ct.seg.layer, w: ct.seg.w,
        x1: ct.seg.x1, y1: ct.seg.y1, x2: ct.seg.x2, y2: ct.seg.y2,
        keep: ct.keep.map(function (piece) { return { x1: piece.x1, y1: piece.y1, x2: piece.x2, y2: piece.y2 }; })
      });
    }
  }
  var routeSegs = [];
  var ids = Object.keys(routed).sort();
  for (i = 0; i < ids.length; i++) {
    for (j = 0; j < routed[ids[i]].segs.length; j++) { routeSegs.push(routed[ids[i]].segs[j]); }
  }

  // 7. 等长补偿（只动重布出来的新段）
  var lengthReport = { ok: true, groups: [] };
  if (opts.matchGroups && opts.matchGroups.length) {
    var segsByNet = Object.create(null), newByNet = Object.create(null), candByNet = Object.create(null), lenBefore = Object.create(null);
    var gi, ei, mn;
    // 先给每个牺牲者网络建新段表：等长补偿只动组内网络，组外牺牲者的重布线段必须原样保留。
    // （只按组重建 routeSegs 会把组外牺牲者的新段整份丢掉 —— 那个网络就被切断了。）
    for (i = 0; i < conf.victims.length; i++) {
      (function (vn) {
        newByNet[vn] = routeSegs.filter(function (s) { return s.net === vn; });
      })(conf.victims[i]);
    }
    // 绕行按组内最大的网络间距校验（与路由、ecoVerifyDrc 取较大者一致）。
    var tuneClr = clearance;
    for (gi = 0; gi < opts.matchGroups.length; gi++) {
      for (j = 0; j < opts.matchGroups[gi].nets.length; j++) {
        mn = opts.matchGroups[gi].nets[j];
        if (segsByNet[mn]) { continue; }
        segsByNet[mn] = ecoNetSegsAfter(board, graph, mn, routeSegs);
        if (!newByNet[mn]) { newByNet[mn] = []; }
        candByNet[mn] = fixedList.concat(dynamicFor(mn));
        lenBefore[mn] = ecoNetLenBefore(board, mn);
        var nclr = ecoNetOpt(perNet, mn).clearance;
        if (typeof nclr === 'number' && nclr > tuneClr) { tuneClr = nclr; }
      }
    }
    var tuned = ecoTuneGroups(opts.matchGroups, segsByNet, newByNet, candByNet, { clearance: tuneClr });
    // 判定：被重布的网络必须补到容差内；没动的网络如果改动前就在容差外，那不是这次 ECO 造成的，
    // 允许它保持原来的偏差（但不能比原来更差）。重布让某条线变长、组内另一条又动不了时，
    // 这里会判 length 失败并报出残差 —— 宁可不做，也不交出一个等长被破坏的板子。
    var lengthOk = true;
    for (gi = 0; gi < tuned.groups.length; gi++) {
      var tgrp = tuned.groups[gi];
      var targetBefore = 0;
      for (ei = 0; ei < tgrp.entries.length; ei++) {
        if (lenBefore[tgrp.entries[ei].net] > targetBefore) { targetBefore = lenBefore[tgrp.entries[ei].net]; }
      }
      for (ei = 0; ei < tgrp.entries.length; ei++) {
        var ent = tgrp.entries[ei];
        var devBefore = Math.abs(targetBefore - lenBefore[ent.net]);
        ent.preexisting = devBefore > tgrp.tolerance;
        if (Math.abs(ent.residual) > Math.max(tgrp.tolerance, devBefore) + 1e-9) { lengthOk = false; }
      }
    }
    lengthReport = { ok: lengthOk, groups: tuned.groups };
    // 把补偿后的新段换回去：按网络名排序取，顺序确定。
    var tunedAll = [];
    var tnets = Object.keys(newByNet).sort();
    for (i = 0; i < tnets.length; i++) {
      for (j = 0; j < newByNet[tnets[i]].length; j++) { tunedAll.push(newByNet[tnets[i]][j]); }
    }
    routeSegs = tunedAll;
  }
  res.length = lengthReport;

  // 8. 改动后的板 + 校验
  var after = ecoApplyChanges(board, removed, routeSegs, fanout, topLayer);
  res.removed = removed;
  res.added = after.added;
  res.drc = ecoFilterNewDrc(
    ecoVerifyDrc(after.board, window, rules, perNet),
    ecoVerifyDrc(board, window, rules, perNet));
  res.outside = ecoOutsideDiff(board, after.board, window, removed);
  res.broken = ecoVerifyConnectivity(board, after.board, conf.victims, ecoNetGroups);
  res.contain = ecoVerifyContainment(after.added, window);
  res.stats.rippedNets = conf.victims.length;
  res.stats.removedSegs = removed.filter(function (r2) { return r2.kind === 'seg'; }).length;
  res.stats.removedVias = removed.filter(function (r2) { return r2.kind === 'via'; }).length;
  res.stats.addedSegs = after.added.filter(function (a) { return a.kind === 'seg'; }).length;
  res.stats.addedVias = after.added.filter(function (a) { return a.kind === 'via'; }).length;
  res.stats.movedLen = routeSegs.reduce(function (sum, s) { return sum + ecoSegLength(s); }, 0);

  if (res.drc.length) { res.reason = 'drc'; return res; }
  if (res.broken.length) { res.reason = 'broken'; return res; }
  if (res.outside.changed) { res.reason = 'outside'; return res; }
  if (res.contain.length) { res.reason = 'contain'; return res; }
  if (!lengthReport.ok) { res.reason = 'length'; return res; }
  res.ok = true;
  return res;
}

// 间距校验只看"这次 ECO 新造成的违例"：
//  - 板上原有的违例（改动前后都在）不算我们的账；
//  - 跨窗口线段的保留段（id 带 #）几何没动：它与某个图元违例 ⇔ 原线段与那个图元在改动前就违例，
//    所以查"原有违例"时把带 # 的 key 还原成原线段的 key；还原后查不到才是这次新造成的；
//  - 铺铜不拆：只有"计划铜皮（扇出孔 fv / 短线 ft）压在铺铜上"可以豁免 —— 由用户重新铺铜，
//    冲突检测已经把它记进 pourTouch；重布线段（n…）压到铺铜必须判失败。
function ecoFilterNewDrc(drcAll, beforeList) {
  var drcBefore = Object.create(null);
  var i;
  for (i = 0; i < beforeList.length; i++) { drcBefore[beforeList[i].a + '|' + beforeList[i].b] = true; }
  var baseOf = function (key) { var h = key.indexOf('#'); return h >= 0 ? key.slice(0, h) : key; };
  var seenBefore = function (a, b) {
    var as = [a, baseOf(a)], bs = [b, baseOf(b)];
    for (var x = 0; x < as.length; x++) {
      for (var y = 0; y < bs.length; y++) {
        if (drcBefore[as[x] + '|' + bs[y]] || drcBefore[bs[y] + '|' + as[x]]) { return true; }
      }
    }
    return false;
  };
  var out = [];
  for (i = 0; i < drcAll.length; i++) {
    var dv = drcAll[i];
    if (seenBefore(dv.a, dv.b)) { continue; }
    var pourKey = (dv.a.charAt(0) === 'g') ? dv.a : ((dv.b.charAt(0) === 'g') ? dv.b : null);
    if (pourKey) {
      // 图元 key 的首字母是类别（s 线 / v 孔），其后才是图元 id：扇出孔 fv…、扇出短线 ft…
      var otherId = ((pourKey === dv.a) ? dv.b : dv.a).slice(1);
      if (otherId.indexOf('fv') === 0 || otherId.indexOf('ft') === 0) { continue; }
    }
    out.push(dv);
  }
  return out;
}

// 端子分布的跨度（mm）：两个端子时就是它们之间的距离。
function ecoTermSpan(terms) {
  var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (var i = 0; i < terms.length; i++) {
    if (terms[i].x < x0) { x0 = terms[i].x; }
    if (terms[i].x > x1) { x1 = terms[i].x; }
    if (terms[i].y < y0) { y0 = terms[i].y; }
    if (terms[i].y > y1) { y1 = terms[i].y; }
  }
  return (x1 - x0) + (y1 - y0);
}

// 某个网络在板上原有的线段总长（改动前，不含扇出短线）。
function ecoNetLenBefore(board, net) {
  var total = 0;
  for (var i = 0; i < board.segs.length; i++) {
    if (board.segs[i].net === net) { total += ecoSegLength(board.segs[i]); }
  }
  return total;
}

// 某个网络在改动后的全部线段：板上没拆的 + 跨窗口的保留段 + 新布的。
// 口径与 ecoNetLenBefore 一致（都不含新器件的扇出短线）—— 前后不一致会让含 BGA 网络的
// 等长组凭空多出一截残差。
function ecoNetSegsAfter(board, graph, net, routeSegs) {
  var out = [];
  var i;
  var g = graph[net];
  for (i = 0; i < board.segs.length; i++) {
    var s = board.segs[i];
    if (s.net !== net) { continue; }
    var cut = null;
    if (g) {
      for (var j = 0; j < g.cuts.length; j++) { if (g.cuts[j].seg.id === s.id) { cut = g.cuts[j]; } }
    }
    if (cut) {
      for (var k = 0; k < cut.keep.length; k++) {
        out.push({ net: net, layer: s.layer, w: s.w, x1: cut.keep[k].x1, y1: cut.keep[k].y1, x2: cut.keep[k].x2, y2: cut.keep[k].y2 });
      }
      continue;
    }
    if (g && g.removedSegs.some(function (r) { return r.id === s.id; })) { continue; }
    out.push({ net: net, layer: s.layer, w: s.w, x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 });
  }
  for (i = 0; i < routeSegs.length; i++) {
    if (routeSegs[i].net === net) { out.push(routeSegs[i]); }
  }
  return out;
}

// 把改动落到一份新的板模型上，并列出要写到板上的新图元。
function ecoApplyChanges(board, removed, routeSegs, fanout, topLayer) {
  var removedSeg = {}, cutOf = {}, removedVia = {};
  var i, j;
  for (i = 0; i < removed.length; i++) {
    var r = removed[i];
    if (r.kind === 'seg') {
      if (r.keep && r.keep.length) { cutOf[r.id] = r; } else { removedSeg[r.id] = true; }
    } else if (r.kind === 'via') { removedVia[r.id] = true; }
  }
  var after = { layers: board.layers, pads: board.pads.slice(), vias: [], segs: [], pours: board.pours.slice() };
  var added = [];
  for (i = 0; i < board.vias.length; i++) {
    if (!removedVia[board.vias[i].id]) { after.vias.push(board.vias[i]); }
  }
  for (i = 0; i < board.segs.length; i++) {
    var s = board.segs[i];
    if (cutOf[s.id]) {
      for (j = 0; j < cutOf[s.id].keep.length; j++) {
        var kp = cutOf[s.id].keep[j];
        after.segs.push({
          id: s.id + (j ? '#' + j : ''), net: s.net, layer: s.layer, w: s.w,
          x1: kp.x1, y1: kp.y1, x2: kp.x2, y2: kp.y2
        });
      }
      continue;
    }
    if (removedSeg[s.id]) { continue; }
    after.segs.push(s);
  }
  var n = 0;
  for (i = 0; i < routeSegs.length; i++) {
    var rs = routeSegs[i];
    var seg = { id: 'n' + (n++), net: rs.net, layer: rs.layer, w: rs.w, x1: rs.x1, y1: rs.y1, x2: rs.x2, y2: rs.y2 };
    after.segs.push(seg);
    added.push({ kind: 'seg', net: seg.net, layer: seg.layer, w: seg.w, x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2 });
  }
  for (i = 0; i < fanout.items.length; i++) {
    var it = fanout.items[i];
    var via = { id: 'fv' + i, net: it.net, x: it.via.x, y: it.via.y, r: it.via.r, drill: it.via.drill || it.via.r };
    after.vias.push(via);
    added.push({ kind: 'via', net: via.net, x: via.x, y: via.y, r: via.r, drill: via.drill });
    if (it.trace) {
      var tr = { id: 'ft' + i, net: it.net, layer: topLayer, w: it.trace.w, x1: it.trace.x1, y1: it.trace.y1, x2: it.trace.x2, y2: it.trace.y2 };
      after.segs.push(tr);
      added.push({ kind: 'seg', net: tr.net, layer: tr.layer, w: tr.w, x1: tr.x1, y1: tr.y1, x2: tr.x2, y2: tr.y2 });
    }
  }
  return { board: after, added: added };
}

if (typeof ECO_EXPORT === 'function') {
  ECO_EXPORT('run', {
    ecoEmptyResult: ecoEmptyResult,
    ecoPlannedShapes: ecoPlannedShapes,
    ecoFindConflicts: ecoFindConflicts,
    ecoFixedObstacles: ecoFixedObstacles,
    ecoRouteBlock: ecoRouteBlock,
    ecoApplyChanges: ecoApplyChanges,
    ecoNetSegsAfter: ecoNetSegsAfter,
    ecoNetLenBefore: ecoNetLenBefore,
    ecoFilterNewDrc: ecoFilterNewDrc,
    ecoRun: ecoRun
  });
}
