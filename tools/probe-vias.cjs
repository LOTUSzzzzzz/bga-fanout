'use strict';
const fs = require('fs');
const pcb = 'C:/Users/jiangrui/Documents/LCEDA-Pro/projects/PEX88048_8NGFF_GEN4_EVM/pcb/PEX88048_GEN4_EVM.epcb2';
const text = fs.readFileSync(pcb, 'utf8');
const lines = text.split(/\r?\n/);
const stat = new Map();
let vias = 0;
let sample = null;
for (const line of lines) {
  const i = line.indexOf('||');
  if (i < 0) continue;
  const head = line.slice(0, i);
  if (head.indexOf('"type":"VIA"') < 0) continue;
  let body;
  try { body = JSON.parse(line.slice(i + 2).replace(/\|$/, '')); } catch (e) { continue; }
  vias++;
  const key = String(body.holeDiameter) + '/' + String(body.diameter);
  stat.set(key, (stat.get(key) || 0) + 1);
  if (!sample) sample = body;
}
console.log('VIA 总数:', vias);
console.log('孔/盘 组合 top10:');
[...stat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([k, v]) => {
  const [h, d] = k.split('/').map(Number);
  console.log('  ' + k + '  x' + v + '   -> mm: ' + (h * 0.0254).toFixed(3) + ' / ' + (d * 0.0254).toFixed(3));
});
if (sample) {
  console.log('\n样本字段:', Object.keys(sample).join(', '));
  console.log(JSON.stringify(sample).slice(0, 500));
}
