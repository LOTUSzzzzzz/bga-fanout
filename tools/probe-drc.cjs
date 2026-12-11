const fs = require('fs');
const p = 'E:/lceda-pro/resources/app/assets/pro-api/0.3.102.33db1c6a/api-types.schema.json';
const defs = JSON.parse(fs.readFileSync(p, 'utf8'))['$defs'];
const d = defs['PCB_Drc'];
const names = ['getCurrentRuleConfiguration', 'getRuleConfiguration', 'overwriteCurrentRuleConfiguration',
  'saveRuleConfiguration', 'getAllRuleConfigurations', 'getNetRules', 'getRegionRules'];
for (const n of names) {
  const v = d.properties[n];
  if (!v) { console.log(n + ': MISSING'); continue; }
  const params = v.properties ? Object.keys(v.properties) : [];
  const ret = v.returns && (v.returns['x-tsType'] || v.returns.type || v.returns.$ref);
  console.log(n + '(' + params.join(', ') + ') -> ' + ret + (v['x-async'] ? ' [async]' : ''));
}

// 规则配置对象的形状
for (const k of Object.keys(defs)) {
  if (/RuleConfiguration/i.test(k)) {
    const dd = defs[k];
    console.log('\n' + k + ':', dd.properties ? Object.keys(dd.properties).join(', ') : '(enum)');
  }
}
