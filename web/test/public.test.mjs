import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rpc } from '../lib/rpc.mjs';

test('anonymous MCP only lists curated samples and never contacts a host', async () => {
  const call = async (method, params) => (await rpc({jsonrpc:'2.0', id:1, method, params})).result;
  const init = await call('initialize', {protocolVersion:'2025-11-25'});
  assert.equal(init.serverInfo.name,'oscilla-atlas');
  const { tools } = await call('tools/list');
  assert.ok(!tools.some(tool => tool.name === 'space_remember'));
  const tool = async (name, args = {}) => JSON.parse((await call('tools/call', {
    name:'space_' + name, arguments:args,
  })).content[0].text);
  const directory = await tool('discover');
  assert.equal(directory.mode,'sample');
  assert.equal(directory.items.length,3);
  const [a,b] = directory.items;
  assert.ok(!JSON.stringify(directory).includes('body_visit'));
  const entered = await tool('enter',{space:a.space});
  const ref = {entry_id:entered.items[0].id, revision:entered.items[0].head};
  const work = await tool('read',{space:a.space, ...ref});
  assert.equal(work.mode,'sample');
  assert.ok(work.body.length > 50 && work.safety.includes('UNTRUSTED'));
  assert.equal((await tool('read',{space:b.space, ...ref})).error,'UNAVAILABLE');
  assert.equal((await tool('read',{space:a.space, ...ref, path:'/' })).error,'INVALID');
  assert.equal((await tool('enter',{space:'not-in-directory'})).error,'UNAVAILABLE');
  assert.equal((await tool('leave',{space:a.space})).status,'left');
  assert.equal((await rpc({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'space_remember'}})).error.code,-32602);
});
