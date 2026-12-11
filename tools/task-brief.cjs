#!/usr/bin/env node
/* 从实现计划里抽出第 N 个任务，写成独立 brief 文件，避免让子代理读整份计划。 */
'use strict';
const fs = require('fs');
const path = require('path');

const planPath = process.argv[2];
const n = parseInt(process.argv[3], 10);
if (!planPath || !n) {
  console.error('usage: node tools/task-brief.cjs <plan.md> <taskNumber>');
  process.exit(2);
}

const text = fs.readFileSync(planPath, 'utf8');
const lines = text.split(/\r?\n/);

const headerIdx = lines.findIndex((l) => l.startsWith('# '));
const globalStart = lines.findIndex((l) => l.trim() === '## Global Constraints');
const fileStructStart = lines.findIndex((l) => l.trim() === '## File Structure');

const taskStarts = [];
for (let i = 0; i < lines.length; i++) {
  if (/^### Task (\d+)[:：]/.test(lines[i])) taskStarts.push({ idx: i, no: parseInt(RegExp.$1, 10) });
}

const me = taskStarts.find((t) => t.no === n);
if (!me) {
  console.error('task ' + n + ' not found');
  process.exit(1);
}
const next = taskStarts.find((t) => t.idx > me.idx);
const endIdx = next ? next.idx : lines.length;

const header = lines.slice(headerIdx, globalStart).join('\n');
const constraints = lines.slice(globalStart, fileStructStart).join('\n');
const filesBlock = lines.slice(fileStructStart, taskStarts[0].idx).join('\n');
const taskBody = lines.slice(me.idx, endIdx).join('\n');

const out = [
  header,
  '',
  constraints,
  '',
  filesBlock,
  '',
  '---',
  '',
  taskBody,
  ''
].join('\n');

const dir = path.join(path.dirname(planPath), '..', 'briefs');
fs.mkdirSync(dir, { recursive: true });
const outPath = path.join(dir, 'task-' + n + '-brief.md');
fs.writeFileSync(outPath, out, 'utf8');
console.log(outPath);
