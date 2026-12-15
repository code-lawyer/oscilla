import { authorize } from './grants.mjs';
import { queue } from './queue.mjs';
import { receiveHost } from './relay.mjs';
import { rpc } from './rpc.mjs';

const buckets = new Map();
function permitted(id) {
  const now = Date.now();
  let quota = buckets.get(id);
  if (!quota || quota.reset <= now) {
    for (const [key,value] of buckets) if (value.reset <= now) buckets.delete(key);
    if (buckets.size >= 128) return false;
    quota = { reset:now + 60_000, count:0 };
    buckets.set(id,quota);
  }
  return ++quota.count <= 120;
}
function respond(res, code, value) {
  res.statusCode = code;
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.end(value == null ? undefined : JSON.stringify(value));
}
async function read(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new Error('LIMIT');
  // Node serverless runtimes may have already buffered and decoded JSON.
  const body = req.body;
  let str;
  if (body !== undefined) str = Buffer.isBuffer(body) ? body.toString() :
    typeof body === 'string' ? body : JSON.stringify(body);
  else {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('LIMIT');
      chunks.push(chunk);
    }
    str = Buffer.concat(chunks).toString();
  }
  if (!str || Buffer.byteLength(str) > limit) throw new Error('LIMIT');
  return JSON.parse(str);
}

export async function handle(side, req, res, env = process.env, makeQueue = queue) {
  const fail = (status, error) => respond(res,status,{error});
  if (req.method !== 'POST') {
    res.setHeader('Allow','POST');
    return fail(405,'POST_REQUIRED');
  }
  const origin = 'https://' + req.headers.host;
  if (req.headers.origin && req.headers.origin !== origin) return fail(403,'DENIED');
  if (req.url.includes('?')) return fail(400,'INVALID');
  if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) return fail(415,'JSON_REQUIRED');
  let grant, broker;
  if (side === 'host' || req.headers.authorization !== undefined) {
    const match = /^Bearer ([\w.-]{1,1200})$/.exec(req.headers.authorization ?? '');
    if (!match || env.VERCEL_ENV !== 'production') return fail(401,'DENIED');
    try { grant = authorize(match[1], env.OSCILLA_ISSUER, origin, side); }
    catch { return fail(401,'DENIED'); }
    if (!permitted(grant.id)) return fail(429,'BUSY');
    try { broker = makeQueue(req.headers['x-vercel-oidc-token'], env.VERCEL_DEPLOYMENT_ID); }
    catch { return fail(503,'BROKER_CONFIG'); }
  }
  try {
    const input = await read(req,side === 'host' ? 192 * 1024 : 64 * 1024);
    const output = side === 'host' ? await receiveHost(grant, input, broker) : await rpc(input,grant,broker);
    return respond(res,output === null ? 202 : 200,output);
  } catch (e) {
    if (e.message === 'LIMIT') return fail(413,'LIMIT');
    if (/^BROKER_[A-Z0-9]+$/.test(e.message)) {
      console.warn(e.message);
      return fail(503,'UNAVAILABLE');
    }
    return fail(400,'INVALID');
  }
}
