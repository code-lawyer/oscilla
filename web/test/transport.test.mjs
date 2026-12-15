import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queue } from '../lib/queue.mjs';

test('the broker is fixed to a single region, limits retention, consumes once and refuses redirects', async () => {
  const seen = [];
  const value = { box: 'opaque' };
  const q = queue('runtime-only', 'dpl_test', async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer runtime-only');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers['Vqs-Deployment-Id'], 'dpl_test');
    assert.ok(url.startsWith('https://iad1.vercel-queue.com/api/v3/topic/'));
    seen.push(opts);
    if (seen.length === 1) return new Response('{}', { status: 201 });
    if (seen.length === 2) return new Response(JSON.stringify({
      receiptHandle: 'opaque-a', body: Buffer.from(JSON.stringify(value)).toString('base64'),
    }) + '\n');
    return new Response(null, { status: 204 });
  });
  await q.send('oscilla-in-a', value);
  assert.equal(seen[0].headers['Vqs-Retention-Seconds'],'60');
  assert.deepEqual(await q.take('oscilla-in-a'), value);
  assert.equal(seen[2].method, 'DELETE');
  assert.equal(await q.take('oscilla-in-a'), null);
  await assert.rejects(q.take('../x'));
  assert.throws(() => queue(undefined, 'dpl_test'));
  assert.throws(() => queue('runtime-only', undefined));
});
