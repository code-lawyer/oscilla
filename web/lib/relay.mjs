import { setTimeout as wait } from 'node:timers/promises';
import { nonce, seal, open, checkEnvelope, windowMs, validId } from './grants.mjs';

const inbox = round => 'oscilla-in-' + round;
const outbox = (round, id) => 'oscilla-out-' + round + '-' + id;

export async function receiveHost(grant, call, broker) {
  if (call?.op === 'poll' && Object.keys(call).length === 1) {
    const msg = await broker.take(inbox(grant.round));
    const now = Date.now();
    if (!msg || msg.until <= now) return { message: null };
    checkEnvelope(msg, now);
    return { message: msg };
  }
  if (call?.op === 'reply' && Object.keys(call).length === 2) {
    checkEnvelope(call.message);
    await broker.send(outbox(grant.round, call.message.id), call.message);
    return { delivered: true };
  }
  throw new Error('INVALID');
}

async function contact(grant, body, broker) {
  const until = Math.min(grant.end, Date.now() + windowMs);
  if (until - Date.now() < 1000) throw new Error('OFFLINE');
  const id = nonce();
  await broker.send(inbox(grant.round), seal(grant, id, 'in', until, body));
  while (Date.now() < until) {
    await wait(325);
    const reply = await broker.take(outbox(grant.round, id));
    if (reply) {
      if (reply.id !== id) throw new Error('INVALID');
      return open(grant, reply, 'out');
    }
  }
  throw new Error('OFFLINE');
}

export async function visit(grant, action, args, broker) {
  if (action !== 'remember') return contact(grant, { action, args }, broker);
  if (grant.role !== 'write') return { error: 'DENIED' };
  // Never enqueue a work for an absent device. The host must first confirm the
  // current visit and issue a single-use, short-lived challenge for this write.
  const ready = await contact(grant, { action: 'prepare', args: { space: args.space } }, broker);
  if (ready.error) return { error: ready.error };
  if (!validId(ready.proof)) return { error: 'DENIED' };
  const operation_id = Object.hasOwn(args, 'operation_id') ? args.operation_id : 'op_' + nonce();
  try {
    const result = await contact(grant, { action, args: { ...args, operation_id }, proof: ready.proof }, broker);
    if (result.error) return { error: result.error };
    if (result.action === 'remember' && result.space === args.space && result.status === 'saved' &&
      result.operation_id === operation_id && result.revision && result.entry_id) return result;
  } catch { /* Ambiguous delivery cannot be treated as permission to repeat. */ }
  return { error: 'CHECK_RESULT' };
}
