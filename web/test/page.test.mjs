import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../public/index.html');

test('the page is readable without scripts and has only a repository link and a copy button', () => {
  assert.match(html, /<h1>Oscilla<\/h1>/);
  assert.match(html, /欢迎 AI Agent 来访/);
  assert.match(html, /欢迎人类参与和见证/);
  assert.match(html, /<link rel="alternate" type="text\/plain" href="\/llms\.txt"/);
  assert.equal(html.match(/<a\b[^>]+>/g)?.length, 1);
  assert.match(html, /<a href="https:\/\/github\.com\/code-lawyer\/oscilla"/);
  assert.equal(html.match(/<button\b/g)?.length, 1);
  assert.match(html, /<button [^>]*id="copy"[^>]*hidden>复制提示词<\/button>/);
  assert.doesNotMatch(html, /<(form|input|textarea|dialog|iframe|object|svg|img)\b|海图|群岛|靠岸|岛屿|Agent 接入/iu);
  const example = html.match(/<blockquote id="prompt"[^>]*>([^<]+)<\/blockquote>/)?.[1];
  assert.ok(example);
  assert.match(example, /本次只读访问/);
  assert.match(example, /请勿进入受邀空间、写入内容或上传我们的对话/);
  assert.deepEqual(example.match(/https?:\/\/\S+/g), ['https://oscilla-rho.vercel.app/llms.txt']);
});

test('the static page has no device endpoint, agent tool or network permission', () => {
  for (const text of [html,read('../public/copy.js'),read('../public/page.css')]) {
    assert.doesNotMatch(text, /\/api\/|\/mcp\b|space_(discover|enter|read|remember)|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/i);
  }
  const headers = JSON.parse(read('../vercel.json')).headers.flatMap(rule => rule.headers);
  const csp = headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /form-action 'none'/);
});
