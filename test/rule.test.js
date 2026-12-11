'use strict';
/* 设计规则（过孔）的纯函数测试：深搜规则节点 + 几何上限。
 * 这两个函数住在 src/entry.js 里（需要 eda 才能整份加载），但本身是纯函数，
 * 所以用标记块圈出来，这里把标记之间的文本抽出来丢进 vm 跑。
 * 运行：<node> test\rule.test.js   （退出码 0 即通过）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ENTRY = path.join(__dirname, '..', 'src', 'entry.js');
const START = '/* RULE-HELPERS-START */';
const END = '/* RULE-HELPERS-END */';

function extractHelpers() {
  const src = fs.readFileSync(ENTRY, 'utf8');
  const i = src.indexOf(START);
  assert.ok(i >= 0, 'src/entry.js 缺少 ' + START + ' 标记');
  const j = src.indexOf(END, i + START.length);
  assert.ok(j > i, 'src/entry.js 缺少 ' + END + ' 标记');
  const code = src.slice(i + START.length, j);
  assert.ok(/function\s+bgaFindViaRuleNode/.test(code), '标记块里没有 bgaFindViaRuleNode');
  assert.ok(/function\s+bgaRuleCeiling/.test(code), '标记块里没有 bgaRuleCeiling');
  assert.ok(/BGA_RULE_MAX_DEPTH\s*=\s*8/.test(code), '标记块里没有 BGA_RULE_MAX_DEPTH = 8');
  return code;
}

const sandbox = {};
vm.runInNewContext(extractHelpers(), sandbox, { filename: 'entry.js#RULE-HELPERS' });
const R = sandbox;

// 真机 0.8mm pitch 板上 viaSize 规则的 ruleContext（minRadius / minInner 是半径，mil）。
function viaRuleContext(overrides) {
  return Object.assign({
    unit: 'mm',
    minRadius: 9.8425,
    defRadius: 12.0079,
    minInner: 5.9055,
    defInner: 6.0039,
    maxRadius: 393.7,
    maxInner: 248
  }, overrides || {});
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

function near(a, b, eps, label) {
  assert.ok(Math.abs(a - b) <= eps, (label || '') + ' expected ' + b + ', got ' + a);
}

console.log('bgaFindViaRuleNode');

test('深度 3 的嵌套节点能找到，path 是键路径', () => {
  const node = viaRuleContext();
  const root = { a: { b: { c: node } } };
  const hit = R.bgaFindViaRuleNode(root, '', 0);
  assert.ok(hit, '没有找到深度 3 的 minRadius/minInner 节点');
  assert.strictEqual(hit.node, node);
  assert.strictEqual(hit.path, 'a.b.c');
});

test('真机形状：RULE/RADIUS/viaSize 下挂 ruleContext', () => {
  const node = viaRuleContext();
  const hit = R.bgaFindViaRuleNode({ 'RULE/RADIUS/viaSize': { ruleContext: node } }, '', 0);
  assert.ok(hit);
  assert.strictEqual(hit.node, node);
  assert.strictEqual(hit.path, 'RULE/RADIUS/viaSize.ruleContext');
});

test('没有节点时返回 null（空对象 / 缺一个字段 / 嵌套数组都不算）', () => {
  assert.strictEqual(R.bgaFindViaRuleNode({}, '', 0), null);
  assert.strictEqual(R.bgaFindViaRuleNode(null, '', 0), null);
  assert.strictEqual(R.bgaFindViaRuleNode(undefined, '', 0), null);
  assert.strictEqual(R.bgaFindViaRuleNode({ a: { minRadius: 9.8 } }, '', 0), null, '只有 minRadius 也算命中');
  assert.strictEqual(R.bgaFindViaRuleNode({ a: { minInner: 5.9 } }, '', 0), null, '只有 minInner 也算命中');
  assert.strictEqual(R.bgaFindViaRuleNode({ a: { minRadius: '9.8', minInner: '5.9' } }, '', 0), null,
    '字符串型不算数值型');
  assert.strictEqual(R.bgaFindViaRuleNode({ a: { minRadius: NaN, minInner: 5.9 } }, '', 0), null,
    'NaN 不算数值型');
});

test('优先返回 path 里含 via / RADIUS 的那个（即使它排在后面）', () => {
  const plain = viaRuleContext({ minRadius: 1, minInner: 1 });
  const via = viaRuleContext({ minRadius: 9.8425, minInner: 5.9055 });
  const upper = viaRuleContext({ minRadius: 2, minInner: 2 });
  const hit = R.bgaFindViaRuleNode({
    'RULE/TRACK/width': { ruleContext: plain },
    'RULE/RADIUS/viaSize': { ruleContext: via },
    'RULE/HOLE/other': { ruleContext: upper }
  }, '', 0);
  assert.strictEqual(hit.node, via, '没有优先选 via/RADIUS 路径');
  assert.strictEqual(hit.path, 'RULE/RADIUS/viaSize.ruleContext');
});

test('深度上限 8：第 8 层能找到，第 9 层不再下探', () => {
  let at8 = viaRuleContext();
  for (let i = 0; i < 8; i++) { at8 = { k: at8 }; }
  const hit8 = R.bgaFindViaRuleNode(at8, '', 0);
  assert.ok(hit8, '第 8 层的节点被漏掉了');
  assert.strictEqual(hit8.path, 'k.k.k.k.k.k.k.k');

  let at9 = viaRuleContext();
  for (let i = 0; i < 9; i++) { at9 = { k: at9 }; }
  assert.strictEqual(R.bgaFindViaRuleNode(at9, '', 0), null, '深度上限失效（第 9 层仍被搜到）');
});

test('环状自引用结构不会无限递归（visited 集合）', () => {
  const root = { child: {} };
  root.child.self = root;              // 自引用
  root.child.back = { up: root };      // 另一条回到根的边
  assert.strictEqual(R.bgaFindViaRuleNode(root, '', 0), null);

  // 自引用 + 真节点：仍然要找到，且只找到一次
  const node = viaRuleContext();
  const cyclic = { a: { node: node } };
  cyclic.a.self = cyclic;
  const hit = R.bgaFindViaRuleNode(cyclic, '', 0);
  assert.ok(hit, '环状结构里的真节点没找到');
  assert.strictEqual(hit.node, node);
});

test('起始 path / depth 会被带上（诊断里能看清从哪开始搜）', () => {
  const node = viaRuleContext();
  const hit = R.bgaFindViaRuleNode({ x: node }, 'ROOT', 0);
  assert.strictEqual(hit.path, 'ROOT.x');
});

console.log('\nbgaRuleCeiling');

test('0.8mm pitch / 0.195 焊盘 / 0.15 间距 -> 0.441mm 几何上限', () => {
  near(R.bgaRuleCeiling(0.8, 0.195, 0.15), 0.44137, 1e-4, 'ceiling');
  // 0.5mm 的规则下限确实高于它（这就是真机 DRC 报错的根因）
  assert.ok(0.5 > R.bgaRuleCeiling(0.8, 0.195, 0.15));
});

test('上限随 pitch 变大、随 padR/clearance 变小', () => {
  assert.ok(R.bgaRuleCeiling(1.0, 0.195, 0.15) > R.bgaRuleCeiling(0.8, 0.195, 0.15));
  assert.ok(R.bgaRuleCeiling(0.8, 0.25, 0.15) < R.bgaRuleCeiling(0.8, 0.195, 0.15));
  assert.ok(R.bgaRuleCeiling(0.8, 0.195, 0.2) < R.bgaRuleCeiling(0.8, 0.195, 0.15));
});

test('入参不合法时返回 null（没有器件就不报假的几何上限）', () => {
  assert.strictEqual(R.bgaRuleCeiling(undefined, 0.195, 0.15), null);
  assert.strictEqual(R.bgaRuleCeiling(0, 0.195, 0.15), null);
  assert.strictEqual(R.bgaRuleCeiling(-0.8, 0.195, 0.15), null);
  assert.strictEqual(R.bgaRuleCeiling(NaN, 0.195, 0.15), null);
  assert.strictEqual(R.bgaRuleCeiling('0.8', 0.195, 0.15), null, '字符串不该被悄悄当成数字');
});

console.log('\n' + passed + ' passed');
