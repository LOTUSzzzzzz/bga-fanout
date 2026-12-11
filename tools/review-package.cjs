#!/usr/bin/env node
/* 生成一次任务范围的 review package：commit 列表 + stat + 带上下文的完整 diff。
 * 用法: node tools/review-package.cjs <baseCommit> <headCommit> [label]
 * 输出路径会打印到 stdout（唯一文件名）。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const base = process.argv[2];
const head = process.argv[3] || 'HEAD';
const label = process.argv[4] || 'task';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const parts = [];
parts.push('# review package: ' + base + '..' + head + '\n');
parts.push('## commits\n');
parts.push(git(['log', '--oneline', base + '..' + head]));
parts.push('\n## stat\n');
parts.push(git(['diff', '--stat', base + '..' + head]));
parts.push('\n## diff\n');
parts.push(git(['diff', '-U10', base + '..' + head]));

const root = git(['rev-parse', '--show-toplevel']).trim();
const dir = path.join(root, '.superpowers', 'reviews');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outPath = path.join(dir, label + '-' + stamp + '.md');
fs.writeFileSync(outPath, parts.join(''), 'utf8');
console.log(outPath);
