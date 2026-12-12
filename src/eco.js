/* eco.js —— ECO 局部重布线引擎的编排：把窗口、冲突、切割、路由、等长、校验串起来。
 * 纯函数，不引用 eda；长度单位 mm；只用 ES5 写法。
 *
 * ecoRun(board, fanout, opts) 的顺序（规格 §6）：
 *   窗口 -> 计划铜皮与既有图元的冲突 -> 牺牲者 -> 窗口内端子与被拆图元 -> 固定障碍
 *   -> 逐块重布（拆线重连协商）-> 等长补偿 -> 校验（间距 / 连通 / 窗口外零改动 / 不越界）
 * 任何一步失败都返回 ok=false 且不带任何改动；只有全部通过才给出 removed / added。
 */
'use strict';

var ECO_TOP_LAYER = 1;

function ecoNetOpt(perNet, net) {
  return (perNet && perNet[net]) ? perNet[net] : {};
}

function ecoPadLayers(pad) {
  return (pad.layer === null || pad.layer === undefined) ? null : [pad.layer];
}

function ecoEmptyResult(reason) {
  return {
    ok: false,
    window: null,
    victims: [],
    removed: [],
    added: [],
    length: { groups: [] },
    drc: [],
    broken: [],
    outside: { changed: 0, details: [] },
    contain: [],
    pourTouch: [],
    stats: { rippedNets: 0, removedSegs: 0, removedVias: 0, addedSegs: 0, addedVias: 0, movedLen: 0, rounds: 0 },
    reason: reason || null
  };
}

// 计划中的扇出铜皮（孔 + 短线）与新器件焊盘，统一成"带层的形状"。
function ecoPlannedShapes(fanout, topLayer) {
  var list = [];
  var i;
  for (i = 0; i < fanout.items.length; i++) {
    var it = fanout.items[i];
    list.push({ shape: { t: 'c', x: it.via.x, y: it.via.y, r: it.via.r }, layers: null, net: it.net, kind: 'via', ref: it.padNumber });
    if (it.trace) {
      list.push({ shape: ecoShapeOfSeg(it.trace), layers: [topLayer], net: it.net, kind: 'trace', ref: it.padNumber });
    }
  }
  for (i = 0; i < fanout.pads.length; i++) {
    list.push({ shape: ecoShapeOfPad(fanout.pads[i]), layers: ecoPadLayers(fanout.pads[i]), net: fanout.pads[i].net, kind: 'pad', ref: fanout.pads[i].id });
  }
  return list;
}

// 冲突：计划铜皮对窗口内 / 跨窗口（只算窗口内那一段）的既有图元做间距检查。
// 返回 { victims: [网络名], pourTouch: [{ pourId, layer, net, hits }], planConflict: bool }。
function ecoFindConflicts(board, cls, window, fanout, topLayer, clearance, gridStep) {
  var hash = ecoHashNew(Math.max(0.5, 4 * gridStep));
  var meta = {};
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
  var victims = {};
  var touches = {};
  var planConflict = false;
  var lockedHit = false;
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
        // 铺铜不拆：计划铜皮压到铺铜上只报告，交给 EDA 自己的动态铺铜去避让。
        if (ecoGap(pl.shape, hits[k].shape) < clearance) {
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
      victims[m.net] = true;
    }
  }
  var names = Object.keys(victims).sort();
  var touchList = Object.keys(touches).sort().map(function (key) { return touches[key]; });
  return { victims: names, pourTouch: touchList, planConflict: planConflict, locked: lockedHit };
}

function ecoLayersShare(a, b) {
  if (!a || !b) { return true; }
  for (var i = 0; i < a.length; i++) {
    if (b.indexOf(a[i]) >= 0) { return true; }
  }
  return false;
}

// 重布之后仍留在板上的铜皮 + 计划中的扇出铜皮：路由时的固定障碍。
function ecoFixedObstacles(board, graph, victims, fanout, topLayer) {
  var removedSeg = {}, cutSeg = {}, removedVia = {};
  var i, j;
  for (i = 0; i < victims.length; i++) {
    var g = graph[victims[i]];
    for (j = 0; j < g.removedSegs.length; j++) { removedSeg[g.removedSegs[j].id] = true; }
    for (j = 0; j < g.removedVias.length; j++) { removedVia[g.removedVias[j].id] = true; }
    for (j = 0; j < g.cuts.length; j++) { cutSeg[g.cuts[j].seg.id] = g.cuts[j]; }
  }
  var list = [];
  for (i = 0; i < board.pads.length; i++) {
    list.push({ shape: ecoShapeOfPad(board.pads[i]), layers: ecoPadLayers(board.pads[i]), net: board.pads[i].net });
  }
  for (i = 0; i < board.vias.length; i++) {
    if (removedVia[board.vias[i].id]) { continue; }
    list.push({ shape: ecoShapeOfVia(board.vias[i]), layers: null, net: board.vias[i].net });
  }
  for (i = 0; i < board.segs.length; i++) {
    var s = board.segs[i];
    if (cutSeg[s.id]) {
      var keep = cutSeg[s.id].keep;
      for (j = 0; j < keep.length; j++) {
        list.push({
          shape: ecoShapeOfSeg({ x1: keep[j].x1, y1: keep[j].y1, x2: keep[j].x2, y2: keep[j].y2, w: s.w }),
          layers: [s.layer], net: s.net
        });
      }
      continue;
    }
    if (removedSeg[s.id]) { continue; }
    list.push({ shape: ecoShapeOfSeg(s), layers: [s.layer], net: s.net });
  }
  for (i = 0; i < board.pours.length; i++) {
    list.push({ shape: ecoShapeOfPour(board.pours[i]), layers: [board.pours[i].layer], net: board.pours[i].net });
  }
  var planned = ecoPlannedShapes(fanout, topLayer);
  for (i = 0; i < planned.length; i++) {
    list.push({ shape: planned[i].shape, layers: planned[i].layers, net: planned[i].net });
  }
  return list;
}

function ecoCellPoint(window, g, cell) {
  var nx = Math.floor((window.x1 - window.x0) / g + 1e-9) + 1;
  var ix = cell % nx;
  var iy = (cell - ix) / nx;
  return { x: window.x0 + ix * g, y: window.y0 + iy * g };
}

// 把一个块（多个端子）连成一棵树：增量多源 A*，每连上一个端子就把路径上的格点并进树里。
function ecoRouteBlock(job, dyn, fixed, window, gridStep) {
  var o = {
    window: window, grid: gridStep, layer: job.layer, width: job.width, clearance: job.clearance,
    fixed: fixed, hint: job.hint, maxExpand: job.maxExpand
  };
  var tree = [job.terminals[0]];
  var segs = [];
  for (var i = 1; i < job.terminals.length; i++) {
    var res = ecoRouteTree(dyn, tree, job.terminals[i], o);
    if (!res.ok) { return { ok: false, reason: res.reason, at: i }; }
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
  return { ok: true, segs: segs };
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
  var maxRounds = opts.maxRounds || 20;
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
  var window = ecoWindowOf(shapes, opts.margin === undefined ? 3 : opts.margin);
  var res = ecoEmptyResult(null);
  res.window = window;

  // 2. 冲突与牺牲者
  var cls = ecoClassify(board, window);
  var conf = ecoFindConflicts(board, cls, window, fanout, topLayer, clearance, gridStep);
  res.pourTouch = conf.pourTouch;
  if (conf.planConflict) { res.reason = 'plan-conflict'; return res; }
  if (conf.locked) { res.reason = 'locked'; return res; }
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

  // 4. 固定障碍 + 每层的屏蔽图缓存
  //    all：重布之后仍留在板上的全部铜皮 + 计划中的扇出铜皮（精确校验用；同网络的会被跳过）。
  //    maskList：其中不属于任何牺牲者网络的部分。牺牲者自己的铜皮（端子、跨窗口的保留段、
  //    它的扇出铜皮）不能进屏蔽图 —— 否则端口和焊盘周围会被"自己"堵死；它们按网络放进动态障碍，
  //    对别的网络照常是障碍。
  var fixedList = ecoFixedObstacles(board, graph, conf.victims, fanout, topLayer);
  var isVictim = {};
  var victimCopper = {};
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
  var fixedCache = {};
  function fixedFor(layer, width, clr) {
    var key = layer + '|' + width + '|' + clr;
    if (!fixedCache[key]) {
      fixedCache[key] = {
        mask: ecoStampObstacles(ecoGridNew(window, gridStep), maskList, layer, width, clr),
        hash: fixedHash
      };
    }
    return fixedCache[key];
  }

  // 5. 重布任务
  var jobs = [];
  for (i = 0; i < conf.victims.length; i++) {
    var net = conf.victims[i];
    var g = graph[net];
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
        hint: hint, maxExpand: opts.maxExpand || 200000
      });
    }
  }
  // 短的、端子少的先布：它们最容易找到路，长的留给后面绕。
  jobs.sort(function (a, b) {
    var da = ecoTermSpan(a.terminals), db = ecoTermSpan(b.terminals);
    return (da - db) || (a.id < b.id ? -1 : 1);
  });
  for (i = 0; i < jobs.length; i++) { jobs[i].id = 'j' + i; }

  var routed = {};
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
      for (var b = 0; b < r.segs.length; b++) {
        out.push({ shape: ecoShapeOfSeg(r.segs[b]), layers: [r.segs[b].layer], net: r.net });
      }
    }
    return out;
  }

  var pending = jobs.slice();
  var round = 0;
  var failed = [];
  while (pending.length && round < maxRounds) {
    round++;
    var next = [];
    var progress = false;
    for (i = 0; i < pending.length; i++) {
      var job = pending[i];
      var r = ecoRouteBlock(job, dynamicFor(job.net), fixedFor(job.layer, job.width, job.clearance), window, gridStep);
      if (r.ok) { routed[job.id] = { net: job.net, segs: r.segs }; progress = true; continue; }
      job.fail = r.reason;
      next.push(job);
      // 拆线重连：挡在它端子附近的网络让开，下一轮重新布。
      var blockers = ecoBlockersOf(job, routed, job.clearance + job.width + 0.3);
      for (k = 0; k < blockers.length; k++) {
        var bj = null;
        for (var q = 0; q < jobs.length; q++) { if (jobs[q].id === blockers[k]) { bj = jobs[q]; } }
        if (bj && next.indexOf(bj) < 0) { delete routed[bj.id]; next.push(bj); }
      }
    }
    if (!progress) { failed = next; break; }
    pending = next;
  }
  if (pending.length) { failed = pending; }
  res.stats.rounds = round;
  if (failed.length) {
    res.reason = 'unroutable';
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
    var segsByNet = {}, newByNet = {}, candByNet = {}, lenBefore = {};
    var gi, ei;
    for (gi = 0; gi < opts.matchGroups.length; gi++) {
      for (j = 0; j < opts.matchGroups[gi].nets.length; j++) {
        var mn = opts.matchGroups[gi].nets[j];
        if (segsByNet[mn]) { continue; }
        segsByNet[mn] = ecoNetSegsAfter(board, graph, mn, routeSegs, fanout, topLayer);
        newByNet[mn] = routeSegs.filter(function (s) { return s.net === mn; });
        candByNet[mn] = fixedList.concat(dynamicFor(mn));
        lenBefore[mn] = ecoNetLenBefore(board, mn);
      }
    }
    var tuned = ecoTuneGroups(opts.matchGroups, segsByNet, newByNet, candByNet, { clearance: clearance });
    // 判定：被重布的网络必须补到容差内；没动的网络如果改动前就在容差外，那不是这次 ECO 造成的，
    // 允许它保持原来的偏差（但不能比原来更差）。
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
    // 把补偿后的新段换回去
    var tunedAll = [];
    var tnets = Object.keys(newByNet);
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
  // 间距校验：与铺铜的违例不算失败 —— 铺铜不拆，交给 EDA 自己的动态铺铜去避让，
  // 这里只把压到的次数并进 pourTouch。重布出来的线段在路由时已把铺铜当固定障碍绕开，
  // 所以它们与铺铜之间不会有违例；会有的只有新器件的焊盘 / 扇出孔 / 短线。
  var drcAll = ecoVerifyDrc(after.board, window, rules, perNet);
  res.drc = [];
  var pourHits = {};
  for (i = 0; i < drcAll.length; i++) {
    var pourKey = (drcAll[i].a.charAt(0) === 'g') ? drcAll[i].a
      : ((drcAll[i].b.charAt(0) === 'g') ? drcAll[i].b : null);
    if (pourKey) {
      if (!pourHits[pourKey]) { pourHits[pourKey] = 0; }
      pourHits[pourKey]++;
      continue;
    }
    res.drc.push(drcAll[i]);
  }
  var pk = Object.keys(pourHits);
  for (i = 0; i < pk.length; i++) {
    var pid = pk[i].slice(1);
    var target = null;
    for (j = 0; j < res.pourTouch.length; j++) {
      if (String(res.pourTouch[j].pourId) === pid) { target = res.pourTouch[j]; }
    }
    if (target) { target.hits += pourHits[pk[i]]; continue; }
    var pour = null;
    for (j = 0; j < after.board.pours.length; j++) {
      if (String(after.board.pours[j].id) === pid) { pour = after.board.pours[j]; }
    }
    res.pourTouch.push({ pourId: pid, layer: pour ? pour.layer : null, net: pour ? pour.net : null, hits: pourHits[pk[i]] });
  }
  res.pourTouch.sort(function (a, b) { return String(a.pourId) < String(b.pourId) ? -1 : 1; });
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

// 某个网络在改动后的全部线段：板上没拆的 + 跨窗口的保留段 + 新布的 + 扇出短线。
function ecoNetSegsAfter(board, graph, net, routeSegs, fanout, topLayer) {
  var out = [];
  var i;
  for (i = 0; i < board.segs.length; i++) {
    var s = board.segs[i];
    if (s.net !== net) { continue; }
    var g = graph[net];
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
  for (i = 0; i < fanout.items.length; i++) {
    var it = fanout.items[i];
    if (it.net === net && it.trace) {
      out.push({ net: net, layer: topLayer, w: it.trace.w, x1: it.trace.x1, y1: it.trace.y1, x2: it.trace.x2, y2: it.trace.y2 });
    }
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
    ecoPlannedShapes: ecoPlannedShapes,
    ecoFindConflicts: ecoFindConflicts,
    ecoFixedObstacles: ecoFixedObstacles,
    ecoRouteBlock: ecoRouteBlock,
    ecoApplyChanges: ecoApplyChanges,
    ecoNetSegsAfter: ecoNetSegsAfter,
    ecoNetLenBefore: ecoNetLenBefore,
    ecoRun: ecoRun
  });
}
