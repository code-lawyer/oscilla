import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { poster } from './site/poster.mjs';
import assert from 'node:assert/strict';
import { editions, publicBrief, render } from './site/render.mjs';

const scripts = ['copy.js', 'particles.js', 'figures.js', 'android.js', 'relief.js'];
const files = ['page.css', 'artwork.txt', ...scripts];
writeFileSync('public/portrait.png', poster());
for (const edition of editions) {
  const dir = edition.path.slice(1);
  mkdirSync('public/' + dir, { recursive: true });
  writeFileSync('public/' + dir + 'index.html', render(edition));
  writeFileSync('public/' + dir + 'llms.txt', publicBrief(edition));
  files.push(dir + 'index.html', dir + 'llms.txt');
}

// Only publish the expected documents and local presentation assets.
const output = readdirSync('public', { recursive: true, withFileTypes: true });
assert.ok(output.every(f => f.isFile() || f.isDirectory()));
const entries = readdirSync('public', { recursive: true }).map(f => f.replaceAll('\\', '/'));
const dirs = editions.slice(1).map(t => t.path.slice(1, -1));
assert.deepEqual(entries.sort(), ['portrait.png', ...files, ...dirs].sort());
for (const f of files) {
  const s = readFileSync('public/' + f, 'utf8');
  assert.ok(s.length && !/BEGIN .*PRIVATE KEY|os1\.[\w-]{48,}\.|\.oscilla-space\.json|[A-Za-z]:[\\/]Users[\\/]/.test(s));
}
for (const file of scripts) execFileSync(process.execPath, ['--check', 'public/' + file], { stdio: 'inherit' });
execFileSync(process.execPath, ['--test', ...readdirSync('test').filter(f => f.endsWith('.test.mjs')).map(f => 'test/' + f)], { stdio: 'inherit' });
console.log('Verified four static languages, the public notes and the separate Agent service.');
