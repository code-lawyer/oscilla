import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { issue, nonce, publicPart } from '../lib/grants.mjs';
import { handle } from '../lib/http.mjs';
import status from '../api/status.js';

const { privateKey } = generateKeyPairSync('ed25519');
const env = { VERCEL_ENV:'production', OSCILLA_ISSUER:publicPart(privateKey) };
const host = 'test.example', origin = 'https://' + host;
const ticket = side => 'Bearer ' + issue(privateKey, side, nonce(), Date.now()+30_000, origin);
let takes = 0;
async function run(side, headers, body, context = env, url = '/api/mcp') {
  const req = { method:'POST', url, headers:{host, 'content-type':'application/json', ...headers},
    body:body ?? {jsonrpc:'2.0', method:'tools/list', id:4} };
  const res = {setHeader(){}, end(str){this.value = str ? JSON.parse(str) : null;}};
  await handle(side, req, res, context, () => ({take:async () => { takes++; return null; }}));
  return res;
}

test('production host endpoints deny anonymous, guest, preview and foreign-origin POSTs before polling', async () => {
  for (const authorization of [undefined,'Bearer xxxx',ticket('read'),ticket('write')]) {
    assert.equal((await run('host',{authorization},{op:'poll'})).statusCode,401);
  }
  const authorization = ticket('host');
  assert.equal((await run('host',{authorization,origin:'https://fake.invalid'})).statusCode,403);
  assert.equal((await run('host',{authorization},{op:'poll'},{...env,VERCEL_ENV:'preview'})).statusCode,401);
  assert.equal((await run('guest',{authorization})).statusCode,401);
  assert.equal(takes,0);
  assert.deepEqual((await run('host',{authorization},{op:'poll'})).value,{message:null});
  assert.equal(takes,1);
});

test('no public fallback on invalid credentials and no sensitive tool arguments in errors', async () => {
  const list = async authorization => (await run('guest',{authorization})).value.result.tools;
  assert.equal((await list(undefined)).length,5);
  assert.equal((await list(ticket('read'))).length,6);
  assert.equal((await list(ticket('write'))).length,7);
  assert.equal((await run('guest',{authorization:'Bearer forged'})).statusCode,401);
  assert.equal((await run('guest',{},'x'.repeat(65537))).statusCode,413);
  assert.equal((await run('guest',{'content-type':'text/plain'})).statusCode,415);
  assert.equal((await run('guest',{},null,env,'/api/mcp?key=no')).statusCode,400);
  const bad = await run('guest',{}, {id:2,method:'tools/call',jsonrpc:'2.0',
    params:{name:'space_guide',arguments:{space:'project',bad:'MUST_NOT_ECHO'}}});
  assert.doesNotMatch(JSON.stringify(bad), /MUST_NOT_ECHO/);
  assert.equal((await run('guest',{}, {method:'notifications/initialized',jsonrpc:'2.0'})).statusCode,202);
});

test('deployment status shows only the public mode and a short revision, never grants or device state', () => {
  const deployment = {
    VERCEL_ENV:'production', OSCILLA_ISSUER:env.OSCILLA_ISSUER, VERCEL_GIT_COMMIT_SHA:'a'.repeat(40),
  };
  const prior = Object.fromEntries(Object.keys(deployment).map(k => [k,process.env[k]]));
  const read = () => {
    const res = { setHeader(){}, end(body){this.body = JSON.parse(body);} };
    status({method:'GET'}, res);
    return res.body;
  };
  try {
    Object.assign(process.env, deployment);
    assert.deepEqual(read(), { service:'oscilla', mode:'sample', writable:false,
      invitationKeyConfigured:true, revision:'aaaaaaaaaaaa' });
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_SHA = 'invalid';
    assert.deepEqual(read(), { service:'oscilla', mode:'sample', writable:false,
      invitationKeyConfigured:false, revision:'local' });
  } finally {
    for (const [k,v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
