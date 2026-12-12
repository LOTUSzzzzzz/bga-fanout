const fs = require('fs');
const p = 'E:/lceda-pro/resources/app/assets/pro-api/0.3.102.33db1c6a/api-types.schema.json';
const defs = JSON.parse(fs.readFileSync(p, 'utf8'))['$defs'];
const f = defs['SYS_IFrame'].properties;
for (const n of ['modifyIFrame', 'isIFrameAlreadyExist', 'openIFrame']) {
  const v = f[n];
  if (!v) { console.log(n + ' MISSING'); continue; }
  const params = (v.properties ? Object.keys(v.properties) : []).map((k) => (v.required || []).includes(k) ? k : k + '?');
  const ret = v.returns && (v.returns['x-tsType'] || v.returns.type || v.returns.$ref);
  console.log(n + '(' + params.join(', ') + ') -> ' + ret + (v['x-async'] ? ' [async]' : ''));
}
const m = f.modifyIFrame;
if (m && m.properties) {
  for (const [k, v] of Object.entries(m.properties)) {
    console.log('  ' + k + ' : ' + (v['x-tsType'] || v.type || v.$ref) + '  // ' + (v['$comment'] || ''));
  }
}
