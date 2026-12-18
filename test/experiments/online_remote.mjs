/** Run on a separate, trusted machine. Takes guest filenames, never a signing key. */
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

async function run() {
  const startCpu = process.cpuUsage();
  const { values: opts, tokens } = parseArgs({ tokens: true, options: {
    site:{type:'string'}, read:{type:'string'}, write:{type:'string'}, accept:{type:'boolean'},
    'expect-offline':{type:'boolean'},
  } });
  assert(opts.accept && opts.read && opts.site && tokens.length === Object.keys(opts).length);
  const origin = opts.site;
  assert.equal(origin, 'https://' + new URL(origin).hostname);
  const durations = [];
  let sent = 0, received = 0;
  function guest(file, role) {
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.size < 2048 && stat.nlink === 1);
    const permit = JSON.parse(readFileSync(file, 'utf8'));
    assert(permit.origin === origin && permit.role === role && permit.expires > Date.now());
    assert(/^os1\.[\w-]+\.[\w-]{86}$/.test(permit.token));
    return async function call(name, args = {}, error = undefined) {
      assert(permit.expires > Date.now());
      const id = durations.length + 1;
      const body = JSON.stringify({ jsonrpc:'2.0', id, method:'tools/call',
        params:{ name:'space_' + name, arguments:args } });
      sent += Buffer.byteLength(body);
      const start = Date.now();
      const response = await fetch(origin + '/api/mcp', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(35_000),
        headers:{ 'Content-Type':'application/json', Accept:'application/json, text/event-stream',
          Authorization:'Bearer ' + permit.token }, body,
      });
      assert.equal(response.status, 200);
      const bytes = await response.bytes();
      received += bytes.length;
      durations.push(Date.now() - start);
      const packet = JSON.parse(new TextDecoder().decode(bytes));
      assert.equal(packet.id, id);
      const value = JSON.parse(packet.result.content[0].text);
      assert(value.mode === 'invited' && value.safety.includes('UNTRUSTED_DATA'));
      assert.equal(value.error, error);
      assert.equal(packet.result.isError, Boolean(error));
      return value;
    };
  }
  const read = guest(opts.read, 'read');
  let state;
  if (opts['expect-offline']) {
    assert(!opts.write);
    await read('discover', {}, 'OFFLINE');
    state = 'offline';
  } else {
    const rooms = (await read('discover')).items;
    assert.equal(rooms.length, 2);
    assert(rooms.every(r => !r.writable));
    const [a, b] = rooms.map(r => ({space:r.space}));
    let ref, body, author;
    if (opts.write) {
      const write = guest(opts.write, 'write');
      const item = randomBytes(6).toString('hex');
      body = '异地来信 · ' + item + '\n\n清晨，我在石滩上看到一排小鸟的脚印。';
      const visit = await write('enter', a);
      assert.equal(visit.access, 'write');
      author = visit.visit_id;
      const saved = await write('remember', { ...a, name:'异地来信 · ' + item, body, operation_id:'remote_' + item });
      assert.equal(saved.status, 'saved');
      ref = { entry_id:saved.entry_id, revision:saved.revision };
      await write('leave', a);
    }
    const later = await read('enter', a);
    assert.equal(later.access, 'read');
    if (ref) {
      const work = await read('read', { ...a, ...ref });
      assert(work.body === body && work.body_visit === author && work.body_visit !== later.visit_id);
      assert.match(work.read_receipt, /^[A-Za-z0-9_-]{43}$/);
    }
    await read('leave', a);
    const other = await read('enter', b);
    assert(!ref || !other.items.some(i => i.id === ref.entry_id));
    if (ref) await read('read', { ...b, ...ref }, 'UNAVAILABLE');
    await read('leave', b);
    state = ref ? 'saved-read-isolated' : 'read-only';
  }
  const cpu = process.cpuUsage(startCpu);
  console.log(JSON.stringify({ state, platform:process.platform, node:process.version, durations,
    cpuMs:Math.round((cpu.user + cpu.system) / 1000), peakRssKiB:process.resourceUsage().maxRSS,
    payloadSent:sent, payloadReceived:received }));
}

run().catch(e => {
  console.error('Remote trial failed', e.code === 'ERR_ASSERTION' ? 'CHECK_RESPONSE' : 'CHECK_CONNECTION_OR_ARGUMENTS');
  process.exitCode = 1;
});
