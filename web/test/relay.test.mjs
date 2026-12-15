import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { authorize, issue, nonce, open, publicPart, seal } from '../lib/grants.mjs';
import { receiveHost, visit } from '../lib/relay.mjs';
import { rpc } from '../lib/rpc.mjs';

const { privateKey } = generateKeyPairSync('ed25519');
const site = 'https://pilot.example', end = Date.now() + 60_000;
const guest = role => authorize(issue(privateKey, role, nonce(), end, site), publicPart(privateKey), site, 'guest');

test('a read invitation cannot enqueue a write, even via a direct tool call', async () => {
  const grant = guest('read');
  let calls = 0;
  const broker = { send: async () => { calls++; } };
  const call = await rpc({ jsonrpc:'2.0', id:4, method:'tools/call',
    params:{name:'space_remember',arguments:{space:'room',body:'skip'}} }, grant, broker);
  assert.equal(call.error.code,-32602);
  assert.deepEqual(await visit(grant,'remember',{space:'room',body:'skip'},broker), {error:'DENIED'});
  assert.equal(calls,0);
});

test('an unavailable or rejecting host gets only a challenge request and no work', async () => {
  const grant = guest('write'), requests = [];
  const broker = {
    async send(_, msg) { requests.push(msg); },
    async take() {
      const msg = requests.at(-1);
      return seal(grant,msg.id,'out',msg.until,{error:'DENIED'});
    },
  };
  const result = await visit(grant,'remember',{space:'sample',body:'do not transmit'},broker);
  assert.deepEqual(result,{error:'DENIED'});
  assert.equal(requests.length,1);
  assert.deepEqual(open(grant,requests[0],'in'),{action:'prepare',args:{space:'sample'}});
  await assert.rejects(visit(grant,'remember',{space:'sample',body:'do not transmit'},
    { send:broker.send, take:async () => { throw new Error('unavailable'); } }));
  assert.equal(requests.length,2);
  assert.deepEqual(open(grant,requests[1],'in'),{action:'prepare',args:{space:'sample'}});
});

test('a lost save response returns CHECK_RESULT without repeating the write', async () => {
  const grant = guest('write'), log = [], proof = nonce();
  const ops = { space:'room', body:'synthetic', operation_id:'once' };
  const result = await visit(grant,'remember',ops,{
    async send(topic, msg) {
      assert.equal(topic,'oscilla-in-' + grant.round);
      log.push(msg);
    },
    async take(topic) {
      const msg = log.at(-1);
      assert.equal(topic,'oscilla-out-' + grant.round + '-' + msg.id);
      if (log.length > 1) throw new Error('lost');
      return seal(grant,msg.id,'out',msg.until,{proof});
    },
  });
  assert.deepEqual(result,{error:'CHECK_RESULT'});
  assert.equal(log.length,2);
  assert.deepEqual(open(grant,log[1],'in'),{action:'remember',proof,args:ops});
});

test('only a current envelope may be forwarded, with no control over broker routing', async () => {
  const grant = guest('write');
  const expired = { ...seal(grant,nonce(),'in',Date.now()+8000,{action:'discover'}), until:Date.now()-1 };
  const broker = { take:async () => expired };
  assert.deepEqual(await receiveHost(grant,{op:'poll'},broker),{message:null});
  await assert.rejects(receiveHost(grant,{op:'poll',topic:'other'},broker));
  await assert.rejects(receiveHost(grant,{op:'reply',message:expired},broker));
});
