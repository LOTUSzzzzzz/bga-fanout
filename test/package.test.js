'use strict';
/* 打包产物自检：只读 dist 里最新的 .eext，不改任何东西。
 *
 * 扩展管理器「详情」页显示的是包根目录的 readme.md（客户端按 readme.md / readme.txt / readme
 * 三个文件名在包内查找，找不到就显示"暂无详情"）；readme 里引用的本地图片必须也在包里
 * （客户端会把它们内联成 data URL，远程图片会被直接丢掉）。
 *
 * 用法：先跑 pack.ps1，再 node test/package.test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const NAME = '自定义BGA扇出';

function newestPackage() {
  let list = [];
  try { list = fs.readdirSync(DIST); } catch (e) { list = []; }
  const packs = list
    .filter(function (f) { return /^bga-fanout-.*\.eext$/.test(f); })
    .map(function (f) {
      const full = path.join(DIST, f);
      return { file: full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort(function (a, b) { return b.mtime - a.mtime; });
  return packs.length ? packs[0] : null;
}

/* 最小 zip 读取器：只支持本项目打包用到的特性（deflate / 存储、UTF-8 文件名、非 zip64）。 */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, '不是 zip：找不到中央目录结束记录');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50, '中央目录项签名不对');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    entries.set(name, { method: method, compSize: compSize, localOffset: localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  function read(name) {
    const e = entries.get(name);
    if (!e) { return null; }
    const lo = e.localOffset;
    assert.strictEqual(buf.readUInt32LE(lo), 0x04034b50, '本地文件头签名不对：' + name);
    const nLen = buf.readUInt16LE(lo + 26);
    const xLen = buf.readUInt16LE(lo + 28);
    const start = lo + 30 + nLen + xLen;
    const raw = buf.slice(start, start + e.compSize);
    return e.method === 0 ? raw : zlib.inflateRawSync(raw);
  }
  return { names: Array.from(entries.keys()), read: read };
}

const pack = newestPackage();
assert.ok(pack, 'dist 里没有 .eext：先运行 pack.ps1');
const zip = readZip(fs.readFileSync(pack.file));
console.log('package: ' + path.basename(pack.file) + '\n');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

test('包不比源码旧（先跑 pack.ps1 再跑这条）', function () {
  const srcs = ['extension.json', 'pack.ps1', 'docs/readme.md', 'src/entry.js', 'src/geometry.js',
    'iframe/fanout.html', 'locales/zh-Hans.json'];
  const assetsDir = path.join(ROOT, 'assets');
  if (fs.existsSync(assetsDir)) {
    fs.readdirSync(assetsDir).forEach(function (f) { srcs.push('assets/' + f); });
  }
  const times = srcs
    .filter(function (s) { return fs.existsSync(path.join(ROOT, s)); })
    .map(function (s) { return fs.statSync(path.join(ROOT, s)).mtimeMs; });
  const newest = Math.max.apply(null, times);
  assert.ok(pack.mtime >= newest,
    '包比源码旧：' + path.basename(pack.file) + '，先重新运行 pack.ps1');
});

test('包根目录有 readme.md（扩展详情页的内容）', function () {
  const buf = zip.read('readme.md');
  assert.ok(buf, '包里没有 readme.md：详情页会显示"暂无详情"');
  const text = buf.toString('utf8');
  assert.ok(text.indexOf('# ' + NAME) === 0, 'readme 应以「# ' + NAME + '」开头');
  assert.ok((text.match(/^## /gm) || []).length >= 3, '至少要有三节（## 标题）');
  assert.ok(text.indexOf('BGA 自动扇出') < 0, 'readme 里还留着旧名字');
  assert.ok(!/TODO|待补|占位/.test(text), 'readme 里有没写完的地方');
  assert.ok(!/<[a-z][^>]*>/i.test(text), 'readme 里不要写原始 HTML 标签');
  // 版本号跟着 manifest 走：升版时忘了改 readme，这条会红。
  const m = JSON.parse(zip.read('extension.json').toString('utf8'));
  assert.ok(text.indexOf('v' + m.version) >= 0, 'readme 里写的版本和 manifest 不一致：' + m.version);
});

test('readme 引用的图片都在包里，且是 PNG / JPEG / GIF / WebP', function () {
  const text = zip.read('readme.md').toString('utf8');
  text.split(/\r?\n/).forEach(function (line) {
    const n = (line.match(/!\[/g) || []).length;
    assert.ok(n <= 1, '一行只能放一张图（客户端按行匹配图片）：' + line);
  });
  const refs = [];
  text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, function (_m, alt, uri) { refs.push({ alt: alt, uri: uri }); return ''; });
  refs.forEach(function (ref) {
    assert.ok(!/^[a-zA-Z0-9]*(:|\/\/)/.test(ref.uri), '远程图片会被客户端丢掉：' + ref.uri);
    assert.ok(zip.names.indexOf(ref.uri) >= 0, '包里没有这张图：' + ref.uri);
    assert.ok(/\.(png|jpe?g|gif|webp)$/i.test(ref.uri),
      '客户端只内联 PNG / JPEG / GIF / WebP：' + ref.uri);
  });
});

test('manifest：仓库与主页是 https 链接；license / bugs 只能是字符串（否则详情页会崩）', function () {
  const m = JSON.parse(zip.read('extension.json').toString('utf8'));
  assert.strictEqual(m.displayName, NAME);
  assert.ok(m.repository && typeof m.repository.url === 'string' && m.repository.url.indexOf('https://') === 0,
    'repository.url 应是 https 链接');
  assert.ok(typeof m.homepage === 'string' && m.homepage.indexOf('https://') === 0, 'homepage 应是 https 链接');
  // 详情页右侧「其它信息」把 license 直接当文本渲染，「更多」对 bugs 调 startsWith：对象会抛错。
  assert.ok(m.license === undefined || typeof m.license === 'string', 'license 只能是字符串');
  assert.ok(m.bugs === undefined || typeof m.bugs === 'string', 'bugs 只能是字符串');
});

console.log('\n' + passed + ' passed');
