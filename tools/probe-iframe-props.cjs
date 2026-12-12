const fs = require('fs');
const p = 'E:/lceda-pro/resources/app/assets/pro-api/0.3.102.33db1c6a/api-types.schema.json';
const defs = JSON.parse(fs.readFileSync(p, 'utf8'))['$defs'];
const open = defs['SYS_IFrame'].properties.openIFrame;
console.log('openIFrame params:', JSON.stringify(open.properties && Object.keys(open.properties)));
const props = open.properties && open.properties.props;
if (props) {
  console.log('\nprops type:', JSON.stringify(props).slice(0, 200));
  const ref = props.$ref && props.$ref.split('/').pop();
  if (ref && defs[ref]) {
    const d = defs[ref];
    console.log(ref + ' fields:', JSON.stringify(d.properties && Object.keys(d.properties), null, 0));
    for (const [k, v] of Object.entries(d.properties || {})) {
      console.log('  ' + k + ' : ' + (v['x-tsType'] || v.type || v.$ref) + '  // ' + (v['$comment'] || ''));
    }
  }
}
// 也看看有没有 IFrame 相关的 props 类型
Object.keys(defs).filter((k) => /IFrame/i.test(k)).forEach((k) => {
  const d = defs[k];
  console.log('\n' + k + ':', d.properties ? Object.keys(d.properties).join(', ') : d.type);
});
