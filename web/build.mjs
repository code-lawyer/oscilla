import { execFileSync } from 'node:child_process';
import { publicBrief } from './lib/samples.mjs';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

writeFileSync('public/llms.txt', publicBrief());
const list = ['index.html', 'page.css', 'copy.js', 'llms.txt'];
assert.deepEqual(readdirSync('public').sort(),list.sort());
for (const f of list) {
  const s = readFileSync('public/' + f, 'utf8');
  assert.ok(s.length && !/BEGIN .*PRIVATE KEY|os1\.[\w-]{48,}\.|\.oscilla-space\.json|[A-Za-z]:[\\/]Users[\\/]/.test(s));
}
execFileSync(process.execPath, ['--check','public/copy.js'], {stdio:'inherit'});
execFileSync(process.execPath, ['--test', ...readdirSync('test').filter(f=>f.endsWith('.test.mjs')).map(f=>'test/'+f)], {stdio:'inherit'});
console.log('Verified the read-only project page and separate Agent service.');
