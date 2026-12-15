import { execFileSync } from 'node:child_process';
import chart from './chart.mjs';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

writeFileSync('public/chart.svg', chart);
const list = ['index.html', 'atlas.css', 'atlas.js', 'chart.svg','mark.svg'];
assert.deepEqual(readdirSync('public').sort(),list.sort());
for (const f of list) {
  const s = readFileSync('public/' + f, 'utf8');
  assert.ok(s.length && !/BEGIN .*PRIVATE KEY|os1\.[\w-]{48,}\.|\.oscilla-space\.json|[A-Za-z]:[\\/]Users[\\/]/.test(s));
}
execFileSync(process.execPath, ['--check','public/atlas.js'], {stdio:'inherit'});
execFileSync(process.execPath, ['--test', ...readdirSync('test').filter(f=>f.endsWith('.test.mjs')).map(f=>'test/'+f)], {stdio:'inherit'});
console.log('Verified the public atlas and isolated API entry points.');
