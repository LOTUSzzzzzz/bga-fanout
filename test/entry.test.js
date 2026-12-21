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
    return { text: fs.readFileSync(BUNDLE, 'utf8'), from: 'js/index.js (packed bundle)' };
  }
  const geo = fs.readFileSync(path.join(ROOT, 'src', 'geometry.js'), 'utf8');
  const entry = fs.readFileSync(path.join(ROOT, 'src', 'entry.js'), 'utf8');
  return { text: geo + '\r\n' + entry, from: 'src/geometry.js + src/entry.js (NOT packed)' };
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

// 真机（4.1.130）getCurrentRuleConfiguration 的结构：{ name, config: { Physics: { ... } } }，
// 盲埋孔规则在 config.Physics['Blind/Buried Via'].blindVia.table。
function makeRealRuleConfig(table) {
  return {
    name: 'JLCPCB Capability(Ten Layers Board)',
    config: {
      Physics: {
        'Blind/Buried Via': { blindVia: { editName: 'blindVia', isSetDefault: true, table: table || [] } },
        'Via Size': { viaSize: { editName: 'viaSize', unit: 'mm', isSetDefault: true, form: {
          viaOuterdiameterMin: 0.5, viaOuterdiameterMax: 10, viaOuterdiameterDefault: 0.61,
          viaInnerdiameterMin: 0.3, viaInnerdiameterMax: 6.3, viaInnerdiameterDefault: 0.305
        } } }
      }
    }
  };
}
function realRule(name, s, e, key) {
  return { name: name, startLayer: s, endLayer: e, used: false, key: key || 'blind0', viaSizeRule: '' };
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
    viaDeletes: [], lineDeletes: [], viaGets: [],
    // Task 10 设计规则：overwriteCurrentRuleConfiguration 收到的配置对象原样记账。
    ruleWrites: [],
    // Task 11 顶栏折叠：modifyIFrame 收到的 (id, opts) 原样记账；order 记调用先后，
    // 用来证明"先把窗口改回 660，再 show"。
    frameMods: [], order: []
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
            getState_Rotation: function () { return spec.rotation; },
            footprint: spec.footprint || null
          });
        }
        if (cfg.component === null) { return Promise.resolve(null); }
        return Promise.resolve({
          getState_Designator: function () { return 'U1'; },
          getState_X: function () { return 5000; },
          getState_Y: function () { return 6000; },
          getState_Rotation: function () { return 0; },
          footprint: cfg.footprint || null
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
    },
    // 封装源文件（丝印外框）：cfg.footprintSource 给字符串；cfg.footprintSourceReject 模拟读失败。
    lib_Footprint: {
      getDocumentSource: function (uuid, libUuid) {
        calls.footprintSource = { uuid: uuid, libUuid: libUuid };
        if (cfg.footprintSourceReject) { return Promise.reject(new Error('footprint source read failed')); }
        if (cfg.footprintSourceDeferred) {
          // 读的过程由用例控制：先挂着，用例调 calls.resolveFootprintSource / rejectFootprintSource 才落定。
          return new Promise(function (resolve, reject) {
            calls.resolveFootprintSource = resolve;
            calls.rejectFootprintSource = reject;
          });
        }
        return Promise.resolve(cfg.footprintSource === undefined ? '' : cfg.footprintSource);
      }
    }
  };
  // cfg.noSelectByIdApi：老客户端没有按 ID 选中 / 读已选 ID 的接口。
  if (cfg.noSelectByIdApi) {
    eda.pcb_SelectControl.doSelectPrimitives = undefined;
    eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId = undefined;
  }

  // ===== Task 7：图元写入接口 =====
  // 形状照官方文档：create 返回 promise（也可能同步抛）。假桩一律异步 resolve，
  // 这样"同时在飞"的条数才有意义（同步 resolve 会让并发度永远等于批大小）。
  // cfg.viaFailNets / cfg.lineFailNets：命中这些网络的 create 直接 reject，模拟单条失败。
  eda.pcb_PrimitiveVia = {
    create: function (net, x, y, drill, dia, viaType, blindName) {
      calls.vias.push({ net: net, x: x, y: y, drill: drill, dia: dia, viaType: viaType, blindName: blindName });
      viaPeak.now++;
      if (viaPeak.now > viaPeak.max) { viaPeak.max = viaPeak.now; }
      const seq = calls.vias.length;
      return Promise.resolve().then(function () {
        viaPeak.now--;
        if (cfg.viaFailNets && cfg.viaFailNets.indexOf(net) >= 0) {
          throw new Error('via create failed: ' + net);
        }
        return { id: 'via' + seq };
      });
    },
    // Task 9：删除。calls.viaDeletes 记下每次收到的参数（原样）。
    //   cfg.viaDeleteReject      每次都 reject
    //   cfg.viaDeleteFalse       resolve false（平台用返回值表示失败）
    //   cfg.viaDeleteRejectOver  数组长度 > N 时 reject（模拟批量上限）
    //   cfg.viaDeleteBareOnly    数组形式一律 reject，裸 id 字符串才成功
    //   cfg.viaDeleteObjectOnly  数组与裸 id 都 reject，只有对象（get 读回来的）成功
    //   cfg.viaDeleteRejectIds   这些 id 的任何形式都 reject
    delete: function (ids) {
      calls.viaDeletes.push(ids);
      const isArr = Array.isArray(ids);
      const isObj = !isArr && !!ids && typeof ids === 'object';
      const list = isArr ? ids : [ids];
      const bad = cfg.viaDeleteRejectIds || [];
      const hit = list.some(function (id) {
        return bad.indexOf(id) >= 0 || (!!id && typeof id === 'object' && bad.indexOf(id.id) >= 0);
      });
      if (cfg.viaDeleteReject) { return Promise.reject(new Error('via delete failed')); }
      if (hit) { return Promise.reject(new Error('via delete: bad id ' + (isObj ? ids.id : list[0]))); }
      if (cfg.viaDeleteRejectOver !== undefined && isArr && ids.length > cfg.viaDeleteRejectOver) {
        return Promise.reject(new Error('via delete: too many ids'));
      }
      if (cfg.viaDeleteBareOnly && isArr) { return Promise.reject(new Error('via delete: array not supported')); }
      if (cfg.viaDeleteObjectOnly && !isObj) { return Promise.reject(new Error('via delete: id not supported')); }
      if (cfg.viaDeleteFalse) { return Promise.resolve(false); }
      return Promise.resolve(true);
    },
    get: function (id) {
      calls.viaGets.push(id);
      return Promise.resolve({ id: id, primitiveId: id });
    }
  };
  eda.pcb_PrimitiveLine = {
    create: function (net, layer, x1, y1, x2, y2, width) {
      calls.lines.push({ net: net, layer: layer, x1: x1, y1: y1, x2: x2, y2: y2, width: width });
      if (cfg.lineFailNets && cfg.lineFailNets.indexOf(net) >= 0) {
        return Promise.reject(new Error('line create failed: ' + net));
      }
      return Promise.resolve({ id: 'line' + calls.lines.length });
    },
    delete: function (ids) {
      calls.lineDeletes.push(ids);
      if (cfg.lineDeleteReject) { return Promise.reject(new Error('line delete failed')); }
      if (cfg.lineDeleteFalse) { return Promise.resolve(false); }
      return Promise.resolve(true);
    }
  };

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
    // boardRef：测试中途可以换板子的规则（模拟用户在 EDA 里加了盲埋孔规则）。
    const boardRef = cfg.boardRef || { value: (cfg.ruleConfig !== undefined) ? cfg.ruleConfig : makeRuleConfig() };
    const readBoard = function () {
      if (cfg.ruleRaw) { return boardRef.value; }
      return JSON.parse(JSON.stringify(boardRef.value));
    };
    eda.pcb_Drc = {
      getCurrentRuleConfiguration: function () {
        if (cfg.ruleGetThrows) { throw new Error('rule read failed'); }
        // 0.3.1：真机上这个接口还可能返回 promise / undefined / 完全不同的结构。
        if (cfg.ruleGetReject) { return Promise.reject(new Error('rule read rejected')); }
        if (Object.prototype.hasOwnProperty.call(cfg, 'ruleGetReturns')) { return cfg.ruleGetReturns; }
        // 真机返回 Promise<{ config, name }>：ruleAsync 模拟这一条。
        if (cfg.ruleAsync) { return Promise.resolve(readBoard()); }
        return readBoard();
      },
      overwriteCurrentRuleConfiguration: function (config) {
        calls.ruleWrites.push(config);
        if (cfg.ruleWriteThrows) { throw new Error('rule write failed'); }
        if (Object.prototype.hasOwnProperty.call(cfg, 'ruleWriteReturns')) { return cfg.ruleWriteReturns; }
        const copy = JSON.parse(JSON.stringify(config));
        // 真机结构：写回的是 config 字段，板子仍是 { config, name }。
        boardRef.value = (boardRef.value && boardRef.value.config) ? { name: boardRef.value.name, config: copy } : copy;
        return true;
      }
    };
  }

  // 铜箔层数（真机：Promise<number>）。默认 10 层：不关心层数的用例不该被"层数太低"挡住。
  if (!cfg.noLayerApi) {
    eda.pcb_Layer = {
      getTheNumberOfCopperLayers: function () {
        if (cfg.layerThrows) { return Promise.reject(new Error('layer read failed')); }
        return Promise.resolve(cfg.layerCount === undefined ? 10 : cfg.layerCount);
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
    assert.strictEqual(open[2], 1250);   // 两列侧栏（参数 244 + 网络选择 405）+ 画布 552
    assert.strictEqual(open[3], 660);
    assert.strictEqual(open[4], 'bgaFanout');
    assert.strictEqual(open[5].title, '自定义BGA扇出');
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
    // 读 957 个焊盘要花一两秒，心跳 TTL 只有 2 秒：真弹窗每 250ms 刷一次心跳。
    // 测试里把心跳定义成"永远刚写过"的活值，不让机器快慢决定这条用例的结果。
    Object.defineProperty(fake.eda, '__bgaFanoutAlive', {
      configurable: true,
      get: function () { return Date.now(); },
      set: function () {}
    });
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

  // ============ 单颗焊盘的勾选（allowedPads，按焊盘在 st.pads 里的序号） ============
  // st.allowedPads 是 vm 里造的对象（原型属另一个 realm），过一遍 JSON 再比；字段不存在时得 null。
  function padsMapOf(st) { return JSON.parse(JSON.stringify(st.allowedPads === undefined ? null : st.allowedPads)); }


  await test('单颗勾选：bgaSetNets(map, padsMap) 记进 allowedPads，计划只多这一颗', async function () {
    const { ctx, st } = await loadMixed();
    assert.strictEqual(st.plan.items.length, 4, '默认只扇 4 个信号球');
    const gndIdx = st.pads.findIndex(function (p) { return p.net === 'GND'; });
    ctx.bgaSetNets(st.allowedNets, { [gndIdx]: true });
    assert.deepStrictEqual(padsMapOf(st), { [gndIdx]: true });
    assert.strictEqual(st.plan.items.length, 5, '只多这一颗地网络球');
    assert.ok(st.plan.items.some(function (it) { return it.net === 'GND'; }));
    assert.strictEqual(st.plan.skipped.deselected, 11);
  });

  await test('单颗取消：显式 false 优先于网络清单', async function () {
    const { ctx, st } = await loadMixed();
    const sigIdx = st.pads.findIndex(function (p) { return p.net === 'SIG_3_0'; });
    ctx.bgaSetNets(st.allowedNets, { [sigIdx]: false });
    assert.strictEqual(st.plan.items.length, 3);
    assert.ok(!st.plan.items.some(function (it) { return it.net === 'SIG_3_0'; }));
  });

  await test('单颗勾选：map 为 null 时网络清单不变；不带 padsMap 时单颗勾选保留', async function () {
    const { ctx, st } = await loadMixed();
    const gndIdx = st.pads.findIndex(function (p) { return p.net === 'GND'; });
    const noneIdx = st.pads.findIndex(function (p) { return p.net === ''; });
    ctx.bgaSetNets(null, { [gndIdx]: true, [noneIdx]: true });
    assert.strictEqual(st.allowedNets['GND'], false, '网络清单不该被改');
    assert.strictEqual(st.plan.items.length, 6, '4 信号 + 1 地 + 1 无网络');
    ctx.bgaSetNets({
      'GND': false, 'VCC_3V3': false, '': false,
      'SIG_3_0': true, 'SIG_3_1': true, 'SIG_3_2': true, 'SIG_3_3': true
    });
    assert.deepStrictEqual(padsMapOf(st), { [gndIdx]: true, [noneIdx]: true });
    assert.strictEqual(st.plan.items.length, 6);
  });

  await test('单颗勾选：跳过电源/地的开关整组重置时一并清掉', async function () {
    const { ctx, st } = await loadMixed();
    ctx.bgaSetNets(st.allowedNets, { 0: true, 8: true });
    assert.strictEqual(st.plan.items.length, 6);
    ctx.bgaSetParams({ skipPower: false });
    assert.deepStrictEqual(padsMapOf(st), {});
    assert.strictEqual(st.plan.items.length, 12, '电源/地整组放行，无网络球仍跳过');
  });

  await test('单颗勾选：换器件后清空', async function () {
    const { ctx, st } = await loadMixed();
    ctx.bgaSetNets(st.allowedNets, { 0: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    assert.deepStrictEqual(padsMapOf(st), {});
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
    // 整批失败后逐个补删：每个 id 试"单元素数组"和"裸 id"两次 -> 1 + 9×2
    assert.strictEqual(fake.calls.lineDeletes.length, 19, '短线 delete 调用次数 ' + fake.calls.lineDeletes.length);
    assert.ok(st.lastApply, '部分失败时 lastApply 被整个清空了（失败的图元再也撤不掉）');
    assert.deepStrictEqual([...st.lastApply.vias], [], '已删掉的过孔 id 还留着，重试会重复删除');
    assert.deepStrictEqual([...st.lastApply.lines], lineIds, '失败的短线 id 没保留');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('失败 9') >= 0, last.msg);
    assert.ok(last.msg.indexOf('line delete failed') >= 0, '提示里没有平台给的原因：' + last.msg);
    assert.strictEqual(last.type, 'warn', '部分失败却报了 ' + last.type);
  });

  await test('bgaUndoLastApply：delete 返回 false 也算失败（不再报成功）', async function () {
    const { ctx, fake, st } = await loadPlanned({ viaDeleteFalse: true, lineDeleteFalse: true });
    await ctx.bgaApply();
    const viaIds = [...st.lastApply.vias];
    await ctx.bgaUndoLastApply();
    await settle();
    assert.ok(st.lastApply, '全部失败时撤销清单被清空了');
    assert.deepStrictEqual([...st.lastApply.vias], viaIds);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('失败 18') >= 0, last.msg);
    assert.strictEqual(last.type, 'warn');
  });

  await test('bgaUndoLastApply：批量被拒 -> 逐个补删（单元素数组 -> 裸 id），全部救回', async function () {
    const { ctx, fake, st } = await loadPlanned({ viaDeleteBareOnly: true });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null, '补删全部成功后清单应清空');
    // 先试一批（9 个）；失败后每个 id 试"单元素数组"和"裸 id"两次 -> 1 + 9×2
    assert.strictEqual(fake.calls.viaDeletes.length, 19, '过孔 delete 调用次数 ' + fake.calls.viaDeletes.length);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已撤销 9 个过孔、9 段短线', last.msg);
    assert.strictEqual(last.type, 'success');
  });

  await test('bgaUndoLastApply：按 id 删不掉但能按对象删（get 读回来）-> 救回', async function () {
    const { ctx, fake, st } = await loadPlanned({ viaDeleteObjectOnly: true });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null);
    assert.deepStrictEqual(fake.calls.viaGets,
      ['via1', 'via2', 'via3', 'via4', 'via5', 'via6', 'via7', 'via8', 'via9']);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.type, 'success', last.msg);
  });

  await test('bgaUndoLastApply：个别 id 删不掉 -> 只留那几个，提示带原因', async function () {
    const { ctx, fake, st } = await loadPlanned({ viaDeleteRejectIds: ['via3'] });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    assert.ok(st.lastApply);
    assert.deepStrictEqual([...st.lastApply.vias], ['via3']);
    assert.deepStrictEqual([...st.lastApply.lines], []);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('失败 1') >= 0, last.msg);
    assert.ok(last.msg.indexOf('bad id via3') >= 0, '提示里没有平台给的原因：' + last.msg);
    assert.strictEqual(last.type, 'warn');
  });

  await test('bgaUndoLastApply：批量有上限（>10 个被拒）-> 121 个过孔按 10 个一批全删掉', async function () {
    const { ctx, fake, st } = await loadPlanned({ pins: makeGridPinsRC(11, 11), viaDeleteRejectOver: 10 });
    assert.strictEqual(st.plan.items.length, 121);
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null);
    const batches = fake.calls.viaDeletes.filter(function (ids) { return Array.isArray(ids); });
    assert.strictEqual(batches.length, 13, '121 个应分成 13 批（12×10 + 1），实际 ' + batches.length);
    assert.ok(batches.every(function (ids) { return ids.length <= 10; }));
    assert.strictEqual(batches[12].length, 1, '最后一批应只剩 1 个');
    const total = fake.calls.viaDeletes.reduce(function (n, ids) { return n + (Array.isArray(ids) ? ids.length : 1); }, 0);
    assert.strictEqual(total, 121, '删的 id 总数 ' + total);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已撤销 121 个过孔、121 段短线', last.msg);
  });

  await test('连续应用两次 -> 撤销两次各撤一批，第三次提示没有可撤销的扇出', async function () {
    const { ctx, fake, st } = await loadPlanned();
    await ctx.bgaApply();
    const firstVias = [...st.lastApply.vias];
    await ctx.bgaApply();
    const secondVias = [...st.lastApply.vias];
    assert.notDeepStrictEqual(firstVias, secondVias);
    await ctx.bgaUndoLastApply();
    await settle();
    assert.deepStrictEqual([...st.lastApply.vias], firstVias, '撤掉第二批后应露出第一批');
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null);
    await ctx.bgaUndoLastApply();   // 第三次：没有可撤的了
    await settle();
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '没有可撤销的扇出');
  });

  await test('撤销历史最多保留 5 次：应用 7 次后一共能撤 6 次', async function () {
    const { ctx, st } = await loadPlanned();
    for (let i = 0; i < 7; i++) { await ctx.bgaApply(); }
    let n = 0;
    while (st.lastApply && n < 12) { await ctx.bgaUndoLastApply(); await settle(); n++; }
    assert.strictEqual(n, 6, '能撤的次数 ' + n);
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

  // ============ 重做（撤销的逆操作）============

  await test('撤销后可以重做：把刚撤掉的过孔与短线原样写回，并重新记入撤销清单', async function () {
    const { ctx, fake, st } = await loadPlanned();
    await ctx.bgaApply();
    const viasBefore = fake.calls.vias.map(function (v) { return JSON.stringify(v); });
    const linesBefore = fake.calls.lines.map(function (l) { return JSON.stringify(l); });
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null);
    assert.strictEqual(st.redoStack.length, 1);

    await ctx.bgaRedoLastApply();
    await settle();

    assert.strictEqual(fake.calls.vias.length, 18);
    assert.strictEqual(fake.calls.lines.length, 18);
    assert.deepStrictEqual(fake.calls.vias.slice(9).map(function (v) { return JSON.stringify(v); }), viasBefore);
    assert.deepStrictEqual(fake.calls.lines.slice(9).map(function (l) { return JSON.stringify(l); }), linesBefore);
    assert.strictEqual(st.redoStack.length, 0);
    assert.strictEqual(st.lastApply.vias.length, 9);
    assert.strictEqual(st.lastApply.lines.length, 9);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '已重做 9 个过孔、9 段短线', last.msg);
    assert.strictEqual(last.type, 'success');
  });

  await test('重做用当时的参数：撤销之后改了参数，重做仍写回原来的尺寸', async function () {
    const { ctx, fake, st } = await loadPlanned();
    await ctx.bgaApply();                       // 默认 0.4 / 0.2 / 线宽 0.15
    await ctx.bgaUndoLastApply();
    await settle();
    ctx.bgaSetParams({ viaDiameter: 0.3, viaDrill: 0.15, trackWidth: 0.09 });
    await ctx.bgaRedoLastApply();
    await settle();
    const v = fake.calls.vias[fake.calls.vias.length - 1];
    assert.ok(Math.abs(v.dia - 0.4 / MIL2MM) < 1e-6 && Math.abs(v.drill - 0.2 / MIL2MM) < 1e-6, JSON.stringify(v));
    const l = fake.calls.lines[fake.calls.lines.length - 1];
    assert.ok(Math.abs(l.width - 0.15 / MIL2MM) < 1e-6, JSON.stringify(l));
  });

  await test('重做后再撤销：撤掉的是重做写出的那一批；可以再重做', async function () {
    const { ctx, fake, st } = await loadPlanned();
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    await ctx.bgaRedoLastApply();
    await settle();
    const redoVias = [...st.lastApply.vias];
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null);
    assert.strictEqual(st.redoStack.length, 1);
    const deleted = fake.calls.viaDeletes[fake.calls.viaDeletes.length - 1];
    assert.deepStrictEqual([...deleted], redoVias, '撤销删掉的应是重做写出的那批');
    await ctx.bgaRedoLastApply();
    await settle();
    assert.strictEqual(fake.calls.vias.length, 27);
    assert.strictEqual(st.redoStack.length, 0);
  });

  await test('没有可重做的 -> 只提示，不写图元', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    await ctx.bgaRedoLastApply();
    await settle();
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.strictEqual(fake.calls.lines.length, 0);
    assert.strictEqual(fake.calls.toasts[0].msg, '没有可重做的扇出');
    assert.strictEqual(fake.calls.toasts[0].type, 'info');
  });

  await test('新的应用会清空重做栈', async function () {
    const { ctx, st } = await loadPlanned();
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.redoStack.length, 1);
    await ctx.bgaApply();
    await settle();
    assert.strictEqual(st.redoStack.length, 0, '新的应用之后不该还能重做更早撤销的那批');
  });

  await test('撤销只撤掉一部分时不进重做栈', async function () {
    const { ctx, st } = await loadPlanned({ viaDeleteRejectIds: ['via3'] });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    assert.ok(st.lastApply, '部分失败时清单应留着');
    assert.strictEqual((st.redoStack || []).length, 0, '部分撤销的批次不该进重做栈');
  });

  await test('重做时一个都写不出来 -> 放回重做栈，可再点一次', async function () {
    const cfg = { frame: 'show', pins: makeGridPins(3) };
    const { ctx, fake } = load(cfg);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    const allNets = [];
    for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) { allNets.push('SIG_' + r + '_' + c); } }
    cfg.viaFailNets = allNets;
    await ctx.bgaRedoLastApply();
    await settle();
    assert.strictEqual(st.redoStack.length, 1, '一条都没写出来，重做栈应保留');
    assert.strictEqual(st.lastApply, null);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg.indexOf('已重做 0 个过孔、0 段短线'), 0, last.msg);
    assert.ok(last.msg.indexOf('失败 9') >= 0, last.msg);
    cfg.viaFailNets = null;
    await ctx.bgaRedoLastApply();
    await settle();
    // create 的调用次数：首次应用 9 + 第一次重做全部失败 9 + 第二次重做成功 9
    assert.strictEqual(fake.calls.vias.length, 27, '过孔 create 调用次数 ' + fake.calls.vias.length);
    assert.strictEqual(st.redoStack.length, 0);
    assert.strictEqual(st.lastApply.vias.length, 9);
  });

  await test('bgaInstallActions：安装 actions.redoLast 并指向 bgaRedoLastApply', async function () {
    const { ctx } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(actions.redoLast, ctx.bgaRedoLastApply);
  });

  // ============ 版本号（0.4.2）============

  await test('版本号：extension.json 与 BGA.version 一致，且是 0.4.2', function () {
    const manifest = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'extension.json'), 'utf8'));
    assert.strictEqual(manifest.version, '0.4.2');
    const { ctx } = load({ frame: 'show' });
    assert.strictEqual(ctx.BGA.version, '0.4.2');
    assert.strictEqual(manifest.version, ctx.BGA.version, '两处版本号必须同步');
  });

  await test('版本号：开窗时写进状态，弹窗据此显示', function () {
    const { ctx, fake } = load({ frame: 'show' });
    fake.eda.__bgaFanout = { revision: 0 };   // 旧版留下的状态对象没有 version 字段
    ctx.bgaInstallActions();
    assert.strictEqual(fake.eda.__bgaFanout.version, '0.4.2');
  });

  // ============ 名称：自定义BGA扇出 ============

  await test('名称：扩展名、菜单、语言包、窗口标题、就绪提示、弹窗标题统一为「自定义BGA扇出」', async function () {
    const fs = require('fs');
    const path = require('path');
    const NAME = '自定义BGA扇出';
    const root = path.join(__dirname, '..');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension.json'), 'utf8'));
    assert.strictEqual(manifest.displayName, NAME, 'extension.json displayName');
    assert.strictEqual(manifest.headerMenus.pcb[0].title, NAME, '菜单标题');
    const locale = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'zh-Hans.json'), 'utf8'));
    assert.strictEqual(locale['extension.displayName'], NAME, '语言包 displayName');

    const { ctx, fake } = load({ frame: 'open' });
    ctx.openFanoutDialog();
    await tick();
    const open = fake.calls.iframe.filter(function (c) { return c[0] === 'open'; })[0];
    assert.strictEqual(open[5].title, NAME, '窗口标题');

    ctx.activate('onEditorPcb');
    await settle();
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, NAME + '插件已就绪', '就绪提示');

    // 内部标识不是展示名：包名、uuid、iframe id 都保持原样
    assert.strictEqual(manifest.name, 'bga-fanout');
    assert.strictEqual(manifest.uuid, ctx.BGA.uuid);
    assert.strictEqual(open[4], 'bgaFanout');

    // 弹窗里不再残留旧名字
    const html = fs.readFileSync(path.join(root, 'iframe', 'fanout.html'), 'utf8');
    assert.ok(html.indexOf('<title>' + NAME + '</title>') >= 0, '弹窗 <title>');
    assert.ok(html.indexOf('BGA 自动扇出') < 0, '弹窗里还留着旧名字');
  });

  // ============ 焊盘属性与按网络选过孔类型 ============

  // 3x3：P0 矩形（圆角 25%、旋转 90°、顶层），其余圆形；P1 底层，P2 多层。
  function makeAttrPins() {
    return makeGridPins(3).map(function (p, i) {
      return Object.assign({}, p, {
        pad: i === 0 ? ['RECT', 15.3543, 7.874, 25] : ['ELLIPSE', 15.3543, 15.3543],
        layer: i === 1 ? 2 : (i === 2 ? 12 : 1),
        rotation: i === 0 ? 90 : 0
      });
    });
  }
  function makeBlindRules() {
    return makeRuleConfig({ blinds: { content: [
      { name: 'L1-L2', staLayerId: 1, endLayerId: 15, viaSizeRule: 'r1' },
      { name: 'L2-L3', staLayerId: 15, endLayerId: 16, viaSizeRule: 'r1' }
    ] } });
  }

  await test('bgaLoadComponent：读出焊盘的层 / 形状 / 宽高 / 圆角 / 旋转', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeAttrPins() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const pads = fake.eda.__bgaFanout.pads;
    assert.strictEqual(pads[0].shape, 'RECT');
    assert.strictEqual(pads[0].layer, 1);
    assert.strictEqual(pads[0].corner, 25);
    assert.strictEqual(pads[0].rotation, 90);
    assert.ok(Math.abs(pads[0].width - 0.39) < 1e-6, 'width=' + pads[0].width);
    assert.ok(Math.abs(pads[0].height - 0.2) < 1e-6, 'height=' + pads[0].height);
    assert.strictEqual(pads[1].shape, 'ELLIPSE');
    assert.strictEqual(pads[1].layer, 2);
    assert.strictEqual(pads[1].corner, null, '圆形没有圆角');
    assert.strictEqual(pads[2].layer, 12);
    // 半径仍按原来的算法：几何不能因为多了属性而变
    assert.ok(Math.abs(pads[1].r - PAD_MIL * MIL2MM / 2) < 1e-9, 'r=' + pads[1].r);
  });

  await test('bgaLoadComponent：pin 没有平铺字段时，位置 / 编号 / 网络 / 层 / 形状 / 旋转退回 getState_*', async function () {
    const pins = makeGridPins(3).map(function (p) {
      return {
        getState_PrimitiveId: function () { return 'id_' + p.padNumber; },
        getState_X: function () { return p.x; },
        getState_Y: function () { return p.y; },
        getState_PadNumber: function () { return p.padNumber; },
        getState_Net: function () { return p.net; },
        getState_Layer: function () { return 12; },
        getState_Pad: function () { return ['OVAL', 15.3543, 7.874]; },
        getState_Rotation: function () { return 45; }
      };
    });
    const { ctx, fake } = load({ frame: 'show', pins: pins });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const pads = fake.eda.__bgaFanout.pads;
    assert.strictEqual(pads.length, 9);
    assert.strictEqual(pads[0].number, 'P0');
    assert.strictEqual(pads[0].net, 'SIG_0_0');
    assert.strictEqual(pads[0].primitiveId, 'id_P0');
    assert.ok(Math.abs(pads[0].x - 1000 * MIL2MM) < 1e-9, 'x=' + pads[0].x);
    assert.strictEqual(pads[0].shape, 'OVAL');
    assert.strictEqual(pads[0].layer, 12);
    assert.strictEqual(pads[0].rotation, 45);
    assert.strictEqual(pads[0].corner, null);
    assert.ok(Math.abs(pads[0].width - 0.39) < 1e-6 && Math.abs(pads[0].height - 0.2) < 1e-6);
  });

  await test('bgaReadViaRule：读出板子的盲埋孔规则，默认选中第一条', async function () {
    const { ctx, fake } = load({ frame: 'show', ruleConfig: makeBlindRules() });
    const rule = ctx.bgaReadViaRule();
    assert.strictEqual(rule.ok, true);
    const st = fake.eda.__bgaFanout;
    // Array.from 在测试这一侧建数组：沙箱里的 .map 返回的是另一个 realm 的数组，deepStrictEqual 会挑原型。
    const rules = Array.from(st.blindRules, function (r) {
      return { name: r.name, startLayer: r.startLayer, endLayer: r.endLayer };
    });
    assert.deepStrictEqual(rules, [
      { name: 'L1-L2', startLayer: 1, endLayer: 15 },
      { name: 'L2-L3', startLayer: 15, endLayer: 16 }
    ]);
    assert.strictEqual(st.blindRuleName, 'L1-L2');
  });

  await test('bgaReadViaRule：板子没有盲埋孔规则 / 读不到规则 -> 空清单、没有选中的规则', async function () {
    const plain = load({ frame: 'show', ruleConfig: makeRuleConfig() });
    plain.ctx.bgaReadViaRule();
    assert.strictEqual(plain.fake.eda.__bgaFanout.blindRules.length, 0);
    assert.strictEqual(plain.fake.eda.__bgaFanout.blindRuleName, '');
    const none = load({ frame: 'show', noDrcApi: true });
    none.ctx.bgaReadViaRule();
    assert.strictEqual(none.fake.eda.__bgaFanout.blindRules.length, 0);
    assert.strictEqual(none.fake.eda.__bgaFanout.blindRuleName, '');
    // 残缺条目（没有名字 / 起止层相同）不算规则
    const junk = load({ frame: 'show', ruleConfig: makeRuleConfig({ blinds: { content: [
      { staLayerId: 1, endLayerId: 15 }, { name: 'X', staLayerId: 3, endLayerId: 3 }, { name: 'OK', staLayerId: 1, endLayerId: 15 }
    ] } }) });
    junk.ctx.bgaReadViaRule();
    assert.deepStrictEqual(Array.from(junk.fake.eda.__bgaFanout.blindRules, function (r) { return r.name; }), ['OK']);
  });

  await test('bgaSetNetViaType：按网络记过孔类型（只存盲埋孔）；板子没有规则时不接受盲埋孔', async function () {
    const { ctx, fake } = await loadPlanned({ ruleConfig: makeBlindRules() });
    const st = fake.eda.__bgaFanout;
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind', SIG_0_1: 'through', SIG_0_2: 'blind' });
    assert.deepStrictEqual(Object.keys(st.netViaType).sort(), ['SIG_0_0', 'SIG_0_2']);
    assert.strictEqual(st.netViaType.SIG_0_0, 'blind');
    await ctx.bgaSetNetViaType({ SIG_0_0: 'through' });
    assert.deepStrictEqual(Object.keys(st.netViaType), []);
    const noRule = await loadPlanned({});
    await noRule.ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    assert.deepStrictEqual(Object.keys(noRule.fake.eda.__bgaFanout.netViaType), []);
  });

  await test('bgaSetNetViaType：换器件后清空', async function () {
    const { ctx, fake } = await loadPlanned({ ruleConfig: makeBlindRules() });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_2' });
    assert.deepStrictEqual(Object.keys(fake.eda.__bgaFanout.netViaType), []);
  });

  await test('bgaSetBlindRule：只能选板子里已有的规则', async function () {
    const { ctx, fake } = await loadPlanned({ ruleConfig: makeBlindRules() });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.blindRuleName, 'L1-L2');
    ctx.bgaSetBlindRule('L2-L3');
    assert.strictEqual(st.blindRuleName, 'L2-L3');
    ctx.bgaSetBlindRule('不存在');
    assert.strictEqual(st.blindRuleName, 'L2-L3');
  });

  await test('bgaInstallActions：安装 setNetViaType / setBlindRule', function () {
    const { ctx } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(actions.setNetViaType, ctx.bgaSetNetViaType);
    assert.strictEqual(actions.setBlindRule, ctx.bgaSetBlindRule);
  });

  // ============ 每颗焊盘自定义过孔类型 / 盲埋孔层（padViaType / padBlindRule，按焊盘序号） ============

  await test('bgaInstallActions：安装 setPadViaType', function () {
    const { ctx } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(actions.setPadViaType, ctx.bgaSetPadViaType);
  });

  await test('bgaSetPadViaType：单颗焊盘的过孔类型 / 盲埋孔规则，只记板子里有的规则名', async function () {
    const { ctx, st } = await loadPlanned({ ruleConfig: makeBlindRules() });
    await ctx.bgaSetPadViaType({ '0': 'blind', '1': 'through' }, { '0': 'L2-L3', '1': 'L1-L2', '2': '不存在' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padViaType)), { '0': 'blind', '1': 'through' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padBlindRule)), { '0': 'L2-L3', '1': 'L1-L2' },
      '规则单独记（通孔时不用）；不存在的规则名丢掉');
  });

  await test('bgaSetPadViaType：没有盲埋孔规则时改成盲埋孔被拒、toast 说明；改成通孔照常接受', async function () {
    const { ctx, fake, st } = await loadPlanned({});
    await ctx.bgaSetPadViaType({ '0': 'blind' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padViaType)), {});
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last && last.type === 'warn' && last.msg.indexOf('盲埋孔') >= 0, JSON.stringify(last));
    await ctx.bgaSetPadViaType({ '0': 'through' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padViaType)), { '0': 'through' });
  });

  await test('bgaSetPadViaType：越界 / 非数字的序号、非法类型一律丢掉', async function () {
    const { ctx, st } = await loadPlanned({ ruleConfig: makeBlindRules() });
    await ctx.bgaSetPadViaType({ '0': 'blind', '99': 'blind', 'x': 'blind', '1': 'weird' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padViaType)), { '0': 'blind' });
  });

  await test('bgaApply：单颗焊盘的过孔类型 / 规则优先于网络（网络通孔、这颗盲埋孔；网络盲埋孔、这颗通孔）', async function () {
    const { ctx, fake, st } = await loadPlanned({ ruleConfig: makeBlindRules() });
    const idxA = st.pads.findIndex(function (p) { return p.net === 'SIG_0_0'; });
    const idxB = st.pads.findIndex(function (p) { return p.net === 'SIG_0_1'; });
    await ctx.bgaSetNetViaType({ SIG_0_1: 'blind' });
    ctx.bgaSetBlindRule('L2-L3');
    await ctx.bgaSetPadViaType({ [idxA]: 'blind', [idxB]: 'through' }, { [idxA]: 'L1-L2' });
    await ctx.bgaApply();
    const byNet = {};
    fake.calls.vias.forEach(function (v) { byNet[v.net] = v; });
    assert.strictEqual(byNet.SIG_0_0.viaType, 1, '网络是通孔，这颗焊盘单独设了盲埋孔');
    assert.strictEqual(byNet.SIG_0_0.blindName, 'L1-L2', '用这颗焊盘自己的规则');
    assert.strictEqual(byNet.SIG_0_1.viaType, 0, '网络是盲埋孔，这颗焊盘单独设成通孔');
    assert.strictEqual(byNet.SIG_0_1.blindName, null);
    assert.strictEqual(byNet.SIG_0_2.viaType, 0, '没单独设过的照旧跟网络');
  });

  await test('bgaApply：没单独设过的焊盘跟网络走；重做按当时焊盘的设置写回', async function () {
    const { ctx, fake, st } = await loadPlanned({ ruleConfig: makeBlindRules() });
    const idx = st.pads.findIndex(function (p) { return p.net === 'SIG_0_1'; });
    await ctx.bgaSetPadViaType({ [idx]: 'blind' }, { [idx]: 'L1-L2' });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    await ctx.bgaSetPadViaType({}, {});   // 之后把焊盘级设置清掉
    await ctx.bgaRedoLastApply();
    await settle();
    const redone = fake.calls.vias.slice(9);
    const v = redone.filter(function (x) { return x.net === 'SIG_0_1'; })[0];
    assert.strictEqual(v.viaType, 1, '重做按当时焊盘的设置写回');
    assert.strictEqual(v.blindName, 'L1-L2');
  });

  await test('bgaLoadComponent：换器件清空单颗焊盘的过孔类型与规则', async function () {
    const { ctx, st } = await loadPlanned({ ruleConfig: makeBlindRules() });
    await ctx.bgaSetPadViaType({ '0': 'blind' }, { '0': 'L1-L2' });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padViaType)), {});
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.padBlindRule)), {});
  });

  await test('bgaApply：A 网络通孔、B 网络盲埋孔、C 网络通孔 -> viaType 与盲埋孔规则名按网络给', async function () {
    const { ctx, fake } = await loadPlanned({ ruleConfig: makeBlindRules() });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'through', SIG_0_1: 'blind', SIG_0_2: 'through' });
    ctx.bgaSetBlindRule('L2-L3');
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, 9);
    const byNet = {};
    fake.calls.vias.forEach(function (v) { byNet[v.net] = v; });
    assert.strictEqual(byNet.SIG_0_0.viaType, 0);
    assert.strictEqual(byNet.SIG_0_0.blindName, null);
    assert.strictEqual(byNet.SIG_0_1.viaType, 1);
    assert.strictEqual(byNet.SIG_0_1.blindName, 'L2-L3');
    assert.strictEqual(byNet.SIG_0_2.viaType, 0);
    assert.strictEqual(byNet.SIG_0_2.blindName, null);
  });

  await test('bgaApply：选了盲埋孔但没有可用的盲埋孔规则 -> 这些球不写、toast 说明，其余照写', async function () {
    const { ctx, fake, st } = await loadPlanned({});
    st.netViaType = { SIG_0_1: 'blind' };   // 规则读不到之后残留的选择
    st.blindRuleName = '';
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, 8);
    assert.ok(fake.calls.vias.every(function (v) { return v.net !== 'SIG_0_1'; }));
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('盲埋孔') >= 0 && last.msg.indexOf('1') >= 0, last.msg);
    assert.strictEqual(last.type, 'warn');
  });

  await test('重做按撤销时的那组过孔类型写回（撤销之后改了类型也不受影响）', async function () {
    const { ctx, fake } = await loadPlanned({ ruleConfig: makeBlindRules() });
    await ctx.bgaSetNetViaType({ SIG_0_1: 'blind' });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    await ctx.bgaSetNetViaType({ SIG_0_1: 'through', SIG_0_2: 'blind' });
    await ctx.bgaRedoLastApply();
    await settle();
    const redone = fake.calls.vias.slice(9);
    const v1 = redone.filter(function (v) { return v.net === 'SIG_0_1'; })[0];
    const v2 = redone.filter(function (v) { return v.net === 'SIG_0_2'; })[0];
    assert.strictEqual(v1.viaType, 1);
    assert.strictEqual(v1.blindName, 'L1-L2');
    assert.strictEqual(v2.viaType, 0);
  });

  await test('bgaUpdatePlanWarning：有网络用盲埋孔时给一条 HDI 提示', async function () {
    const { ctx, st } = await loadPlanned({ ruleConfig: makeBlindRules() });
    assert.ok(!st.warning || st.warning.indexOf('盲埋孔') < 0, String(st.warning));
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind', SIG_0_1: 'blind' });
    assert.ok(st.warning.indexOf('盲埋孔') >= 0 && st.warning.indexOf('L1-L2') >= 0 && st.warning.indexOf('2') >= 0, String(st.warning));
  });

  // ============ 板子层数、盲埋孔规则刷新与一键生成 ============

  await test('bgaReadViaRule：真机结构（config.Physics["Blind/Buried Via"].blindVia.table，异步返回）读出盲埋孔规则', async function () {
    const { ctx, fake } = load({ frame: 'show', ruleConfig: makeRealRuleConfig([realRule('1-3', 1, 16)]), ruleAsync: true });
    const r = ctx.bgaReadViaRule();
    assert.strictEqual(typeof r.then, 'function', '异步返回时给调用方一个 promise');
    await r;
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.blindRules.length, 1);
    assert.strictEqual(st.blindRules[0].name, '1-3');
    assert.strictEqual(st.blindRules[0].startLayer, 1);
    assert.strictEqual(st.blindRules[0].endLayer, 16);
    assert.strictEqual(st.blindRuleName, '1-3');
    // 真机结构里没有旧版的 minRadius / minInner：过孔尺寸表照旧收起，不影响盲埋孔规则
    assert.strictEqual(st.viaRule.ok, false);
  });

  await test('bgaRefreshBoard：重新读层数与盲埋孔规则（弹窗展开后要能看到板子的新状态）', async function () {
    const cfg = { frame: 'show', boardRef: { value: makeRealRuleConfig([]) }, layerCount: 2, ruleAsync: true };
    const { ctx, fake } = load(cfg);
    await ctx.bgaRefreshBoard();
    let st = fake.eda.__bgaFanout;
    assert.strictEqual(st.layerCount, 2);
    assert.strictEqual(st.blindRules.length, 0);
    // 用户在 EDA 里把板子改成 10 层并加了一条盲埋孔规则
    cfg.boardRef.value = makeRealRuleConfig([realRule('1-3', 1, 16)]);
    cfg.layerCount = 10;
    const rev = st.revision;
    await ctx.bgaRefreshBoard();
    st = fake.eda.__bgaFanout;
    assert.strictEqual(st.layerCount, 10);
    assert.deepStrictEqual(Array.from(st.blindRules, function (r) { return r.name; }), ['1-3']);
    assert.ok(st.revision > rev, '状态变了要 bump，弹窗才会重画');
    // 没变化就不 bump
    const rev2 = st.revision;
    await ctx.bgaRefreshBoard();
    assert.strictEqual(fake.eda.__bgaFanout.revision, rev2);
  });

  await test('bgaSetNetViaType：2 层板选盲埋孔 -> 拒绝并提示层数太低，类型不变；通孔不受限', async function () {
    const { ctx, fake, st } = await loadPlanned({ ruleConfig: makeRealRuleConfig([realRule('1-3', 1, 16)]), layerCount: 2 });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    assert.deepStrictEqual(Object.keys(st.netViaType), []);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '2 层板层数太低，请把板子层数改为至少 4 层');
    assert.strictEqual(last.type, 'warn');
    await ctx.bgaSetNetViaType({});
    assert.deepStrictEqual(Object.keys(st.netViaType), []);
  });

  await test('bgaSetNetViaType：≥4 层但板子没有盲埋孔规则 -> 拒绝并提示先加规则', async function () {
    const { ctx, fake, st } = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), layerCount: 10 });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    assert.deepStrictEqual(Object.keys(st.netViaType), []);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.msg, '当前画布没有盲埋孔规则，请添加盲埋孔规则后再更改');
    assert.strictEqual(last.type, 'warn');
  });

  await test('bgaSetNetViaType：先重读板子再判定（弹窗收起期间板子改了也算数）', async function () {
    const cfg = { frame: 'show', pins: makeGridPins(3), boardRef: { value: makeRealRuleConfig([]) }, layerCount: 2, ruleAsync: true };
    const { ctx, fake } = load(cfg);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    st.array = ctx.geoDetectArray(st.pads, { minPads: 9 });
    ctx.bgaComputePlan();
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    assert.deepStrictEqual(Object.keys(st.netViaType), [], '当时还是 2 层');
    cfg.boardRef.value = makeRealRuleConfig([realRule('1-3', 1, 16)]);
    cfg.layerCount = 10;
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    assert.strictEqual(st.netViaType.SIG_0_0, 'blind');
  });

  await test('bgaGenerateBlindRules：2 层板拒绝；10 层板默认生成全部层对 44 条（1-2、1-3、…、9-10，不含 1-10）', async function () {
    const two = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), layerCount: 2 });
    const r2 = await two.ctx.bgaGenerateBlindRules();
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(two.fake.calls.toasts[two.fake.calls.toasts.length - 1].msg, '2 层板层数太低，请把板子层数改为至少 4 层');

    const ten = await loadPlanned({ ruleConfig: makeRealRuleConfig([realRule('2-3', 15, 16, 'blind0')]), layerCount: 10 });
    const r = await ten.ctx.bgaGenerateBlindRules();   // 不传 mode：全部层对
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.layerCount, 10);
    const items = Array.from(r.items, function (it) {
      return { name: it.name, s: it.startLayer, e: it.endLayer, kind: it.kind, exists: it.exists };
    });
    const names = items.map(function (i) { return i.name; });
    assert.strictEqual(names.length, 44, '10 层板去掉顶层直连底层是 44 对：' + names.length);
    assert.deepStrictEqual(names.slice(0, 9), ['1-2', '1-3', '1-4', '1-5', '1-6', '1-7', '1-8', '1-9', '2-3']);
    assert.strictEqual(names[names.length - 1], '9-10');
    assert.ok(names.indexOf('1-10') < 0, '顶层直连底层是通孔，不算盲埋孔');
    const byName = {};
    items.forEach(function (i) { byName[i.name] = i; });
    assert.deepStrictEqual(byName['1-9'], { name: '1-9', s: 1, e: 22, kind: '盲孔', exists: false });
    assert.deepStrictEqual(byName['2-3'], { name: '2-3', s: 15, e: 16, kind: '埋孔', exists: true });
    assert.deepStrictEqual(byName['9-10'], { name: '9-10', s: 22, e: 2, kind: '盲孔', exists: false });

    const four = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), layerCount: 4 });
    const r4 = await four.ctx.bgaGenerateBlindRules();
    assert.deepStrictEqual(Array.from(r4.items, function (it) { return it.name; }), ['1-2', '1-3', '2-3', '2-4', '3-4']);

    const unknown = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), noLayerApi: true });
    const ru = await unknown.ctx.bgaGenerateBlindRules();
    assert.strictEqual(ru.ok, false);
    assert.ok(unknown.fake.calls.toasts[unknown.fake.calls.toasts.length - 1].msg.indexOf('层数') >= 0);
  });

  await test('bgaGenerateBlindRules：只要相邻两层（1-2、2-3、3-4…）', async function () {
    const ten = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), layerCount: 10 });
    const r = await ten.ctx.bgaGenerateBlindRules('adjacent');
    assert.deepStrictEqual(Array.from(r.items, function (it) { return it.name; }),
      ['1-2', '2-3', '3-4', '4-5', '5-6', '6-7', '7-8', '8-9', '9-10']);
    assert.deepStrictEqual(Array.from(r.items, function (it) { return it.endLayer; }), [15, 16, 17, 18, 19, 20, 21, 22, 2]);
  });

  await test('bgaWriteBlindRules：把生成的规则写进设计规则（只写 config 字段），写完重读', async function () {
    const board = makeRealRuleConfig([realRule('2-3', 15, 16, 'blind0')]);
    const { ctx, fake, st } = await loadPlanned({ boardRef: { value: board }, layerCount: 10, ruleAsync: true });
    await ctx.bgaGenerateBlindRules();   // 全部层对
    const res = await ctx.bgaWriteBlindRules();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.count, 43, '44 条里 2-3 已存在');
    assert.strictEqual(fake.calls.ruleWrites.length, 1);
    const written = fake.calls.ruleWrites[0];
    const table = written.Physics['Blind/Buried Via'].blindVia.table;
    assert.strictEqual(table.length, 44);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(table[1])),
      { name: '1-2', startLayer: 1, endLayer: 15, used: false, key: 'blind1', viaSizeRule: '' });
    assert.strictEqual(table[0].name, '2-3', '已存在的规则排在最前、原样保留');
    assert.strictEqual(table[0].key, 'blind0', '已存在的规则 key 不变');
    // 板子里的原对象没有被就地改动
    assert.strictEqual(board.config.Physics['Blind/Buried Via'].blindVia.table.length, 1);
    const names = Array.from(st.blindRules, function (r) { return r.name; });
    assert.strictEqual(names.length, 44);
    assert.ok(names.indexOf('1-3') >= 0 && names.indexOf('1-9') >= 0 && names.indexOf('1-10') < 0, names.join(','));
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('43') >= 0 && last.msg.indexOf('盲埋孔规则') >= 0, last.msg);
    assert.strictEqual(last.type, 'success');
  });

  await test('bgaWriteBlindRules：平台拒绝 -> 报错、不谎报，规则清单不变', async function () {
    const { ctx, fake, st } = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), layerCount: 10, ruleWriteReturns: false });
    await ctx.bgaGenerateBlindRules('adjacent');
    const res = await ctx.bgaWriteBlindRules();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(st.blindRules.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.strictEqual(last.type, 'error');
  });

  await test('bgaWriteBlindRules：没点过生成 / 读不到盲埋孔列表 -> 一条都不写', async function () {
    const a = await loadPlanned({ ruleConfig: makeRealRuleConfig([]), layerCount: 10 });
    const ra = await a.ctx.bgaWriteBlindRules();
    assert.strictEqual(ra.ok, false);
    assert.strictEqual(a.fake.calls.ruleWrites.length, 0);
    const b = await loadPlanned({ ruleConfig: makeRuleConfig(), layerCount: 10 });   // 旧结构里没有盲埋孔列表
    await b.ctx.bgaGenerateBlindRules('adjacent');
    const rb = await b.ctx.bgaWriteBlindRules();
    assert.strictEqual(rb.ok, false);
    assert.strictEqual(b.fake.calls.ruleWrites.length, 0);
  });

  await test('bgaInstallActions：安装 refreshBoard / generateBlindRules / writeBlindRules', function () {
    const { ctx } = load({ frame: 'show' });
    const actions = ctx.bgaInstallActions();
    assert.strictEqual(actions.refreshBoard, ctx.bgaRefreshBoard);
    assert.strictEqual(actions.generateBlindRules, ctx.bgaGenerateBlindRules);
    assert.strictEqual(actions.writeBlindRules, ctx.bgaWriteBlindRules);
  });

  await test('bgaSetNetBlindRule：按网络记盲埋孔规则；不在板子里的规则名不记；没单独指定的用默认规则', async function () {
    const cfg = { frame: 'show', pins: makeGridPins(3), layerCount: 10, ruleAsync: true,
      boardRef: { value: makeRealRuleConfig([realRule('1-2', 1, 15), realRule('2-3', 15, 16, 'blind1')]) } };
    const { ctx, fake } = load(cfg);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.blindRuleName, '1-2');
    await ctx.bgaSetNetBlindRule({ SIG_0_0: '2-3', SIG_0_1: '不存在' });
    assert.deepStrictEqual(Object.keys(st.netBlindRule), ['SIG_0_0']);
    assert.strictEqual(ctx.bgaBlindRuleForNet(st, 'SIG_0_0'), '2-3');
    assert.strictEqual(ctx.bgaBlindRuleForNet(st, 'SIG_0_1'), '1-2', '没单独指定的用默认规则');
    // 板子上那条规则没了：回落到默认规则
    cfg.boardRef.value = makeRealRuleConfig([realRule('1-2', 1, 15)]);
    await ctx.bgaRefreshBoard();
    assert.strictEqual(ctx.bgaBlindRuleForNet(st, 'SIG_0_0'), '1-2');
  });

  await test('bgaApply：盲埋孔按各网络自己选的规则写（A 用 2-3，B 用默认 1-2）', async function () {
    const { ctx, fake } = await loadPlanned({
      ruleConfig: makeRealRuleConfig([realRule('1-2', 1, 15), realRule('2-3', 15, 16, 'blind1')]), layerCount: 10
    });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind', SIG_0_1: 'blind' });
    await ctx.bgaSetNetBlindRule({ SIG_0_0: '2-3' });
    await ctx.bgaApply();
    const byNet = {};
    fake.calls.vias.forEach(function (v) { byNet[v.net] = v; });
    assert.strictEqual(byNet.SIG_0_0.viaType, 1);
    assert.strictEqual(byNet.SIG_0_0.blindName, '2-3');
    assert.strictEqual(byNet.SIG_0_1.viaType, 1);
    assert.strictEqual(byNet.SIG_0_1.blindName, '1-2');
    assert.strictEqual(byNet.SIG_0_2.viaType, 0);
  });

  await test('重做按撤销时各网络选的盲埋孔规则写回（之后改了也不受影响）', async function () {
    const { ctx, fake } = await loadPlanned({
      ruleConfig: makeRealRuleConfig([realRule('1-2', 1, 15), realRule('2-3', 15, 16, 'blind1')]), layerCount: 10
    });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' });
    await ctx.bgaSetNetBlindRule({ SIG_0_0: '2-3' });
    await ctx.bgaApply();
    await ctx.bgaUndoLastApply();
    await settle();
    await ctx.bgaSetNetBlindRule({ SIG_0_0: '1-2' });
    await ctx.bgaRedoLastApply();
    await settle();
    const redone = fake.calls.vias.slice(9).filter(function (v) { return v.net === 'SIG_0_0'; })[0];
    assert.strictEqual(redone.viaType, 1);
    assert.strictEqual(redone.blindName, '2-3');
  });

  await test('bgaSetNetBlindRule：换器件后清空', async function () {
    const { ctx, fake } = await loadPlanned({ ruleConfig: makeRealRuleConfig([realRule('1-2', 1, 15)]), layerCount: 10 });
    await ctx.bgaSetNetBlindRule({ SIG_0_0: '1-2' });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_2' });
    assert.deepStrictEqual(Object.keys(fake.eda.__bgaFanout.netBlindRule), []);
  });

  await test('bgaSetNetViaType：第二个参数一起记各网络的盲埋孔规则（一次调用同时改类型与层）', async function () {
    const cfg = { frame: 'show', pins: makeGridPins(3), layerCount: 10, ruleAsync: true,
      boardRef: { value: makeRealRuleConfig([realRule('1-2', 1, 15), realRule('2-3', 15, 16, 'blind1')]) } };
    const { ctx, fake } = load(cfg);
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' }, { SIG_0_0: '2-3', SIG_0_1: '不存在' });
    assert.strictEqual(st.netViaType.SIG_0_0, 'blind');
    assert.deepStrictEqual(Object.keys(st.netBlindRule), ['SIG_0_0'], '板子里没有的规则名不记');
    assert.strictEqual(st.netBlindRule.SIG_0_0, '2-3');
    // 改回通孔：规则也一起清掉
    await ctx.bgaSetNetViaType({}, {});
    assert.deepStrictEqual(Object.keys(st.netViaType), []);
    assert.deepStrictEqual(Object.keys(st.netBlindRule), []);
  });

  await test('bgaSetNetViaType：被拒绝时（2 层板）类型与规则都不改', async function () {
    const { ctx, fake, st } = await loadPlanned({ ruleConfig: makeRealRuleConfig([realRule('1-3', 1, 16)]), layerCount: 2 });
    await ctx.bgaSetNetViaType({ SIG_0_0: 'blind' }, { SIG_0_0: '1-3' });
    assert.deepStrictEqual(Object.keys(st.netViaType), []);
    assert.deepStrictEqual(Object.keys(st.netBlindRule), []);
    assert.strictEqual(fake.calls.toasts[fake.calls.toasts.length - 1].msg, '2 层板层数太低，请把板子层数改为至少 4 层');
  });

  await test('bgaInstallActions：安装 setNetBlindRule', function () {
    const { ctx } = load({ frame: 'show' });
    assert.strictEqual(ctx.bgaInstallActions().setNetBlindRule, ctx.bgaSetNetBlindRule);
  });

  // ============ 矩形阵（X、Y 间距不同）============

  function makeRectPins(rows, cols, cfg) {
    cfg = cfg || {};
    const px = cfg.pitchXMil === undefined ? 0.65 / MIL2MM : cfg.pitchXMil;
    const py = cfg.pitchYMil === undefined ? 0.8 / MIL2MM : cfg.pitchYMil;
    const padMil = cfg.padMil === undefined ? PAD_MIL : cfg.padMil;
    const pins = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        pins.push({
          padNumber: 'P' + (r * cols + c),
          x: 1000 + c * px,
          y: 2000 + r * py,
          diameter: padMil,
          net: 'SIG_' + r + '_' + c
        });
      }
    }
    return pins;
  }

  await test('矩形阵 0.65 × 0.8 / 焊盘 0.39：识别成功，自动套用推荐（孔 0.4 / 0.2、间距 0.10），计划零冲突', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeRectPins(8, 8) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, true);
    assert.ok(Math.abs(st.array.pitchX - 0.65) < 1e-6, 'pitchX=' + st.array.pitchX);
    assert.ok(Math.abs(st.array.pitchY - 0.8) < 1e-6, 'pitchY=' + st.array.pitchY);
    assert.strictEqual(st.error, null);
    assert.strictEqual(st.params.viaDiameter, 0.4);
    assert.strictEqual(st.params.viaDrill, 0.2);
    assert.strictEqual(st.params.clearance, 0.10);
    assert.strictEqual(st.plan.items.length, 64);
    assert.strictEqual(st.plan.conflicts.length, 0, JSON.stringify(st.plan.conflicts.slice(0, 3)));
    // 孔在 (焊盘 + 0.325, 焊盘 + 0.4)
    const it = st.plan.items[9];
    assert.ok(Math.abs(it.via.x - (it.pad.x + 0.325)) < 1e-6 && Math.abs(it.via.y - (it.pad.y + 0.4)) < 1e-6,
      JSON.stringify(it.via));
  });

  await test('矩形阵 0.4 × 0.5 / 焊盘 0.25：狗骨放不下，按较窄的 0.4 推盘中孔 0.15 / 0.25，计划零冲突', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: makeRectPins(10, 10, { pitchXMil: 0.4 / MIL2MM, pitchYMil: 0.5 / MIL2MM, padMil: 0.25 / MIL2MM })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, true);
    assert.strictEqual(st.recommend.mode, 'vip');
    assert.strictEqual(st.params.direction, 'center');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.plan.conflicts.length, 0, JSON.stringify(st.plan.conflicts.slice(0, 3)));
  });

  // 两套网格错开的封装（仿 CPU1）：上半 0.8mm、下半 0.5mm 且整体平移一点。
  function makeRaggedPins() {
    const pins = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        const low = r >= 7;
        pins.push({
          padNumber: 'P' + (r * 10 + c),
          x: 1000 + c * (low ? 0.5 / MIL2MM : PITCH_MIL) + (low ? 4.173 : 0),
          y: 2000 + (low ? 6 * PITCH_MIL + (r - 6) * 0.5 / MIL2MM + 0.984 : r * PITCH_MIL),
          diameter: PAD_MIL,
          net: 'SIG_' + r + '_' + c
        });
      }
    }
    return pins;
  }

  await test('不规则排布（仿 CPU1）：不走阵列，改逐球避让；放不下的球记 no-spot，提示说明', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeRaggedPins() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, false);
    assert.strictEqual(st.array.reason, 'ragged-grid');
    assert.strictEqual(st.planMode, 'loose');
    assert.strictEqual(st.error, null);
    assert.ok(st.plan, '应该有计划');
    const noSpot = st.plan.conflicts.filter(function (c) { return c.kind === 'no-spot'; });
    assert.strictEqual(st.plan.conflicts.length, noSpot.length, '除了 no-spot 不该有别的冲突');
    assert.strictEqual(st.plan.items.length + noSpot.length, 100);
    assert.ok(st.plan.items.length > 0 && noSpot.length > 0, '应该有放得下和放不下的：' + st.plan.items.length + ' / ' + noSpot.length);
    assert.ok(st.warning.indexOf('逐球避让') >= 0, String(st.warning));
    assert.strictEqual(st.recommend, null, '不规则排布没有推荐值');
  });

  await test('逐球避让的计划：没勾「允许跳过冲突球」时禁止写入；勾上后只写放得下的球', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeRaggedPins() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    const noSpotNets = st.plan.conflicts.map(function (c) { return c.number; });
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, 0, '有放不下的球时不该写入');
    const blocked = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(blocked.msg.indexOf('存在冲突') >= 0 && blocked.type === 'error', blocked.msg);

    ctx.bgaSetParams({ allowSkipConflict: true });
    await ctx.bgaApply();
    assert.strictEqual(fake.calls.vias.length, st.plan.items.length, '只写放得下的球');
    assert.ok(fake.calls.vias.length > 0);
    const writtenNets = {};
    fake.calls.vias.forEach(function (v) { writtenNets[v.net] = true; });
    const bad = st.plan.items.filter(function (it) { return noSpotNets.indexOf(it.number) >= 0 && writtenNets[it.net]; });
    // 沙箱里造出来的数组与主进程的 [] 原型不同，deepStrictEqual 空数组也会失败：比长度。
    assert.strictEqual(bad.length, 0, '放不下的球被写进去了：' + JSON.stringify(bad.slice(0, 3)));
    // 写出去的孔数与计划一致，每颗球一个孔
    assert.strictEqual(st.lastApply.vias.length, st.plan.items.length);
  });

  await test('焊盘太少的器件仍然拒绝（不是 BGA）：too-few-pads，没有计划', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.array.ok, false);
    assert.strictEqual(st.array.reason, 'too-few-pads');
    assert.strictEqual(st.planMode, 'array');
    assert.strictEqual(st.error, 'too-few-pads');
    assert.strictEqual(st.plan, null);
  });

  // 0.4 mm \u4e0d\u89c4\u5219\u6392\u5e03\uff1a\u4e0b\u9762\u4e09\u6210\u7684\u884c\u6574\u4f53\u5e73\u79fb 0.052 / 0.012 mm\uff1b\u710a\u76d8 0.2 mm\u3002
  function makeTightPins04() {
    const pins = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        const low = r >= 7;
        pins.push({
          padNumber: 'P' + (r * 10 + c),
          x: 1000 + c * (0.4 / MIL2MM) + (low ? 0.052 / MIL2MM : 0),
          y: 2000 + r * (0.4 / MIL2MM) + (low ? 0.012 / MIL2MM : 0),
          diameter: 0.2 / MIL2MM,
          net: 'SIG_' + r + '_' + c
        });
      }
    }
    return pins;
  }

  function tightFixture() {
    return load({ frame: 'show', pins: makeTightPins04(), layerCount: 10, ruleAsync: true,
      boardRef: { value: makeRealRuleConfig([realRule('1-2', 1, 15)]) } });
  }
  const P04 = { viaDiameter: 0.25, viaDrill: 0.15, trackWidth: 0.15, clearance: 0.10 };

  await test('不规则排布 0.4 mm：全部是紧焊盘、只做盘中孔；提示写明只能盘中孔', async function () {
    const { ctx, fake } = tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams(P04);
    assert.strictEqual(st.planMode, 'loose');
    assert.strictEqual(st.plan.items.length, 100);
    assert.strictEqual(st.plan.conflicts.length, 0);
    assert.strictEqual(st.plan.tightCount, 100);
    assert.ok(st.plan.items.every(function (it) { return it.tight && it.trace === null && it.tightStatus === 'ok'; }));
    assert.ok(st.warning.indexOf('≤0.4 mm') >= 0 && st.warning.indexOf('只能用盘中孔') >= 0, String(st.warning));
  });

  await test('应用：遇到紧焊盘先返回清单、一条都不写', async function () {
    const { ctx, fake } = tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams(P04);
    const res = await ctx.bgaApply();
    assert.ok(res && res.pending, '应返回 pending');
    assert.strictEqual(res.pending.count, 100);
    assert.strictEqual(res.pending.hasRule, true);
    assert.strictEqual(res.pending.ruleName, '1-2');
    assert.strictEqual(res.pending.pads.length, 100);
    const p0 = res.pending.pads[0];
    assert.strictEqual(p0.rule, '1-2');
    assert.strictEqual(p0.status, 'ok');
    assert.ok(Math.abs(p0.pitch - 0.4) < 1e-9 && Math.abs(p0.viaDiameter - 0.25) < 1e-9 && Math.abs(p0.viaDrill - 0.15) < 1e-9,
      JSON.stringify(p0));
    assert.strictEqual(fake.calls.vias.length, 0, '没做决定前不该写');
  });

  await test('应用：按盲埋孔生成 —— 孔在焊盘中心、盲埋孔、规则 1-2、尺寸 0.25 / 0.15', async function () {
    const { ctx, fake } = tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams(P04);
    await ctx.bgaApply({ tight: 'blind' });
    assert.strictEqual(fake.calls.vias.length, 100);
    assert.ok(fake.calls.vias.every(function (v) {
      return v.viaType === 1 && v.blindName === '1-2' &&
        Math.abs(v.dia - 0.25 / MIL2MM) < 1e-6 && Math.abs(v.drill - 0.15 / MIL2MM) < 1e-6;
    }), JSON.stringify(fake.calls.vias[0]));
    assert.strictEqual(fake.calls.lines.length, 0, '盘中孔不画短线');
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('按盲埋孔生成') >= 0, last.msg);
  });

  await test('应用：不生成 —— 这些焊盘不扇出', async function () {
    const { ctx, fake } = tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams(P04);
    await ctx.bgaApply({ tight: 'skip' });
    assert.strictEqual(fake.calls.vias.length, 0);
    assert.strictEqual(fake.calls.lines.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('未扇出') >= 0, last.msg);
  });

  await test('应用：板子没有盲埋孔规则时拒绝按盲埋孔生成', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeTightPins04() });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    ctx.bgaSetParams(P04);
    const res = await ctx.bgaApply();
    assert.strictEqual(res.pending.hasRule, false);
    await ctx.bgaApply({ tight: 'blind' });
    assert.strictEqual(fake.calls.vias.length, 0);
    const last = fake.calls.toasts[fake.calls.toasts.length - 1];
    assert.ok(last.msg.indexOf('盲埋孔规则') >= 0 && last.type === 'error', last.msg);
  });

  await test('撤销 / 重做覆盖紧焊盘写出的孔', async function () {
    const { ctx, fake } = tightFixture();
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    ctx.bgaSetParams(P04);
    await ctx.bgaApply({ tight: 'blind' });
    const before = fake.calls.vias.map(function (v) { return JSON.stringify(v); });
    assert.strictEqual(before.length, 100);
    await ctx.bgaUndoLastApply();
    await settle();
    assert.strictEqual(st.lastApply, null);
    await ctx.bgaRedoLastApply();
    await settle();
    assert.strictEqual(fake.calls.vias.length, 200);
    assert.deepStrictEqual(fake.calls.vias.slice(100).map(function (v) { return JSON.stringify(v); }), before);
  });

  await test('POLYGON 焊盘：带多边形点，宽高取包围盒；通孔焊盘带孔径', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: [
      { padNumber: 'A3', x: 550, y: -712.1, layer: 1, net: 'N1',
        pad: ['POLYGON', [541.5181, -709.2682, 'L', 544.35, -706.44, 541.52, -709.27, 544.3481, -706.4381,
          'ARC', -179.9841, 555.6618, -717.7518, 'L', 555.66, -717.75, 552.83, -720.58, 552.8318, -720.5818,
          'ARC', -179.9841, 541.5181, -709.2682]] },
      { padNumber: 'A4', x: 0, y: 0, layer: 12, net: '', pad: ['ELLIPSE', 159, 159], hole: ['ROUND', 159] },
      { padNumber: 'A5', x: 100, y: 0, layer: 1, net: 'N2', pad: ['OVAL', 12, 18] }
    ] });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const pads = fake.eda.__bgaFanout.pads;
    const a3 = pads.filter(function (p) { return p.number === 'A3'; })[0];
    assert.strictEqual(a3.shape, 'POLYGON');
    assert.ok(a3.poly && a3.poly.length > 10, 'poly=' + (a3.poly ? a3.poly.length : null));
    assert.ok(Math.abs(a3.poly[0][0] - (541.5181 - 550) * MIL2MM) < 1e-9, JSON.stringify(a3.poly[0]));
    assert.ok(a3.width > 0.3 && a3.width < 0.6 && a3.height > 0.3 && a3.height < 0.6, a3.width + ' x ' + a3.height);
    const a4 = pads.filter(function (p) { return p.number === 'A4'; })[0];
    assert.ok(Math.abs(a4.holeDiameter - 159 * MIL2MM) < 1e-9, 'hole=' + a4.holeDiameter);
    const a5 = pads.filter(function (p) { return p.number === 'A5'; })[0];
    assert.strictEqual(a5.poly, null);
    assert.strictEqual(a5.holeDiameter, 0);
  });

  await test('读封装外框：st.outline 是换算到板坐标的线条；读不到时为空数组', async function () {
    const src = '{"type":"POLY","ticket":1,"id":"a"}||{"layerId":3,"width":6,"path":[0,0,"L",100,0]}|\n';
    const withFp = load({ frame: 'show', pins: makeGridPins(3), footprint: { libraryUuid: 'L', uuid: 'F' }, footprintSource: src });
    await withFp.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    await settle();
    const st = withFp.fake.eda.__bgaFanout;
    assert.strictEqual(st.outline.length, 1, JSON.stringify(st.outlineInfo));
    // 假器件在 (5000, 6000) mil、旋转 0
    assert.ok(Math.abs(st.outline[0].pts[0][0] - 5000 * MIL2MM) < 1e-9 && Math.abs(st.outline[0].pts[0][1] - 6000 * MIL2MM) < 1e-9,
      JSON.stringify(st.outline[0].pts[0]));
    assert.strictEqual(withFp.fake.calls.footprintSource.uuid, 'F');
    assert.strictEqual(withFp.fake.calls.footprintSource.libUuid, 'L');
    const noFp = load({ frame: 'show', pins: makeGridPins(3) });
    await noFp.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    await settle();
    assert.strictEqual(noFp.fake.eda.__bgaFanout.outline.length, 0);
    const reject = load({ frame: 'show', pins: makeGridPins(3), footprint: { libraryUuid: 'L', uuid: 'F' }, footprintSourceReject: true });
    await reject.ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    await settle();
    assert.strictEqual(reject.fake.eda.__bgaFanout.outline.length, 0, '读失败不影响扇出');
  });

  await test('读封装外框：读的过程中 outlineLoading 为 true，读完变 false；文字进 st.outlineTexts', async function () {
    const src = '{"type":"POLY","ticket":1,"id":"a"}||{"layerId":3,"width":6,"path":[0,0,"L",100,0]}|\n' +
      '{"type":"STRING","ticket":2,"id":"t"}||{"layerId":3,"x":10,"y":20,"text":"BD","fontSize":30,"angle":0,"origin":"LEFT_BOTTOM"}|\n';
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3), footprint: { libraryUuid: 'L', uuid: 'F' },
      footprintSource: src, footprintSourceDeferred: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.outlineLoading, true, '读的时候要显示转圈');
    assert.strictEqual(st.outline.length, 0, '读完之前不画外框');
    fake.calls.resolveFootprintSource(src);
    await settle();
    assert.strictEqual(st.outlineLoading, false);
    assert.strictEqual(st.outline.length, 1);
    assert.strictEqual(st.outlineTexts.length, 1);
    assert.strictEqual(st.outlineTexts[0].text, 'BD');
  });

  await test('读封装外框失败：转圈也要结束', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3), footprint: { libraryUuid: 'L', uuid: 'F' },
      footprintSourceDeferred: true });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    assert.strictEqual(fake.eda.__bgaFanout.outlineLoading, true);
    fake.calls.rejectFootprintSource(new Error('read failed'));
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.outlineLoading, false, '读失败也要结束转圈');
    assert.strictEqual(fake.eda.__bgaFanout.outline.length, 0);
  });

  await test('没有封装的器件：不读，也不显示转圈', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeGridPins(3) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.outlineLoading, false);
    assert.strictEqual(fake.calls.footprintSource, undefined);
  });

  await test('bgaRuleCeiling：给了 Y 间距就按矩形阵算（对角线与较窄方向取小）', function () {
    const { ctx } = load({ frame: 'show' });
    assert.ok(Math.abs(ctx.bgaRuleCeiling(0.8, 0.195, 0.15, 0.8) - ctx.bgaRuleCeiling(0.8, 0.195, 0.15)) < 1e-12,
      'X = Y 时与方阵一致');
    // 0.65 × 0.8：对角线一半 0.51539 → 2×(0.51539 − 0.195 − 0.15) = 0.34078；较窄方向 0.65 − 0.15 = 0.5
    const c = ctx.bgaRuleCeiling(0.65, 0.195, 0.15, 0.8);
    assert.ok(Math.abs(c - 0.3407764) < 1e-6, 'c=' + c);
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
    assert.strictEqual(props.title, '自定义BGA扇出', 'props.title 被弄丢了');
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


  await test('bgaSetParams({direction:"center"})：盘径 0.4 按焊盘 0.39 收敛为 0.39（孔盘可以等于焊盘），warning 说明原因', async function () {
    const { ctx, fake, st } = await loadPlanned();
    assert.strictEqual(st.warning, null, '狗骨模式不该有 warning');

    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4 });

    assert.strictEqual(st.params.viaDiameter, 0.39, '盘径应收敛到焊盘大小');
    assert.ok(typeof st.warning === 'string' && st.warning.indexOf('收敛') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('0.4') >= 0 && st.warning.indexOf('0.39') >= 0, st.warning);
    // 工艺说明永远在（收敛提示不能把它挤掉）
    assert.ok(st.warning.indexOf('POFV') >= 0, st.warning);
    // 计划必须按收敛后的盘径算：r = 0.39/2，否则预览与写入对不上
    assert.ok(Math.abs(st.plan.items[0].via.r - 0.195) < 1e-9, 'via.r=' + st.plan.items[0].via.r);
    // 0.8mm 孔间距够宽：不该提示内层被堵死
    assert.ok(st.warning.indexOf('堵死') < 0, String(st.warning));
  });


  await test('盘中孔：孔径 0.35 一并收敛到 0.29（= 盘径 0.39 − 2×环宽 0.05）', async function () {
    const { ctx, fake, st } = await loadPlanned();
    ctx.bgaSetParams({ direction: 'center', viaDiameter: 0.4, viaDrill: 0.35 });

    assert.strictEqual(st.params.viaDiameter, 0.39);
    assert.strictEqual(st.params.viaDrill, 0.29, '孔径=' + st.params.viaDrill);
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
    assert.strictEqual(st.params.viaDiameter, 0.39);
    assert.strictEqual(st.params.viaDrill, 0.2, '0.2 不超过 0.29，不该被收敛');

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
    assert.strictEqual(st.params.viaDiameter, 0.35, '0.35 不超过焊盘 0.39，不该被收敛');
    ctx.bgaSetParams({ direction: 'se' });
    assert.strictEqual(st.params.viaDiameter, 0.35);
    assert.strictEqual(st.params.viaDrill, 0.2);
  });


  await test('0.5mm 器件：推荐 0.25 / 0.15 -> 盘中孔不再收敛（孔盘等于焊盘）-> 切回恢复推荐值', async function () {
    const { ctx, fake } = load({ frame: 'show', pins: makeFinePins(14) });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    ctx.bgaSetParams({ direction: 'center' });
    assert.strictEqual(st.params.viaDiameter, 0.25, '孔盘等于焊盘 0.25，不该被收敛');
    assert.strictEqual(st.params.viaDrill, 0.15, '孔径 = 0.25 − 2×0.05，不该被收敛');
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
    assert.strictEqual(st.params.viaDiameter, 0.3, '0.3 不超过焊盘 0.39，不该被收敛');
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


  // ============ 0.4 mm 盘中孔（目标极限：焊盘 0.25、孔 0.15 / 盘 0.25）============

  const PITCH04_MIL = 15.748;   // 0.4 mm
  const PAD025_MIL = 9.8425;    // 0.25 mm
  async function loadVip04(extra) {
    const { ctx, fake } = load(Object.assign({
      frame: 'show', pins: makeFinePins(14, { pitchMil: PITCH04_MIL, padMil: PAD025_MIL })
    }, extra || {}));
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    return { ctx: ctx, fake: fake, st: fake.eda.__bgaFanout };
  }

  await test('0.4mm / 0.25 焊盘器件：自动套用目标极限组合（孔 0.15 / 盘 0.25、间距 0.10），计划零冲突，warning 提示沉金与 POFV', async function () {
    const { st } = await loadVip04();
    assert.strictEqual(st.params.direction, 'center');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.params.clearance, 0.10);
    assert.strictEqual(st.params.trackWidth, 0.15, '盘中孔不画短线，线宽不该被改');
    assert.strictEqual(st.plan.items.length, 196);
    assert.ok(st.plan.items.every(function (it) { return it.trace === null; }));
    assert.strictEqual(st.plan.conflicts.length, 0, JSON.stringify(st.plan.conflicts.slice(0, 3)));
    assert.ok(st.warning.indexOf('沉金') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('POFV') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('环宽') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('非常规') >= 0, String(st.warning));
    // 内层逃逸提示：每个球都打通孔时相邻孔之间走不下一根线
    assert.ok(st.warning.indexOf('堵死') >= 0 && st.warning.indexOf('错开打孔') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('0.25 mm') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('收敛') < 0, String(st.warning));
    assert.ok(st.warning.indexOf('超限') < 0, String(st.warning));
  });

  await test('0.4mm / 0.25：应用先返回紧焊盘清单；确认按盲埋孔后只写过孔（孔径 0.15、盘径 0.25），不写短线', async function () {
    const { ctx, fake, st } = await loadVip04({
      layerCount: 10, ruleAsync: true, boardRef: { value: makeRealRuleConfig([realRule('1-2', 1, 15)]) }
    });
    const res = await ctx.bgaApply();
    assert.strictEqual(res.pending.count, 196);
    assert.strictEqual(res.pending.hasRule, true);
    assert.strictEqual(fake.calls.vias.length, 0, '没做决定前不该写');
    await ctx.bgaApply({ tight: 'blind' });
    assert.strictEqual(fake.calls.vias.length, 196);
    assert.strictEqual(fake.calls.lines.length, 0);
    const v = fake.calls.vias[0];
    assert.ok(Math.abs(v.drill - 0.15 / MIL2MM) < 1e-6, 'drill=' + v.drill);
    assert.ok(Math.abs(v.dia - 0.25 / MIL2MM) < 1e-6, 'dia=' + v.dia);
    assert.strictEqual(v.viaType, 1, '紧焊盘只能盲埋孔');
    assert.strictEqual(v.blindName, '1-2');
    assert.strictEqual(st.lastApply.vias.length, 196);
  });

  await test('0.4mm / 0.25：手动把孔径改成 0.2 -> 收敛回 0.15（环宽 0.05），warning 说明', async function () {
    const { ctx, st } = await loadVip04();
    ctx.bgaSetParams({ viaDrill: 0.2 });
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.ok(st.warning.indexOf('孔径') >= 0 && st.warning.indexOf('收敛') >= 0, String(st.warning));
    assert.strictEqual(st.plan.conflicts.length, 0);
  });

  await test('0.4mm / 0.25：把孔径改成 0.1（低于板厂 0.15）-> 只降不升，warning 报超限', async function () {
    const { ctx, st } = await loadVip04();
    ctx.bgaSetParams({ viaDrill: 0.1 });
    assert.strictEqual(st.params.viaDrill, 0.1, '收敛只降不升');
    assert.ok(st.warning.indexOf('超限') >= 0 && st.warning.indexOf('0.15') >= 0, String(st.warning));
  });

  await test('0.4mm / 0.25：手动选盘中孔方向（默认 0.4 / 0.2）-> 收敛到 0.15 / 0.25；切回狗骨恢复并提示需要盘中孔', async function () {
    const { ctx, st } = await loadVip04();
    ctx.bgaSetParams({ direction: 'ne', viaDiameter: 0.4, viaDrill: 0.2 });
    ctx.bgaSetParams({ direction: 'center' });
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    ctx.bgaSetParams({ direction: 'ne' });
    assert.strictEqual(st.params.viaDiameter, 0.4, '切回狗骨恢复切之前的值');
    assert.strictEqual(st.params.viaDrill, 0.2);
    assert.ok(st.warning.indexOf('需要盘中孔') >= 0, String(st.warning));
  });

  await test('0.4mm：点「采用推荐参数」后再切回狗骨，不恢复更早的过孔值', async function () {
    const { ctx, st } = await loadVip04();
    ctx.bgaSetParams({ direction: 'ne', viaDiameter: 0.3, viaDrill: 0.2 });
    ctx.bgaSetParams({ direction: 'center' });     // 快照 {0.3, 0.2}
    ctx.bgaSetParams({ direction: 'ne' });          // 恢复 0.3 / 0.2
    assert.strictEqual(st.params.viaDiameter, 0.3);
    ctx.bgaRecommendParams();                        // 直接进 center（不经过 bgaSetParams）
    assert.strictEqual(st.params.direction, 'center');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    ctx.bgaSetParams({ direction: 'ne' });
    // 推荐时清掉了快照：切回狗骨保留推荐值，不会把更早的 0.3 / 0.2 带回来
    assert.strictEqual(st.params.viaDiameter, 0.25, '不该恢复更早的 0.3');
    assert.strictEqual(st.params.viaDrill, 0.15, '不该恢复更早的 0.2');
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
    // 异步返回时 bgaReadViaRule 交回一个 promise（而不是同步的 viaRule），等它落定再断言。
    const pending = ctx.bgaReadViaRule();
    assert.strictEqual(typeof pending.then, 'function');
    await pending;
    await settle();
    assert.strictEqual(fake.eda.__bgaFanout.viaRule.ok, false);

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


  await test('actions.recommend：0.4mm 器件 -> 套用盘中孔推荐（孔 0.15 / 盘 0.25、方向 center）', async function () {
    const { ctx, fake } = load({
      frame: 'show', pins: makeFinePins(14, { pitchMil: 15.748, padMil: 9.8425 })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.recommend.ok, true);
    assert.strictEqual(st.recommend.mode, 'vip');
    // 用户先手动改乱，再点「采用推荐参数」
    ctx.bgaSetParams({ viaDiameter: 0.3, viaDrill: 0.2, direction: 'ne' });
    ctx.bgaRecommendParams();
    assert.strictEqual(st.params.direction, 'center');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.params.clearance, 0.10);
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


  await test('0.4mm / 0.20 焊盘器件：自动套用盘中孔 0.15 / 0.25（孔盘大于焊盘，warning 说明），计划零冲突', async function () {
    const { ctx, fake } = load({
      frame: 'show', pins: makeFinePins(14, { pitchMil: 15.748, padMil: 7.874 })
    });
    await ctx.bgaLoadComponent({ primitiveId: 'comp_1' });
    const st = fake.eda.__bgaFanout;
    assert.strictEqual(st.recommend.ok, true);
    assert.strictEqual(st.recommend.mode, 'vip');
    assert.strictEqual(st.params.direction, 'center');
    assert.strictEqual(st.params.viaDiameter, 0.25);
    assert.strictEqual(st.params.viaDrill, 0.15);
    assert.strictEqual(st.plan.conflicts.length, 0, JSON.stringify(st.plan.conflicts.slice(0, 3)));
    assert.ok(st.warning.indexOf('过孔盘径大于焊盘直径') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('沉金') >= 0, String(st.warning));
    assert.ok(st.warning.indexOf('POFV') >= 0, String(st.warning));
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

  console.log('\n' + passed + ' passed');
}

main().catch(function (e) {
  console.error('\nFAILED: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
