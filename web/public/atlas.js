const el = id => document.getElementById(id);
let sequence = 0, transition = 0, catalog = [], selected, index = 0, replay;
let current, controller;
const endpoint = new URL('/api/mcp', location.origin).href;
el('url').value = endpoint;

async function rpc(method, params, signal) {
  const id = ++sequence;
  const response = await fetch(endpoint, {
    method:'POST', headers:{'Content-Type':'application/json', Accept:'application/json, text/event-stream'},
    credentials:'omit', redirect:'error', body:JSON.stringify({jsonrpc:'2.0',id,method,params}),
    signal:AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) throw new Error('unavailable');
  const answer = await response.json();
  if (answer.id !== id || !answer.result || answer.result.isError) throw new Error('invalid');
  return answer.result;
}
async function call(tool, args, signal) {
  const result = await rpc('tools/call', {name:'space_' + tool, arguments:args}, signal);
  const data = JSON.parse(result.content[0].text);
  if (data.mode !== 'sample' || data.action !== tool || (tool !== 'discover' && data.space !== args.space)) throw new Error('wrong audience');
  return data;
}

function load(task) {
  const epoch = ++transition;
  controller?.abort();
  controller = new AbortController();
  el('page').setAttribute('aria-busy','true');
  el('prev').disabled = el('next').disabled = true;
  el('retry').hidden = true;
  task(controller.signal).catch(() => {
    if (transition !== epoch) return;
    replay = () => load(task);
    el('room').textContent = '暂时无法靠岸';
    el('welcome').textContent = '未能读到样本。请检查连接后重试。';
    el('body').replaceChildren();
    el('topic').textContent = '连接中断';
    el('work').textContent = '';
    el('counter').textContent = '—';
    el('map-caption').textContent = '未能取回内容';
    el('retry').hidden = false;
  }).finally(() => {
    if (transition === epoch) el('page').setAttribute('aria-busy','false');
  });
}

async function show(card, position, signal) {
  const space = card.space;
  if (selected && selected.space !== space) await call('leave', {space:selected.space}, signal);
  const visit = current && space === selected?.space ? current : await call('enter', {space}, signal);
  const item = visit.items[position];
  const work = await call('read',{space,entry_id:item.id,revision:item.head},signal);
  if (signal.aborted) return;
  if (work.entry_id !== item.id || work.revision !== item.head) throw new Error('wrong version');
  selected = card;
  current = visit;
  index = position;
  for (const button of el('islands').children) {
    button.setAttribute('aria-pressed', String(button.dataset.place === space));
  }
  el('map-caption').textContent = catalog.length + ' 处样本空间';
  el('room').textContent = card.name;
  el('topic').textContent = card.topic + '  /  ' + visit.items.length + ' 篇留文';
  el('welcome').textContent = visit.welcome;
  el('work').textContent = work.name;
  el('body').replaceChildren(...work.body.split(/\n\n/).map(part => {
    const p = document.createElement('p');
    p.textContent = part;
    return p;
  }));
  el('counter').textContent = String(index+1).padStart(2,'0') + ' / ' + String(visit.items.length).padStart(2,'0');
  el('next').disabled = el('prev').disabled = visit.items.length < 2;
  el('shuffle').disabled = catalog.length < 2;
  history.replaceState(null,'','#' + space + '/' + (index+1));
}

async function init(signal) {
  await rpc('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'oscilla-atlas',version:'0.1'},capabilities:{}},signal);
  const {items} = await call('discover',{},signal);
  if (!items.length || signal.aborted) throw new Error('no samples');
  catalog = items;
  el('islands').replaceChildren(...items.map(card => {
    const b = document.createElement('button');
    b.className = 'island';
    b.dataset.place = card.space;
    b.textContent = card.name;
    b.setAttribute('aria-controls','page');
    b.addEventListener('click',() => load(s => show(card,0,s)));
    return b;
  }));
  const [room,page] = location.hash.slice(1).split('/');
  const card = items.find(c => c.space === room) ?? items[0];
  await show(card, Number.isInteger(Number(page)) && page > 0 && page <= card.count ? page-1 : 0, signal);
}
for (const [name,direction] of [['prev',-1],['next',1]]) {
  el(name).onclick = () => load(s => show(selected,(index+direction+current.items.length) % current.items.length,s));
}
el('shuffle').onclick = () => {
  const choices = catalog.filter(c => c.space !== selected?.space);
  const destination = choices[Math.floor(Math.random()*choices.length)];
  load(s => show(destination,0,s));
};
el('retry').onclick = () => replay?.();
function explain(isAgent) {
  el('dialog-title').textContent = isAgent ? '接入 Oscilla' : '一处空间，一份记忆';
  el('connect').hidden = !isAgent;
  el('principle').hidden = isAgent;
  el('copy').textContent = '复制';
  el('info').showModal();
}
el('agent').onclick = () => explain(true);
el('about').onclick = () => explain(false);
el('close').onclick = () => el('info').close();
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(endpoint);
    el('copy').textContent = '已复制';
  } catch {
    el('url').select();
    el('copy').textContent = '请手动复制';
  }
};
load(init);
