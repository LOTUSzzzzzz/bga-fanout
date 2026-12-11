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

// cfg.frame: 'show'（默认，showIFrame 命中）| 'open'（show 未命中，走 openIFrame）
//            | 'show-reject' | 'open-reject' | 'show-throw' | 'none'（sys_IFrame 缺失）
// cfg.pins / cfg.component=null / cfg.prims（选中图元）
function newEda(cfg) {
  cfg = cfg || {};
  const calls = { toasts: [], iframe: [], added: [], removed: [], clearSelected: 0 };
  const listeners = {};
  const frame = cfg.frame || 'show';

  const eda = {
    sys_Message: {
      showToastMessage: function (msg, type) { calls.toasts.push({ msg: msg, type: type }); }
    },
    sys_Unit: {
      milToMm: function (v) { return v * MIL2MM; }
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
      clearSelected: function () { calls.clearSelected++; },
      getAllSelectedPrimitives: function () { return Promise.resolve(cfg.prims || []); }
    },
    pcb_PrimitiveComponent: {
      get: function (id) {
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
        return Promise.resolve(cfg.pins === undefined ? makePins() : cfg.pins);
      }
    }
  };

  if (frame !== 'none') {
    eda.sys_IFrame = {
      showIFrame: function (id) {
        calls.iframe.push(['show', id]);
        if (frame === 'show-throw') { throw new Error('boom: showIFrame'); }
        if (frame === 'show-reject') { return Promise.reject(new Error('show failed')); }
        return Promise.resolve(frame === 'show');
      },
      openIFrame: function (html, w, h, id, opts) {
        calls.iframe.push(['open', html, w, h, id, opts]);
        if (frame === 'open-reject') { return Promise.reject(new Error('open failed')); }
        return Promise.resolve(true);
      },
      hideIFrame: function (id) {
        calls.iframe.push(['hide', id]);
        return Promise.resolve(true);
      }
    };
  }

  return {
    eda: eda,
    calls: calls,
    listeners: listeners,
    firePick: function () { return listeners.bgaPick(); }
  };
}

function load(cfg) {
  const fake = newEda(cfg);
  const sandbox = { eda: fake.eda, console: console, Promise: Promise };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(bundle.text, sandbox, { filename: 'index.js' });
  return { fake: fake, ctx: sandbox };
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
    await tick();
    assert.strictEqual(fake.calls.toasts.length, 1);
    assert.strictEqual(fake.calls.toasts[0].msg, '打开 BGA 扇出窗口失败');
    assert.strictEqual(fake.calls.toasts[0].type, 'error');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 0);
  });

  await test('openIFrame 拒绝（iframe/fanout.html 还不存在）：不抛，toast 报错', async function () {
    const { ctx, fake } = load({ frame: 'open-reject' });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await tick();
    assert.strictEqual(fake.calls.toasts.length, 1);
    assert.strictEqual(fake.calls.toasts[0].msg, '打开 BGA 扇出窗口失败');
    assert.strictEqual(fake.eda.__bgaFanout.revision, 0);
  });

  await test('eda.sys_IFrame 整体缺失：同步收口为 toast，不抛', async function () {
    const { ctx, fake } = load({ frame: 'none' });
    assert.doesNotThrow(function () { ctx.openFanoutDialog(); });
    await tick();
    assert.strictEqual(fake.calls.toasts.length, 1);
    assert.strictEqual(fake.calls.toasts[0].msg, '打开 BGA 扇出窗口失败');
  });

  await test('bgaRequestPick()：隐藏弹窗 + 清选 + 注册 bgaPick 鼠标监听 + 提示', async function () {
    const { ctx, fake } = load({ frame: 'show' });
    ctx.bgaRequestPick();
    await tick();
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.deepStrictEqual(fake.calls.iframe, [['hide', 'bgaFanout']]);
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
    assert.strictEqual(st.component.x, 5000);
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

    // 拾取成功后重新打开弹窗
    assert.strictEqual(fake.calls.iframe[0][0], 'hide');
    assert.strictEqual(fake.calls.iframe[1][0], 'show');
    assert.strictEqual(fake.calls.toasts.filter(function (t) { return t.type === 'error'; }).length, 0);
  });

  await test('读板失败（无焊盘）：catch 收口为 error toast，不产生未处理拒绝', async function () {
    const { ctx, fake } = load({
      frame: 'show',
      pins: [],
      prims: [{ primitiveType: 'Component', primitiveId: 'comp_1' }]
    });
    ctx.bgaRequestPick();
    await tick();
    await fake.firePick();
    await tick();
    const errs = fake.calls.toasts.filter(function (t) { return t.type === 'error'; });
    assert.strictEqual(errs.length, 1);
    assert.ok(errs[0].msg.indexOf('该器件读不到焊盘') >= 0, errs[0].msg);
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    assert.strictEqual(fake.eda.__bgaFanout.array, null);
  });

  await test('选中的不是器件：warn 提示并重新进入拾取', async function () {
    const { ctx, fake } = load({ frame: 'show', prims: [{ primitiveType: 'PAD' }] });
    ctx.bgaRequestPick();
    await tick();
    await fake.firePick();
    await tick();
    const warns = fake.calls.toasts.filter(function (t) { return t.type === 'warn'; });
    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].msg.indexOf('请点在器件本体上') === 0, warns[0].msg);
    assert.strictEqual(fake.eda.__bgaFanout.phase, 'picking');
    // 重新注册监听（removeEventListener 后 isEventListenerAlreadyExist 为 false）
    assert.deepStrictEqual(fake.calls.removed, ['bgaPick']);
    assert.strictEqual(fake.calls.added.length, 2);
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

  console.log('\n' + passed + ' passed');
}

main().catch(function (e) {
  console.error('\nFAILED: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
