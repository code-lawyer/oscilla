import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { editions, publicBrief, render } from '../site/render.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const origin = process.env.OSCILLA_SITE_ORIGIN ?? 'https://oscilla-rho.vercel.app';
const urls = { en: '/', 'zh-Hans': '/zh/', ja: '/ja/', fr: '/fr/' };

test('one verified build origin drives all canonical links, alternates and prompts', () => {
  const previous = process.env.OSCILLA_SITE_ORIGIN;
  try {
    const custom = 'https://site.example';
    process.env.OSCILLA_SITE_ORIGIN = custom;
    for (const t of editions) {
      const html = render(t);
      assert.ok(html.includes('rel="canonical" href="' + custom + t.path + '"'));
      assert.ok(html.includes(custom + t.path + 'llms.txt'));
      for (const other of editions) {
        assert.ok(html.includes('hreflang="' + other.lang + '" href="' + custom + other.path + '"'));
      }
      assert.ok(!html.includes('oscilla-rho.vercel.app'));
    }
    for (const invalid of ['', 'http://site.example', 'https://site.example/', 'https://site.example:443',
      'https://site.example?q=1', 'https://user@site.example', 'https://127.0.0.1', 'https://a.local',
      'https://a.localhost', 'https://site..example', 'https://site.example" onclick="test']) {
      process.env.OSCILLA_SITE_ORIGIN = invalid;
      assert.throws(() => render(editions[0]), /OSCILLA_SITE_ORIGIN/, invalid);
    }
  } finally {
    if (previous === undefined) delete process.env.OSCILLA_SITE_ORIGIN;
    else process.env.OSCILLA_SITE_ORIGIN = previous;
  }
});

test('all four editions can be read and selected without scripts', () => {
  assert.equal(editions[0].lang, 'en');
  assert.equal(publicBrief(), publicBrief(editions[0]));
  assert.deepEqual(Object.fromEntries(editions.map(t => [t.lang, t.path])), urls);
  for (const t of editions) {
    const html = render(t);
    assert.ok(html.includes(`<html lang="${t.lang}">`));
    assert.ok(html.includes(`<link rel="canonical" href="${origin + t.path}">`));
    assert.ok(html.includes(`<link rel="alternate" type="text/plain" href="${t.path}llms.txt"`));
    assert.equal(html.match(/aria-current="page"/g)?.length, 1);
    for (const other of editions) {
      assert.ok(html.includes(`hreflang="${other.lang}" href="${other.path}"`));
    }
    assert.equal(html.match(/<a\b/g)?.length, 5);
    assert.match(html, /<a class="repo" href="https:\/\/github\.com\/code-lawyer\/oscilla" target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(html, /<(form|input|textarea|dialog|iframe|object)\b|海图|群岛|靠岸|岛屿|Agent 接入|undefined|\{url\}/iu);
    assert.equal(html.match(/<h2 /g)?.length, 3);
    assert.match(html, /<script type="module" src="\/particles\.js"><\/script>/);
    assert.ok(html.includes(`role="img" aria-label="${t.portrait}"`));
    for (const text of [t.title, t.address, t.dedication, t.signature, t.what, ...t.project,
      t.why, ...t.vision, t.how, t.agents, t.agentText, t.people, t.humanText, t.notice, t.copy]) {
      assert.ok(text.trim() && html.includes(text), t.lang + ' missing ' + text);
    }
  }
});

test('each example grants one public read and points to a brief in the same language', () => {
  const scopes = ['one read-only visit', '本次只读访问', '今回に限り', 'une seule fois, en lecture seule'];
  for (const [i, t] of editions.entries()) {
    const html = render(t);
    const example = html.match(/<blockquote id="prompt"[^>]*>([^<]+)<\/blockquote>/)?.[1];
    assert.ok(example.includes(scopes[i]));
    assert.deepEqual(example.match(/https?:\/\/\S+/g), [origin + t.path + 'llms.txt']);
    assert.equal(html.match(/<button\b/g)?.length, 3);
    assert.match(html, /<button [^>]*id="copy"[^>]*hidden>/);
    assert.match(html, /<button [^>]*id="motion"[^>]*hidden>/);
    assert.ok(html.includes('id="replay" hidden title="' + t.replay + '"'));
    assert.ok(html.indexOf('id="message"') < html.indexOf('id="prompt"'));
    const text = publicBrief(t);
    assert.ok(!text.includes(t.prompt[0]) && text.includes(t.brief.permission));
    assert.equal(text.match(/^### /gm)?.length, 6);
    for (const line of [t.address, t.dedication, ...t.vision, t.agentText]) assert.ok(text.includes(line));
    assert.doesNotMatch(text, /undefined|\{url\}|os1\.|room_|https?:/);
  }
});

test('the static pages and animation have no device endpoint, account or network permission', () => {
  for (const text of [...editions.map(render), read('../public/copy.js'), read('../public/particles.js'), read('../public/page.css')]) {
    assert.doesNotMatch(text, /\/api\/|\/mcp\b|space_(discover|enter|read|remember)|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|\.cookie/i);
  }
  const headers = JSON.parse(read('../vercel.json')).headers.flatMap(rule => rule.headers);
  const csp = headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /form-action 'none'/);
});
