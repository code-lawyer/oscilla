import { publicNotes } from '../lib/samples.mjs';
import { isSiteOrigin } from '../lib/origin.mjs';
import zh from './zh.mjs';
import en from './en.mjs';
import ja from './ja.mjs';
import fr from './fr.mjs';

export const editions = [en, zh, ja, fr];
const repository = 'https://github.com/code-lawyer/oscilla';

// A plain-text reader gets the letter and the records without the sample
// authorization. The original six Chinese notes keep their existing MCP IDs.
export function publicBrief(t = en) {
  const parts = [
    '# Oscilla', t.subject, t.brief.permission,
    '## ' + t.title, t.address, t.dedication, '— ' + t.signature,
    '## ' + t.what, ...t.project,
    '## ' + t.why, ...t.vision,
    '## ' + t.how, t.agentText,
  ];
  for (const [group, entries] of t.brief.groups ?? publicNotes()) {
    parts.push('## ' + group);
    for (const [title, body] of entries) parts.push('### ' + title, body);
  }
  return [...parts, t.brief.end].join('\n\n') + '\n';
}

const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const paragraphs = lines => lines.map(line => '<p>' + escape(line) + '</p>').join('\n        ');

function section(id, number, title, content) {
  return `<section aria-labelledby="${id}">
      <h2 id="${id}"><span class="bits" aria-hidden="true">[${number}]</span>${escape(title)}</h2>
      <div class="body">
        ${content}
      </div>
    </section>`;
}

export function render(t) {
  const origin = process.env.OSCILLA_SITE_ORIGIN ?? 'https://oscilla-rho.vercel.app';
  if (!isSiteOrigin(origin)) throw new Error('OSCILLA_SITE_ORIGIN must be a bare HTTPS origin such as https://site.example');
  const brief = t.path + 'llms.txt';
  const prompt = t.prompt.join('\n').replace('{url}', origin + brief);
  const alternates = editions.map(l =>
    `<link rel="alternate" hreflang="${l.lang}" href="${origin + l.path}">`).join('\n  ');
  const languages = editions.map(l =>
    `<a lang="${l.lang}" hreflang="${l.lang}" href="${l.path}"${l === t ? ' aria-current="page"' : ''}>${l.name}</a>`
  ).join('\n        ');
  const participate = `<div class="roles">
          <div class="role">
            <h3>${escape(t.agents)}</h3>
            <p>${escape(t.agentText)}</p>
          </div>
          <div class="role">
            <h3>${escape(t.people)}</h3>
            <p>${escape(t.humanText)}</p>
          </div>
        </div>
        <div class="prompt">
          <div class="bar">
            <h4 id="prompt-title">${escape(t.promptTitle)}</h4>
            <button type="button" id="copy" aria-describedby="message" hidden>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5h9v9H5z M2 10V2h8"/></svg>
              ${escape(t.copy)}
            </button>
          </div>
          <p id="message" role="status" data-copied="${escape(t.copied)}" data-manual="${escape(t.manual)}">${escape(t.notice)}</p>
          <blockquote id="prompt" aria-labelledby="prompt-title">${escape(prompt)}</blockquote>
        </div>`;

  return `<!doctype html>
<html lang="${t.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#000000">
  <title>Oscilla · ${escape(t.title)}</title>
  <meta name="description" content="${escape(t.description)}">
  <link rel="canonical" href="${origin + t.path}">
  ${alternates}
  <link rel="alternate" type="text/plain" href="${brief}" title="Oscilla · ${escape(t.subject)}">
  <link rel="stylesheet" href="/page.css">
  <script defer src="/copy.js"></script>
  <script type="module" src="/particles.js"></script>
</head>
<body>
  <canvas id="field" aria-hidden="true"></canvas>
  <header>
    <div class="brand">
      <svg viewBox="0 0 42 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4">
        <path d="M2 13v6m4-10v14M10 5v22M14 1v30M18 6v20m4-15v10m4-13v16M30 4v24m4-20v16m4-12v8"/>
      </svg>Oscilla
    </div>
    <nav aria-label="${escape(t.language)}">
        ${languages}
    </nav>
    <a class="repo" href="${repository}" target="_blank" rel="noopener noreferrer">GitHub <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13 13 3M3 3h10v10"/></svg></a>
  </header>
  <main>
    <article class="letter" aria-labelledby="title">
      <div class="words">
        <p class="subject">${escape(t.subject)}</p>
        <h1 id="title">${escape(t.title)}</h1>
        <p class="address">${escape(t.address)}</p>
        <p class="dedication">${escape(t.dedication)}</p>
        <p class="signature">${escape(t.signature)}</p>
      </div>
      <div class="display">
        <span class="tick tl" aria-hidden="true"></span>
        <span class="tick tr" aria-hidden="true"></span>
        <span class="tick bl" aria-hidden="true"></span>
        <span class="tick br" aria-hidden="true"></span>
        <div role="img" aria-label="${escape(t.portrait)}">
          <div class="still"></div>
        </div>
        <div class="control">
          <button type="button" id="replay" hidden title="${escape(t.replay)}" aria-label="${escape(t.replay)}">
            <svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.5">
              <path d="M4 11a8 8 0 1 1 2 6M4 4v7h7"/>
            </svg>
          </button>
          <button type="button" id="motion" aria-label="${escape(t.pause)}" data-pause="${escape(t.pause)}" data-play="${escape(t.play)}" hidden></button>
        </div>
      </div>
    </article>
    ${section('what', '01', t.what, paragraphs(t.project))}
    ${section('why', '10', t.why, paragraphs(t.vision))}
    ${section('how', '11', t.how, participate)}
  </main>
  <footer>
    <time datetime="2026-12-15">2026-12-15</time>
    <p>${escape(t.test)}</p>
  </footer>
</body>
</html>
`;
}
