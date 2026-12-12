'use strict';
/* ECO 引擎测试的加载器：按顺序把 src/eco-*.js 与 src/eco.js 读进同一个 vm 作用域，
 * 收集各文件末尾 ECO_EXPORT 登记的导出。沙箱里没有 ECO_EXPORT，导出块整块跳过。
 * 引擎各文件互相直接调用（打包后本来就在同一个作用域里），所以必须一起加载。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ECO_FILES = ['eco-geom.js', 'eco-window.js', 'eco-route.js', 'eco-length.js', 'eco-verify.js', 'eco.js'];

// 引擎里产生的对象来自 vm 作用域，原型与测试文件不同：deepStrictEqual 会因此失败。
// 断言前统一过一遍 JSON，得到主 realm 的普通对象。
function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

function loadEco(files) {
  const list = files || ECO_FILES.filter(function (f) { return fs.existsSync(path.join(ROOT, 'src', f)); });
  const out = { __files: list };
  const ctx = {
    console: console, Math: Math, JSON: JSON, Object: Object, Array: Array, String: String, Number: Number,
    Infinity: Infinity, isFinite: isFinite, parseFloat: parseFloat, parseInt: parseInt,
    Uint8Array: Uint8Array, Uint16Array: Uint16Array, Uint32Array: Uint32Array,
    Int32Array: Int32Array, Float64Array: Float64Array, Float32Array: Float32Array,
    ECO_EXPORT: function (name, obj) { Object.keys(obj).forEach(function (k) { out[k] = obj[k]; }); }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  list.forEach(function (f) {
    const src = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
    vm.runInContext(src, ctx, { filename: f });
  });
  return out;
}

// 主 realm 加载（不经 vm）：只给性能试跑用。vm 上下文里类型化数组访问会慢一个量级，
// 在那里量出来的耗时不代表真实引擎；正确性测试仍用 loadEco（隔离 + 验证不依赖全局）。
function loadEcoMain(files) {
  const list = files || ECO_FILES.filter(function (f) { return fs.existsSync(path.join(ROOT, 'src', f)); });
  const src = list.map(function (f) { return fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'); }).join('\n');
  const out = { __files: list };
  const fn = new Function('ECO_EXPORT', src + '\nreturn null;');   // eslint-disable-line no-new-func
  fn(function (name, obj) { Object.keys(obj).forEach(function (k) { out[k] = obj[k]; }); });
  return out;
}

module.exports = { loadEco: loadEco, loadEcoMain: loadEcoMain, plain: plain, ROOT: ROOT, ECO_FILES: ECO_FILES };
