'use strict';
const fs = require('fs');
const g = require('../src/geometry.js');

const pcb = 'C:/Users/jiangrui/Documents/LCEDA-Pro/projects/PEX88048_8NGFF_GEN4_EVM/pcb/PEX88048_GEN4_EVM.epcb2';
const nets = new Set();

for (const line of fs.readFileSync(pcb, 'utf8').split(/\r?\n/)) {
  const i = line.indexOf('||');
  if (i < 0) continue;
  const head = line.slice(0, i);
  if (head.indexOf('"type":"NET"') < 0) continue;
  let h;
  try { h = JSON.parse(head); } catch (e) { continue; }
  const id = h.id;
  if (typeof id !== 'string') continue;
  try {
    const arr = JSON.parse(id);
    if (Array.isArray(arr) && typeof arr[1] === 'string' && arr[1]) nets.add(arr[1]);
  } catch (e) { /* ignore */ }
}

const all = [...nets].sort();
const byClass = { ground: [], power: [], signal: [], none: [] };
for (const n of all) byClass[g.geoClassifyNet(n)].push(n);

console.log('net total: ' + all.length);
for (const k of Object.keys(byClass)) console.log('  ' + k + ': ' + byClass[k].length);

const SUSPECT = /(DET|SENSE|MON|_EN$|_PG|FAULT|_OK$|STAT|ALERT|_INT$)/i;
const risky = byClass.ground.concat(byClass.power).filter((n) => SUSPECT.test(n));
console.log('\nclassified power/ground but name looks like a signal: ' + risky.length);
risky.slice(0, 40).forEach((n) => console.log('  [' + g.geoClassifyNet(n) + '] ' + n));

const missG = byClass.signal.filter((n) => /^(GND|VSS)/i.test(n.replace(/[_\-\/]/g, '')));
console.log('\nlooks ground but classified signal: ' + missG.length + '  ' + missG.slice(0, 15).join(', '));

const missP = byClass.signal.filter((n) => /^(VCC|VDD|VIN|VBUS|VTT)/i.test(n));
console.log('looks power but classified signal: ' + missP.length + '  ' + missP.slice(0, 15).join(', '));

console.log('\nground sample: ' + byClass.ground.slice(0, 20).join(', '));
console.log('power sample:   ' + byClass.power.slice(0, 20).join(', '));
console.log('signal sample:  ' + byClass.signal.slice(0, 20).join(', '));
