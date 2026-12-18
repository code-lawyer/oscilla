import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { issue, authorize, seal, open, nonce, publicPart } from '../lib/grants.mjs';

const origin = 'https://oscilla.example';
const { privateKey } = generateKeyPairSync('ed25519');
const pub = publicPart(privateKey);
const round = nonce(), end = Date.now() + 50_000;
test('only a signed, time-limited guest can use the named site and role', () => {
  const ticket = issue(privateKey, 'read', round, end, origin);
  assert.equal(authorize(ticket, pub, origin, 'guest').role, 'read');
  for (const bad of [ticket + 'a', ticket.slice(1), '', 'x.y.z', 'random']) {
    assert.throws(() => authorize(bad, pub, origin, 'guest'));
  }
  assert.throws(() => authorize(ticket, pub, origin, 'host'));
  assert.throws(() => authorize(ticket, pub, 'https://another.example', 'guest'));
  assert.throws(() => authorize(ticket, '', origin, 'guest'));
  assert.throws(() => authorize(ticket, pub, origin, 'guest', end));
  assert.throws(() => authorize(issue(privateKey, 'host', round, end, origin), pub, origin, 'guest'));
  assert.throws(() => issue(privateKey, 'write', round, Date.now() + 86400000, origin));
});

test('relay storage sees only a short-lived sealed envelope, bound to guest, request and direction', () => {
  const grant = () => authorize(issue(privateKey, 'write', round, end, origin), pub, origin, 'guest');
  const a = grant(), b = grant(), key = nonce();
  const content = { body: "a deliberately distinctive phrase" };
  const msg = seal(a, key, 'in', Date.now() + 8000, content);
  const encoded = JSON.stringify(msg);
  for (const s of [content.body, a.key, 'remember']) assert.ok(!encoded.includes(s));
  assert.deepEqual(open(a, msg, 'in'), content);
  for (const bad of [{ ...msg, id: nonce() }, { ...msg, box: 'invalid' }, { ...msg, until: msg.until - 1 }]) {
    assert.throws(() => open(a, bad, 'in'));
  }
  assert.throws(() => open(a, msg, 'out'));
  assert.throws(() => open(b, msg, 'in'));
  assert.throws(() => open(a, msg, 'in', msg.until));
});

test('an unencodable large response returns a bounded error without claiming a save failed', () => {
  const grant = authorize(issue(privateKey, 'write', round, end, origin), pub, origin, 'guest');
  const body = 'x'.repeat(140_000);
  const until = Date.now() + 8000;
  for (const [action,error] of [['read','LIMIT'], ['remember','CHECK_RESULT']]) {
    const msg = seal(grant, nonce(), 'out', until, {action, body});
    assert.deepEqual(open(grant, msg, 'out'), {error});
  }
  assert.throws(() => seal(grant, nonce(), 'in', until, {action:'remember', body}));
});
