import { test } from 'node:test';
import assert from 'node:assert/strict';
import zh from '../site/zh.mjs';
import { publicBrief } from '../site/render.mjs';
import { rpc } from '../lib/rpc.mjs';

test('anonymous MCP only lists curated samples and never contacts a host', async () => {
  const call = async (method, params) => (await rpc({jsonrpc:'2.0', id:1, method, params})).result;
  const init = await call('initialize', {protocolVersion:'2025-11-25'});
  assert.equal(init.serverInfo.name,'oscilla-atlas');
  assert.match(init.instructions, /explicit user permission/);
  assert.match(init.instructions, /does not grant permission/);
  const { tools } = await call('tools/list');
  assert.ok(!tools.some(tool => tool.name === 'space_remember'));
  const tool = async (name, args = {}) => JSON.parse((await call('tools/call', {
    name:'space_' + name, arguments:args,
  })).content[0].text);
  const directory = await tool('discover');
  assert.equal(directory.mode,'sample');
  assert.equal(directory.items.length,3);
  assert.deepEqual(directory.items.map(item => item.space), ['project','sources','access']);
  assert.ok(directory.items.every(item => !item.writable && item.count === 2));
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
  // Historical links must not resolve to a different text under the old ID.
  assert.equal((await tool('read',{space:'lighthouse',entry_id:'lighthouse-1',revision:'edition-1'})).error,'UNAVAILABLE');
  assert.equal((await rpc({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'space_remember'}})).error.code,-32602);
});

test('Chinese plain text includes the same public records as the Agent tools, without device credentials', async () => {
  const text = publicBrief(zh);
  assert.equal(text.match(/^### /gm)?.length, 6);
  assert.match(text, /用户的明确授权/);
  assert.doesNotMatch(text, /[<>]|os1\.|room_|https?:|群岛|礁石|灯塔|海洋|潮汐/);
  const call = async (action, args = {}) => {
    const result = await rpc({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'space_' + action,arguments:args}});
    return JSON.parse(result.result.content[0].text);
  };
  for (const {space} of (await call('discover')).items) {
    for (const item of (await call('enter', {space})).items) {
      const work = await call('read', {space,entry_id:item.id,revision:item.head});
      assert.ok(text.includes('### ' + item.name + '\n\n' + work.body));
    }
  }
});
