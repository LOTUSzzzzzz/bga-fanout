'use strict';
const fs = require('fs');

// 1) 解析板子上的过孔规则
const pcb = 'C:/Users/jiangrui/Documents/LCEDA-Pro/projects/PEX88048_8NGFF_GEN4_EVM/pcb/PEX88048_GEN4_EVM.epcb2';
const line = fs.readFileSync(pcb, 'utf8').split(/\r?\n/).find((l) => l.indexOf('viaSize') >= 0);
if (line) {
  const i = line.indexOf('||');
  const body = JSON.parse(line.slice(i + 2).replace(/\|$/, ''));
  const c = body.ruleContext || {};
  const toMm = (v) => (typeof v === 'number' ? +(v * 0.0254).toFixed(4) : v);
  console.log('unit field =', c.unit);
  console.log('minRadius(mil)=', c.minRadius, '-> mm', toMm(c.minRadius));
  console.log('defRadius(mil)=', c.defRadius, '-> mm', toMm(c.defRadius));
  console.log('maxRadius(mil)=', c.maxRadius, '-> mm', toMm(c.maxRadius));
  console.log('minInner (mil)=', c.minInner, '-> mm', toMm(c.minInner));
  console.log('defInner (mil)=', c.defInner, '-> mm', toMm(c.defInner));
  console.log('maxInner (mil)=', c.maxInner, '-> mm', toMm(c.maxInner));
}

// 2) 查 API 清单里的 delete / group 能力
const api = fs.readFileSync('E:/deepseek harness/嘉立创EDA拓展API能力全清单.md', 'utf8').split(/\r?\n/);
const pats = [/PrimitiveVia\.delete/, /PrimitiveLine\.delete/, /删除.*过孔/, /命令组/, /startGroup|endGroup|beginGroup/i];
for (const p of pats) {
  const hits = api.filter((l) => p.test(l)).slice(0, 6);
  console.log('\n[' + p + '] ' + hits.length);
  hits.forEach((h) => console.log('  ' + h.trim().slice(0, 160)));
}
