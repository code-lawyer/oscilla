import { createHash, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { z } from "zod";

// One local experiment, one approved object, one short-lived device key.
// Nothing in the public Ocean or Habitat imports this protocol.
export const host = "127.0.0.1", path = "/trial/public-copy/v1";
export const maxCopy = 2048, maxWire = 8192, maxLease = 60_000;
export const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
export function check(condition: unknown, reason = "INVALID"): asserts condition {
  if (!condition) throw new Error(reason);
}

export const content = z.strictObject({
  kind: z.literal("public-trace-v1"), origin: z.literal("trial-source"),
  trace: z.string().min(3).max(80), text: z.string().min(10).max(600),
});
const key = z.string().regex(/^[A-Za-z0-9_-]{59}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const invitation = z.strictObject({
  lease: z.uuid(), device: key, relay: key, port: z.int().min(1).max(65535),
  expires: z.int().positive(), trace: content.shape.trace, hash, bytes: z.int().positive().max(maxCopy),
});
export type Invitation = z.infer<typeof invitation>;

export const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("claim") }),
  z.strictObject({ action: z.literal("stored"), hash }),
  z.strictObject({ action: z.literal("return"), challenge: z.uuid(), copy: z.string().max(maxCopy) }),
  z.strictObject({ action: z.literal("leave") }),
]);
export const result = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("store"), copy: z.string().max(maxCopy) }),
  z.strictObject({ action: z.literal("read"), challenge: z.uuid() }),
  z.strictObject({ action: z.literal("verified") }),
  z.strictObject({ action: z.literal("revoked") }),
]);
export const request = z.strictObject({ lease: z.uuid(), nonce: z.uuid(), task: command });
export const response = z.strictObject({ lease: z.uuid(), nonce: z.uuid(), task: result });

export function seal(message: unknown, key: KeyObject) {
  const payload = JSON.stringify(message);
  const signature = sign(null, Buffer.from(payload), key).toString("base64url");
  const wire = JSON.stringify({ payload, signature });
  check(Buffer.byteLength(wire) <= maxWire, "LIMIT");
  return wire;
}

export function identity() {
  const pair = generateKeyPairSync("ed25519");
  return {
    publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    seal: (message: unknown) => seal(message, pair.privateKey),
  };
}

const envelope = z.strictObject({ payload: z.string(), signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) });
export function open(wire: string, expected: string): unknown {
  const { payload, signature } = envelope.parse(JSON.parse(wire));
  const publicKey = createPublicKey({ type: "spki", format: "der", key: Buffer.from(key.parse(expected), "base64url") });
  check(publicKey.asymmetricKeyType === "ed25519" &&
    verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url")), "DENIED");
  return JSON.parse(payload);
}

export async function receive(message: IncomingMessage) {
  const length = Number(message.headers["content-length"]);
  check(message.headers["content-type"] === "application/json" && Number.isInteger(length)
    && length > 0 && length <= maxWire, "LIMIT");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    size += chunk.length;
    check(size <= length, "LIMIT");
    chunks.push(chunk);
  }
  check(size === length);
  return Buffer.concat(chunks).toString("utf8");
}
