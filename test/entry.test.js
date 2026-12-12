'use strict';
/* BGA 自动扇出 - 沙箱入口假 eda 测试（Task 5）
 * 在 Node 里 eval 打包后的 js/index.js（geometry + entry），用假的 eda 对象记录调用。
 * 运行：node test/entry.test.js   （先跑 .\pack.ps1 才是真的产物；未打包时回退到源码拼接）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const BUNDLE = path.join(ROOT, 'js', 'index.js');
const MIL2MM = 0.0254;
const PITCH_MIL = 31.496;   // 0.8 mm 实测值：31.496 * 0.0254 = 0.7999984
const PAD_MIL = 15.3543;    // 0.39 mm 实测值

function loadBundleText() {
  if (fs.existsSync(BUNDLE)) {
    // 包比源码旧就拒绝：否则测试会悄悄测到上一版产物（js/ 不进版本库，谁都能留下一份陈旧的）。
    const bundleMtime = fs.statSync(BUNDLE).mtimeMs;
    ['geometry.js', 'eco-geom.js', 'eco-window.js', 'eco-route.js', 'eco-length.js', 'eco-verify.js', 'eco.js', 'entry.js']
      .forEach(function (f) {
        const p = path.join(ROOT, 'src', f);
        if (fs.existsSync(p) && fs.statSync(p).mtimeMs > bundleMtime) {
          throw new Error('js/index.js 比 src/' + f + ' 旧：先运行 .\\pack.ps1 再跑测试');
        }
      });
    return { text: fs.readFileSync(BUNDLE, 'utf8'), from: 'js/index.js (packed bundle)' };
  }
  const geo = fs.readFileSync(path.join(ROOT, 'src', 'geometry.js'), 'utf8');
  const entry = fs.readFileSync(path.join(ROOT, 'src', 'entry.js'), 'utf8');
  // ECO 引擎与 entry.js 在同一个作用域里互相直接调用：回退拼接必须带上它们，
  // 否则 ECO 用例会因为 ecoRun 未定义而失败。
  const eco = ['eco-geom.js', 'eco-window.js', 'eco-route.js', 'eco-length.js', 'eco-verify.js', 'eco.js']
    .map(function (f) { return fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'); }).join('\r\n');
  return { text: geo + '\r\n' + eco + '\r\n' + entry, from: 'src/geometry.js + src/eco*.js + src/entry.js (NOT packed)' };
}

const bundle = loadBundleText();

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

// 一条链上可能有多层 then，用多次 tick 等它彻底落定，避免测试读到中间态。
async function settle(n) {
  const rounds = n || 6;
  for (let i = 0; i < rounds; i++) { await tick(); }
}

function makePins() {
  const pins = [];
  for (let r = 0; r < 33; r++) {
    for (let c = 0; c < 29; c++) {
      pins.push({
        padNumber: 'R' + r + 'C' + c,
        x: 1000 + c * PITCH_MIL,
        y: 2000 + r * PITCH_MIL,
        diameter: PAD_MIL,
        net: r === 0 ? 'GND' : (r === 1 ? 'VCC_3V3' : 'SIG_' + r + '_' + c)
      });
    }
  }
  return pins;
}

// n×n 规则方阵（mil），默认每球一个互不相同的信号网络。
// 3x3 只有 9 球，生产路径的 minPads=40 会拒绝它；用例里只把它当"小样本"，
// 需要时用 geoDetectArray(pads, {minPads: 9}) 注入阵列结论再调 bgaComputePlan。
function makeGridPins(n, cfg) {
  cfg = cfg || {};
  const x0 = cfg.x0 === undefined ? 1000 : cfg.x0;
  const y0 = cfg.y0 === undefined ? 2000 : cfg.y0;
  const netOf = cfg.netOf || function (row, col) { return 'SIG_' + row + '_' + col; };
  const pins = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      pins.push({
        padNumber: 'P' + (r * n + c),
        x: x0 + c * PITCH_MIL,
        y: y0 + r * PITCH_MIL,
        diameter: PAD_MIL,
        net: netOf(r, c)
      });
    }
  }
  return pins;
}

// cfg.frame: 'show'（默认，showIFrame 命中）| 'open'（show 未命中，走 openIFrame）
//            | 'show-reject' | 'open-reject' | 'show-throw' | 'none'（sys_IFrame 缺失）
// cfg.openScript：按调用序号覆盖 openIFrame 的返回值（'reject' 表示拒绝）。
//   用于复现"关闭后立即重开失败，延时后重试成功"（['reject', true]）
//   以及"平台成功时 resolve undefined"（[undefined]）。
// cfg.closeReturn / cfg.closeReject：closeIFrame 的返回值 / 拒绝（默认 resolve true）。
// cfg.pins / cfg.component=null / cfg.prims（选中图元）
// cfg.hideReturn：让 hideIFrame 直接返回裸值（不复现平台"返回裸 boolean"的形状）
// cfg.pinsReject：让 getAllPinsByPrimitiveId 拒绝，模拟读焊盘失败
// cfg.byId：按 primitiveId 定制单个器件，用来复现"先成功拾取 A、再失败拾取 B"：
//   { comp_A: { designator:'U1', xMil, yMil, rotation, pins:[...] | pinsReject:true | component:null } }
//   未命中的 id 仍走下面的默认桩。
// cfg.selectThrows：让 getAllSelectedPrimitives 同步抛，模拟平台读选中集时抛异常
// cfg.noNetApi：不提供 pcb_Net（模拟不动高亮的客户端）
// cfg.highlightThrows：highlightNet 同步抛（平台偶发失败），用于验证逐个容错
// cfg.showPending：showIFrame 返回一个永不 settle 的 promise（真机"点菜单毫无反应"）
// cfg.alive / cfg.aliveAgo：iframe 心跳的新鲜度。默认刚写过（弹窗还开着）；
//   alive:false = 从未写过（✕ 已销毁），aliveAgo:N = N 毫秒前写过（心跳已停摆）。
// cfg.ruleConfig：pcb_Drc.getCurrentRuleConfiguration() 的返回（默认是一份真实的 viaSize 配置）；
//   cfg.noDrcApi = 不提供 pcb_Drc；cfg.ruleGetThrows = 读规则同步抛；
//   cfg.ruleGetReject = 读规则返回 rejected promise（异步接口）；
//   cfg.ruleGetReturns = 原样返回该值（undefined / 怪结构由用例给，不克隆）；
//   cfg.ruleRaw = 不克隆 ruleConfig（喂环状对象用：克隆会先被 JSON.stringify 炸掉）；
//   cfg.ruleWriteThrows = 写规则同步抛；cfg.ruleWriteReturns = 写规则的返回值（默认 true）。
// cfg.noModifyApi：不提供 sys_IFrame.modifyIFrame（旧客户端），用于验证折叠改高度不抛；
//   cfg.modifyReject：modifyIFrame 拒绝，等价于平台拒绝改高度。
function makeRuleConfig(overrides) {
  // 真机 0.8mm pitch 板上的 viaSize 规则：minRadius / minInner 是**半径（mil）**。
  const rc = Object.assign({
    unit: 'mm',
    minRadius: 9.8425,    // -> 直径 0.5 mm
    defRadius: 12.0079,
    minInner: 5.9055,     // -> 孔径 0.3 mm
    defInner: 6.0039,
    maxRadius: 393.7,
    maxInner: 248
  }, overrides || {});
  return { 'RULE/RADIUS/viaSize': { ruleContext: rc } };
}

function newEda(cfg) {
  cfg = cfg || {};
  const calls = {
    toasts: [], iframe: [], added: [], removed: [], clearSelected: 0, highlighted: [],
    // 0.4.2 定位：doSelectPrimitives 收到的 id 数组、读已选列表的次数、取消全部网络高亮的次数。
    selected: [], selectedRead: 0, unhighlighted: 0,
    // 沙箱里的 setTimeout 被替换成"记账 + 立即执行"：测试既不真睡，又能证明走了延时分枝。
    timers: [],
    // 诊断/超时兜底对应物：sys_Log.add 的落点，以及被排队的 frameTimeout 定时器。
    logs: [], timeouts: [],
    // Task 7 写入图元：每次 create 的参数原样记账，供"写了什么/写了多少"断言。
    vias: [], lines: [],
    // Task 9 自建撤销：delete 收到的 id 数组原样记账（一次调用一条）。
    viaDeletes: [], lineDeletes: [],
    // Task 10 设计规则：overwriteCurrentRuleConfiguration 收到的配置对象原样记账。
    ruleWrites: [],
    // Task 11 顶栏折叠：modifyIFrame 收到的 (id, opts) 原样记账；order 记调用先后，
    // 用来证明"先把窗口改回 660，再 show"。
    frameMods: [], order: [],
    // ECO：modify 线段收到的 (id, prop)、读板时每一类图元被读了几次。
    lineMods: [], boardReads: [], lineGets: [], viaGets: []
  };
  const listeners = {};
  // 0.4.2：按 ID 选中的"板子状态"。cfg.selectByIdNoop = 返回 true 但什么也没选中（假成功）；
  // cfg.selectByIdRejects = 接口拒绝；cfg.selectByIdReturnsFalse = 返回 false。
  let selectedIds = [];
  const frame = cfg.frame || 'show';
  // 写入并发度：记录 via.create "同时在飞"的峰值，用来证明按批并行（<= 10）而不是全串行。
  const viaPeak = { now: 0, max: 0 };

  const eda = {
    sys_Message: {
      showToastMessage: function (msg, type) { calls.toasts.push({ msg: msg, type: type }); }
    },
    // 0.1.2 起失败与诊断都写 sys_Log：真机拿不到控制台时的唯一证据。
    sys_Log: {
      add: function (msg) { calls.logs.push(String(msg)); }
    },
    sys_Unit: {
      milToMm: function (v) { return v * MIL2MM; },
      // Task 7：写入图元时 mm -> mil 只走这一个接口（断言里用同一个式子反推期望值）。
      mmToMil: function (v) { return v / MIL2MM; }
    },
    pcb_Event: {
      isEventListenerAlreadyExist: function (name) { return Object.prototype.hasOwnProperty.call(listeners, name); },
      addMouseEventListener: function (name, evt, fn, once) {
        calls.added.push({ name: name, evt: evt, fn: fn, once: once });
        listeners[name] = fn;
      },
      removeEventListener: function (name) {
        calls.removed.push(name);
        delete listeners[name];
      }
    },
    pcb_SelectControl: {
      clearSelected: function () { calls.clearSelected++; selectedIds = []; },
      getAllSelectedPrimitives: function () {
        if (cfg.selectThrows) { throw new Error('select read failed'); }
        return Promise.resolve(cfg.prims || []);
      },
      doSelectPrimitives: function (ids) {
        // 重新装一遍：沙箱里的数组来自另一个 realm，原样记账会让 deepStrictEqual 因原型不同而失败。
        const src = Array.isArray(ids) ? ids : [ids];
        const list = [];
        for (let i = 0; i < src.length; i++) { list.push(src[i]); }
        calls.selected.push(list);
        if (cfg.selectByIdRejects) { return Promise.reject(new Error('select by id failed')); }
        if (cfg.selectByIdReturnsFalse) { return Promise.resolve(false); }
        if (!cfg.selectByIdNoop) { selectedIds = list.slice(); }
        return Promise.resolve(true);
      },
      getAllSelectedPrimitives_PrimitiveId: function () {
        calls.selectedRead++;
        return Promise.resolve(selectedIds.slice());
      }
    },
    pcb_PrimitiveComponent: {
      get: function (id) {
        const spec = (cfg.byId && cfg.byId[id]) || null;
        if (spec) {
          if (spec.component === null) { return Promise.resolve(null); }
          return Promise.resolve({
            getState_Designator: function () { return spec.designator || ''; },
            getState_X: function () { return spec.xMil; },
            getState_Y: function () { return spec.yMil; },
            getState_Rotation: function () { return spec.rotation; }
          });
        }
        if (cfg.component === null) { return Promise.resolve(null); }
        return Promise.resolve({
          getState_Designator: function () { return 'U1'; },
          getState_X: function () { return 5000; },
          getState_Y: function () { return 6000; },
          getState_Rotation: function () { return 0; }
        });
      },
      getAllPinsByPrimitiveId: function (id) {
        calls.pinsFor = id;
        const spec = (cfg.byId && cfg.byId[id]) || null;
        if (spec) {
          if (spec.pinsReject) { return Promise.reject(new Error('pins read failed')); }
          if (spec.pins !== undefined) { return Promise.resolve(spec.pins); }
        }
        if (cfg.pinsReject) { return Promise.reject(new Error('pins read failed')); }
        return Promise.resolve(cfg.pins === undefined ? makePins() : cfg.pins);
      }
    }
  };
  // cfg.noSelectByIdApi：老客户端没有按 ID 选中 / 读已选 ID 的接口。
  if (cfg.noSelectByIdApi) {
    eda.pcb_SelectControl.doSelectPrimitives = undefined;
    eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId = undefined;
  }

  // ===== ECO：读板上图元（全部是 mil，形状照官方 getState_* 文档） =====
  // cfg.boardLines / boardVias / boardPours / boardPolylines / boardComponents 提供数据；
  // cfg.noPourApi / cfg.noPolylineApi / cfg.viasReject 模拟接口缺失或读取失败。
  function fakeLine(o) {
    return {
      getState_PrimitiveId: function () { return o.id; },
      getState_Net: function () { return o.net; },
      getState_Layer: function () { return o.layer; },
      getState_StartX: function () { return o.x1; },
      getState_StartY: function () { return o.y1; },
      getState_EndX: function () { return o.x2; },
      getState_EndY: function () { return o.y2; },
      getState_LineWidth: function () { return o.w; },
      getState_PrimitiveLock: function () { return !!o.lock; }
    };
  }
  function fakeVia(o) {
    return {
      getState_PrimitiveId: function () { return o.id; },
      getState_Net: function () { return o.net; },
      getState_X: function () { return o.x; },
      getState_Y: function () { return o.y; },
      getState_Diameter: function () { return o.diameter; },
      getState_HoleDiameter: function () { return o.hole; },
      getState_ViaType: function () { return o.viaType; },
      getState_DesignRuleBlindViaName: function () { return o.blindName || null; },
      getState_SolderMaskExpansion: function () { return o.mask || null; },
      getState_PrimitiveLock: function () { return !!o.lock; }
    };
  }
  function fakePoly(pts) {
    return { discretize: function () { return pts.map(function (p) { return { x: p[0], y: p[1] }; }); } };
  }
  eda.pcb_PrimitiveComponent.getAll = function () {
    calls.boardReads.push('components');
    return Promise.resolve((cfg.boardComponents || []).map(function (c) {
      return {
        getState_PrimitiveId: function () { return c.id; },
        getState_X: function () { return c.x; },
        getState_Y: function () { return c.y; }
      };
    }));
  };
  if (!cfg.noPourApi) {
    eda.pcb_PrimitivePour = {
      getAll: function () {
        calls.boardReads.push('pours');
        return Promise.resolve((cfg.boardPours || []).map(function (g) {
          return {
            getState_PrimitiveId: function () { return g.id; },
            getState_Net: function () { return g.net; },
            getState_Layer: function () { return g.layer; },
            getState_ComplexPolygon: function () { return fakePoly(g.pts); }
          };
        }));
      }
    };
  }
  if (!cfg.noPolylineApi) {
    eda.pcb_PrimitivePolyline = {
      getAll: function () {
        calls.boardReads.push('polylines');
        return Promise.resolve((cfg.boardPolylines || []).map(function (pl) {
          return {
            getState_PrimitiveId: function () { return pl.id; },
            getState_Net: function () { return pl.net; },
            getState_Layer: function () { return pl.layer; },
            getState_LineWidth: function () { return pl.w; },
            getState_Polygon: function () { return fakePoly(pl.pts); }
          };
        }));
      }
    };
  }
  if (!cfg.noPadApi) {
    eda.pcb_PrimitivePad = {
      getAll: function () {
        calls.boardReads.push('pads');
        if (cfg.padsReject) { return Promise.reject(new Error('pads read failed')); }
        return Promise.resolve((cfg.boardPads || []).map(function (p) {
          return {
            getState_PrimitiveId: function () { return p.id; },
            getState_ParentComponentPrimitiveId: function () { return p.parent; },
            getState_X: function () { return p.x; },
            getState_Y: function () { return p.y; },
            getState_Rotation: function () { return p.rotation || 0; },
            getState_Pad: function () { return p.pad; },
            getState_Net: function () { return p.net; },
            getState_Hole: function () { return p.hole || null; },
            getState_Layer: function () { return p.layer; }
          };
        }));
      }
    };
  }
  if (!cfg.noArcApi) {
    eda.pcb_PrimitiveArc = {
      getAll: function () {
        calls.boardReads.push('arcs');
        return Promise.resolve((cfg.boardArcs || []).map(function (a) {
          return {
            getState_PrimitiveId: function () { return a.id; },
            getState_Net: function () { return a.net; },
            getState_Layer: function () { return a.layer; },
            getState_StartX: function () { return a.x1; },
            getState_StartY: function () { return a.y1; },
            getState_EndX: function () { return a.x2; },
            getState_EndY: function () { return a.y2; },
            getState_ArcAngle: function () { return a.angle; },
            getState_LineWidth: function () { return a.w; }
          };
        }));
      }
    };
  }
  if (!cfg.noFillApi) {
    eda.pcb_PrimitiveFill = {
      getAll: function () {
        calls.boardReads.push('fills');
        return Promise.resolve((cfg.boardFills || []).map(function (f) {
          return {
            getState_PrimitiveId: function () { return f.id; },
            getState_Net: function () { return f.net; },
            getState_Layer: function () { return f.layer; },
            getState_ComplexPolygon: function () { return fakePoly(f.pts); }
          };
        }));
      }
    };
  }
  if (!cfg.noRegionApi) {
    eda.pcb_PrimitiveRegion = {
      getAll: function () {
        calls.boardReads.push('regions');
        return Promise.resolve((cfg.boardRegions || []).map(function (g) {
          return {
            getState_PrimitiveId: function () { return g.id; },
            getState_Layer: function () { return g.layer; },
            getState_RuleType: function () { return g.ruleType; },
            getState_ComplexPolygon: function () { return fakePoly(g.pts); }
          };
        }));
      }
    };
  }

  // ===== Task 7：图元写入接口 =====
  // 形状照官方文档：create 返回 promise（也可能同步抛）。假桩一律异步 resolve，
  // 这样"同时在飞"的条数才有意义（同步 resolve 会让并发度永远等于批大小）。
  // cfg.viaFailNets / cfg.lineFailNets：命中这些网络的 create 直接 reject，模拟单条失败。
  // ECO：桩里维护一份"板上现有图元"（liveLines / liveVias），让 getAllPrimitiveId / get /
  // delete / modify / create 的效果能互相看见 —— ECO 的账本靠"操作前后的 ID 差集"和
  // "读回端点"核对，而不是相信写入接口的返回值。
  //   cfg.ecoDeleteFail：这些 id 的 delete 返回 false（不删）
  //   cfg.ecoModifyFail：这些 id 的 modify 返回 false（不改）；cfg.ecoModifyUndefined：改成功但 resolve undefined
  //   cfg.ecoCreateUndefined：create 成功但 resolve undefined（真机形状）
  //   cfg.ecoCreateFail：{ lines: n, vias: n } 前 n 次 create 返回 false
  //   cfg.ecoIdsReject：getAllPrimitiveId 拒绝；cfg.ecoLineGetMissing：pcb_PrimitiveLine.get 返回 undefined
  const liveLines = {};
  (cfg.boardLines || []).forEach(function (l) { liveLines[l.id] = Object.assign({}, l); });
  const liveVias = {};
  (cfg.boardVias || []).forEach(function (v) { liveVias[v.id] = Object.assign({}, v); });
  // cfg.ecoIdsRejectAfter：前 N 次读 ID 列表正常，之后一律拒绝（模拟"删完才读不回"）
  let lineIdReads = 0;
  let viaIdReads = 0;

  eda.pcb_PrimitiveVia = {
    getAll: function () {
      calls.boardReads.push('vias');
      if (cfg.viasReject) { return Promise.reject(new Error('vias read failed')); }
      return Promise.resolve((cfg.boardVias || []).map(fakeVia));
    },
    getAllPrimitiveId: cfg.noIdsApi ? undefined : function () {
      calls.boardReads.push('viaIds');
      viaIdReads++;
      if (cfg.ecoIdsReject || (cfg.ecoIdsRejectAfter !== undefined && viaIdReads > cfg.ecoIdsRejectAfter)) {
        return Promise.reject(new Error('via ids failed'));
      }
      return Promise.resolve(Object.keys(liveVias));
    },
    get: function (id) {
      calls.viaGets.push(id);
      const v = liveVias[id];
      return Promise.resolve(v ? fakeVia(v) : undefined);
    },
    create: function (net, x, y, drill, dia) {
      calls.vias.push({ net: net, x: x, y: y, drill: drill, dia: dia });
      viaPeak.now++;
      if (viaPeak.now > viaPeak.max) { viaPeak.max = viaPeak.now; }
      const seq = calls.vias.length;
      return Promise.resolve().then(function () {
        viaPeak.now--;
        if (cfg.viaFailNets && cfg.viaFailNets.indexOf(net) >= 0) {
          throw new Error('via create failed: ' + net);
        }
        if (cfg.ecoCreateFail && cfg.ecoCreateFail.vias > 0) { cfg.ecoCreateFail.vias--; return false; }
        liveVias['via' + seq] = { id: 'via' + seq, net: net, x: x, y: y, diameter: dia, hole: drill };
        if (cfg.ecoCreateUndefined) { return undefined; }
        return { id: 'via' + seq };
      });
    },
    // Task 9：批量删除。断言"一次调用传整份 id 数组"，cfg.viaDeleteReject 模拟接口失败。
    delete: function (ids) {
      calls.viaDeletes.push(ids);
      if (cfg.viaDeleteReject) { return Promise.reject(new Error('via delete failed')); }
      const arr = Array.isArray(ids) ? ids : [ids];
      if (cfg.ecoDeleteFail && arr.some(function (id) { return cfg.ecoDeleteFail.indexOf(id) >= 0; })) {
        return Promise.resolve(false);
      }
      arr.forEach(function (id) { delete liveVias[id]; });
      return Promise.resolve(true);
    }
  };
  eda.pcb_PrimitiveLine = {
    getAll: function () {
      calls.boardReads.push('lines');
      return Promise.resolve((cfg.boardLines || []).map(fakeLine));
    },
    getAllPrimitiveId: cfg.noIdsApi ? undefined : function () {
      calls.boardReads.push('lineIds');
      lineIdReads++;
      if (cfg.ecoIdsReject || (cfg.ecoIdsRejectAfter !== undefined && lineIdReads > cfg.ecoIdsRejectAfter)) {
        return Promise.reject(new Error('line ids failed'));
      }
      return Promise.resolve(Object.keys(liveLines));
    },
    get: function (id) {
      calls.lineGets.push(id);
      // cfg.ecoLineGetFailAfter：前 N 次读回正常，之后返回 undefined（模拟"写完才读不回"）
      if (cfg.ecoLineGetMissing) { return Promise.resolve(undefined); }
      if (cfg.ecoLineGetFailAfter !== undefined && calls.lineGets.length > cfg.ecoLineGetFailAfter) {
        return Promise.resolve(undefined);
      }
      const ln = liveLines[id];
      return Promise.resolve(ln ? fakeLine(ln) : undefined);
    },
    modify: function (id, prop) {
      calls.lineMods.push({ id: id, prop: prop });
      if (cfg.ecoModifyFail && cfg.ecoModifyFail.indexOf(id) >= 0) { return Promise.resolve(false); }
      const ln = liveLines[id];
      if (ln) {
        if (prop.startX !== undefined) { ln.x1 = prop.startX; }
        if (prop.startY !== undefined) { ln.y1 = prop.startY; }
        if (prop.endX !== undefined) { ln.x2 = prop.endX; }
        if (prop.endY !== undefined) { ln.y2 = prop.endY; }
      }
      if (cfg.ecoModifyUndefined) { return Promise.resolve(undefined); }
      return Promise.resolve({ getState_PrimitiveId: function () { return id; } });
    },
    create: function (net, layer, x1, y1, x2, y2, width) {
      calls.lines.push({ net: net, layer: layer, x1: x1, y1: y1, x2: x2, y2: y2, width: width });
      if (cfg.lineFailNets && cfg.lineFailNets.indexOf(net) >= 0) {
        return Promise.reject(new Error('line create failed: ' + net));
      }
      if (cfg.ecoCreateFail && cfg.ecoCreateFail.lines > 0) { cfg.ecoCreateFail.lines--; return Promise.resolve(false); }
      const id = 'line' + calls.lines.length;
      liveLines[id] = { id: id, net: net, layer: layer, x1: x1, y1: y1, x2: x2, y2: y2, w: width };
      if (cfg.ecoCreateUndefined) { return Promise.resolve(undefined); }
      return Promise.resolve({ id: id });
    },
    delete: function (ids) {
      calls.lineDeletes.push(ids);
      if (cfg.lineDeleteReject) { return Promise.reject(new Error('line delete failed')); }
      const arr = Array.isArray(ids) ? ids : [ids];
      if (cfg.ecoDeleteFail && arr.some(function (id) { return cfg.ecoDeleteFail.indexOf(id) >= 0; })) {
        return Promise.resolve(false);
      }
      arr.forEach(function (id) { delete liveLines[id]; });
      return Promise.resolve(true);
    }
  };

  // cfg.noLineApi：老客户端没有“读全部走线”的接口
  // （ECO 读板时必须拒绝，而不是当成板上没有走线）
  if (cfg.noLineApi) { eda.pcb_PrimitiveLine.getAll = undefined; }

  if (!cfg.noNetApi) {
    eda.pcb_Net = {
      highlightNet: function (net) {
        calls.highlighted.push(net);
        if (cfg.highlightThrows) { throw new Error('highlight failed'); }
      },
      unhighlightAllNets: function () { calls.unhighlighted++; }
    };
  }

  // ===== Task 10：设计规则（过孔）=====
  // 读一次、只在用户点按钮时写一次；get 每次给副本（改返回值不等于改板子），
  // 只有 overwrite 成功才算写进"板子"，因此写失败后重读能看见未变的旧值。
  if (!cfg.noDrcApi) {
    let board = (cfg.ruleConfig !== undefined) ? cfg.ruleConfig : makeRuleConfig();
    eda.pcb_Drc = {
      getCurrentRuleConfiguration: function () {
        if (cfg.ruleGetThrows) { throw new Error('rule read failed'); }
        // 0.3.1：真机上这个接口还可能返回 promise / undefined / 完全不同的结构。
        if (cfg.ruleGetReject) { return Promise.reject(new Error('rule read rejected')); }
        if (Object.prototype.hasOwnProperty.call(cfg, 'ruleGetReturns')) { return cfg.ruleGetReturns; }
        if (cfg.ruleRaw) { return board; }
        return JSON.parse(JSON.stringify(board));
      },
      overwriteCurrentRuleConfiguration: function (config) {
        calls.ruleWrites.push(config);
        if (cfg.ruleWriteThrows) { throw new Error('rule write failed'); }
        if (Object.prototype.hasOwnProperty.call(cfg, 'ruleWriteReturns')) { return cfg.ruleWriteReturns; }
        board = JSON.parse(JSON.stringify(config));
        return true;
      }
    };
  }

  if (frame !== 'none') {
    let openCount = 0;
    eda.sys_IFrame = {
      showIFrame: function (id) {
        calls.iframe.push(['show', id]);
        calls.order.push('show');
        if (cfg.showPending) { return new Promise(function () { /* 永不 settle */ }); }
        if (frame === 'show-throw') { throw new Error('boom: showIFrame'); }
        if (frame === 'show-reject') { return Promise.reject(new Error('show failed')); }
        return Promise.resolve(frame === 'show');
      },
      // Task 11（0.2.5）：折叠/展开改窗口高度的唯一接口。cfg.noModifyApi 模拟旧客户端
      // （没有这个函数），cfg.modifyReject 模拟平台拒绝。
      modifyIFrame: cfg.noModifyApi ? undefined : function (id, opts) {
        calls.frameMods.push({ id: id, opts: opts });
        calls.order.push('modify');
        if (cfg.modifyReject) { return Promise.reject(new Error('modify failed')); }
        return Promise.resolve(true);
      },
      openIFrame: function (html, w, h, id, opts) {
        calls.iframe.push(['open', html, w, h, id, opts]);
        openCount++;
        if (cfg.openScript) {
          const step = cfg.openScript[Math.min(openCount - 1, cfg.openScript.length - 1)];
          if (step === 'reject') { return Promise.reject(new Error('open failed')); }
          return Promise.resolve(step);
        }
        // show 失败后会回落到 open；show-reject 用例要覆盖"两条路都失败"，所以这里一起拒。
        if (frame === 'open-reject' || frame === 'show-reject') {
          return Promise.reject(new Error('open failed'));
        }
        return Promise.resolve(true);
      },
      // 新增桩：Task 6 fix 起开窗前先 closeIFrame 清理残留窗口（关闭后重开失败的根因）。
      closeIFrame: function (id) {
        calls.iframe.push(['close', id]);
        if (cfg.closeReject) { return Promise.reject(new Error('close failed')); }
        if (Object.prototype.hasOwnProperty.call(cfg, 'closeReturn')) { return cfg.closeReturn; }
        return Promise.resolve(true);
      },
      hideIFrame: function (id) {
        calls.iframe.push(['hide', id]);
        if (Object.prototype.hasOwnProperty.call(cfg, 'hideReturn')) { return cfg.hideReturn; }
        return Promise.resolve(true);
      }
    };
  }

  // 0.2.1 起开窗判活只认 iframe 心跳（eda.__bgaFanoutAlive）。默认把心跳写成"刚刚写过"，
  // 等价于真机上"弹窗还开着"；cfg.alive === false 表示从未写过（✕ 已销毁 / 从未打开），
  // cfg.aliveAgo 表示"上一次心跳发生在 N 毫秒前"（✕ 之后心跳停摆，TTL 2s）。
  if (cfg.alive !== false) { eda.__bgaFanoutAlive = Date.now() - (cfg.aliveAgo || 0); }

  const fake = {
    eda: eda,
    calls: calls,
    listeners: listeners,
    // 写入并发度读数：.max 是整轮 create 的峰值同时在飞条数。
    viaPeak: viaPeak,
    live: { lines: liveLines, vias: liveVias },
    // frameTimeout 的定时器只入队、不自动执行：若也"立即执行"，超时会抢在平台
    // promise settle 之前触发，把每一次正常调用都误判成超时。
    pendingTimers: new Map(),
    timerSeq: 0,
    firePick: function () { return listeners.bgaPick(); },
    fireTimeouts: function () {
      const fns = Array.from(this.pendingTimers.values());
      this.pendingTimers.clear();
      fns.forEach(function (fn) { fn(); });
    }
  };
  return fake;
}

// rows x cols 非方阵网格（mil）：造 ">10 个可写项" 的批次用例（3x5 = 15 项）用。
function makeGridPinsRC(rows, cols, cfg) {
  cfg = cfg || {};
  const x0 = cfg.x0 === undefined ? 1000 : cfg.x0;
  const y0 = cfg.y0 === undefined ? 2000 : cfg.y0;
  const netOf = cfg.netOf || function (row, col) { return 'SIG_' + row + '_' + col; };
  const pins = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pins.push({
        padNumber: 'P' + (r * cols + c),
        x: x0 + c * PITCH_MIL,
        y: y0 + r * PITCH_MIL,
        diameter: PAD_MIL,
        net: netOf(r, c)
      });
    }
  }
  return pins;
}

// 0.5 mm pitch / 0.25 mm 焊盘的规则方阵（mil）。14x14 = 196 球，过得了生产路径的 minPads=40。
// pitchMil / padMil 可覆盖，用来造 0.4 mm 的"无解"样本。
const PITCH05_MIL = 19.685;   // 0.5 mm
const PAD05_MIL = 9.8425;     // 0.25 mm
function makeFinePins(n, cfg) {
  cfg = cfg || {};
  const x0 = cfg.x0 === undefined ? 1000 : cfg.x0;
  const y0 = cfg.y0 === undefined ? 2000 : cfg.y0;
  const pitchMil = cfg.pitchMil === undefined ? PITCH05_MIL : cfg.pitchMil;
  const padMil = cfg.padMil === undefined ? PAD05_MIL : cfg.padMil;
  const netOf = cfg.netOf || function (row, col) { return 'SIG_' + row + '_' + col; };
  const pins = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const pin = {
        padNumber: 'P' + (r * n + c),
        x: x0 + c * pitchMil,
        y: y0 + r * pitchMil,
        diameter: padMil,
        net: netOf(r, c)
      };
      // cfg.noPrimitiveId：造"读不到图元 ID"的样本（定位只能退回网络高亮）。
      if (!cfg.noPrimitiveId) { pin.primitiveId = 'pad_' + r + '_' + c; }
      pins.push(pin);
    }
  }
  return pins;
}

// 读器件 -> 注入方阵结论 -> 出计划：Task 7 的写入用例都从这里起步。
async function loadPlanned(cfg) {
  const opts = Object.assign({ frame: 'show', pins: makeGridPins(3) }, cfg || {});
  const { ctx, fake } = load(opts);
  await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
  const st = fake.eda.__bgaFanout;
  st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
  ctx.bgaComputePlan();
  return { ctx: ctx, fake: fake, st: st };
}

// 4x4 混类焊盘：每行一类（地 / 电源 / 无网络 / 信号），用于锁"跳过"开关的整组语义。
// 4 行 x 4 列 = 16 球，够小、够快；生产路径 minPads=40 仍会拒绝，用例自己注入方阵结论。
function makeMixedClassPins() {
  return makeGridPins(4, {
    netOf: function (row, col) {
      if (row === 0) { return 'GND'; }
      if (row === 1) { return 'VCC_3V3'; }
      if (row === 2) { return ''; }
      return 'SIG_3_' + col;
    }
  });
}

// 装载 4x4 混类器件并出计划（注入 9 球方阵结论的同一套路）。
async function loadMixed() {
  const { ctx, fake } = load({ frame: 'show', pins: makeMixedClassPins() });
  await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
  const st = fake.eda.__bgaFanout;
  st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
  ctx.bgaComputePlan();
  return { ctx: ctx, fake: fake, st: st };
}


const FRAME_TIMEOUT = 800;   // 与 src/entry.js 的 BGA.frameTimeout 保持一致

// 在给定 eda 上跑一遍 bundle。fake 可省略（"最小假 eda"用例只需要一个 sys_Log）。
function loadWith(eda, fake) {
  const sandbox = { eda: eda, console: console, Promise: Promise };
  // 沙箱里没有真 setTimeout：300ms 的等待"记账 + 立即执行"（测试不真睡）；
  // ≥ frameTimeout 的超时兜底只入队，由 fake.fireTimeouts() 显式触发。
  sandbox.setTimeout = function (fn, ms) {
    if (fake && ms >= FRAME_TIMEOUT) {
      const id = ++fake.timerSeq;
      fake.calls.timeouts.push(ms);
      fake.pendingTimers.set(id, fn);
      return id;
    }
    if (fake) { fake.calls.timers.push(ms); }
    fn();
    return 0;
  };
  sandbox.clearTimeout = function (id) {
    if (fake) { fake.pendingTimers.delete(id); }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(bundle.text, sandbox, { filename: 'index.js' });
  return sandbox;
}

function load(cfg) {
  const fake = newEda(cfg);
  return { fake: fake, ctx: loadWith(fake.eda, fake) };
}

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(function () { passed++; console.log('  ok - ' + name); });
}

async function main() {
  console.log('bundle: ' + bundle.from + '\n');

  await test('bundle 暴露 openFanoutDialog / bgaRequestPick / bgaLoadComponent / geoDetectArray', function () {
    const { ctx } = load();
    assert.strictEqual(typeof ctx.openFanoutDialog, 'function');
    assert.strictEqual(typeof ctx.bgaRequestPick, 'function');
    assert.strictEqual(typeof ctx.bgaLoadComponent, 'function');
    assert.strictEqual(typeof ctx.bgaInspect, 'function');
    assert.strictEqual(typeof ctx.geoDetectArray, 'function');
    assert.strictEqual(typeof ctx.activate, 'function');
    // 顶层无副作用：没有 eda.__bgaFanout 之前不创建状态
    assert.strictEqual(ctx.eda.__bgaFanout, undefined);
  });

  await test('菜单 registerFn 路径 openFanoutDialog() 打开弹窗，不产生错误 toast', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.openFanoutDialog();
    await tick();
    assert.strictEqual(fake.calls.iframe[0][0], 'show');
    assert.strictEqual(fake.calls.iframe[0][1], 'bgaFanout');
    assert.strictEqual(fake.calls.toasts.length, 0);
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'idle');
  });

  await test('showIFrame 未命中时回落到 openIFrame（html/尺寸/id/title 正确）', async function () {
    const { ctx, fake } = load({ frame: 'open' });
    ctx.openFanoutDialog();
    await tick();
    const open = fake.calls.iframe.filter(function (c) { return c[0] === 'open'; })[0];
    assert.ok(open, 'openIFrame 未被调用');
    assert.strictEqual(open[1], '/iframe/fanout.html');
    assert.strictEqual(open[2], 820);
    assert.strictEqual(open[3], 660);
    assert.strictEqual(open[4], 'bgaFanout');
    assert.strictEqual(open[5].title, 'BGA 自动扇出');
    assert.strictEqual(fake.calls.toasts.length, 0);
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  await test('sys_IFrame 异步拒绝：openFanoutDialog 不抛，toast 报错', async function () {
    const { ctx, fake } = load({ frame: 'show-reject' });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();
    assert.strictEqual(fake.calls.toasts.length, 1);
    // 0.1.2 起失败按 stage 上报：先 show 失败、重开路径两次 open 都被拒 → [reopen]
    assert.strictEqual(fake.calls.toasts[0].msg.indexOf('打开窗口失败[reopen'), 0);
    assert.strictEqual(fake.calls.toasts[0].type, 'error');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 0);
  });

  await test('openIFrame 拒绝（iframe/fanout.html 还不存在）：不抛，toast 报错', async function () {
    const { ctx, fake } = load({ frame: 'open-reject' });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();
    assert.strictEqual(fake.calls.toasts.length, 1);
    assert.strictEqual(fake.calls.toasts[0].msg.indexOf('打开窗口失败[reopen'), 0);
    assert.strictEqual(fake.eda.__bgaFanout.revision, 0);
  });

  await test('eda.sys_IFrame 整体缺失：同步收口为 toast，不抛', async function () {
    const { ctx, fake } = load({ frame: 'none' });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();
    assert.strictEqual(fake.calls.toasts.length, 1);
    // stage=api：平台连 openIFrame/showIFrame 都没有，不能笼统报"打开失败"
    assert.strictEqual(fake.calls.toasts[0].msg.indexOf('打开窗口失败[api]'), 0);
  });

  // =============== Task 6 fix（真机）：✕ 关掉弹窗后再次点菜单，窗口再也开不出来 ===============
  // 根因：客户端 Dialog 卸载是异步的，关闭后立即用同名 id openIFrame 会失败。
  // 修法：先 closeIFrame 清残留 → 等 300ms → openIFrame；失败再等 300ms 重试一次。
  await test('关闭后重开：先 closeIFrame 清残留 → 延时 → openIFrame，首次失败重试成功', async function () {
    const { ctx, fake } = load({ frame: 'open', closeReturn: true, openScript: ['reject', true] });
    ctx.openFanoutDialog();
    await settle();

    const kinds = fake.calls.iframe.map(function (c) { return c[0]; });
    assert.deepStrictEqual(kinds, ['show', 'close', 'open', 'open'], JSON.stringify(kinds));
    // 清理必须发生在（成功的）open 之前：没有 close，残留窗口会挡住重建。
    const closeAt = kinds.indexOf('close');
    assert.ok(closeAt >= 0, '未调用 closeIFrame 清理残留窗口');
    // 延时路径：清理前 300ms + 首次 open 失败后重试前 300ms（记录在沙箱 setTimeout 里）
    assert.deepStrictEqual(fake.calls.timers, [300, 300], JSON.stringify(fake.calls.timers));
    // 最终成功：无错误 toast，且 revision 被 bump（openFanoutDialog 的成功分支走到）
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  // 平台在成功时可能 resolve undefined：严格 === true 会把"已开出来的窗口"判成失败。
  await test('openIFrame resolve undefined 视为成功：不再补一次重建，也不报错', async function () {
    const { ctx, fake } = load({ frame: 'open', closeReturn: true, openScript: [undefined] });
    ctx.openFanoutDialog();
    await settle();

    const opens = fake.calls.iframe.filter(function (c) { return c[0] === 'open'; });
    assert.strictEqual(opens.length, 1, 'undefined 被当成失败，多做了一次重建');
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  // ============ 0.2.1（真机 fix2）：判活只信心跳，不信 showIFrame 的返回值 ============
  // 真机复现：✕ 关掉弹窗后再点菜单，没有窗口、没有 toast、没有异常。根因是 showIFrame
  // 对一个已被销毁的窗口照样 resolve true —— 旧实现据此 return，既不重建也不报错。
  // 平台契约（batch-import 同款踩坑）：show/open 去重/hide 的返回值全部失真，唯一可信的
  // "弹窗还在不在"信号是 iframe 每 250ms 写一次的 eda.__bgaFanoutAlive 心跳。

  function iframeKinds(fake) {
    return fake.calls.iframe.map(function (c) { return c[0]; });
  }

  await test('谎言测试：心跳过期 + showIFrame resolve true 仍必须 close→open 重建', async function () {
    // 心跳"从未写过"：等价于弹窗被 ✕ 销毁（或从未打开过）。
    const never = load({ frame: 'show', alive: false });
    assert.strictEqual(typeof never.ctx.bgaFrameAlive, 'function', 'bgaFrameAlive 未导出');
    assert.strictEqual(never.ctx.BGA.aliveTtl, 2000, '心跳 TTL 不是 2000ms');
    assert.strictEqual(never.ctx.bgaFrameAlive(), false, '没有心跳却被判成存活');

    never.ctx.openFanoutDialog();
    await settle();
    // showIFrame 此刻会 resolve true（谎言）。旧实现正是据此判定"已显示"，窗口却不存在。
    assert.deepStrictEqual(iframeKinds(never.fake), ['close', 'open'],
      'showIFrame 的谎报被采信了，没有重建：' + JSON.stringify(never.fake.calls.iframe));
    assert.strictEqual(never.fake.calls.toasts.length, 0, JSON.stringify(never.fake.calls.toasts));
    assert.strictEqual(never.fake.eda.__bgaFanout.revision, 1);
    assert.strictEqual(never.fake.eda.__bgaFanout.diag.ok, 'reopen');
    assert.strictEqual(never.fake.eda.__bgaFanout.diag.alive, false);

    // 心跳 5 秒前：✕ 之后心跳停摆，TTL=2s 已过期。showIFrame 依旧 true，仍不得采信。
    const stale = load({ frame: 'show', aliveAgo: 5000 });
    assert.strictEqual(stale.ctx.bgaFrameAlive(), false, '5 秒前的心跳被判成存活');
    stale.ctx.openFanoutDialog();
    await settle();
    assert.deepStrictEqual(iframeKinds(stale.fake), ['close', 'open'],
      JSON.stringify(stale.fake.calls.iframe));
    assert.strictEqual(stale.fake.calls.toasts.length, 0, JSON.stringify(stale.fake.calls.toasts));
  });

  await test('快路径：心跳新鲜 + showIFrame resolve true -> 不 close 不 open', async function () {
    const { ctx, fake } = load({ frame: 'show' });   // 默认写入"刚刚"写过的心跳
    assert.strictEqual(ctx.bgaFrameAlive(), true, '刚写过的心跳被判成过期');
    ctx.openFanoutDialog();
    await settle();
    assert.deepStrictEqual(iframeKinds(fake), ['show'], JSON.stringify(fake.calls.iframe));
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.eda.__bgaFanout.diag.ok, 'show');
    assert.strictEqual(fake.eda.__bgaFanout.diag.alive, true);
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  await test('心跳过期 + showIFrame 拒绝：不采信 show 的任何返回，直接 close→open', async function () {
    // showIFrame 拒绝、openIFrame 成功：重建路径必须是唯一出口（心跳过期时连 show 都不该调）。
    const { ctx, fake } = load({ frame: 'show-reject', alive: false, openScript: [true] });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();
    assert.deepStrictEqual(iframeKinds(fake), ['close', 'open'], JSON.stringify(fake.calls.iframe));
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.eda.__bgaFanout.diag.ok, 'reopen');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  await test('重建重试：首次 openIFrame resolve false，第二次 true -> 成功且只等两个 300ms', async function () {
    const { ctx, fake } = load({ frame: 'show', alive: false, openScript: [false, true] });
    ctx.openFanoutDialog();
    await settle();
    assert.deepStrictEqual(iframeKinds(fake), ['close', 'open', 'open'], JSON.stringify(fake.calls.iframe));
    assert.deepStrictEqual(fake.calls.timers, [300, 300], JSON.stringify(fake.calls.timers));
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.eda.__bgaFanout.diag.ok, 'reopen');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  await test('bgaRequestPick()：不隐藏弹窗 + 清选 + 注册 bgaPick 鼠标监听 + 提示', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaRequestPick();
    await tick();
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.ok(!fake.calls.iframe.some(function (c) { return c[0] === 'hide'; }), '拾取期间弹窗只折叠，不隐藏');
    assert.strictEqual(fake.calls.clearSelected, 1);
    assert.strictEqual(fake.calls.added.length, 1);
    assert.strictEqual(fake.calls.added[0].name, 'bgaPick');
    assert.strictEqual(fake.calls.added[0].evt, 'selected');
    assert.strictEqual(fake.calls.added[0].once, true);
    assert.strictEqual(fake.calls.added[0].fn, ctx.bgaOnCanvasPick);
    assert.strictEqual(fake.calls.toasts[0].msg, '请在画布上点击目标 BGA');
    assert.strictEqual(fake.calls.toasts[0].type, 'info');
  });

  await test('bgaRequestPick() 重复调用不重复注册监听', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaRequestPick();
    await tick();
    ctx.bgaRequestPick();
    await tick();
    assert.strictEqual(fake.calls.added.length, 1);
    assert.strictEqual(fake.eda.__bgaFanout.revision, 2);
  });

  await test('拾取→读板：29x33 mil 焊盘转 mm，geoDetectArray 识别出方阵', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1', designator: 'U1' }]
    });
    ctx.bgaRequestPick();
    await tick();
    await fake.firePick();
    await tick();

    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.phase, 'loaded');
    assert.strictEqual(st.component.primitiveId, 'comp_1');
    assert.strictEqual(st.component.designator, 'U1');
    assert.strictEqual(st.component.xMil, 5000);
    assert.strictEqual(st.component.yMil, 6000);
    assert.strictEqual(fake.calls.pinsFor, 'comp_1');

    // 957 个焊盘，全部从 mil 转成 mm
    assert.strictEqual(st.pads.length, 957);
    assert.strictEqual(st.pads[0].number, 'R0C0');
    assert.strictEqual(st.pads[0].net, 'GND');
    assert.ok(Math.abs(st.pads[0].x - 1000 * MIL2MM) < 1e-9);
    assert.ok(Math.abs(st.pads[1].x - (1000 + PITCH_MIL) * MIL2MM) < 1e-9);
    assert.ok(Math.abs(st.pads[0].r - (PAD_MIL * MIL2MM) / 2) < 1e-9);
    assert.ok(st.pads.every(function (p) { return p.x < 100 && p.y < 100; }), '坐标疑似仍是 mil');

    assert.strictEqual(st.array.ok, true);
    assert.strictEqual(st.array.cols, 29);
    assert.strictEqual(st.array.rows, 33);
    assert.strictEqual(st.array.slots, 957);
    assert.strictEqual(st.array.occupancy, 1);
    assert.strictEqual(st.array.warn, null);
    assert.ok(Math.abs(st.array.pitch - 0.8) < 1e-4, 'pitch=' + st.array.pitch);
    assert.ok(Math.abs(st.array.pitchX - 0.7999984) < 1e-9, 'pitchX=' + st.array.pitchX);

    // 同一批 mm 焊盘再喂给 bundle 里的 geoDetectArray，结论一致
    const again = ctx.geoDetectArray(st.pads, { minPads: 40 });
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.cols, 29);
    assert.strictEqual(again.rows, 33);

    // 拾取成功后确保弹窗可见（拾取期间不隐藏，所以这里只有 show）
    assert.ok(!fake.calls.iframe.some(function (c) { return c[0] === 'hide'; }));
    assert.strictEqual(fake.calls.iframe[0][0], 'show');
    assert.strictEqual(fake.calls.toasts.filter(function (t) { return t.type === 'error'; }).length, 0);
  });

  await test('读板失败（无焊盘）：取消拾取 + 重开窗口，error toast 只报一次', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: [],
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1' }]
    });
    ctx.bgaRequestPick();
    await settle();
    await fake.firePick();
    await settle();
    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1);
    assert.ok(errs[0].msg.indexOf('该器件读不到焊盘') >= 0, errs[0].msg);
    // 不允许停在 picking：拿不到焊盘就必须收起拾取态，并把用户送回弹窗。
    // 原子提交后本次拾取没有写进 st.component，取消拾取只能回到 'idle'
    // （旧实现先把 component 写上，才会谎报 'loaded' 配空焊盘）。
    assert.notStrictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'idle');
    assert.strictEqual(fake.eda.__bgaFanout.component, null);
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未重开');
    assert.strictEqual(fake.eda.__bgaFanout.array, null);
  });

  await test('选中的不是器件：取消拾取 + 重开窗口，warn 提示且不再重复注册监听', async function () {
    const { ctx, fake } = load({ frame: 'show', prims: [{ primitiveType: 'PAD' }] });
    ctx.bgaRequestPick();
    await settle();
    await fake.firePick();
    await settle();
    const warns = fake.calls.toasts.filter(function (t) { return t.type === 'warn'; });
    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].msg.indexOf('请点在器件本体上') === 0, warns[0].msg);
    assert.notStrictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'idle');
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未重开');
    // 取消拾取会摘掉监听；这里不能再把一次性监听留在画布上
    assert.ok(fake.calls.removed.indexOf('bgaPick') >= 0);
    assert.strictEqual(fake.calls.added.length, 1);
    assert.strictEqual(fake.listeners.bgaPick, undefined);
  });

  await test('bgaPickComponent：带 componentId 的焊盘图元回退到器件 id', function () {
    const { ctx } = load();
    assert.strictEqual(ctx.bgaPickComponent([]), null);
    assert.strictEqual(ctx.bgaPickComponent([null, undefined]), null);
    const viaPad = { primitiveType: 'PAD', componentId: 'comp_9' };
    assert.strictEqual(ctx.bgaPickComponent([viaPad]).primitiveId, 'comp_9');
    // 选中集里器件本体优先于焊盘（第一个命中的图元胜出，顺序即画布返回顺序）
    const comp = { primitiveType: 'COMPONENT', primitiveId: 'comp_8' };
    assert.strictEqual(ctx.bgaPickComponent([comp, viaPad]).primitiveId, 'comp_8');
    assert.strictEqual(ctx.bgaPickComponent([viaPad, comp]).primitiveId, 'comp_9');
  });

  await test('bgaRequestPick：从不调用 hideIFrame（折叠由弹窗自己负责），监听照常注册', async function () {
    const { ctx, fake } = load({ frame: 'show', hideReturn: true });
    assert.doesNotThrow(function () { ctx.bgaRequestPick(); });
    await settle();
    assert.ok(!fake.calls.iframe.some(function (c) { return c[0] === 'hide'; }));
    assert.strictEqual(fake.calls.added.length, 1);
    assert.strictEqual(fake.calls.added[0].name, 'bgaPick');
    assert.strictEqual(fake.listeners.bgaPick, ctx.bgaOnCanvasPick);
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
  });

  await test('eda.sys_IFrame 整体缺失：bgaRequestPick 也不抛（拾取不再依赖窗口接口）', async function () {
    const { ctx, fake } = load({ frame: 'none' });
    assert.doesNotThrow(function () { ctx.bgaRequestPick(); });
    await settle();
    assert.strictEqual(fake.calls.added.length, 1);
    assert.strictEqual(fake.listeners.bgaPick, ctx.bgaOnCanvasPick);
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
  });

  await test('拾取时读焊盘拒绝：退出 picking、重开窗口、只报一次 error', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pinsReject: true,
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1' }]
    });
    ctx.bgaRequestPick();
    await settle();
    await fake.firePick();
    await settle();

    const st = fake.eda.__bgaFanout;
    assert.notStrictEqual(st.phase, 'picking', '读失败后仍停在 picking，会留下无监听的悬空态');
    // 原子提交：本次拾取没有任何字段落地，所以是 'idle' 而不是谎报 'loaded'
    assert.strictEqual(st.phase, 'idle');
    assert.strictEqual(st.component, null);
    assert.ok(typeof st.error === 'string' && st.error.length > 0, 'st.error 未记录原因');
    assert.ok(st.error.indexOf('pins read failed') >= 0, st.error);

    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1);
    assert.ok(errs[0].msg.indexOf('读取选中器件失败') === 0, errs[0].msg);

    // 失败后重新 show（拾取期间弹窗只折叠，没有 hide）
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未重开');
    assert.strictEqual(fake.listeners.bgaPick, undefined, '一次性监听不应残留');
  });

  await test('openFanoutDialog() 先清掉上一次遗留的 pick 监听', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaRequestPick();
    await settle();
    assert.strictEqual(fake.listeners.bgaPick, ctx.bgaOnCanvasPick);

    const removedBefore = fake.calls.removed.length;
    ctx.openFanoutDialog();
    await settle();

    const removedAfter = fake.calls.removed.slice(removedBefore);
    assert.ok(removedAfter.indexOf('bgaPick') >= 0, '开窗时未撤销遗留监听');
    assert.strictEqual(fake.listeners.bgaPick, undefined, '遗留监听仍在，下一次普通选中会误触发拾取');
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未打开');
  });

  await test('actions.cancelPick：摘监听 + phase 复位 + toast「已取消选择器件」', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaRequestPick();
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.strictEqual(ctx.bgaInstallActions().cancelPick, ctx.bgaCancelPickFromUi, 'actions.cancelPick 没装上');
    ctx.bgaInstallActions().cancelPick();
    await settle();
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.phase, 'idle');
    assert.strictEqual(fake.listeners.bgaPick, undefined, '监听没摘');
    assert.ok(fake.calls.removed.indexOf('bgaPick') >= 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已取消选择器件');
    assert.strictEqual(last.type, 'info');
  });

  await test('取消后迟到的拾取结果被丢弃：不载入、不报错', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1' }]
    });
    ctx.bgaRequestPick();
    await settle();
    const late = fake.listeners.bgaPick;   // 选中事件已触发，读选中集的 promise 还没回来
    assert.strictEqual(typeof late, 'function');
    late();
    ctx.bgaInstallActions().cancelPick();   // 同一拍里用户右键取消
    await settle();
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.component, null, '迟到的结果被载入了');
    assert.strictEqual(st.error, null, '迟到的结果报了错');
    assert.strictEqual(st.phase, 'idle');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已取消选择器件');
  });

  await test('焊盘 pad 数组形态 [ELLIPSE, dia, dia]：半径 > 0 且保留 width/height 字段', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: [{
        padNumber: 'A1',
        x: 1000,
        y: 2000,
        net: 'GND',
        pad: ['ELLIPSE', PAD_MIL, PAD_MIL]
      }]
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const pad = fake.eda.__bgaFanout.pads[0];
    assert.ok(pad.r > 0, 'r 仍为 0，矩形/数组焊盘的间距校验会被静默跳过');
    assert.ok(Math.abs(pad.r - (PAD_MIL * MIL2MM) / 2) < 1e-12, 'r=' + pad.r);
    assert.strictEqual(typeof pad.width, 'number');
    assert.strictEqual(typeof pad.height, 'number');
    assert.strictEqual(pad.number, 'A1');
    assert.strictEqual(pad.net, 'GND');
  });

  await test('矩形焊盘无 diameter：r 回退到 mm(width)/2，width/height 进 mm', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: [{
        padNumber: 'B2',
        x: 500,
        y: 600,
        net: 'SIG',
        width: 31.496,
        height: 15.748
      }]
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const pad = fake.eda.__bgaFanout.pads[0];
    assert.ok(Math.abs(pad.r - (31.496 * MIL2MM) / 2) < 1e-12, 'r=' + pad.r);
    assert.ok(Math.abs(pad.width - 31.496 * MIL2MM) < 1e-12, 'width=' + pad.width);
    assert.ok(Math.abs(pad.height - 15.748 * MIL2MM) < 1e-12, 'height=' + pad.height);
  });


  // 回归（Task 5 fix2）：先成功拾取 A，再拾取 B 时读焊盘失败。
  // 旧实现先写 st.component，失败时 bgaPickFailed -> bgaCancelPick 见到 component
  // 就把 phase 落成 'loaded'，于是 U2 的名字配上 U1 的 pads / array 且界面显示"已加载"。
  await test('重拾失败不得污染上一次成功的器件状态（component/pads/array 必须同源）', async function () {
    const padsA = [];
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        padsA.push({
          padNumber: 'A' + (r * 7 + c),
          x: 3000 + c * PITCH_MIL,
          y: 4000 + r * PITCH_MIL,
          diameter: PAD_MIL,
          net: 'SIG_A'
        });
      }
    }
    const cfg = {
      frame: 'show',
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_A' }],
      byId: {
        comp_A: { designator: 'U1', xMil: 5000, yMil: 6000, rotation: 0, pins: padsA },
        comp_B: { designator: 'U2', xMil: 7000, yMil: 8000, rotation: 90, pinsReject: true }
      }
    };
    const { ctx, fake } = load(cfg);

    ctx.bgaRequestPick();
    await settle();
    await fake.firePick();
    await settle();

    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.phase, 'loaded');
    assert.strictEqual(st.component.designator, 'U1');
    assert.strictEqual(st.pads.length, 49);
    assert.strictEqual(st.array.ok, true);
    const arrayBefore = JSON.stringify(st.array);

    // 第二次拾取：器件本身读得到（U2），焊盘读失败
    cfg.prims = [{ primitiveType: 'Component', primitiveId: 'comp_B' }];
    ctx.bgaRequestPick();
    await settle();
    await fake.firePick();
    await settle();

    assert.strictEqual(fake.calls.pinsFor, 'comp_B', '第二次拾取没有真的去读 B 的焊盘');
    // 三字段同源：名字还是 A 的，焊盘/阵列也必须还是 A 的（否则 Task 7 会写错板）
    assert.strictEqual(st.component.designator, 'U1', '失败的重拾换了 designator，却留着 A 的 pads');
    assert.strictEqual(st.component.primitiveId, 'comp_A');
    assert.strictEqual(st.component.xMil, 5000);
    assert.strictEqual(st.pads.length, 49);
    assert.strictEqual(st.pads[0].number, 'A0');
    assert.ok(st.pads.every(function (p) { return /^A\d+$/.test(p.number); }), '焊盘已不是 A 的');
    assert.strictEqual(JSON.stringify(st.array), arrayBefore, 'array 与 pads 不再同源');
    // 失败仍要收口：不停在 picking，原因落一条 error
    assert.notStrictEqual(st.phase, 'picking');
    assert.strictEqual(st.phase, 'loaded');
    assert.ok(typeof st.error === 'string' && st.error.indexOf('pins read failed') >= 0, st.error);
    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(errs));
  });

  // 回归（Task 5 fix2）：平台在 getAllSelectedPrimitives 上同步抛时，监听已摘、
  // 旧实现让异常直接冒进事件分发器，且 phase 永远停在 'picking'。
  await test('getAllSelectedPrimitives 同步抛：不冒到事件分发器，不停在 picking，只报一条 error', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      selectThrows: true,
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1' }]
    });
    ctx.bgaRequestPick();
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.strictEqual(fake.listeners.bgaPick, ctx.bgaOnCanvasPick);

    assert.doesNotThrow(function () { fake.firePick(); }, '同步抛冒进了平台的事件分发器');
    await settle();

    const st = fake.eda.__bgaFanout;
    assert.notStrictEqual(st.phase, 'picking', '监听已摘但 phase 仍是 picking，悬空态');
    assert.strictEqual(st.phase, 'idle');
    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(errs));
    assert.ok(errs[0].msg.indexOf('读取选中对象失败') === 0, errs[0].msg);
    assert.ok(errs[0].msg.indexOf('select read failed') >= 0, errs[0].msg);
    assert.ok(typeof st.error === 'string' && st.error.indexOf('select read failed') >= 0, st.error);
    assert.ok(fake.calls.iframe.some(function (c) { return c[0] === 'show'; }), '窗口未重开');
    assert.strictEqual(fake.listeners.bgaPick, undefined);
  });

  await test('可重入：整个文件连续执行两次不抛，顶层仍无副作用', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    assert.strictEqual(fake.eda.__bgaFanout, undefined);
    assert.doesNotThrow(function () {
      vm.runInContext(bundle.text, ctx, { filename: 'index.js' });
    });
    assert.strictEqual(fake.eda.__bgaFanout, undefined, '第二次执行后仍不应产生状态');
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await tick();
    assert.strictEqual(fake.calls.iframe[0][0], 'show');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);
  });

  // ================= Task 6：参数面板 / 网络清单 / 预览的沙箱侧 IPC =================
  // iframe 本身没法在这里单测（没有 DOM / window.parent）；这里锁的是它唯一能碰到的
  // 面：eda.__bgaFanout 上的 plan / netClasses / allowedNets，以及 actions 里的四个入口。

  await test('bgaComputePlan：3x3 器件放行全部网络 -> 9 个孔位，conflicts 是数组', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;

    // 生产路径 minPads 恒为 40（v1 只接规则大阵）；3x3 只作为让用例跑得快的小样本。
    // 先按"识别不出方阵就拒绝"的路径断言，再注入 9 球方阵结论，只测 bgaComputePlan 本身。
    assert.strictEqual(st.array.ok, false);
    assert.strictEqual(st.plan, null, '非方阵不得静默降级出计划');
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    assert.strictEqual(st.array.ok, true);

    ctx.bgaComputePlan();
    assert.strictEqual(st.plan.items.length, 9, '9 个信号网络应各出一孔');
    assert.ok(Array.isArray(st.plan.conflicts), 'conflicts 必须是数组');
    assert.strictEqual(st.error, null);

    // 显式把 9 个网络全部放行，结论不变（UI 的"全选"走的正是这条路）
    const all = {};
    st.pads.forEach(function (p) { all[p.net] = true; });
    ctx.bgaSetNets(all);
    assert.strictEqual(st.plan.items.length, 9);
    assert.ok(st.plan.items.every(function (it) { return it.via && it.trace && it.pad; }));
    assert.ok(Math.abs(st.array.pitch - 0.8) < 1e-4);
  });

  await test('bgaComputePlan：不是规则方阵时 plan 为 null 且 error 记录原因（不静默降级）', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, false);
    assert.strictEqual(st.plan, null);
    assert.strictEqual(st.error, 'too-few-pads');
  });

  await test('bgaSetParams({direction:"sw"})：重算计划，第一孔移到焊盘左下', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();

    const before = st.plan.items[0];
    const planBefore = st.plan;
    assert.ok(before.via.x > before.pad.x, 'ne：孔应在焊盘右侧');
    assert.ok(before.via.y > before.pad.y, 'ne：孔应在焊盘上方');

    const revBefore = st.revision;
    ctx.bgaSetParams({ direction: 'sw' });

    assert.notStrictEqual(st.plan, planBefore, '改方向后没有重算计划');
    const after = st.plan.items[0];
    assert.strictEqual(after.number, before.number, '重算后球序变了');
    assert.ok(after.via.x < after.pad.x, 'sw：孔应在焊盘左侧，实际 dx=' + (after.via.x - after.pad.x));
    assert.ok(after.via.y < after.pad.y, 'sw：孔应在焊盘下方，实际 dy=' + (after.via.y - after.pad.y));
    assert.ok(Math.abs((after.pad.x - after.via.x) - st.array.pitch / 2) < 1e-6, '孔偏移应恰为 pitch/2');
    assert.strictEqual(st.params.direction, 'sw');
    // 只传 direction 的部分更新不得顺手把 skip 标志复位（brief 原写法会）
    assert.strictEqual(st.params.skipPower, true);
    assert.strictEqual(st.params.skipNC, true);
    assert.strictEqual(st.revision, revBefore + 1, '改参数必须 bump 让 iframe 重绘');
  });

  await test('bgaSetNets({netA:true})：只扇该网络，其余记入 skipped.deselected', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: makeGridPins(3, {
        netOf: function (row, col) { return (row === 0 && col === 0) ? 'netA' : 'netB_' + row + col; }
      })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();
    assert.strictEqual(st.plan.items.length, 9, '默认清单应放行 9 个信号网络');

    ctx.bgaSetNets({ netA: true });
    // 注意：st.allowedNets 是 vm 里造的对象（原型属另一个 realm），deepStrictEqual 会比原型。
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.allowedNets)), { netA: true });
    assert.strictEqual(st.plan.items.length, 1);
    assert.strictEqual(st.plan.items[0].net, 'netA');
    assert.strictEqual(st.plan.skipped.deselected, 8, '未勾选的球不应混进电源/空网络统计');
    assert.strictEqual(st.plan.skipped.power, 0);
    assert.strictEqual(st.plan.skipped.none, 0);

    // 全不选：allowedNets 是空对象（truthy），geoPlan 按 allowedNets 分支一个不放行
    ctx.bgaSetNets({});
    assert.strictEqual(st.plan.items.length, 0);
  });

  await test('换器件：提交块先清空 st.plan 再重算，新器件不继承旧计划', async function () {
    const pinsA = makeGridPins(7, {
      x0: 1000, y0: 2000, netOf: function (r, c) { return 'A_' + r + '_' + c; }
    });
    const pinsB = makeGridPins(7, {
      x0: 9000, y0: 3000, netOf: function (r, c) { return 'B_' + r + '_' + c; }
    });
    const { ctx, fake } = load({
      frame: 'show',
      byId: {
        comp_A: { designator: 'U1', xMil: 5000, yMil: 6000, rotation: 0, pins: pinsA },
        comp_B: { designator: 'U2', xMil: 7000, yMil: 8000, rotation: 90, pins: pinsB }
      }
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_A' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, true, '7x7=49 球应被识别为方阵');
    const planA = st.plan;
    assert.ok(planA && planA.items.length === 49, '旧器件没有出计划');
    assert.ok(planA.items.every(function (it) { return it.net.indexOf('A_') === 0; }));

    // 在 bgaComputePlan 真正调用 geoPlan 的那一刻抓状态：此时旧计划必须已经被置空。
    const realGeoPlan = ctx.geoPlan;
    let seen = null;
    ctx.geoPlan = function (pads, opts) {
      seen = { plan: st.plan, pads: pads.length, firstNet: pads[0].net, direction: opts.direction };
      return realGeoPlan(pads, opts);
    };
    try {
      await ctx.bgaLoadComponent({ primitiveId: 'comp_B' });
    } finally {
      ctx.geoPlan = realGeoPlan;
    }

    assert.ok(seen, '换器件后没有重算计划');
    assert.strictEqual(seen.plan, null, '重算前 st.plan 未置空，新器件会继承上一颗的计划');
    assert.strictEqual(seen.pads, 49);
    assert.strictEqual(seen.firstNet, 'B_0_0');
    assert.notStrictEqual(st.plan, planA);
    assert.ok(st.plan.items.every(function (it) { return it.net.indexOf('B_') === 0; }), '计划网络仍属旧器件');
    // 几何也必须来自新器件：B 的第一个球在 x=9000 mil
    assert.ok(Math.abs(st.plan.items[0].pad.x - 9000 * MIL2MM) < 1e-6,
      'plan 几何仍是旧器件的坐标');
    // 网络清单同样随器件重置
    assert.strictEqual(st.allowedNets['B_0_0'], true);
    assert.strictEqual(st.allowedNets['A_0_0'], undefined);
  });

  await test('bgaHighlightNets：无计划只 warn 不抛；有计划每个网络高亮一次', async function () {
    const empty = load({ frame: 'show' });
    assert.doesNotThrow(function () { empty.ctx.bgaHighlightNets(); });
    const warns = empty.fake.calls.toasts.filter(function (t) { return t.type === 'warn'; });
    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].msg.indexOf('没有勾选任何网络') >= 0, warns[0].msg);
    assert.strictEqual(empty.fake.calls.highlighted.length, 0);

    const { ctx, fake } = load({
      frame: 'show',
      pins: makeGridPins(3, { netOf: function (row) { return 'N' + row; } })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();
    assert.strictEqual(st.plan.items.length, 9);

    ctx.bgaHighlightNets();
    assert.deepStrictEqual(fake.calls.highlighted.slice().sort(), ['N0', 'N1', 'N2'],
      '同一网络重复出现只能高亮一次');
    const infos = fake.calls.toasts.filter(function (t) { return t.type === 'info'; });
    assert.strictEqual(infos.length, 1);
    assert.ok(infos[0].msg.indexOf('3') >= 0, infos[0].msg);
  });

  await test('bgaHighlightNets：客户端没有 pcb_Net 时转为 warn；单个网络抛异常不影响其余', async function () {
    const noApi = load({ frame: 'show', noNetApi: true });
    await noApi.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st1 = noApi.fake.eda.__bgaFanout;
    st1.array = noApi.ctx.geoDetectArray(st1.pads, { minPads: 9 });
    noApi.ctx.bgaComputePlan();
    assert.doesNotThrow(function () { noApi.ctx.bgaHighlightNets(); });
    const w1 = noApi.fake.calls.toasts.filter(function (t) { return t.type === 'warn'; });
    assert.strictEqual(w1.length, 1);
    assert.ok(w1[0].msg.indexOf('不支持网络高亮') >= 0, w1[0].msg);

    const throws = load({
      frame: 'show',
      highlightThrows: true,
      pins: makeGridPins(3, { netOf: function (row) { return 'N' + row; } })
    });
    await throws.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st2 = throws.fake.eda.__bgaFanout;
    st2.array = throws.ctx.geoDetectArray(st2.pads, { minPads: 9 });
    throws.ctx.bgaComputePlan();
    assert.doesNotThrow(function () { throws.ctx.bgaHighlightNets(); });
    assert.strictEqual(throws.fake.calls.highlighted.length, 3, '一个网络抛异常不该中断其余');
  });

  await test('bgaInstallActions：四个入口都是函数，且 actions.setParams 能改到状态', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();
    assert.strictEqual(st.actions, undefined, '未开窗就不该提前挂 actions');

    const actions = ctx.bgaInstallActions();
    assert.strictEqual(st.actions, actions);
    ['pick', 'setParams', 'setNets', 'highlight'].forEach(function (k) {
      assert.strictEqual(typeof actions[k], 'function', 'actions.' + k + ' 不是函数');
    });
    // 这些入口必须指向真正的沙箱函数（iframe 只能拿到引用，拿不到顶层名）
    assert.strictEqual(actions.pick, ctx.bgaRequestPick);
    assert.strictEqual(actions.highlight, ctx.bgaHighlightNets);
    assert.strictEqual(actions.setNets, ctx.bgaSetNets);

    actions.setParams({ viaDiameter: 0.5, trackWidth: 0.2 });
    assert.strictEqual(st.params.viaDiameter, 0.5);
    assert.strictEqual(st.params.trackWidth, 0.2);
    assert.ok(st.plan.items.every(function (it) { return Math.abs(it.via.r - 0.25) < 1e-9; }),
      '改盘径后计划里的 via.r 没跟着变');

    actions.setNets({ SIG_0_0: true });
    assert.strictEqual(st.plan.items.length, 1);

    // 换器件后 actions 仍然可用（状态挂在 eda 上，不随文件重入丢失）
    actions.setParams({ direction: 'nw' });
    assert.strictEqual(st.params.direction, 'nw');
  });

  await test('openFanoutDialog 安装 actions：弹窗一出现就能拿到 pick/setParams/setNets/highlight', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.openFanoutDialog();
    await settle();
    const st = fake.eda.__bgaFanout;
    assert.ok(st.actions, '开窗后 iframe 拿不到 actions');
    ['pick', 'setParams', 'setNets', 'highlight'].forEach(function (k) {
      assert.strictEqual(typeof st.actions[k], 'function', 'actions.' + k + ' 缺失');
    });
    // 幂等：重复开窗不报错，引用被刷新但行为一致
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();
    assert.strictEqual(typeof st.actions.setParams, 'function');
    assert.strictEqual(fake.calls.toasts.length, 0);
  });

  await test('bgaLoadComponent：生成 netClasses，默认只勾选信号网络', async function () {
    const pins = [
      { padNumber: '1', x: 1000, y: 2000, diameter: PAD_MIL, net: 'GND' },
      { padNumber: '2', x: 1031.496, y: 2000, diameter: PAD_MIL, net: 'VCC_3V3' },
      { padNumber: '3', x: 1062.992, y: 2000, diameter: PAD_MIL, net: 'SIG_A' },
      { padNumber: '4', x: 1094.488, y: 2000, diameter: PAD_MIL, net: '' }
    ];
    const { ctx, fake } = load({ frame: 'show', pins: pins });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.netClasses['GND'], 'ground');
    assert.strictEqual(st.netClasses['VCC_3V3'], 'power');
    assert.strictEqual(st.netClasses['SIG_A'], 'signal');
    assert.strictEqual(st.netClasses[''], 'none');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.allowedNets)), {
      'GND': false, 'VCC_3V3': false, 'SIG_A': true, '': false
    }, '默认勾选应为 signal=true，其余 false');
  });

  // ============ 0.3.2（真机）：两个"跳过"开关必须整组批量生效 ============
  // 真机症状：`跳过电源/地`、`跳过无网络球` 能点、能变，但预览一根都不动。
  // 根因：bgaSetParams 里 `skipChanged && !st.netsDirty` 把开关锁在"用户没动过清单"上，
  // 而一旦动过（bgaSetNets 置 netsDirty），allowedNets 就再也不重建，geoPlan 只看它。
  // 下面每条都先 bgaSetNets 把 netsDirty 立起来，再断言开关仍然整组生效。

  await test('0.3.2 跳过电源/地：netsDirty 之后置 false -> 电源/地整组放行，计划随之变多', async function () {
    const { ctx, fake, st } = await loadMixed();
    // 默认 skipPower/skipNC 都是 true：只剩 4 个信号球
    assert.strictEqual(st.plan.items.length, 4, '默认应只扇 4 个信号球');
    assert.strictEqual(st.allowedNets['GND'], false);
    assert.strictEqual(st.allowedNets['VCC_3V3'], false);
    assert.strictEqual(st.allowedNets[''], false);
    assert.strictEqual(st.allowedNets['SIG_3_0'], true);

    // 用户动过网络清单（旧代码"锁死"的那一步）：清单先维持默认勾选
    ctx.bgaSetNets({
      'GND': false, 'VCC_3V3': false, '': false,
      'SIG_3_0': true, 'SIG_3_1': true, 'SIG_3_2': true, 'SIG_3_3': true
    });
    assert.strictEqual(st.netsDirty, true, 'setNets 应标记清单被手动改过（该字段保留但不再挡开关）');
    assert.strictEqual(st.plan.items.length, 4);

    const revBefore = st.revision;
    const toastBefore = fake.calls.toasts.length;
    ctx.bgaSetParams({ skipPower: false });

    assert.strictEqual(st.allowedNets['GND'], true, '电源/地网络没有被整组放行');
    assert.strictEqual(st.allowedNets['VCC_3V3'], true, '电源网络没有被整组放行');
    assert.strictEqual(st.allowedNets[''], false, '跳过电源/地不该动无网络球');
    assert.strictEqual(st.allowedNets['SIG_3_0'], true, '信号网络被误改了');
    assert.strictEqual(st.netsDirty, true, 'netsDirty 仍保留（只是不再作为开关门禁）');
    assert.strictEqual(st.plan.items.length, 12, '计划应随清单重算：4 信号 + 4 地 + 4 电源');
    assert.strictEqual(st.revision, revBefore + 1, '整组应用后必须 bump 让弹窗重绘');

    const fresh = fake.calls.toasts.slice(toastBefore);
    assert.strictEqual(fresh.length, 1, JSON.stringify(fresh));
    assert.strictEqual(fresh[0].msg, '已按开关重置 2 个电源/地网络');
    assert.strictEqual(fresh[0].type, 'info');
  });

  await test('0.3.2 跳过电源/地：再置 true -> 电源/地整组回到 false（仍然绕过 netsDirty）', async function () {
    const { ctx, fake, st } = await loadMixed();
    ctx.bgaSetNets({
      'GND': true, 'VCC_3V3': true, '': false,
      'SIG_3_0': true, 'SIG_3_1': true, 'SIG_3_2': true, 'SIG_3_3': true
    });
    assert.strictEqual(st.netsDirty, true);
    ctx.bgaSetParams({ skipPower: false });
    assert.strictEqual(st.plan.items.length, 12);

    const revBefore = st.revision;
    ctx.bgaSetParams({ skipPower: true });

    assert.strictEqual(st.allowedNets['GND'], false, '地网络没有被整组关掉');
    assert.strictEqual(st.allowedNets['VCC_3V3'], false, '电源网络没有被整组关掉');
    assert.strictEqual(st.allowedNets['SIG_3_0'], true, '信号网络被误改了');
    assert.strictEqual(st.plan.items.length, 4, '电源/地关掉后应只剩 4 个信号球');
    assert.strictEqual(st.revision, revBefore + 1);
  });

  await test('0.3.2 跳过无网络球：置 false -> "" 网络放行，NC 焊盘进入计划', async function () {
    const { ctx, fake, st } = await loadMixed();
    ctx.bgaSetNets({
      'GND': false, 'VCC_3V3': false, '': false,
      'SIG_3_0': true, 'SIG_3_1': true, 'SIG_3_2': true, 'SIG_3_3': true
    });
    assert.strictEqual(st.netsDirty, true);
    assert.strictEqual(st.plan.items.length, 4);

    const toastBefore = fake.calls.toasts.length;
    ctx.bgaSetParams({ skipNC: false });

    assert.strictEqual(st.allowedNets[''], true, '无网络球没有被整组放行');
    assert.strictEqual(st.allowedNets['GND'], false, '跳过无网络球不该动电源/地');
    assert.strictEqual(st.allowedNets['VCC_3V3'], false);
    const ncItems = st.plan.items.filter(function (it) { return it.net === ''; });
    assert.strictEqual(ncItems.length, 4, '4 个 NC 焊盘应各出一孔，实际 ' + ncItems.length);
    assert.strictEqual(st.plan.items.length, 8, '应为 4 信号 + 4 无网络');

    // 反向：再打开就整组收回（无网络球不能残留成"已勾选"）
    ctx.bgaSetParams({ skipNC: true });
    assert.strictEqual(st.allowedNets[''], false);
    assert.strictEqual(st.plan.items.length, 4);

    const fresh = fake.calls.toasts.slice(toastBefore);
    assert.ok(fresh.some(function (t) { return t.msg.indexOf('已按开关重置 1 个无网络球') === 0; }),
      JSON.stringify(fresh));
  });

  await test('0.3.2 signal 手动勾选不被跳过开关覆盖（连"缺失键视为 false"也一并锁住）', async function () {
    const { ctx, st } = await loadMixed();
    // 手动取消 SIG_3_0、保留其余信号；SIG_3_2 干脆不出现在清单里（视为未勾选）
    ctx.bgaSetNets({
      'GND': false, 'VCC_3V3': false, '': false,
      'SIG_3_0': false, 'SIG_3_1': true, 'SIG_3_3': true
    });
    assert.strictEqual(st.netsDirty, true);

    ctx.bgaSetParams({ skipPower: false });
    assert.strictEqual(st.allowedNets['SIG_3_0'], false, '信号网络的手动取消勾选被开关冲掉了');
    assert.strictEqual(st.allowedNets['SIG_3_1'], true, '没动过的信号网络被误改');
    assert.strictEqual(st.allowedNets['SIG_3_2'], false, '缺失的信号键应按 false 处理');

    ctx.bgaSetParams({ skipPower: true });
    assert.strictEqual(st.allowedNets['SIG_3_0'], false, '开关来回一次后信号手动选择丢了');
    assert.strictEqual(st.allowedNets['SIG_3_1'], true);
    assert.strictEqual(st.allowedNets['GND'], false);

    // 无网络球同理：手动勾选在 skipNC 不变时不被别的开关波及
    ctx.bgaSetParams({ skipNC: false });
    assert.strictEqual(st.allowedNets[''], true);
    ctx.bgaSetParams({ skipPower: false });   // 只动电源/地
    assert.strictEqual(st.allowedNets['SIG_3_0'], false, '电源/地开关不该重排信号');
    assert.strictEqual(st.allowedNets[''], true, '电源/地开关不该动无网络球');
  });

  await test('0.3.2 bgaApplyGroupOverride：纯函数（不改入参、返回新 map），signal 原样保留', function () {
    const { ctx } = load();
    const allowed = { 'SIG_A': true, 'GND': false, 'VCC': true, '': true, 'OLD': false };
    const classes = { 'SIG_A': 'signal', 'GND': 'ground', 'VCC': 'power', '': 'none' };
    const out = ctx.bgaApplyGroupOverride(allowed, classes, { skipPower: true, skipNC: true });

    assert.notStrictEqual(out, allowed, '必须返回新的 map，不能原地改');
    // 入参一个字节都不许动（调用方可能还拿着旧清单）
    assert.strictEqual(allowed['VCC'], true, '入参被改了');
    assert.strictEqual(allowed[''], true, '入参被改了');
    assert.strictEqual(allowed['GND'], false);

    assert.strictEqual(out['VCC'], false, 'power 应听 skipPower=true');
    assert.strictEqual(out['GND'], false, 'ground 应听 skipPower=true');
    assert.strictEqual(out[''], false, 'none 应听 skipNC=true');
    assert.strictEqual(out['SIG_A'], true, 'signal 必须原样保留');
    assert.strictEqual(out['OLD'], false, '不在 netClasses 里的历史键应原样保留');

    // 反向 + 缺键：none 缺失一律视为 false；null 入参也不抛
    const out2 = ctx.bgaApplyGroupOverride(null, { 'N': 'none', 'P': 'power' }, { skipNC: false, skipPower: false });
    assert.strictEqual(out2['N'], true);
    assert.strictEqual(out2['P'], true);
    const out3 = ctx.bgaApplyGroupOverride({}, { 'M': 'weird' }, null);
    assert.strictEqual(out3['M'], false, '未知分类按"保留原值"处理，缺失即 false');
    assert.doesNotThrow(function () { ctx.bgaApplyGroupOverride(undefined, undefined, undefined); });
  });

  // ============ 0.1.2 诊断：失败分阶段上报 + 诊断菜单 + 超时兜底 ============
  // 真机症状：✕ 关掉弹窗后再点菜单"完全没反应、一条提示都没有"。本组用例锁的是
  // "下一次真机测试能拿到答案"：失败留下 stage 与 sys_Log 全文，超时不再让链子挂死。

  await test('bgaDiagnose()：最小假 eda 也不抛，sys_Log 里带版本号，不顺手建状态', function () {
    const logs = [];
    const ctx = loadWith({ sys_Log: { add: function (s) { logs.push(String(s)); } } });
    assert.doesNotThrow(function () { ctx.bgaDiagnose(); });
    assert.strictEqual(logs.length, 1, JSON.stringify(logs));
    // 版本号跟着 BGA.version 走：0.2.0 起这里不再硬编码，避免每次升版都要改测试
    assert.ok(logs[0].indexOf(ctx.BGA.version) >= 0, logs[0]);
    assert.ok(logs[0].indexOf('IFrame') >= 0, logs[0]);
    // 只是看一眼：诊断不得把 eda.__bgaFanout 建出来
    assert.strictEqual(ctx.eda.__bgaFanout, undefined, '诊断不该创建状态');
  });

  await test('重开路径最终失败：toast 以 打开窗口失败[reopen] 开头，完整 diag 进 sys_Log', async function () {
    const { ctx, fake } = load({ frame: 'open-reject', closeReturn: true });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();

    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(errs[0].msg.indexOf('打开窗口失败[reopen'), 0, errs[0].msg);
    // 序列要能看出"哪一步返回了什么"：show 未命中、close 成功、两次 open 都被拒
    assert.ok(errs[0].msg.indexOf('show=ok:false') >= 0, errs[0].msg);
    assert.ok(errs[0].msg.indexOf('close=ok:true') >= 0, errs[0].msg);
    assert.ok(errs[0].msg.indexOf('open2=err:open failed') >= 0, errs[0].msg);
    // 完整 JSON 必须落到 sys_Log（toast 会被截断，日志才是证据）
    assert.ok(fake.calls.logs.some(function (s) { return s.indexOf('"fail":"reopen"') >= 0; }),
      JSON.stringify(fake.calls.logs));
    assert.strictEqual(fake.eda.__bgaFanout.diag.fail, 'reopen');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 0);
  });

  await test('showIFrame 返回 true：不产生错误 toast，diag.ok 记为 show', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.openFanoutDialog();
    await settle();
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    const diag = fake.eda.__bgaFanout.diag;
    assert.strictEqual(diag.ok, 'show');
    assert.strictEqual(diag.show, 'ok:true');
    assert.strictEqual(diag.close, null, 'show 命中就不该再 close');
    assert.strictEqual(diag.attempts, 1);
  });

  await test('成功开窗后 bgaDiagnose()：toast 摘要报出已存的 diag，全文进 sys_Log', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.openFanoutDialog();
    await settle();
    const before = fake.calls.toasts.length;

    ctx.bgaDiagnose();
    const added = fake.calls.toasts.slice(before);
    assert.strictEqual(added.length, 1, JSON.stringify(added));
    assert.strictEqual(added[0].type, 'info');
    assert.ok(added[0].msg.indexOf('v' + ctx.BGA.version) >= 0, added[0].msg);
    assert.ok(added[0].msg.indexOf('ok=show') >= 0, '没报出存下的 diag：' + added[0].msg);
    assert.ok(added[0].msg.indexOf('phase=idle') >= 0, added[0].msg);
    assert.ok(added[0].msg.length <= 200, 'toast 超过 200 字：' + added[0].msg.length);
    assert.ok(fake.calls.logs.some(function (s) {
      return s.indexOf('diag=') >= 0 && s.indexOf('"ok":"show"') >= 0;
    }), JSON.stringify(fake.calls.logs));
  });

  // 真机"点菜单毫无反应"：平台 promise 既不 resolve 也不 reject，链子挂死。
  // 兜底必须把 show 判成超时继续往下走（close → 等 300ms → open），并留下 timeout 标记。
  await test('showIFrame 永不 settle：超时兜底接管，仍走 close+open 并记下 timeout', async function () {
    const { ctx, fake } = load({ frame: 'show', showPending: true });
    assert.strictEqual(ctx.BGA.frameTimeout, FRAME_TIMEOUT, '生产超时值变了，测试桩阈值要同步');

    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await settle();
    // 平台没回话时链条挂在"等超时"上，而不是彻底没动静
    assert.strictEqual(fake.calls.timeouts.length, 1, 'showIFrame 前没有挂超时兜底');
    const before = fake.calls.iframe.map(function (c) { return c[0]; });
    assert.deepStrictEqual(before, ['show'], '超时前不该越过 show 继续：' + JSON.stringify(before));

    fake.fireTimeouts();
    await settle(20);

    const kinds = fake.calls.iframe.map(function (c) { return c[0]; });
    assert.deepStrictEqual(kinds, ['show', 'close', 'open'], JSON.stringify(kinds));
    const diag = fake.eda.__bgaFanout.diag;
    assert.strictEqual(diag.show, 'timeout');
    assert.strictEqual(diag.timeout, 'show');
    assert.strictEqual(diag.ok, 'reopen', '超时后重开成功应把 ok 落成 reopen');
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.eda.__bgaFanout.revision, 1);

    // 同一条超时兜底在"最终失败"时也要留下可读结论：stage 带上超时阶段。
    const second = load({ frame: 'open-reject', showPending: true });
    second.ctx.openFanoutDialog();
    await settle();
    second.fake.fireTimeouts();
    await settle(20);
    const errs = second.fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(second.fake.calls.toasts));
    assert.strictEqual(errs[0].msg.indexOf('打开窗口失败[reopen+timeout-show]'), 0, errs[0].msg);
    assert.strictEqual(second.fake.eda.__bgaFanout.diag.ok, 'timeout-show');
    assert.strictEqual(second.fake.eda.__bgaFanout.diag.fail, 'reopen');
    assert.ok(second.fake.calls.logs.some(function (s) { return s.indexOf('"timeout":"show"') >= 0; }),
      JSON.stringify(second.fake.calls.logs));
  });

  // ================= Task 7：写入图元（把扇出真正画到 PCB 上） =================
  // 沙箱侧唯一的"真的动板子"的地方。真机点击"应用"、看孔出现在板上、Ctrl+Z —— 都验证不了，
  // 这里锁的是：写什么、写多少、单位换算一次、冲突门禁、单条失败不中断、分批并行。

  await test('bgaApply：3x3 全放行 -> 恰好 9 个过孔 + 9 段短线，坐标是计划 mm 的 mil 值', async function () {
    const { ctx, fake, st } = await loadPlanned();
    assert.strictEqual(st.plan.items.length, 9);

    await ctx.bgaApply();

    assert.strictEqual(fake.calls.vias.length, 9, '过孔数与计划项数不一致');
    assert.strictEqual(fake.calls.lines.length, 9, '短线段数与计划项数不一致');

    const items = st.plan.items;
    for (let i = 0; i < items.length; i++) {
      // 每个 create 必须拿到"自己那一项"的网络：拿错就是两条腿接在一起
      assert.strictEqual(fake.calls.vias[i].net, items[i].net, '第 ' + i + ' 个过孔的网络错了');
      assert.strictEqual(fake.calls.lines[i].net, items[i].net, '第 ' + i + ' 段短线的网络错了');
      assert.strictEqual(fake.calls.lines[i].layer, 1, 'TOP_LAYER 传的不是 1');
      // 单位只转一次：mm / 0.0254 = mil。漏转（mm 直写）或转两次都会在这里现形。
      assert.ok(Math.abs(fake.calls.vias[i].x - items[i].via.x / MIL2MM) < 1e-9,
        'via.x=' + fake.calls.vias[i].x + ' 期望 ' + (items[i].via.x / MIL2MM));
      assert.ok(Math.abs(fake.calls.vias[i].y - items[i].via.y / MIL2MM) < 1e-9);
      assert.ok(Math.abs(fake.calls.lines[i].x1 - items[i].trace.x1 / MIL2MM) < 1e-9);
      assert.ok(Math.abs(fake.calls.lines[i].y2 - items[i].trace.y2 / MIL2MM) < 1e-9);
    }

    // 绝对值锚点：0.4 mm -> 15.748 mil，0.2 mm -> 7.874 mil，0.15 mm -> 5.9055 mil
    assert.ok(Math.abs(fake.calls.vias[0].dia - 15.748) < 1e-3, 'dia=' + fake.calls.vias[0].dia);
    assert.ok(Math.abs(fake.calls.vias[0].drill - 7.874) < 1e-3, 'drill=' + fake.calls.vias[0].drill);
    assert.ok(Math.abs(fake.calls.lines[0].width - 5.9055) < 1e-3, 'width=' + fake.calls.lines[0].width);
    // 首球焊盘 (1000,2000) mil，ne 方向偏 pitch/2 = 0.4 mm -> 孔在 (1015.748, 2015.748)
    assert.ok(Math.abs(fake.calls.vias[0].x - 1015.748) < 1e-3, 'x=' + fake.calls.vias[0].x);
    assert.ok(Math.abs(fake.calls.vias[0].y - 2015.748) < 1e-3, 'y=' + fake.calls.vias[0].y);

    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg.indexOf('已生成 9 个过孔、9 段短线'), 0, last.msg);
    assert.strictEqual(last.type, 'success', '全成功却报了非 success：' + last.type);
    // 摘要同时落 sys_Log（toast 会被挤掉，日志才是事后证据）
    assert.ok(fake.calls.logs.some(function (s) { return s.indexOf('已生成 9 个过孔、9 段短线') >= 0; }),
      JSON.stringify(fake.calls.logs));
  });

  await test('bgaApply：计划有冲突 -> 默认拒绝写入；允许跳过时只写非冲突项', async function () {
    const { ctx, fake, st } = await loadPlanned();
    // 造真冲突：把一颗外来焊盘正好压在第一个孔的孔位上，再用 geoPlan 重算整份计划。
    const first = st.plan.items[0];
    const allowed = {};
    st.pads.forEach(function (p) { allowed[p.net] = true; });
    const obstacle = { number: 'OBS', x: first.via.x, y: first.via.y, net: 'OTHER', width: 0.5, height: 0.5 };
    // setParams 会整份重算计划（bgaComputePlan 里 obstacles 恒为空），所以封装成可重建，
    // 这样"先证明默认被拦、再经真实 setParams 放行"两段用的是同一份冲突样本。
    const buildConflictedPlan = function () {
      st.plan = ctx.geoPlan(st.pads, {
        pitch: st.array.pitch, direction: 'ne', allowedNets: allowed,
        viaDiameter: 0.4, trackWidth: 0.15, clearance: 0.15,
        obstacles: { pads: [obstacle] }
      });
      return st.plan;
    };
    const badNumbers = {};
    const badNets = {};
    buildConflictedPlan();
    assert.ok(st.plan.conflicts.length >= 1, '构造失败：geoPlan 没有产生冲突');
    st.plan.conflicts.forEach(function (c) { badNumbers[c.number] = true; });
    st.plan.items.forEach(function (it) { if (badNumbers[it.number]) { badNets[it.net] = true; } });

    // 默认 allowSkipConflict=false：一条图元都不许写
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, 0, '有冲突却仍然写过孔了');
    assert.strictEqual(fake.calls.lines.length, 0, '有冲突却仍然写短线了');
    const warn = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(warn.msg.indexOf('存在冲突') >= 0, warn.msg);
    assert.ok(warn.type === 'error' || warn.type === 'warn', '冲突门禁提示类型是 ' + warn.type);

    // 勾选"允许跳过冲突球"：只写非冲突项，冲突球一条都不写。
    // 走真实入口 bgaSetParams（弹窗 change 事件就是它），而不是直接改 st.params：
    // 弹窗的 apply 按钮门禁（blockedByConflict）与 bgaApply 都只认这份 params。
    const expectN = st.plan.items.filter(function (it) { return !badNumbers[it.number]; }).length;
    assert.ok(expectN > 0 && expectN < 9, '构造失败：非冲突项 ' + expectN);
    const revBefore = st.revision;
    ctx.bgaSetParams({ allowSkipConflict: true });
    assert.strictEqual(st.params.allowSkipConflict, true, '开关没有落到 params');
    assert.strictEqual(st.revision, revBefore + 1, '改开关必须 bump，弹窗才会重画 apply 按钮');

    // setParams 重算后人为塞的障碍物没了：把同一份冲突样本装回去再写。
    buildConflictedPlan();
    assert.ok(st.plan.conflicts.length >= 1, '重建后没有冲突了');
    await ctx.bgaApply();

    assert.strictEqual(fake.calls.vias.length, expectN, '写的过孔数 ' + fake.calls.vias.length + ' 期望 ' + expectN);
    assert.strictEqual(fake.calls.lines.length, expectN);
    fake.calls.vias.forEach(function (v) {
      assert.ok(!badNets[v.net], '冲突球的网络被写了：' + v.net);
    });

    // 再关掉：又回到"一条都不写"（门禁确实由这个开关控制，而不是别处残留）
    ctx.bgaSetParams({ allowSkipConflict: false });
    buildConflictedPlan();
    const before = fake.calls.vias.length;
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, before, '关掉开关后仍然写入了');
  });

  await test('bgaApply：单个过孔 create 失败 -> 其余照写，toast 带 失败 K', async function () {
    const { ctx, fake } = await loadPlanned({ viaFailNets: ['SIG_1_1'] });
    await ctx.bgaApply();

    // 9 个都尝试过（失败的也算一次调用）；失败那颗不再拉悬空短线 -> 8 段
    assert.strictEqual(fake.calls.vias.length, 9);
    assert.strictEqual(fake.calls.lines.length, 8, '过孔失败的球不该留下一条悬空短线');
    assert.ok(fake.calls.lines.every(function (l) { return l.net !== 'SIG_1_1'; }));

    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg.indexOf('已生成 8 个过孔、8 段短线'), 0, last.msg);
    assert.ok(last.msg.indexOf('失败 1') >= 0, last.msg);
    assert.strictEqual(last.type, 'warn', '有失败却报了 ' + last.type);
  });

  await test('bgaApply：没有器件（plan 为空）-> 一条图元都不写，只一条 warn', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    assert.doesNotThrow(function () { ctx.bgaApply(); });
    await settle();

    assert.strictEqual(fake.calls.vias.length, 0);
    assert.strictEqual(fake.calls.lines.length, 0);
    assert.strictEqual(fake.calls.toasts.length, 1, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.calls.toasts[0].type, 'warn');
    assert.ok(fake.calls.toasts[0].msg.indexOf('没有可写入') >= 0, fake.calls.toasts[0].msg);
  });

  await test('bgaApply：15 项按 10 一批并行，同时在飞的 create 不超过 10', async function () {
    const { ctx, fake, st } = await loadPlanned({ pins: makeGridPinsRC(3, 5) });
    assert.strictEqual(st.plan.items.length, 15);
    assert.strictEqual(ctx.BGA_WRITE_BATCH, 10, '批大小常量不是 10');
    assert.strictEqual(ctx.BGA_TOP_LAYER, 1, '层常量不是 1');

    await ctx.bgaApply();

    assert.strictEqual(fake.calls.vias.length, 15);
    assert.strictEqual(fake.calls.lines.length, 15);
    // 峰值 = 10：既证明分批上限生效，也证明批内是真并行（不是一条条 await）
    assert.ok(fake.viaPeak.max <= 10, '并发峰值 ' + fake.viaPeak.max + ' 超过 10，批次上限失效');
    assert.strictEqual(fake.viaPeak.max, 10, '并发峰值 ' + fake.viaPeak.max + '：批内被串行化了');
  });

  await test('bgaInstallActions：actions.apply 已安装且指向 bgaApply，其余入口不变', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(typeof actions.apply, 'function', 'actions.apply 不是函数');
    assert.strictEqual(actions.apply, ctx.bgaApply);
    ['pick', 'setParams', 'setNets', 'highlight', 'cancelPick'].forEach(function (k) {
      assert.strictEqual(typeof actions[k], 'function', 'actions.' + k + ' 丢了');
    });
    // 开窗路径装的是同一份 actions：iframe 一出现就能点"应用"
    ctx.openFanoutDialog();
    await settle();
    assert.strictEqual(typeof fake.eda.__bgaFanout.actions.apply, 'function');
  });

  // ============ Task 9：自建撤销（平台无事务，380 个图元 = 380 次 Ctrl+Z） ============
  // 平台没有命令组 API：apply 写出的每个图元都是独立 undo 步骤。扩展只能记住
  // "这一次写了哪些图元"，再各用一次批量 delete 撤掉。

  await test('bgaApply 记录本次写出的图元 id：3x3 -> 9 个过孔 id + 9 个短线 id', async function () {
    const { ctx, fake, st } = await loadPlanned();
    await ctx.bgaApply();

    assert.ok(st.lastApply, '写入成功后没有记录撤销清单');
    assert.strictEqual(st.lastApply.vias.length, 9, '过孔 id 数 ' + st.lastApply.vias.length);
    assert.strictEqual(st.lastApply.lines.length, 9, '短线 id 数 ' + st.lastApply.lines.length);
    assert.strictEqual(st.lastApply.count, 18, 'count 应为过孔 + 短线总数');
    assert.strictEqual(typeof st.lastApply.at, 'number', 'at 不是时间戳');
    assert.strictEqual(ctx.BGA_MAX_UNDO_IDS, 5000, '撤销 id 上限常量不是 5000');

    // 假 create 返回 { id }：走的是字段回退分支。
    assert.deepStrictEqual([...st.lastApply.vias],
      ['via1', 'via2', 'via3', 'via4', 'via5', 'via6', 'via7', 'via8', 'via9']);
    assert.deepStrictEqual([...st.lastApply.lines],
      ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8', 'line9']);

    // 真机 create resolve 的是 primitive 对象：getState_PrimitiveId() 优先于字段。
    assert.strictEqual(ctx.bgaPrimitiveId({ getState_PrimitiveId: function () { return 'P1'; }, id: 'x' }), 'P1');
    assert.strictEqual(ctx.bgaPrimitiveId({ primitiveId: 'P2', id: 'x' }), 'P2');
    assert.strictEqual(ctx.bgaPrimitiveId({ id: 'P3' }), 'P3');
    assert.strictEqual(ctx.bgaPrimitiveId(null), null);
    assert.strictEqual(ctx.bgaPrimitiveId({}), null);
    assert.strictEqual(fake.calls.toasts[fake.calls.toasts.length - 1].type, 'success');
  });

  await test('bgaUndoLastApply：过孔/短线各一次批量 delete，随后清空 lastApply', async function () {
    const { ctx, fake, st } = await loadPlanned();
    await ctx.bgaApply();
    const viaIds = [...st.lastApply.vias];
    const lineIds = [...st.lastApply.lines];
    const revBefore = st.revision;

    await ctx.bgaUndoLastApply();
    await settle();

    assert.strictEqual(fake.calls.viaDeletes.length, 1, '过孔 delete 调用次数不是 1（逐条删会回到 380 次）');
    assert.strictEqual(fake.calls.lineDeletes.length, 1, '短线 delete 调用次数不是 1');
    assert.deepStrictEqual([...fake.calls.viaDeletes[0]], viaIds, '过孔 id 数组没有原样传给 delete');
    assert.deepStrictEqual([...fake.calls.lineDeletes[0]], lineIds, '短线 id 数组没有原样传给 delete');
    assert.strictEqual(st.lastApply, null, '撤销成功后 lastApply 未清空');
    assert.strictEqual(st.revision, revBefore + 1, '撤销后没有 bump，撤销按钮不会变灰');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已撤销 9 个过孔、9 段短线', last.msg);
    assert.strictEqual(last.type, 'success', '全成功却报了 ' + last.type);
  });

  await test('bgaUndoLastApply：没有 lastApply（或 id 全空）-> 不调 delete，只一条 info', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    await ctx.bgaUndoLastApply();
    await settle();

    assert.strictEqual(fake.calls.viaDeletes.length, 0, '没有可撤销的扇出却调了过孔 delete');
    assert.strictEqual(fake.calls.lineDeletes.length, 0, '没有可撤销的扇出却调了短线 delete');
    assert.strictEqual(fake.calls.toasts.length, 1, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.calls.toasts[0].msg, '没有可撤销的扇出');
    assert.strictEqual(fake.calls.toasts[0].type, 'info');

    // 空清单（上一次撤销只剩空数组）同样不能调 delete。
    fake.eda.__bgaFanout.lastApply = { vias: [], lines: [], at: 1, count: 0 };
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(fake.calls.viaDeletes.length, 0);
    assert.strictEqual(fake.calls.lineDeletes.length, 0);
    assert.strictEqual(fake.calls.toasts.length, 2, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.calls.toasts[1].msg, '没有可撤销的扇出');
  });

  await test('bgaUndoLastApply：短线 delete 失败 -> 保留 lines、清掉 vias，toast 报失败', async function () {
    const { ctx, fake, st } = await loadPlanned({ lineDeleteReject: true });
    await ctx.bgaApply();
    const lineIds = [...st.lastApply.lines];

    await ctx.bgaUndoLastApply();
    await settle();

    assert.strictEqual(fake.calls.viaDeletes.length, 1);
    assert.strictEqual(fake.calls.lineDeletes.length, 1);
    assert.ok(st.lastApply, '部分失败时 lastApply 被整个清空了（失败的图元再也撤不掉）');
    assert.deepStrictEqual([...st.lastApply.vias], [], '已删掉的过孔 id 还留着，重试会重复删除');
    assert.deepStrictEqual([...st.lastApply.lines], lineIds, '失败的短线 id 没保留');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('失败 9') >= 0, last.msg);
    assert.strictEqual(last.type, 'warn', '部分失败却报了 ' + last.type);
  });

  await test('bgaInstallActions：安装 actions.undoLast 并指向 bgaUndoLastApply', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(typeof actions.undoLast, 'function', 'actions.undoLast 不是函数');
    assert.strictEqual(actions.undoLast, ctx.bgaUndoLastApply);

    // 开窗路径装的是同一份 actions：弹窗只能通过它拿到撤销入口
    ctx.openFanoutDialog();
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.actions.undoLast, ctx.bgaUndoLastApply);
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
  });

  // ============ Task 10：设计规则（过孔）============
  // 真机：0.8mm pitch 板扇出后 DRC 报"过孔外径 15.7mil 应 ≥ 19.7mil"，下限来自
  // viaSize 规则的 minRadius（半径，mil）。规则 0.5mm 与对角狗骨几何上限 0.441mm
  // 物理不兼容，只能由用户显式把下限降下来（扩展绝不自动改规则）。

  await test('bgaReadViaRule：深搜到 RULE/RADIUS/viaSize，半径×2 换算成 mm 直径', function () {
    const cfg = { frame: 'show', ruleConfig: makeRuleConfig() };
    const { ctx, fake } = load(cfg);
    const rule = ctx.bgaReadViaRule();

    assert.strictEqual(rule.ok, true);
    // 9.8425 mil 是**半径**：×2×0.0254 = 0.5 mm 直径（规则里存的是 4 位小数，故容差 1e-5）
    assert.ok(Math.abs(rule.minDiaMm - 0.5) < 1e-5, 'minDiaMm=' + rule.minDiaMm);
    assert.ok(Math.abs(rule.minHoleMm - 0.3) < 1e-5, 'minHoleMm=' + rule.minHoleMm);
    assert.ok(Math.abs(rule.maxDiaMm - 393.7 * 2 * MIL2MM) < 1e-9, 'maxDiaMm=' + rule.maxDiaMm);
    assert.ok(Math.abs(rule.maxHoleMm - 248 * 2 * MIL2MM) < 1e-9, 'maxHoleMm=' + rule.maxHoleMm);
    // path 要说清命中在哪条规则上（报告里直接抄这一行）
    assert.strictEqual(rule.path, 'RULE/RADIUS/viaSize.ruleContext', 'path=' + rule.path);
    // 根配置对象留在 ruleRoot 上，写回时用的是同一份结构
    const st = fake.eda.__bgaFanout;
    assert.ok(st.ruleRoot && st.ruleRoot['RULE/RADIUS/viaSize'], 'ruleRoot 没留住根配置对象');
    assert.strictEqual(fake.calls.toasts.length, 0, '只读规则不该弹提示');
  });

  await test('bgaReadViaRule：没有 viaSize 节点 / 接口缺失 / 同步抛 -> ok=false 且不抛', function () {
    const noNode = load({ frame: 'show', ruleConfig: { 'RULE/RADIUS/trackWidth': { ruleContext: { minWidth: 0.1 } } } });
    let rule;
    assert.doesNotThrow(function () { rule = noNode.ctx.bgaReadViaRule(); });
    assert.strictEqual(rule.ok, false);
    assert.strictEqual(noNode.fake.eda.__bgaFanout.ruleRoot, null, '读不到规则却留下了 ruleRoot');
    assert.strictEqual(noNode.fake.calls.toasts.length, 0, JSON.stringify(noNode.fake.calls.toasts));

    // 字符串型 minRadius 不算"数值型"：规则形状变了也不能把 '9.8' 当数字算
    const strNode = load({
      frame: 'show',
      ruleConfig: { 'RULE/RADIUS/viaSize': { ruleContext: { minRadius: '9.8', minInner: '5.9' } } }
    });
    assert.strictEqual(strNode.ctx.bgaReadViaRule().ok, false);

    // 平台整体缺失 pcb_Drc / get 同步抛：都必须收口成 ok=false
    assert.strictEqual(load({ frame: 'show', noDrcApi: true }).ctx.bgaReadViaRule().ok, false);
    assert.strictEqual(load({ frame: 'show', ruleGetThrows: true }).ctx.bgaReadViaRule().ok, false);
  });

  await test('bgaLowerRuleToParams：0.4/0.2 把 minRadius/minInner 降到 7.874/3.937，只写一次', async function () {
    const cfg = { frame: 'show', pins: makeGridPins(3), ruleConfig: makeRuleConfig() };
    const { ctx, fake } = load(cfg);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    // 弹窗只认 actions.lowerRule：没装上按钮永远灰着
    assert.strictEqual(ctx.bgaInstallActions().lowerRule, ctx.bgaLowerRuleToParams, 'actions.lowerRule 没装上');
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();

    // 规则下限 0.5mm > 本板几何上限 0.441mm：界面该报冲突
    assert.ok(Math.abs(st.ruleCheck.ceilingMm - 0.44137) < 1e-4, 'ceilingMm=' + st.ruleCheck.ceilingMm);
    assert.strictEqual(st.ruleCheck.conflict, true);
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.strictEqual(st.params.viaDrill, 0.2);

    const res = ctx.bgaLowerRuleToParams();
    assert.strictEqual(fake.calls.ruleWrites.length, 1, 'overwrite 调用次数 ' + fake.calls.ruleWrites.length);
    const written = fake.calls.ruleWrites[0];
    const rc = written['RULE/RADIUS/viaSize'].ruleContext;
    assert.ok(Math.abs(rc.minRadius - 0.4 / 0.0254 / 2) < 1e-9, 'minRadius=' + rc.minRadius);
    assert.ok(Math.abs(rc.minInner - 0.2 / 0.0254 / 2) < 1e-9, 'minInner=' + rc.minInner);
    // 默认值 12.0079 / 6.0039 都高于新下限：一个都不许动
    assert.strictEqual(rc.defRadius, 12.0079, 'defRadius 被无谓改动了');
    assert.strictEqual(rc.defInner, 6.0039, 'defInner 被无谓改动了');

    // 写成功后以平台回读为准：界面上的数字就是新下限，冲突随之消失
    assert.strictEqual(res.ok, true);
    assert.ok(Math.abs(res.minDiaMm - 0.4) < 1e-9, 'res.minDiaMm=' + res.minDiaMm);
    assert.ok(Math.abs(res.minHoleMm - 0.2) < 1e-9, 'res.minHoleMm=' + res.minHoleMm);
    assert.strictEqual(st.ruleCheck.conflict, false, '降下限后仍报冲突');
    const toast = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(toast.msg, '规则已更新：最小盘径 0.4 mm / 最小孔径 0.2 mm，请重跑 DRC', toast.msg);
    assert.strictEqual(toast.type, 'success');

    // 默认值低于新下限时必须抬到下限（默认值不得低于最小值）
    const low = { frame: 'show', ruleConfig: makeRuleConfig({ defRadius: 5, defInner: 1 }) };
    const second = load(low);
    second.ctx.bgaReadViaRule();
    second.ctx.bgaLowerRuleToParams();
    const rc2 = second.fake.calls.ruleWrites[0]['RULE/RADIUS/viaSize'].ruleContext;
    assert.ok(Math.abs(rc2.defRadius - rc2.minRadius) < 1e-12, 'defRadius=' + rc2.defRadius);
    assert.ok(Math.abs(rc2.defInner - rc2.minInner) < 1e-12, 'defInner=' + rc2.defInner);
    assert.ok(rc2.defRadius >= rc2.minRadius, '默认值仍低于最小盘径');
  });

  await test('bgaLowerRuleToParams：规则已经低于当前参数 -> 不写，只一条 info', function () {
    const cfg = { frame: 'show', ruleConfig: makeRuleConfig({ minRadius: 6, minInner: 3 }) };
    const { ctx, fake } = load(cfg);
    ctx.bgaReadViaRule();
    ctx.bgaLowerRuleToParams();

    assert.strictEqual(fake.calls.ruleWrites.length, 0, '规则已满足却仍写入（只降不升）');
    assert.strictEqual(fake.calls.toasts.length, 1, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.calls.toasts[0].msg, '规则下限已满足，无需修改');
    assert.strictEqual(fake.calls.toasts[0].type, 'info');
    // 规则值原样不动（0.4mm -> 7.874mil 反而更大，不许升上去）
    const rc = fake.eda.__bgaFanout.ruleRoot['RULE/RADIUS/viaSize'].ruleContext;
    assert.strictEqual(rc.minRadius, 6);
    assert.strictEqual(rc.minInner, 3);
  });

  await test('bgaLowerRuleToParams：读不到规则 -> error 且不写；写失败 -> 重读平台的旧值', function () {
    // 1) 配置里没有 viaSize 节点：只报错，一个字都不写
    const noNode = load({ frame: 'show', ruleConfig: { 'RULE/RADIUS/trackWidth': { ruleContext: {} } } });
    noNode.ctx.bgaReadViaRule();
    assert.doesNotThrow(function () { noNode.ctx.bgaLowerRuleToParams(); });
    assert.strictEqual(noNode.fake.calls.ruleWrites.length, 0, '读不到规则却写了');
    const errs = noNode.fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(noNode.fake.calls.toasts));
    assert.ok(errs[0].msg.indexOf('读不到过孔规则') === 0, errs[0].msg);

    // 2) 平台拒绝写入：error toast + 重读，界面显示平台里没变的旧值（不谎报已改）
    const cfg = { frame: 'show', ruleConfig: makeRuleConfig(), ruleWriteThrows: true };
    const { ctx, fake } = load(cfg);
    ctx.bgaReadViaRule();
    ctx.bgaLowerRuleToParams();
    assert.strictEqual(fake.calls.ruleWrites.length, 1, '没有真的尝试写入');
    const werrs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(werrs.length, 1, JSON.stringify(fake.calls.toasts));
    assert.ok(werrs[0].msg.indexOf('修改规则失败') === 0, werrs[0].msg);
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.viaRule.ok, true, '写失败后没有重读');
    assert.ok(Math.abs(st.viaRule.minDiaMm - 0.5) < 1e-5,
      '写失败后应显示平台里的旧值 0.5mm，实际 ' + st.viaRule.minDiaMm);
  });

  // ============ Task 11（0.2.5）：顶栏折叠；0.3.7 起去掉原生 minimize ============
  // 折叠要动的是"窗口高度"，而 iframe 改不了自己的窗口：只能回调沙箱的 actions.resize，
  // 由沙箱走 eda.sys_IFrame.modifyIFrame(id, { height })。这里锁四件事：
  // 1) 原生最小化关掉且不再传 minimizeStyle（0.3.7：它会把蓝顶栏和「撤销」一起收走）；
  // 2) resize 入口装上了并指向 bgaResizeFrame；
  // 3) 改高度真的传了期望值（含取整与 [40,1200] 夹取）；4) 旧客户端/平台拒绝都不抛。

  await test('openIFrame props：minimizeButton=false 且不再传 minimizeStyle（收起只走自己的按钮）', async function () {
    const { ctx, fake } = load({ frame: 'open' });
    ctx.openFanoutDialog();
    await settle();
    const open = fake.calls.iframe.filter(function (c) { return c[0] === 'open'; })[0];
    assert.ok(open, 'openIFrame 未被调用');
    const props = open[5] || {};
    // 客户端的 minimizeStyle:'collapsed' 会把整个对话框收成它自己的标题栏，
    // 蓝顶栏与常驻的「撤销」一起消失 —— 必须显式关掉，且不能留 minimizeStyle。
    assert.strictEqual(props.minimizeButton, false, 'props.minimizeButton 不是 false');
    assert.ok(!('minimizeStyle' in props), 'props 里还留着 minimizeStyle=' + props.minimizeStyle);
    // 原生的标题栏按钮可以关，但标题不能丢（真机上标题是唯一的窗口标识）
    assert.strictEqual(props.title, 'BGA 自动扇出', 'props.title 被弄丢了');
  });

  await test('bgaInstallActions：actions.resize 已安装且指向 bgaResizeFrame', function () {
    const { ctx } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(typeof actions.resize, 'function', 'actions.resize 不是函数');
    assert.strictEqual(actions.resize, ctx.bgaResizeFrame, 'actions.resize 没指向 bgaResizeFrame');
  });

  await test('actions.resize({height:56})：modifyIFrame 恰好一次，(id, {height:56})', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    await actions.resize({ height: 56 });
    assert.strictEqual(fake.calls.frameMods.length, 1, JSON.stringify(fake.calls.frameMods));
    assert.strictEqual(fake.calls.frameMods[0].id, 'bgaFanout', '改的不是我们自己的窗口');
    // opts 是沙箱 realm 里造的对象，deepStrictEqual 会比原型：先过一遍 JSON。
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fake.calls.frameMods[0].opts)), { height: 56 });
  });

  await test('bgaResizeFrame：modifyIFrame 缺失 / 拒绝 / 无高度都不抛，只记日志', async function () {
    // 1) 连 sys_IFrame 都没有（平台整体缺失）：归一化成 false，不冒异常
    const missing = load({ frame: 'none' });
    let p1;
    assert.doesNotThrow(function () { p1 = missing.ctx.bgaResizeFrame({ height: 660 }); });
    assert.strictEqual(await p1, false);

    // 2) 旧客户端没有 modifyIFrame：同样只落 false + 一条日志
    const noApi = load({ frame: 'show', noModifyApi: true });
    let p2;
    assert.doesNotThrow(function () { p2 = noApi.ctx.bgaResizeFrame({ height: 660 }); });
    assert.strictEqual(await p2, false);
    assert.ok(noApi.fake.calls.logs.some(function (s) { return s.indexOf('调整窗口高度失败') >= 0; }),
      JSON.stringify(noApi.fake.calls.logs));

    // 3) 平台拒绝：不抛、不 unhandled rejection，返回 false
    const rejected = load({ frame: 'show', modifyReject: true });
    assert.strictEqual(await rejected.ctx.bgaResizeFrame({ height: 660 }), false);
    // 4) 没给高度：不是"把窗口改成 0 高"，而是明确什么都不做（一次平台调用都不发）
    assert.strictEqual(await rejected.ctx.bgaResizeFrame({}), false);
    assert.strictEqual(rejected.fake.calls.frameMods.length, 1, JSON.stringify(rejected.fake.calls.frameMods));
  });

  await test('openFanoutDialog：show 之前先把窗口改回 660（折叠过的窗口回到全尺寸）', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    assert.strictEqual(ctx.BGA.height, 660, 'BGA.height 变了：iframe 的 OPEN_HEIGHT 要同步');
    ctx.openFanoutDialog();
    await settle();
    const mod = fake.calls.frameMods[0];
    assert.ok(mod, '开窗时没有改窗口高度，折叠过的窗口会一直只剩顶栏');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(mod.opts)), { height: 660 });
    // 顺序：先 resize 再 show（反了就是"打开了却只有一个顶栏"）
    assert.strictEqual(fake.calls.order[0], 'modify', JSON.stringify(fake.calls.order));
    assert.strictEqual(fake.calls.order[1], 'show', JSON.stringify(fake.calls.order));
    assert.strictEqual(fake.calls.toasts.length, 0, JSON.stringify(fake.calls.toasts));
  });

  await test('resize 高度取整并夹在 [40,1200]：5 -> 40，5000 -> 1200，123.6 -> 124', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    await ctx.bgaResizeFrame({ height: 5 });
    await ctx.bgaResizeFrame({ height: 5000 });
    await ctx.bgaResizeFrame({ height: 123.6 });
    const got = fake.calls.frameMods.map(function (m) { return m.opts.height; });
    assert.deepStrictEqual(got, [40, 1200, 124], JSON.stringify(got));
  });

  // ============ Task 12（0.2.6）：盘中孔（via-in-pad / POFV）============
  // 孔心与焊盘同心、不画短线；参数按焊盘尺寸自动收敛（只降不升）。
  // 假 eda 的焊盘是 15.3543 mil = 0.39mm，因此盘中孔盘径上限 = 0.39 − 2×0.05 = 0.29mm，
  // 孔径上限 = 0.29 − 0.1 = 0.19mm。

  await test('bgaApply：盘中孔 -> 只写 9 个过孔、0 段短线，toast 报 0 段短线', async function () {
    const { ctx, fake, st } = await loadPlanned();
    ctx.bgaSetParams({ direction: 'center' });
    assert.strictEqual(st.params.direction, 'center');
    assert.strictEqual(st.plan.items.length, 9);
    assert.ok(st.plan.items.every(function (it) { return it.trace === null; }), '计划里仍有短线');

    await ctx.bgaApply();

    assert.strictEqual(fake.calls.vias.length, 9, '盘中孔仍应每球一个过孔');
    assert.strictEqual(fake.calls.lines.length, 0, '盘中孔不该写短线（孔已直接连在焊盘上）');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg.indexOf('已生成 9 个过孔、0 段短线'), 0, last.msg);
    assert.strictEqual(last.type, 'success', '全成功却报了 ' + last.type);
    // 撤销清单只有过孔 id：跳过短线既不是成功也不算失败
    assert.strictEqual(st.lastApply.vias.length, 9, '过孔 id 数 ' + st.lastApply.vias.length);
    assert.strictEqual(st.lastApply.lines.length, 0, '没有写线却记了 lineId');
  });

  await test('bgaSetParams({direction:"center"})：盘径 0.4 按焊盘 0.39 收敛为 0.29，warning 说明原因', async function () {
    const { ctx, fake, st } = await loadPlanned();
    assert.strictEqual(st.warning, null, '狗骨模式不该有 warning');

    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4 });

    assert.strictEqual(st.params.viaDiameter, 0.29, '盘径没收敛到 0.39 − 2×0.05');
    assert.ok(typeof st.warning === 'string' && st.warning.indexOf('收敛') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('0.4') >= 0 && st.warning.indexOf('0.29') >= 0, st.warning);
    // 工艺说明永远在（收敛提示不能把它挤掉）
    assert.ok(st.warning.indexOf('POFV') >= 0, st.warning);
    // 计划必须按收敛后的盘径算：r = 0.29/2，否则预览与写入对不上
    assert.ok(Math.abs(st.plan.items[0].via.r - 0.145) < 1e-9, 'via.r=' + st.plan.items[0].via.r);
  });

  await test('盘中孔：孔径 0.35 一并收敛到 0.19（= 盘径上限 0.29 − 0.1）', async function () {
    const { ctx, fake, st } = await loadPlanned();
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4, viaDrill: 0.35 });

    assert.strictEqual(st.params.viaDiameter, 0.29);
    assert.strictEqual(st.params.viaDrill, 0.19, '孔径=' + st.params.viaDrill);
    // 两处收敛都要说出来，不能只报第一处
    assert.ok(st.warning.indexOf('盘径') >= 0, st.warning);
    assert.ok(st.warning.indexOf('孔径') >= 0, st.warning);
    assert.ok(st.warning.indexOf('收敛') >= 0, st.warning);
  });

  await test('盘中孔：参数本就合规（0.28/0.15）-> 一个都不改，warning 不提收敛', async function () {
    const { ctx, fake, st } = await loadPlanned();
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.28, viaDrill: 0.15 });

    assert.strictEqual(st.params.viaDiameter, 0.28);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.ok(typeof st.warning === 'string' && st.warning.length > 0, String(st.warning));
    assert.ok(st.warning.indexOf('收敛') < 0, '没改参数却报收敛：' + st.warning);
    assert.ok(st.warning.indexOf('POFV') >= 0, st.warning);
  });

  await test('切回 ne：过孔参数恢复到切中心之前的那一组（0.4 / 0.2）', async function () {
    const { ctx, fake, st } = await loadPlanned();
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4 });
    assert.strictEqual(st.params.viaDiameter, 0.29);
    assert.strictEqual(st.params.viaDrill, 0.19);

    ctx.bgaSetParams({ direction: 'ne' });
    assert.strictEqual(st.params.direction, 'ne');
    assert.strictEqual(st.params.viaDiameter, 0.4, '切回狗骨应恢复盘径');
    assert.strictEqual(st.params.viaDrill, 0.2, '切回狗骨应恢复孔径');
    // 恢复后参数回到默认值：没有任何软提示。
    assert.strictEqual(st.warning, null, 'st.warning=' + String(st.warning));
  });

  await test('切到其它狗骨方向（nw / se / sw）同样恢复', async function () {
    for (const dir of ['nw', 'se', 'sw']) {
      const { ctx, st } = await loadPlanned();
      ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4 });
      ctx.bgaSetParams({ direction: dir });
      assert.strictEqual(st.params.direction, dir);
      assert.strictEqual(st.params.viaDiameter, 0.4, dir + ' 盘径');
      assert.strictEqual(st.params.viaDrill, 0.2, dir + ' 孔径');
    }
  });

  await test('盘中孔里改过的过孔值不带到狗骨', async function () {
    const { ctx, st } = await loadPlanned();
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4 });
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.25, viaDrill: 0.15 });
    assert.strictEqual(st.params.viaDiameter, 0.25);
    ctx.bgaSetParams({ direction: 'nw' });
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.strictEqual(st.params.viaDrill, 0.2);
  });

  await test('狗骨里先改过孔值再切盘中孔，切回恢复改后的值', async function () {
    const { ctx, st } = await loadPlanned();
    ctx.bgaSetParams({ viaDiameter: 0.35, viaDrill: 0.2 });
    ctx.bgaSetParams({ direction: 'center' });
    assert.strictEqual(st.params.viaDiameter, 0.29);
    ctx.bgaSetParams({ direction: 'se' });
    assert.strictEqual(st.params.viaDiameter, 0.35);
    assert.strictEqual(st.params.viaDrill, 0.2);
  });

  await test('0.5mm 器件：推荐 0.25 / 0.15 -> 盘中孔收敛 -> 切回恢复推荐值', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    ctx.bgaSetParams({ direction: 'center' });
    assert.strictEqual(st.params.viaDiameter, 0.15, '盘中孔应把盘径收进 0.25 的焊盘');
    // 孔径上限 = 盘径上限 0.15 − 0.1；bgaFloor2 向下取整，浮点下实际落在 0.04，这里只钉"不超过上限"。
    assert.ok(st.params.viaDrill > 0 && st.params.viaDrill <= 0.05, '孔径=' + st.params.viaDrill);
    ctx.bgaSetParams({ direction: 'ne' });
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
  });

  await test('采用推荐参数后，切回狗骨不再恢复更早的那一组', async function () {
    // 用 957 球的 0.8mm 器件：loadPlanned 的 3x3 小样本识别不出方阵，没有推荐值。
    const { ctx, fake } = load({ frame: 'show', pins: makePins() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ viaDiameter: 0.3, viaDrill: 0.2 });
    ctx.bgaSetParams({ direction: 'center' });
    assert.strictEqual(st.params.viaDiameter, 0.29);
    ctx.bgaRecommendParams();   // 回到狗骨并套推荐值 0.4 / 0.2
    assert.strictEqual(st.params.direction, 'ne');
    assert.strictEqual(st.params.viaDiameter, 0.4);
    ctx.bgaSetParams({ direction: 'center' });
    ctx.bgaSetParams({ direction: 'ne' });
    assert.strictEqual(st.params.viaDiameter, 0.4, '不该恢复成 0.3');
    assert.strictEqual(st.params.viaDrill, 0.2);
  });

  await test('盘中孔：先切中心再载入器件 -> 不偷偷改参数，改为报孔环溢出', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    // 还没有器件：读不到焊盘尺寸，不做收敛，只给工艺提示
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4 });
    let st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.viaDiameter, 0.4, '没有器件时不该凭空空收敛');
    assert.ok(st.warning.indexOf('POFV') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('溢出') < 0, String(st.warning));

    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.viaDiameter, 0.4, '换器件不得偷偷改参数');
    assert.ok(st.warning.indexOf('过孔盘径大于焊盘直径，盘中孔会溢出焊盘边缘') >= 0, String(st.warning));
  });

  // ============ Task 13（0.3.0）：过孔规则六项全表化 ============
  // 规则节点六个字段全是**半径（mil）**：minRadius/defRadius/maxRadius（盘径）、
  // minInner/defInner/maxInner（孔径）。界面上一律是 mm **直径**：
  //   dia_mm = radius_mil × 2 × 0.0254，写回时严格反算（0.4mm -> 7.874015…mil）。
  // 写入只由弹窗按钮显式触发，沙箱这边还有第二道校验（防程序化调用绕过 UI）。

  await test('bgaReadViaRule：六项全读（raw 半径 mil / mm 直径），旧别名仍在', function () {
    const { ctx, fake } = load({ frame: 'show', ruleConfig: makeRuleConfig() });
    const rule = ctx.bgaReadViaRule();

    assert.strictEqual(rule.ok, true);
    assert.strictEqual(rule.path, 'RULE/RADIUS/viaSize.ruleContext', 'path=' + rule.path);
    // raw 是规则里原样的半径（mil），一个数都不许被"顺手换算"掉
    assert.deepStrictEqual(JSON.parse(JSON.stringify(rule.raw)), {
      minRadius: 9.8425, defRadius: 12.0079, maxRadius: 393.7,
      minInner: 5.9055, defInner: 6.0039, maxInner: 248
    });

    const mm = rule.mm;
    assert.ok(Math.abs(mm.diMin - 0.5) < 1e-5, 'diMin=' + mm.diMin);
    assert.ok(Math.abs(mm.diDef - 0.61) < 1e-4, 'diDef=' + mm.diDef);
    // 393.7 mil 半径 = 787.4 mil 直径 = 20 mm（任务书里的 5.0 是另一组上限，见下）
    assert.ok(Math.abs(mm.diMax - 20.0) < 1e-4, 'diMax=' + mm.diMax);
    assert.ok(Math.abs(mm.hoMin - 0.3) < 1e-5, 'hoMin=' + mm.hoMin);
    assert.ok(Math.abs(mm.hoDef - 0.305) < 1e-4, 'hoDef=' + mm.hoDef);
    assert.ok(Math.abs(mm.hoMax - 12.5984) < 1e-4, 'hoMax=' + mm.hoMax);

    // 0.2.x 的四个别名还在，值就是 mm 直径（旧调用点与规则冲突检查不用改）
    assert.strictEqual(rule.minDiaMm, mm.diMin);
    assert.strictEqual(rule.minHoleMm, mm.hoMin);
    assert.strictEqual(rule.maxDiaMm, mm.diMax);
    assert.strictEqual(rule.maxHoleMm, mm.hoMax);
    assert.strictEqual(fake.calls.toasts.length, 0, '只读规则不该弹提示');

    // 上限也走同一条换算：maxRadius 98.425 / maxInner 59.055 mil -> 5.0 / 3.0 mm
    const upper = load({
      frame: 'show',
      ruleConfig: makeRuleConfig({ maxRadius: 98.425, maxInner: 59.055 })
    });
    const up = upper.ctx.bgaReadViaRule().mm;
    assert.ok(Math.abs(up.diMax - 5.0) < 1e-4, 'diMax=' + up.diMax);
    assert.ok(Math.abs(up.hoMax - 3.0) < 1e-4, 'hoMax=' + up.hoMax);
  });

  await test('bgaWriteViaRule：只写给出的字段（0.4/0.2 -> 7.874/3.937 mil 半径），overwrite 恰好一次', function () {
    const cfg = { frame: 'show', ruleConfig: makeRuleConfig() };
    const { ctx, fake } = load(cfg);
    ctx.bgaReadViaRule();
    // 弹窗只认 actions.writeRule
    assert.strictEqual(ctx.bgaInstallActions().writeRule, ctx.bgaWriteViaRule, 'actions.writeRule 没装上');

    const res = ctx.bgaWriteViaRule({ diMin: 0.4, hoMin: 0.2 });
    assert.strictEqual(fake.calls.ruleWrites.length, 1, 'overwrite 调用次数 ' + fake.calls.ruleWrites.length);
    const rc = fake.calls.ruleWrites[0]['RULE/RADIUS/viaSize'].ruleContext;
    assert.ok(Math.abs(rc.minRadius - 0.4 / 2 / 0.0254) < 1e-12, 'minRadius=' + rc.minRadius);
    assert.ok(Math.abs(rc.minInner - 0.2 / 2 / 0.0254) < 1e-12, 'minInner=' + rc.minInner);
    // 精确值：7.874015… / 3.937007…（写回的是半径，不是直径）
    assert.ok(Math.abs(rc.minRadius - 7.874015748031496) < 1e-9, 'minRadius 不是 7.874015…');
    assert.ok(Math.abs(rc.minInner - 3.937007874015748) < 1e-9, 'minInner 不是 3.937007…');

    // 没给的四个字段一个都不许动
    assert.strictEqual(rc.defRadius, 12.0079, 'defRadius 被无谓改动了');
    assert.strictEqual(rc.defInner, 6.0039, 'defInner 被无谓改动了');
    assert.strictEqual(rc.maxRadius, 393.7, 'maxRadius 被无谓改动了');
    assert.strictEqual(rc.maxInner, 248, 'maxInner 被无谓改动了');

    // 写成功后以平台回读为准
    assert.strictEqual(res.ok, true);
    assert.ok(Math.abs(res.mm.diMin - 0.4) < 1e-9, 'res.mm.diMin=' + res.mm.diMin);
    assert.ok(Math.abs(res.mm.hoMin - 0.2) < 1e-9, 'res.mm.hoMin=' + res.mm.hoMin);
    const toast = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(toast.type, 'success', toast.msg);
    assert.ok(toast.msg.indexOf('设计规则已更新') === 0, toast.msg);
  });

  await test('bgaWriteViaRule 校验：min > def / max < def / 值未变 -> 一个字都不写', function () {
    const { ctx, fake } = load({ frame: 'show', ruleConfig: makeRuleConfig() });
    ctx.bgaReadViaRule();
    const st = fake.eda.__bgaFanout;
    const rootBefore = JSON.stringify(st.ruleRoot);

    // 1) 盘径最小 0.6 > 默认 0.5：拒绝（不静默重排）
    ctx.bgaWriteViaRule({ diMin: 0.6, diDef: 0.5 });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, 'min > def 却写了');
    let errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(fake.calls.toasts));
    assert.ok(errs[0].msg.indexOf('最小盘径不能大于默认值') >= 0, errs[0].msg);
    assert.strictEqual(JSON.stringify(st.ruleRoot), rootBefore, '校验没过却改了 ruleRoot');

    // 2) 盘径最大降到默认之下：同样拒绝，绝不"自动把默认值也降下去"
    fake.calls.toasts.length = 0;
    ctx.bgaWriteViaRule({ diMax: 0.5 });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, 'max < def 却写了');
    errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(fake.calls.toasts));
    assert.ok(errs[0].msg.indexOf('最大盘径不能小于默认值') >= 0, errs[0].msg);

    // 3) 孔径最大降到默认之下：同样拒绝
    fake.calls.toasts.length = 0;
    ctx.bgaWriteViaRule({ hoMax: 0.2 });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, 'hoMax < hoDef 却写了');
    assert.ok(fake.calls.toasts[0].msg.indexOf('最大孔径不能小于默认值') >= 0, fake.calls.toasts[0].msg);

    // 4) 值没变（传的就是规则里的精确值）：不写，只一条 info
    fake.calls.toasts.length = 0;
    ctx.bgaWriteViaRule({ diMin: st.viaRule.mm.diMin });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, '值没变却写了');
    assert.strictEqual(fake.calls.toasts.length, 1, JSON.stringify(fake.calls.toasts));
    assert.strictEqual(fake.calls.toasts[0].msg, '规则值未变化，未写入');
    assert.strictEqual(fake.calls.toasts[0].type, 'info');
    assert.strictEqual(JSON.stringify(st.ruleRoot), rootBefore);
  });

  await test('bgaWriteViaRule 校验：孔比盘大 -> 不写 + error（含任务书用例 hoMin 0.35 / diMin 0.3）', function () {
    const { ctx, fake } = load({ frame: 'show', ruleConfig: makeRuleConfig() });
    ctx.bgaReadViaRule();
    const st = fake.eda.__bgaFanout;

    // 1) 任务书用例：0.35 既越过 hoDef 0.305、又比 0.3 的盘还大
    ctx.bgaWriteViaRule({ hoMin: 0.35, diMin: 0.3 });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, '孔比盘大却写了');
    let errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(fake.calls.toasts));

    // 2) 只违反"盘 > 孔"：diMin 取规则里的孔径下限（两者相等也不行，必须严格大于）
    fake.calls.toasts.length = 0;
    ctx.bgaWriteViaRule({ diMin: st.viaRule.mm.hoMin });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, '盘不大于孔却写了');
    errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(fake.calls.toasts));
    assert.ok(errs[0].msg.indexOf('最小盘径必须大于最小孔径') >= 0, errs[0].msg);

    // 3) 孔径最小越过默认孔径：同样拒绝（孔径链也要 最小 ≤ 默认 ≤ 最大）
    fake.calls.toasts.length = 0;
    ctx.bgaWriteViaRule({ hoMin: 0.31 });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, 'hoMin > hoDef 却写了');
    assert.ok(fake.calls.toasts[0].msg.indexOf('最小孔径不能大于默认值') >= 0, fake.calls.toasts[0].msg);

    // 4) 非数值 / 0 / 负数一律拒绝
    fake.calls.toasts.length = 0;
    ctx.bgaWriteViaRule({ diMin: 'abc' });
    ctx.bgaWriteViaRule({ hoMax: 0 });
    ctx.bgaWriteViaRule({ diDef: -1 });
    assert.strictEqual(fake.calls.ruleWrites.length, 0, '非法数值却写了');
    const allErr = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(allErr.length, 3, JSON.stringify(fake.calls.toasts));
    assert.ok(allErr[1].msg.indexOf('必须是大于 0 的数值') >= 0, allErr[1].msg);
  });

  await test('bgaWriteViaRule：读不到规则 -> 空操作 + error；空 edits 也不写', function () {
    const noNode = load({
      frame: 'show',
      ruleConfig: { 'RULE/RADIUS/trackWidth': { ruleContext: { minWidth: 0.1 } } }
    });
    noNode.ctx.bgaReadViaRule();
    const r1 = noNode.ctx.bgaWriteViaRule({ diMin: 0.4 });
    assert.strictEqual(r1.ok, false, '读不到规则时返回的应该是 ok:false 的快照');
    assert.strictEqual(noNode.fake.calls.ruleWrites.length, 0, '读不到规则却写了');
    const errs = noNode.fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(noNode.fake.calls.toasts));
    assert.ok(errs[0].msg.indexOf('读不到过孔规则') === 0, errs[0].msg);

    // 空 edits / null：不写、只一条 info（"没有改动"不是错误）
    const ok = load({ frame: 'show', ruleConfig: makeRuleConfig() });
    ok.ctx.bgaReadViaRule();
    ok.ctx.bgaWriteViaRule({});
    ok.ctx.bgaWriteViaRule(null);
    assert.strictEqual(ok.fake.calls.ruleWrites.length, 0, '空 edits 却写了');
    assert.strictEqual(ok.fake.calls.toasts.length, 2, JSON.stringify(ok.fake.calls.toasts));
    assert.ok(ok.fake.calls.toasts.every(function (t) { return t.type === 'info'; }));
  });

  await test('bgaWriteViaRule：overwrite 拒绝 -> error toast，重读后仍是平台旧值', function () {
    const cfg = { frame: 'show', ruleConfig: makeRuleConfig(), ruleWriteThrows: true };
    const { ctx, fake } = load(cfg);
    const before = ctx.bgaReadViaRule().mm;
    const st = fake.eda.__bgaFanout;

    ctx.bgaWriteViaRule({ diMin: 0.4, diDef: 0.4 });
    assert.strictEqual(fake.calls.ruleWrites.length, 1, '没有真的尝试写入');
    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1, JSON.stringify(fake.calls.toasts));
    assert.ok(errs[0].msg.indexOf('修改规则失败') === 0, errs[0].msg);

    // 写失败必须重读：状态里还是平台里的旧值（不是我们想写的 0.4）
    assert.strictEqual(st.viaRule.ok, true, '写失败后没有重读');
    assert.ok(Math.abs(st.viaRule.mm.diMin - before.diMin) < 1e-12, 'diMin=' + st.viaRule.mm.diMin);
    assert.ok(Math.abs(st.viaRule.mm.diMin - 0.5) < 1e-5, '写失败后应显示 0.5mm');
    assert.ok(Math.abs(st.viaRule.mm.diDef - before.diDef) < 1e-12, 'diDef=' + st.viaRule.mm.diDef);
    assert.strictEqual(fake.calls.logs.some(function (s) { return s.indexOf('规则写入失败') >= 0; }),
      true, '写失败没有进日志');
  });

  // ============ Task 14（0.3.1）：规则读取失败的诊断 ============
  // 真机：规则表格六项全是"—"，但 ok=false 说不出卡在哪一步。这里锁住"失败必须留痕"：
  // st.ruleDebug 记 stage / api 形状 / 顶层键 / 候选路径 / 前 4000 字 JSON，
  // 只由菜单「诊断信息」输出（toast 带 stage 与候选数量，完整 JSON 进 sys_Log）；
  // 弹窗里不再显示任何调试信息——读不到规则时整块规则区直接收起。

  await test('规则诊断：pcb_Drc 缺失 -> stage=api-missing，hasDrc=false', function () {
    const { ctx, fake } = load({ frame: 'show', noDrcApi: true });
    const rule = ctx.bgaReadViaRule();

    assert.strictEqual(rule.ok, false);
    const d = fake.eda.__bgaFanout.ruleDebug;
    assert.ok(d, '失败路径上没有留下 ruleDebug');
    assert.strictEqual(d.stage, 'api-missing', JSON.stringify(d));
    assert.strictEqual(d.api.hasDrc, false, 'api.hasDrc 应该报 false');
    assert.strictEqual(d.api.getCurrent, 'undefined', 'getCurrent=' + d.api.getCurrent);
    assert.strictEqual(d.api.overwrite, 'undefined', 'overwrite=' + d.api.overwrite);
    assert.strictEqual(d.error, null);
    assert.strictEqual(d.topType, 'undefined');
    // 沙箱里造出来的数组原型与宿主不同：比对前先过一遍 JSON（同其它用例的做法）
    assert.deepStrictEqual(JSON.parse(JSON.stringify(d.topKeys)), []);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(d.candidates)), []);
    assert.strictEqual(typeof d.sample, 'string');
  });

  await test('规则诊断：getCurrentRuleConfiguration 拒绝 -> stage=reject，error 非空', async function () {
    const { ctx, fake } = load({ frame: 'show', ruleGetReject: true });
    assert.strictEqual(ctx.bgaReadViaRule().ok, false);
    await settle();

    const d = fake.eda.__bgaFanout.ruleDebug;
    assert.ok(d, '拒绝路径上没有留下 ruleDebug');
    assert.strictEqual(d.stage, 'reject', JSON.stringify(d));
    assert.ok(d.error && d.error.length > 0, 'error 是空的：' + JSON.stringify(d));
    assert.ok(d.error.indexOf('rule read rejected') >= 0, d.error);
    assert.strictEqual(d.api.hasDrc, true);
    assert.strictEqual(d.api.getCurrent, 'function');
    assert.strictEqual(fake.eda.__bgaFanout.viaRule.ok, false);
  });

  await test('规则诊断：结构变了（padSize/holeSize）-> stage=no-candidate，候选路径带 padSize', function () {
    const { ctx, fake } = load({
      frame: 'show',
      ruleConfig: { configurations: [{ ruleContext: { padSize: 0.4, holeSize: 0.2 } }] }
    });
    assert.strictEqual(ctx.bgaReadViaRule().ok, false);

    const d = fake.eda.__bgaFanout.ruleDebug;
    assert.ok(d, '结构不认识时没有留下 ruleDebug');
    assert.strictEqual(d.stage, 'no-candidate', JSON.stringify(d).slice(0, 400));
    assert.strictEqual(d.topType, 'object');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(d.topKeys)), ['configurations']);
    const cand = d.candidates.filter(function (c) {
      return /configurations\[0\]\.ruleContext$/.test(c.path);
    })[0];
    assert.ok(cand, '候选里没有 configurations[0].ruleContext：' +
      JSON.stringify(d.candidates.map(function (c) { return c.path; })));
    assert.ok(cand.keys.indexOf('padSize') >= 0, '候选键里没有 padSize：' + JSON.stringify(cand.keys));
    assert.ok(cand.keys.indexOf('holeSize') >= 0, '候选键里没有 holeSize：' + JSON.stringify(cand.keys));
    // sample 是平台原样返回的前 4000 字，报告里直接抄它
    assert.ok(d.sample.indexOf('padSize') >= 0, 'sample 里没有原始结构：' + d.sample);
  });

  await test('规则诊断：读到真结构 -> ok=true，ruleDebug 清空（不占常驻状态）', function () {
    const { ctx, fake } = load({ frame: 'show', ruleConfig: makeRuleConfig() });
    const rule = ctx.bgaReadViaRule();

    assert.strictEqual(rule.ok, true);
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.ruleDebug, null, '成功时还留着诊断：' + JSON.stringify(st.ruleDebug));
  });

  await test('规则诊断：环状配置不挂死（visited 生效），仍给出 stage 与可用 sample', function () {
    const config = { configurations: [{ ruleContext: { padSize: 0.4, holeSize: 0.2 } }] };
    config.self = config;                    // 自引用
    config.configurations[0].up = config;    // 反向引用：两个对象互相指
    // ruleRaw：假桩不克隆，否则 JSON.stringify 先替我们把环炸掉，walk 根本跑不到
    const { ctx, fake } = load({ frame: 'show', ruleConfig: config, ruleRaw: true });

    let rule;
    assert.doesNotThrow(function () { rule = ctx.bgaReadViaRule(); });
    assert.strictEqual(rule.ok, false);
    const d = fake.eda.__bgaFanout.ruleDebug;
    assert.ok(d && d.stage === 'no-candidate', JSON.stringify(d));
    assert.ok(d.candidates.length <= 20, 'candidates 上限失效：' + d.candidates.length);
    assert.strictEqual(typeof d.sample, 'string');
    assert.strictEqual(d.sample.indexOf('[unserializable]'), 0,
      '环状对象应该退化成一句话而不是抛：' + d.sample);
  });

  await test('bgaDiagnose()：toast 带规则 stage + 候选数量，完整 ruleDebug 进 sys_Log', function () {
    const { ctx, fake } = load({
      frame: 'show',
      ruleConfig: { configurations: [{ ruleContext: { padSize: 0.4, holeSize: 0.2 } }] }
    });
    ctx.bgaReadViaRule();
    ctx.bgaDiagnose();

    const toast = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(toast.type, 'info');
    assert.ok(toast.msg.indexOf('rule:no-candidate candidates=1') >= 0, toast.msg);
    assert.ok(toast.msg.length <= 200, 'toast 超过 200 字：' + toast.msg.length);
    // 完整 JSON（含候选路径与 sample）只在日志里：以后排查不用再让用户开弹窗
    const log = fake.calls.logs.filter(function (s) { return s.indexOf('ruleDebug=') >= 0; })[0];
    assert.ok(log, JSON.stringify(fake.calls.logs));
    const parsed = JSON.parse(log.slice(log.indexOf('ruleDebug=') + 'ruleDebug='.length));
    assert.strictEqual(parsed.stage, 'no-candidate');
    assert.strictEqual(parsed.candidates[0].path, 'configurations[0].ruleContext');
    assert.deepStrictEqual(parsed.candidates[0].keys, ['padSize', 'holeSize']);
  });

  await test('弹窗侧（0.3.1）：不内联渲染诊断，读不到规则时整块规则区收起', function () {
    const html = fs.readFileSync(path.join(ROOT, 'iframe', 'fanout.html'), 'utf8');
    // 界面上不许出现调试信息（用户决定：先隐藏，改不了无所谓）
    assert.strictEqual(html.indexOf('ruleDbg'), -1, '弹窗里又出现了 ruleDebug 的渲染节点');
    // 读不到规则 -> display:none（表格 / 按钮 / 提示一起收起来）
    assert.ok(html.indexOf("el.ruleBox.style.display = ok ? '' : 'none'") >= 0,
      'ruleBox 没有按 ok 收放');
    ['id="ruleBox"', 'id="ruleTbl"', 'id="ruleBtn"', 'id="ruleUndo"'].forEach(function (needle) {
      assert.ok(html.indexOf(needle) >= 0, 'HTML 缺少 ' + needle);
    });
  });

  // ============ 0.4.0：0.65 / 0.5 mm pitch 狗骨 ============

  await test('载入 0.5mm 器件：自动套用推荐参数（0.25/0.15、间距 0.10），无冲突', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, true);
    assert.ok(Math.abs(st.array.pitch - 0.5) < 1e-4, 'pitch=' + st.array.pitch);
    assert.strictEqual(st.params.direction, 'ne');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.params.trackWidth, 0.15);
    assert.strictEqual(st.params.clearance, 0.10);
    assert.strictEqual(st.paramsDirty, false);
    assert.strictEqual(st.recommend.ok, true);
    assert.strictEqual(st.plan.conflicts.length, 0, JSON.stringify(st.plan.conflicts));
  });

  await test('载入 0.8mm 器件：参数与现行默认完全一致（不回归）', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makePins() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.direction, 'ne');
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.strictEqual(st.params.viaDrill, 0.2);
    assert.strictEqual(st.params.trackWidth, 0.15);
    assert.strictEqual(st.params.clearance, 0.15);
    assert.strictEqual(st.recommend.ok, true);
  });

  await test('手动改过参数后换器件：不再自动套用推荐值', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    ctx.bgaSetParams({ viaDiameter: 0.3 });
    let st = fake.eda.__bgaFanout;
    assert.strictEqual(st.paramsDirty, true);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.viaDiameter, 0.3, '手动值被推荐值覆盖了');
    assert.strictEqual(st.params.clearance, 0.15, '手动值被推荐值覆盖了');
    assert.strictEqual(st.recommend.ok, true);
  });

  await test('actions.recommend：回到推荐值并清掉 paramsDirty', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ viaDiameter: 0.3, clearance: 0.15 });
    assert.strictEqual(st.paramsDirty, true);
    assert.strictEqual(ctx.bgaInstallActions().recommend, ctx.bgaRecommendParams, 'actions.recommend 没装上');
    ctx.bgaRecommendParams();
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.params.clearance, 0.10);
    assert.strictEqual(st.paramsDirty, false);
    assert.strictEqual(st.plan.conflicts.length, 0);
  });

  await test('actions.recommend：没有器件时只提示，不改参数', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    const st = ctx.bgaState();
    const before = JSON.stringify(st.params);
    ctx.bgaRecommendParams();
    assert.strictEqual(JSON.stringify(st.params), before);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('请先选择器件') >= 0, last.msg);
  });

  await test('actions.recommend：0.4mm 器件推荐无解 -> 只提示，不改参数', async function () {
    const { ctx, fake } = load({
      frame: 'show', pins: makeFinePins(14, { pitchMil: 15.748, padMil: 7.874 })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.recommend.ok, false);
    assert.strictEqual(st.params.viaDiameter, 0.4, '无解时不该套用任何值');
    const before = JSON.stringify(st.params);
    ctx.bgaRecommendParams();
    assert.strictEqual(JSON.stringify(st.params), before);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('盘中孔') >= 0, last.msg);
  });

  await test('skip* 与 allowSkipConflict 的变化不算手动改参数', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ skipPower: false });
    assert.strictEqual(st.paramsDirty, false);
    ctx.bgaSetParams({ allowSkipConflict: true });
    assert.strictEqual(st.paramsDirty, false);
    // 弹窗每次 change 会把八个字段全推过来：值没变就不算改过。
    ctx.bgaSetParams({
      viaDrill: 0.15, viaDiameter: 0.25, trackWidth: 0.15, clearance: 0.10, direction: 'ne',
      skipPower: true, skipNC: true, allowSkipConflict: false
    });
    assert.strictEqual(st.paramsDirty, false);
  });

  await test('0.5mm 器件：默认板规则下盘径与孔径都报规则冲突；降下限后都消失', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    // 几何上限 = 2 × (0.5/√2 − 0.125 − 0.10) ≈ 0.257；孔径上限 = 0.257 − 0.10 ≈ 0.157
    assert.ok(Math.abs(st.ruleCheck.ceilingMm - 0.2571) < 1e-3, 'ceilingMm=' + st.ruleCheck.ceilingMm);
    assert.ok(Math.abs(st.ruleCheck.holeCeilingMm - 0.1571) < 1e-3, 'holeCeilingMm=' + st.ruleCheck.holeCeilingMm);
    assert.strictEqual(st.ruleCheck.conflict, true, '盘径下限 0.5 > 0.257');
    assert.strictEqual(st.ruleCheck.holeConflict, true, '孔径下限 0.3 > 0.157');
    ctx.bgaLowerRuleToParams();
    assert.strictEqual(st.ruleCheck.conflict, false);
    assert.strictEqual(st.ruleCheck.holeConflict, false);
  });

  await test('0.5mm 推荐参数：提示孔径 0.15 非常规；不阻止应用', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.ok(typeof st.warning === 'string' &&
      st.warning.indexOf('孔径 0.15 mm 属非常规工艺') >= 0, String(st.warning));
    assert.strictEqual(st.plan.conflicts.length, 0);
  });

  await test('间距低于 0.10：提示已是 BGA 处下限', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ clearance: 0.09 });
    assert.ok(st.warning.indexOf('间距 0.09 mm 已是 BGA 处下限') >= 0, String(st.warning));
  });

  await test('0.4mm 器件：提示需要盘中孔；参数不被自动改', async function () {
    const { ctx, fake } = load({
      frame: 'show', pins: makeFinePins(14, { pitchMil: 15.748, padMil: 7.874 })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.recommend.ok, false);
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.ok(st.warning.indexOf('这档 pitch 狗骨放不下，需要盘中孔') >= 0, String(st.warning));
  });

  await test('计划级冲突：勾选「允许跳过冲突球」也拒绝写入', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams({ viaDiameter: 0.45, allowSkipConflict: true });
    assert.ok(st.plan.conflicts.some(function (c) { return c.kind === 'plan-gap'; }), '没有计划级冲突');
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, 0, '有计划级冲突却写了过孔');
    assert.strictEqual(fake.calls.lines.length, 0, '有计划级冲突却写了短线');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('计划级冲突') >= 0, last.msg);
    assert.strictEqual(last.type, 'error');
  });

  // ============ 0.4.1：点击冲突定位 ============

  // 给假 eda 装上视图接口并记账。
  // noEditorControl：没有 dmt_EditorControl；withNavigate：有 pcb_Document.navigateToRegion。
  function attachViewApis(fake, opts) {
    opts = opts || {};
    const rec = { zoom: [], nav: [] };
    if (!opts.noEditorControl) {
      fake.eda.dmt_EditorControl = {
        zoomToRegion: function (l, r, t, b) { rec.zoom.push([l, r, t, b]); return Promise.resolve(true); }
      };
    }
    if (opts.withNavigate) {
      fake.eda.pcb_Document = {
        navigateToRegion: function (l, r, t, b) { rec.nav.push([l, r, t, b]); return Promise.resolve(true); }
      };
    }
    return rec;
  }

  await test('locate：有网络的球 -> 只选中该焊盘（不高亮网络）+ 视图缩放到以它为中心 ±20 pitch', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(pad.primitiveId, 'pad_0_7');
    assert.strictEqual(ctx.bgaInstallActions().locate, ctx.bgaLocateConflict, 'actions.locate 没装上');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.clearSelected, 1, '定位前要先清掉旧的选中');
    assert.deepStrictEqual(fake.calls.selected, [[pad.primitiveId]]);
    assert.strictEqual(fake.calls.highlighted.length, 0, '选中成功时不该高亮网络');
    assert.strictEqual(fake.calls.unhighlighted, 0);
    assert.strictEqual(rec.zoom.length, 1);
    const half = st.array.pitch * 20;
    const mil = function (v) { return v / MIL2MM; };
    const z = rec.zoom[0];
    assert.ok(Math.abs(z[0] - mil(pad.x - half)) < 1e-6, 'left=' + z[0]);
    assert.ok(Math.abs(z[1] - mil(pad.x + half)) < 1e-6, 'right=' + z[1]);
    assert.ok(Math.abs(z[2] - mil(pad.y - half)) < 1e-6, 'top=' + z[2]);
    assert.ok(Math.abs(z[3] - mil(pad.y + half)) < 1e-6, 'bottom=' + z[3]);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('已定位到球 ' + pad.number) >= 0, last.msg);
    assert.ok(last.msg.indexOf(pad.net) >= 0, last.msg);
  });

  await test('locate：没有 dmt_EditorControl 时退回 pcb_Document.navigateToRegion', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake, { noEditorControl: true, withNavigate: true });
    assert.strictEqual(ctx.bgaLocateConflict({ number: st.pads[3].number }), true);
    assert.strictEqual(rec.zoom.length, 0);
    assert.strictEqual(rec.nav.length, 1);
  });

  await test('locate：无网络的球 -> 只选中焊盘、不高亮，仍移动视图，toast 不带网络名', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: makeFinePins(14, {
        netOf: function (row, col) { return (row === 0 && col === 0) ? '' : 'SIG_' + row + '_' + col; }
      })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const rec = attachViewApis(fake);
    const pad = st.pads[0];
    assert.strictEqual(pad.net, '');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.deepStrictEqual(fake.calls.selected, [[pad.primitiveId]]);
    assert.strictEqual(fake.calls.highlighted.length, 0);
    assert.strictEqual(rec.zoom.length, 1);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已定位到球 ' + pad.number);
  });

  await test('locate：找不到球号 -> 只提示，不动视图，返回 false', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const rec = attachViewApis(fake);
    assert.strictEqual(ctx.bgaLocateConflict({ number: 'ZZ99' }), false);
    assert.strictEqual(rec.zoom.length, 0);
    assert.strictEqual(rec.nav.length, 0);
    assert.strictEqual(fake.calls.highlighted.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('找不到球 ZZ99') >= 0, last.msg);
  });

  await test("locate：计划级冲突（'*'）-> 只提示，返回 false", async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const rec = attachViewApis(fake);
    assert.strictEqual(ctx.bgaLocateConflict({ number: '*' }), false);
    assert.strictEqual(rec.zoom.length, 0);
    assert.strictEqual(fake.calls.highlighted.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('计划级冲突') >= 0, last.msg);
  });

  await test('locate：没有器件 -> 提示请先选择器件，返回 false', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaState();
    const rec = attachViewApis(fake);
    assert.strictEqual(ctx.bgaLocateConflict({ number: 'P0' }), false);
    assert.strictEqual(rec.zoom.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('请先选择器件') >= 0, last.msg);
  });

  await test('locate：选中失败（已选列表里没有它）-> 退回"只高亮它所在的网络"', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14), selectByIdNoop: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.deepStrictEqual(fake.calls.selected, [[pad.primitiveId]]);
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('locate：doSelectPrimitives 拒绝 -> 退回网络高亮，不抛', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14), selectByIdRejects: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('locate：焊盘读不到图元 ID -> 不调选中接口，直接退回网络高亮', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14, { noPrimitiveId: true }) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(pad.primitiveId, '');
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.selected.length, 0);
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('locate：老客户端没有按 ID 选中的接口 -> 退回网络高亮', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14), noSelectByIdApi: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    attachViewApis(fake);
    const pad = st.pads[7];
    assert.strictEqual(ctx.bgaLocateConflict({ number: pad.number }), true);
    await settle();
    assert.strictEqual(fake.calls.selected.length, 0);
    assert.strictEqual(fake.calls.unhighlighted, 1);
    assert.deepStrictEqual(fake.calls.highlighted, [pad.net]);
  });

  await test('弹窗侧（0.4.1）：统计行 #stats 在顶栏之后，顶栏里不再有统计项', function () {
    const html = fs.readFileSync(path.join(ROOT, 'iframe', 'fanout.html'), 'utf8');
    const barStart = html.indexOf('<div id="bar">');
    const barEnd = html.indexOf('</div>', barStart);
    const statsAt = html.indexOf('<div id="stats">');
    assert.ok(barStart >= 0 && statsAt > barEnd, '#stats 必须在 #bar 之后');
    const bar = html.slice(barStart, barEnd);
    assert.strictEqual(bar.indexOf('id="sDev"'), -1, '顶栏里还有统计项');
    ['sDev', 'sPitch', 'sSrc', 'sSig', 'sPwr', 'sVia', 'sCon'].forEach(function (id) {
      assert.ok(html.indexOf('id="' + id + '"') > statsAt, id + ' 不在 #stats 里');
    });
  });

  // ============ ECO 局部重布线（实验分支）============

  const plain = (v) => JSON.parse(JSON.stringify(v));
  const lastToast = (fake) => fake.calls.toasts[fake.calls.toasts.length - 1];

  await test('bgaReadBoardModel：线 / 过孔 / 覆铜 / 折线 / 弧线 / 填充 / 区域 / 焊盘都转成 mm，锁定与形状如实', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      byId: {
        comp_1: { designator: 'U1', xMil: 1000, yMil: 2000, rotation: 0, pins: makeGridPins(3) },
        near: { pins: [{ padNumber: '1', x: 1100, y: 2100, diameter: 10, net: 'N4', layerId: 1 }] }
      },
      boardLines: [
        { id: 'l1', net: 'N1', layer: 1, x1: 100, y1: 200, x2: 300, y2: 200, w: 4 },
        { id: 'l2', net: 'N1', layer: 1, x1: 100, y1: 260, x2: 300, y2: 260, w: 4, lock: true }
      ],
      boardVias: [{ id: 'v1', net: 'N2', x: 150, y: 250, diameter: 16, hole: 8 }],
      boardPours: [{ id: 'g1', net: 'GND', layer: 2, pts: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]] }],
      boardPolylines: [{ id: 'pl1', net: 'N3', layer: 1, w: 6, pts: [[0, 0], [40, 0], [40, 40]] }],
      boardArcs: [{ id: 'ar1', net: 'N5', layer: 1, x1: 0, y1: 0, x2: 40, y2: 0, angle: 90, w: 6 }],
      boardFills: [{ id: 'f1', net: 'N6', layer: 1, pts: [[0, 0], [50, 0], [50, 50]] }],
      boardRegions: [
        { id: 'rg1', layer: 1, ruleType: [5], pts: [[0, 0], [60, 0], [60, 60]] },   // 禁止走线
        { id: 'rg2', layer: 1, ruleType: [2], pts: [[0, 0], [60, 0], [60, 60]] }    // 禁止器件：与走线无关
      ],
      boardPads: [
        { id: 'rp1', parent: 'other', x: 1200, y: 2100, rotation: 0, pad: ['RECT', 40, 12, 0], net: 'N7', layer: 1 },
        { id: 'rp2', parent: 'other', x: 1300, y: 2100, rotation: 90, pad: ['RECT', 40, 12, 0], net: 'N7', layer: 1 },
        { id: 'rp3', parent: 'other', x: 1400, y: 2100, rotation: 30, pad: ['RECT', 40, 12, 0], net: 'N7', layer: 1 },
        { id: 'ep1', parent: 'other', x: 1500, y: 2100, pad: ['ELLIPSE', 20, 10], net: 'N7', layer: 1 },
        { id: 'th1', parent: 'other', x: 1600, y: 2100, pad: ['ELLIPSE', 20, 20], net: 'N7', layer: 2, hole: { type: 'ROUND' } },
        { id: 'sel', parent: 'comp_1', x: 1000, y: 2000, pad: ['ELLIPSE', 15.3543, 15.3543], net: 'SIG_0_0', layer: 1 }
      ],
      boardComponents: [{ id: 'near', x: 1100, y: 2100 }, { id: 'far', x: 5000, y: 5000 }]
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const board = await ctx.bgaReadBoardModel(null);
    const reads = fake.calls.boardReads.slice().sort();
    assert.deepStrictEqual(reads, ['arcs', 'fills', 'lines', 'pads', 'polylines', 'pours', 'regions', 'vias']);

    // 走线：普通 1 条 + 锁定 1 条 + 折线 2 段 + 弧线 1 段
    assert.strictEqual(board.segs.length, 5);
    const byId = {};
    board.segs.forEach(function (s) { byId[s.id] = s; });
    assert.ok(Math.abs(byId.l1.x1 - 100 * MIL2MM) < 1e-9 && Math.abs(byId.l1.w - 4 * MIL2MM) < 1e-9);
    assert.strictEqual(byId.l1.locked, false);
    assert.strictEqual(byId.l2.locked, true, '平台锁定的走线');
    assert.strictEqual(byId.pl1_0.locked, true);
    assert.strictEqual(byId.pl1_1.locked, true);
    assert.strictEqual(byId.ar1_0.locked, true);
    assert.ok(byId.ar1_0.w > 6 * MIL2MM + 1e-6, '弧线按弓高加粗：' + byId.ar1_0.w);
    // mil 原值留着，撤销时逐位还原
    assert.strictEqual(board.rawSeg.l1.y1, 200);
    assert.strictEqual(board.rawSeg.l1.w, 4);

    assert.strictEqual(board.vias.length, 1);
    assert.ok(Math.abs(board.vias[0].r - 8 * MIL2MM) < 1e-9);
    assert.ok(Math.abs(board.vias[0].drill - 8 * MIL2MM) < 1e-9);

    // 多边形：覆铜（只报告）+ 填充（锁定）+ 禁止走线的区域（锁定）；禁止器件的区域被忽略
    const pours = {};
    board.pours.forEach(function (g) { pours[g.id] = g; });
    assert.deepStrictEqual(Object.keys(pours).sort(), ['f1', 'g1', 'region_rg1']);
    assert.strictEqual(pours.g1.pts.length, 4, '首尾重复点被去掉');
    assert.strictEqual(pours.g1.locked, undefined);
    assert.strictEqual(pours.f1.locked, true);
    assert.strictEqual(pours.region_rg1.locked, true);
    assert.strictEqual(pours.region_rg1.net, '');

    // 焊盘：矩形按宽高与旋转；任意旋转与椭圆用外接圆；通孔焊盘 layer 为 null；选中器件的焊盘不重复建模
    const pads = {};
    board.pads.forEach(function (p) { pads[p.id] = p; });
    assert.deepStrictEqual(Object.keys(pads).sort(), ['ep1', 'rp1', 'rp2', 'rp3', 'th1']);
    assert.strictEqual(pads.rp1.shape, 'rect');
    assert.ok(Math.abs(pads.rp1.hw - 20 * MIL2MM) < 1e-9 && Math.abs(pads.rp1.hh - 6 * MIL2MM) < 1e-9);
    assert.ok(Math.abs(pads.rp2.hw - 6 * MIL2MM) < 1e-9 && Math.abs(pads.rp2.hh - 20 * MIL2MM) < 1e-9, '旋转 90°：宽高交换');
    assert.strictEqual(pads.rp3.shape, 'circle');
    assert.ok(Math.abs(pads.rp3.r - Math.sqrt(20 * 20 + 6 * 6) * MIL2MM) < 1e-9, '任意旋转：外接圆');
    assert.strictEqual(pads.ep1.shape, 'circle');
    assert.ok(Math.abs(pads.ep1.r - 10 * MIL2MM) < 1e-9, '椭圆取长边');
    assert.strictEqual(pads.th1.layer, null, '通孔焊盘存在于所有层');
    assert.strictEqual(pads.rp1.layer, 1);
    assert.deepStrictEqual(plain(board.notes), []);
  });

  await test('bgaReadBoardModel：没有"读全部焊盘"接口时退回逐器件读引脚', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      noPadApi: true,
      byId: {
        comp_1: { designator: 'U1', xMil: 1000, yMil: 2000, rotation: 0, pins: makeGridPins(3) },
        near: { pins: [{ padNumber: '1', x: 1100, y: 2100, diameter: 10, net: 'N4', layerId: 1 }] }
      },
      boardComponents: [{ id: 'near', x: 1100, y: 2100 }]
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const board = await ctx.bgaReadBoardModel(null);
    assert.ok(fake.calls.boardReads.indexOf('components') >= 0);
    const near = board.pads.filter(function (p) { return p.comp === 'near'; });
    assert.strictEqual(near.length, 1);
    assert.ok(Math.abs(near[0].r - 5 * MIL2MM) < 1e-9);
    assert.strictEqual(board.fatal, null);
  });

  await test('bgaReadBoardModel：铜皮读不到 -> fatal；读不到外形的焊盘离窗口近则 fatal、远则只记备注', async function () {
    const a = load({ frame: 'show', pins: makeGridPins(3), padsReject: true });
    await a.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const bad = await a.ctx.bgaReadBoardModel(null);
    assert.ok(bad.fatal && bad.fatal.indexOf('焊盘') >= 0, String(bad.fatal));

    const b = load({
      frame: 'show', pins: makeGridPins(3),
      boardPads: [{ id: 'bad', x: 1050, y: 2050, net: 'X', layer: 1 }]   // 没有外形数组
    });
    await b.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const nearBoard = await b.ctx.bgaReadBoardModel({ x0: 20, y0: 45, x1: 32, y1: 58 });
    assert.ok(nearBoard.fatal && nearBoard.fatal.indexOf('读不到外形') >= 0, String(nearBoard.fatal));
    const farBoard = await b.ctx.bgaReadBoardModel({ x0: 100, y0: 100, x1: 110, y1: 110 });
    assert.strictEqual(farBoard.fatal, null);
    assert.ok(farBoard.notes.some(function (n) { return n.indexOf('读不到外形') >= 0; }));
  });

  // 3x3 的 0.8mm BGA（原点 1000,2000 mil）+ 一条紧贴最右孔列的纵向总线（x = 27.65mm）。
  // 总线与孔列间隙不足 0.15mm，引擎应让它在窗口内往右让开。
  async function loadEcoBoard(extra) {
    const cfg = Object.assign({
      frame: 'show',
      byId: { comp_1: { designator: 'U1', xMil: 1000, yMil: 2000, rotation: 0, pins: makeGridPins(3) } },
      boardLines: [{ id: 'bus1', net: 'BUS', layer: 1, x1: 1088.58, y1: 1771.65, x2: 1088.58, y2: 2322.83, w: 3.937 }]
    }, extra || {});
    const { ctx, fake } = load(cfg);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();
    return { ctx: ctx, fake: fake, st: st, cfg: cfg };
  }

  await test('ECO 预览：压在孔列旁的总线被让路，窗口外零改动，不写板子', async function () {
    const { ctx, fake, st } = await loadEcoBoard();
    const eco = await ctx.bgaEcoPreview();
    const res = eco.result;
    assert.strictEqual(res.ok, true, 'reason=' + res.reason + ' ' + JSON.stringify(res.unroutable || []));
    assert.deepStrictEqual(plain(res.victims), ['BUS']);
    assert.strictEqual(res.removed.length, 1);
    assert.strictEqual(res.removed[0].keep.length, 2, '两端都在窗口外：保留两段');
    assert.strictEqual(res.outside.changed, 0);
    assert.strictEqual(res.drc.length, 0);
    assert.deepStrictEqual(plain(res.broken), []);
    assert.strictEqual(st.ecoUndo, null, '预览不写板子');
    assert.strictEqual(st.ecoBusy, false);
    assert.strictEqual(eco.reasonText, '通过');
    assert.strictEqual(Object.keys(fake.live.vias).length, 0);
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
  });

  await test('ECO 应用：跨窗口线段改短 + 补建第二段保留段，扇出孔与重布线段写入，撤销账本齐全', async function () {
    const { ctx, fake, st } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, true);
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.lineMods.length, 1);
    assert.strictEqual(fake.calls.lineMods[0].id, 'bus1');
    assert.strictEqual(fake.calls.vias.length, 9, '9 个扇出孔');
    assert.ok(fake.calls.lines.length >= 10, '9 段扇出短线 + 至少 1 段重布线：' + fake.calls.lines.length);
    const log = st.ecoUndo;
    assert.strictEqual(log.delLines.length, 0);
    assert.strictEqual(log.delVias.length, 0);
    assert.strictEqual(log.cuts.length, 1);
    assert.strictEqual(log.newVias.length, 9);
    // 新建的线 = 补建的保留段 + 扇出短线 + 重布线（按图元 ID 前后差集确定）
    assert.strictEqual(log.newLines.length, fake.calls.lines.length);
    assert.strictEqual(log.failed, 0);
    assert.strictEqual(log.aborted, null);
    assert.strictEqual(st.ecoBusy, false);
    // 板子：bus1 已被改短，9 个孔在板上
    // 保留段含原始起点，所以起点不变、终点被改到窗口边界上的端口
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
    assert.notStrictEqual(fake.live.lines.bus1.y2, 2322.83);
    assert.strictEqual(Object.keys(fake.live.vias).length, 9);
  });

  await test('ECO 撤销：删掉新建的、把跨窗口线段改回 mil 原值，板子回到应用前', async function () {
    const { ctx, fake, st } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    await ctx.bgaEcoApply();
    const linesBefore = fake.calls.lines.length;
    await ctx.bgaEcoUndo();
    assert.strictEqual(Object.keys(fake.live.vias).length, 0, '扇出孔全部删掉');
    assert.deepStrictEqual(Object.keys(fake.live.lines), ['bus1'], '只剩原来那条总线');
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
    assert.strictEqual(fake.live.lines.bus1.y2, 2322.83);
    assert.strictEqual(fake.calls.lines.length, linesBefore, '撤销不该再新建线');
    const last = fake.calls.lineMods[fake.calls.lineMods.length - 1];
    assert.strictEqual(last.id, 'bus1');
    assert.strictEqual(last.prop.startY, 1771.65);
    assert.strictEqual(last.prop.endY, 2322.83);
    assert.strictEqual(st.ecoUndo, null);
    assert.strictEqual(st.eco, null);
    assert.strictEqual(lastToast(fake).type, 'success');
  });

  await test('ECO 应用：补建保留段失败 -> 立刻停手、不再建扇出，改短已记账，撤销能改回去', async function () {
    const { ctx, fake, st } = await loadEcoBoard({ ecoCreateFail: { lines: 1 } });
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, true);
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.vias.length, 0, '中断后不再新建扇出孔');
    assert.strictEqual(st.ecoUndo.cuts.length, 1, '改短已记账');
    assert.strictEqual(st.ecoUndo.newLines.length, 0);
    assert.ok(st.ecoUndo.aborted && st.ecoUndo.aborted.indexOf('补建失败') >= 0, String(st.ecoUndo.aborted));
    assert.strictEqual(lastToast(fake).type, 'error');
    assert.ok(lastToast(fake).msg.indexOf('撤销') >= 0, lastToast(fake).msg);
    assert.notStrictEqual(fake.live.lines.bus1.y2, 2322.83, '板子处于改短状态');
    await ctx.bgaEcoUndo();
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
    assert.strictEqual(fake.live.lines.bus1.y2, 2322.83);
    assert.strictEqual(st.ecoUndo, null);
  });

  await test('ECO 应用：改短失败 -> 停手；账在改之前就记了，撤销把线改回原端点（幂等）', async function () {
    const { ctx, fake, st } = await loadEcoBoard({ ecoModifyFail: ['bus1'] });
    await ctx.bgaEcoPreview();
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.strictEqual(fake.calls.lines.length, 0);
    assert.strictEqual(st.ecoUndo.cuts.length, 1, '写前落账：modify 发出之前就记了');
    assert.ok(st.ecoUndo.aborted && st.ecoUndo.aborted.indexOf('改短失败') >= 0, String(st.ecoUndo.aborted));
    assert.strictEqual(lastToast(fake).type, 'error');
    assert.ok(lastToast(fake).msg.indexOf('撤销') >= 0, lastToast(fake).msg);
    assert.strictEqual(fake.live.lines.bus1.y2, 2322.83, '板子未改动');
    await ctx.bgaEcoUndo();
    assert.strictEqual(st.ecoUndo, null);
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
    assert.strictEqual(fake.live.lines.bus1.y2, 2322.83);
  });

  await test('ECO 应用：改短 resolve undefined -> 读回端点核对通过才算成功', async function () {
    const ok = await loadEcoBoard({ ecoModifyUndefined: true });
    await ok.ctx.bgaEcoPreview();
    await ok.ctx.bgaEcoApply();
    assert.strictEqual(ok.st.ecoUndo.aborted, null);
    assert.strictEqual(ok.fake.calls.vias.length, 9);
    assert.ok(ok.fake.calls.lineGets.indexOf('bus1') >= 0, '必须读回核对');
    // 动手之前就读不回来：无法确认板子是不是还是预览时的样子 -> 不动手，要求重新预览
    const noRead = await loadEcoBoard({ ecoModifyUndefined: true, ecoLineGetMissing: true });
    await noRead.ctx.bgaEcoPreview();
    await noRead.ctx.bgaEcoApply();
    assert.strictEqual(noRead.st.ecoUndo, null, '没动手就不留账');
    assert.strictEqual(noRead.fake.calls.lineMods.length, 0);
    assert.ok(lastToast(noRead.fake).msg.indexOf('重新预览') >= 0, lastToast(noRead.fake).msg);

    // 改短已发出、结果读不回来：账必须还在，不能说"板子未改动"
    const blind = await loadEcoBoard({ ecoModifyUndefined: true, ecoLineGetFailAfter: 1 });
    await blind.ctx.bgaEcoPreview();
    await blind.ctx.bgaEcoApply();
    assert.ok(blind.st.ecoUndo && blind.st.ecoUndo.cuts.length === 1, '账本不能丢');
    assert.strictEqual(blind.st.ecoUndo.uncertain, true);
    assert.ok(lastToast(blind.fake).msg.indexOf('无法核对') >= 0, lastToast(blind.fake).msg);
    assert.ok(lastToast(blind.fake).msg.indexOf('撤销') >= 0, lastToast(blind.fake).msg);
    assert.strictEqual(blind.fake.calls.vias.length, 0);
    assert.notStrictEqual(blind.fake.live.lines.bus1.y2, 2322.83, '线确实被改短了');
    // 平台恢复正常后撤销：改回原端点，账本清掉
    blind.cfg.ecoModifyUndefined = null;
    blind.cfg.ecoLineGetFailAfter = null;
    await blind.ctx.bgaEcoUndo();
    assert.strictEqual(blind.st.ecoUndo, null);
    assert.strictEqual(blind.fake.live.lines.bus1.y2, 2322.83, '撤销把线改回了原端点');
  });

  await test('ECO 应用：窗口内线段删不掉 -> 停手，不改短、不新建', async function () {
    const { ctx, fake, st } = await loadEcoBoard({
      boardLines: [
        { id: 'bus1', net: 'BUS', layer: 1, x1: 1088.58, y1: 1771.65, x2: 1088.58, y2: 2322.83, w: 3.937 },
        { id: 'stub', net: 'BUS', layer: 1, x1: 1080, y1: 2100, x2: 1088.58, y2: 2100, w: 3.937 }
      ],
      ecoDeleteFail: ['stub']
    });
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, true, st.eco.reasonText);
    assert.strictEqual(st.eco.result.removed.length, 2);
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.lineMods.length, 0, '不该改短总线');
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.strictEqual(st.ecoUndo, null, '什么都没改就不留账');
    assert.ok(lastToast(fake).msg.indexOf('没能删掉') >= 0 && lastToast(fake).msg.indexOf('未改动') >= 0, lastToast(fake).msg);
    assert.ok(fake.live.lines.stub, '板子未改动');
    assert.strictEqual(fake.live.lines.bus1.y2, 2322.83);
    await ctx.bgaEcoUndo();
    assert.strictEqual(st.ecoUndo, null);
  });

  await test('ECO 应用：删线已发出后读不回 ID 列表 -> 停手，账本保留（不能说"未改动"），撤销能恢复', async function () {
    const { ctx, fake, st } = await loadEcoBoard({
      boardLines: [
        { id: 'bus1', net: 'BUS', layer: 1, x1: 1088.58, y1: 1771.65, x2: 1088.58, y2: 2322.83, w: 3.937 },
        { id: 'stub', net: 'BUS', layer: 1, x1: 1080, y1: 2100, x2: 1088.58, y2: 2100, w: 3.937 }
      ],
      ecoIdsRejectAfter: 1          // 快照读得到；删完线之后再读就拒绝
    });
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, true, st.eco.reasonText);
    await ctx.bgaEcoApply();
    assert.strictEqual(st.ecoUndo.delLines.length, 1, '删除已发出，账本里必须有它');
    assert.strictEqual(st.ecoUndo.uncertain, true);
    assert.strictEqual(fake.calls.lineMods.length, 0, '不确定时不再往下做');
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.ok(lastToast(fake).msg.indexOf('撤销') >= 0, lastToast(fake).msg);
    assert.strictEqual(fake.live.lines.stub, undefined, '线确实已被删');
    await ctx.bgaEcoUndo();
    // 重建出来的线是新图元（新 id），按几何找回来
    const rebuilt = Object.keys(fake.live.lines).map(function (id) { return fake.live.lines[id]; }).filter(function (ln) { return ln.x1 === 1080 && ln.y2 === 2100 && ln.net === 'BUS'; });
    assert.strictEqual(rebuilt.length, 1, '撤销重建了被删的线：' + JSON.stringify(Object.keys(fake.live.lines)));
    assert.strictEqual(st.ecoUndo, null);
  });

  await test('ECO 应用：预览后板子被改过（要动的线被挪了）-> 写前核对不一致，停手要求重新预览', async function () {
    const { ctx, fake, st } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, true);
    // 用户在画布上把这条总线挪了 0.5 mil
    fake.live.lines.bus1.y2 = 2323.33;
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.lineMods.length, 0, '不该动它');
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.ok(lastToast(fake).msg.indexOf('重新预览') >= 0, lastToast(fake).msg);
    assert.strictEqual(st.ecoUndo, null, '什么都没写，不留账');
    assert.strictEqual(fake.live.lines.bus1.y2, 2323.33);
  });

  await test('ECO：撤销卡住时可以「放弃撤销」清掉账本，之后普通「应用」恢复可用', async function () {
    const { ctx, fake, st, cfg } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    await ctx.bgaEcoApply();
    cfg.ecoDeleteFail = ['line1'];
    await ctx.bgaEcoUndo();
    assert.ok(st.ecoUndo && st.ecoUndo.stuck, '撤销未完成时标记 stuck');
    await ctx.bgaApply();
    assert.ok(lastToast(fake).msg.indexOf('ECO') >= 0, '账本在时普通「应用」仍被拦');
    await ctx.bgaEcoForget();
    assert.strictEqual(st.ecoUndo, null);
    assert.strictEqual(st.eco, null);
    cfg.ecoDeleteFail = null;
    const before = fake.calls.vias.length;
    await ctx.bgaApply();
    assert.ok(fake.calls.vias.length > before, '放弃账本后普通「应用」可以写');
  });

  await test('读板：铜皮类接口缺失 -> 拒绝；铺铜读不到 -> 只标记 blind（面板提示）', async function () {
    const noLine = await loadEcoBoard({ noLineApi: true });
    await noLine.ctx.bgaEcoPreview();
    assert.strictEqual(noLine.st.eco.result.ok, false);
    assert.strictEqual(noLine.st.eco.result.reason, 'read-failed');
    assert.ok(noLine.st.eco.reasonText.indexOf('读板失败') >= 0, noLine.st.eco.reasonText);
    assert.strictEqual(noLine.st.eco.blind, false);

    const blindPour = await loadEcoBoard({ noPourApi: true });
    await blindPour.ctx.bgaEcoPreview();
    assert.strictEqual(blindPour.st.eco.blind, true);
    assert.ok(blindPour.st.eco.board.notes.some(function (n) { return n.indexOf('覆铜') >= 0; }), blindPour.st.eco.board.notes.join('|'));
  });

  await test('ECO 应用：读不到图元 ID 列表 -> 不动板子', async function () {
    const noApi = await loadEcoBoard({ noIdsApi: true });
    await noApi.ctx.bgaEcoPreview();
    await noApi.ctx.bgaEcoApply();
    assert.strictEqual(noApi.fake.calls.lineMods.length, 0);
    assert.strictEqual(noApi.fake.calls.vias.length, 0);
    assert.strictEqual(noApi.st.ecoUndo, null);
    assert.strictEqual(lastToast(noApi.fake).type, 'error');

    const reject = await loadEcoBoard({ ecoIdsReject: true });
    await reject.ctx.bgaEcoPreview();
    await reject.ctx.bgaEcoApply();
    assert.strictEqual(reject.fake.calls.lineMods.length, 0);
    assert.strictEqual(reject.fake.calls.vias.length, 0);
    assert.strictEqual(reject.st.ecoUndo, null);
    assert.ok(lastToast(reject.fake).msg.indexOf('未改动') >= 0, lastToast(reject.fake).msg);
  });

  await test('ECO 应用：create 成功但 resolve undefined（真机形状）-> 账本按 ID 差集仍然齐全，撤销干净', async function () {
    const { ctx, fake, st } = await loadEcoBoard({ ecoCreateUndefined: true });
    await ctx.bgaEcoPreview();
    await ctx.bgaEcoApply();
    const log = st.ecoUndo;
    assert.strictEqual(log.aborted, null);
    assert.ok(log.unknown > 0, '返回值未知要计数');
    assert.strictEqual(log.newVias.length, 9);
    assert.strictEqual(log.newLines.length, fake.calls.lines.length);
    await ctx.bgaEcoUndo();
    assert.strictEqual(Object.keys(fake.live.vias).length, 0);
    assert.deepStrictEqual(Object.keys(fake.live.lines), ['bus1']);
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
    assert.strictEqual(st.ecoUndo, null);
  });

  await test('ECO 撤销：某条新建线删不掉 -> 账本留着失败项，再点一次可重试', async function () {
    const { ctx, fake, st, cfg } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    await ctx.bgaEcoApply();
    cfg.ecoDeleteFail = ['line1'];
    await ctx.bgaEcoUndo();
    assert.ok(st.ecoUndo, '撤销未完成时账本必须留着');
    assert.ok(st.ecoUndo.newLines.indexOf('line1') >= 0);
    assert.strictEqual(lastToast(fake).type, 'warn');
    assert.ok(lastToast(fake).msg.indexOf('撤销未完成') >= 0, lastToast(fake).msg);
    cfg.ecoDeleteFail = null;
    await ctx.bgaEcoUndo();
    assert.strictEqual(st.ecoUndo, null);
    assert.deepStrictEqual(Object.keys(fake.live.lines), ['bus1']);
    assert.strictEqual(fake.live.lines.bus1.y1, 1771.65);
  });

  await test('ECO：重复应用被拒；重新预览不冲掉撤销账本；账本在时不能再应用', async function () {
    const { ctx, fake, st } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    await ctx.bgaEcoApply();
    const log = st.ecoUndo;
    const vias = fake.calls.vias.length;
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.vias.length, vias, '不该写第二份');
    assert.strictEqual(lastToast(fake).type, 'warn');
    const again = await ctx.bgaEcoPreview();
    assert.ok(again && again.result);
    assert.strictEqual(st.ecoUndo, log, '重新预览不冲掉撤销账本');
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.vias.length, vias);
    await ctx.bgaEcoUndo();
    assert.strictEqual(st.ecoUndo, null);
  });

  await test('ECO：计划一变（改参数）旧的预览结果立即失效', async function () {
    const { ctx, fake, st } = await loadEcoBoard();
    await ctx.bgaEcoPreview();
    assert.ok(st.eco);
    ctx.bgaSetParams({ trackWidth: 0.12 });
    assert.strictEqual(st.eco, null);
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.ok(lastToast(fake).msg.indexOf('ECO 预览') >= 0, lastToast(fake).msg);
  });

  await test('ECO 与普通「应用」互斥：ECO 之后不能再「应用」；普通「应用」之后要先撤销才能 ECO', async function () {
    const a = await loadEcoBoard();
    await a.ctx.bgaEcoPreview();
    await a.ctx.bgaEcoApply();
    const vias = a.fake.calls.vias.length;
    await a.ctx.bgaApply();
    assert.strictEqual(a.fake.calls.vias.length, vias, '普通「应用」不该再写一份扇出');
    assert.strictEqual(lastToast(a.fake).type, 'warn');

    const b = await loadEcoBoard();
    await b.ctx.bgaApply();
    assert.ok(b.st.lastApply, '普通「应用」已写出扇出');
    const viasB = b.fake.calls.vias.length;
    const res = await b.ctx.bgaEcoPreview();
    assert.strictEqual(res, null);
    assert.strictEqual(b.fake.calls.vias.length, viasB);
    assert.ok(lastToast(b.fake).msg.indexOf('撤销') >= 0, lastToast(b.fake).msg);
  });

  await test('ECO 预览：差分对（按网络名识别）默认不拆 -> protected-net', async function () {
    const { ctx, st } = await loadEcoBoard({
      boardLines: [
        { id: 'bus1', net: 'CLK_P', layer: 1, x1: 1088.58, y1: 1771.65, x2: 1088.58, y2: 2322.83, w: 3.937 },
        { id: 'mate', net: 'CLK_N', layer: 1, x1: 1500, y1: 1771.65, x2: 1500, y2: 2322.83, w: 3.937 }
      ]
    });
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, false);
    assert.strictEqual(st.eco.result.reason, 'protected-net');
    assert.ok(st.eco.reasonText.indexOf('CLK_P') >= 0, st.eco.reasonText);
    assert.deepStrictEqual(plain(st.eco.result.removed), []);
  });

  await test('ECO 选项：取消「差分对不拆」后差分对按单端重布（不再 protected-net），改选项使旧预览失效', async function () {
    const { ctx, st } = await loadEcoBoard({
      boardLines: [
        { id: 'bus1', net: 'CLK_P', layer: 1, x1: 1088.58, y1: 1771.65, x2: 1088.58, y2: 2322.83, w: 3.937 },
        { id: 'mate', net: 'CLK_N', layer: 1, x1: 1500, y1: 1771.65, x2: 1500, y2: 2322.83, w: 3.937 }
      ]
    });
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.reason, 'protected-net');
    assert.strictEqual(ctx.bgaEcoOption({ protectDiff: false }), false);
    assert.strictEqual(st.eco, null, '改选项后旧的预览结果失效');
    await ctx.bgaEcoPreview();
    assert.notStrictEqual(st.eco.result.reason, 'protected-net');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.eco.result.victims)), ['CLK_P']);
    assert.strictEqual(ctx.bgaEcoOption({ protectDiff: true }), true);
  });

  await test('ECO 预览：锁定的折线挡路 / 牺牲者网络里有锁定走线 -> locked', async function () {
    const poly = await loadEcoBoard({
      boardPolylines: [{ id: 'pl1', net: 'PL', layer: 1, w: 4, pts: [[1088.58, 1900], [1088.58, 2200]] }]
    });
    await poly.ctx.bgaEcoPreview();
    assert.strictEqual(poly.st.eco.result.ok, false);
    assert.strictEqual(poly.st.eco.result.reason, 'locked');

    const lk = await loadEcoBoard({
      boardLines: [
        { id: 'bus1', net: 'BUS', layer: 1, x1: 1088.58, y1: 1771.65, x2: 1088.58, y2: 2322.83, w: 3.937 },
        // 同网络、跨窗口、平台锁定：自己没压到计划铜皮，但不能按窗口切
        { id: 'lk', net: 'BUS', layer: 1, x1: 1200, y1: 1800, x2: 1200, y2: 2300, w: 3.937, lock: true }
      ]
    });
    await lk.ctx.bgaEcoPreview();
    assert.strictEqual(lk.st.eco.result.ok, false);
    assert.strictEqual(lk.st.eco.result.reason, 'locked');
    assert.deepStrictEqual(plain(lk.st.eco.result.lockedNets), ['BUS']);
    assert.deepStrictEqual(plain(lk.st.eco.result.removed), []);
  });

  await test('ECO 预览：矩形焊盘按真实外形判间距（内切圆会漏报的那一档）', async function () {
    // 焊盘长边朝向孔：左缘离孔缘 0.05mm（< 0.15mm 间距）；按内切圆算则是 0.4mm，会漏报
    const base = { id: 'rp1', parent: 'other', x: 1108.59, y: 2078.75, pad: ['RECT', 40, 12, 0], net: 'OTHER', layer: 1 };
    const flat = await loadEcoBoard({ boardPads: [Object.assign({}, base, { rotation: 0 })] });
    await flat.ctx.bgaEcoPreview();
    assert.strictEqual(flat.st.eco.result.ok, false);
    assert.strictEqual(flat.st.eco.result.reason, 'drc');

    const skew = await loadEcoBoard({ boardPads: [Object.assign({}, base, { rotation: 30 })] });
    await skew.ctx.bgaEcoPreview();
    assert.strictEqual(skew.st.eco.result.ok, false, '任意旋转按外接圆：保守拒绝');

    const turned = await loadEcoBoard({ boardPads: [Object.assign({}, base, { rotation: 90 })] });
    await turned.ctx.bgaEcoPreview();
    assert.strictEqual(turned.st.eco.result.ok, true, '旋转 90° 后长边不朝向孔：没有冲突');
  });

  await test('ECO 预览：铺铜只报告（带网络名），不阻止应用', async function () {
    const { ctx, st } = await loadEcoBoard({
      boardPours: [{ id: 'g1', net: 'PGND', layer: 1, pts: [[1070, 2070], [1090, 2070], [1090, 2090], [1070, 2090]] }]
    });
    await ctx.bgaEcoPreview();
    assert.strictEqual(st.eco.result.ok, true, st.eco.reasonText);
    assert.strictEqual(st.eco.result.pourTouch.length, 1);
    assert.strictEqual(st.eco.result.pourTouch[0].net, 'PGND');
    assert.ok(st.eco.result.pourTouch[0].hits >= 1);
  });

  await test('ECO 预览：读板失败 -> read-failed，应用被拒且不写板子', async function () {
    const { ctx, fake, st } = await loadEcoBoard({ viasReject: true });
    const eco = await ctx.bgaEcoPreview();
    assert.strictEqual(eco.result.ok, false);
    assert.strictEqual(eco.result.reason, 'read-failed');
    assert.ok(eco.reasonText.indexOf('读板失败') >= 0, eco.reasonText);
    await ctx.bgaEcoApply();
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.strictEqual(fake.calls.lineMods.length, 0);
    assert.strictEqual(st.ecoUndo, null);
    assert.strictEqual(lastToast(fake).type, 'error');
  });

  await test('ECO 预览：没有器件或没有计划时只提示', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    const res = await ctx.bgaEcoPreview();
    assert.strictEqual(res, null);
    assert.ok(lastToast(fake).msg.indexOf('请先选择器件') >= 0, lastToast(fake).msg);
  });

  console.log('\n' + passed + ' passed');
}

main().catch(function (e) {
  console.error('\nFAILED: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
