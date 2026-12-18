import {
  createCipheriv, createDecipheriv, createPublicKey, randomBytes, sign, verify,
} from 'node:crypto';

export const nonce = () => randomBytes(16).toString('base64url');
export const validId = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{22}$/.test(x);
export const lifetime = 10 * 60_000;
export const windowMs = 12_000;
const maxBoxChars = 175_000;
// Unpadded base64url includes the 12-byte IV and 16-byte authentication tag.
const maxPlainBytes = Math.floor(maxBoxChars * 3 / 4) - 12 - 16;
export const publicPart = key => createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64url');
function requireValid(ok) {
  if (!ok) throw new Error('DENIED');
}

export function issue(privateKey, role, round, end, origin) {
  const start = Date.now();
  requireValid(validId(round) && end > start && end <= start + lifetime);
  const body = { origin, round, id: nonce(), role, start, end, key: randomBytes(32).toString('base64url') };
  const data = 'os1.' + Buffer.from(JSON.stringify(body)).toString('base64url');
  return data + '.' + sign(null, Buffer.from(data), privateKey).toString('base64url');
}

// Only the operator keeps the issuer's private key. A ticket never names a disk path or an upstream URL.
export function authorize(text, pub, origin, side, now = Date.now()) {
  requireValid(typeof text === 'string' && text.length <= 1200 && /^os1\.[\w-]+\.[\w-]{86}$/.test(text));
  requireValid(typeof pub === 'string' && /^[\w-]{59}$/.test(pub));
  const key = createPublicKey({ type: 'spki', format: 'der', key: Buffer.from(pub, 'base64url') });
  const [, data, sig] = text.split('.');
  const bytes = Buffer.from(sig, 'base64url');
  requireValid(key.asymmetricKeyType === 'ed25519' && bytes.toString('base64url') === sig &&
    verify(null, Buffer.from('os1.' + data), key, bytes));
  const grant = JSON.parse(Buffer.from(data, 'base64url').toString());
  requireValid(grant.origin === origin && validId(grant.id) && validId(grant.round) &&
    /^[\w-]{43}$/.test(grant.key) && Number.isSafeInteger(grant.start) && Number.isSafeInteger(grant.end) &&
    grant.start < grant.end && grant.start <= now + 10_000 && grant.end > now && grant.end - grant.start <= lifetime &&
    (side === 'host' ? grant.role === 'host' : side === 'guest' && ['read', 'write'].includes(grant.role)));
  return grant;
}

export class ExpiredEnvelope extends Error {}

export function checkEnvelope(msg, now = Date.now()) {
  requireValid(msg && validId(msg.guest) && validId(msg.id) && Number.isSafeInteger(msg.until) &&
    msg.until <= now + windowMs + 10_000 && typeof msg.box === 'string' &&
    msg.box.length <= maxBoxChars && /^[\w-]{39,}$/.test(msg.box) && Object.keys(msg).length === 4);
  if (now >= msg.until) throw new ExpiredEnvelope('DENIED');
}

function aad(grant, msg, direction) {
  return Buffer.from(JSON.stringify(['oscilla-visit/1', grant.round, grant.role, direction, msg.guest, msg.id, msg.until]));
}

// Both HTTPS endpoints can process plaintext. The queue receives no ticket, key, title or plaintext.
export function seal(grant, id, direction, until, content) {
  let plaintext = JSON.stringify(content);
  if (Buffer.byteLength(plaintext) > maxPlainBytes) {
    requireValid(direction === 'out');
    plaintext = JSON.stringify({error:content.action === 'remember' ? 'CHECK_RESULT' : 'LIMIT'});
  }
  const meta = { guest: grant.id, id, until };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(grant.key, 'base64url'), iv);
  cipher.setAAD(aad(grant, meta, direction));
  const data = cipher.update(plaintext, 'utf8');
  const box = Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString('base64url');
  const msg = { ...meta, box };
  checkEnvelope(msg);
  requireValid(until <= grant.end);
  return msg;
}

export function open(grant, msg, direction, now = Date.now()) {
  checkEnvelope(msg, now);
  requireValid(msg.guest === grant.id && msg.until <= grant.end);
  const bytes = Buffer.from(msg.box, 'base64url');
  requireValid(bytes.toString('base64url') === msg.box);
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(grant.key, 'base64url'), bytes.subarray(0, 12));
  cipher.setAAD(aad(grant, msg, direction));
  cipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8'));
}
