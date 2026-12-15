import { createPublicKey, X509Certificate } from "node:crypto";
import { isIPv4 } from "node:net";
import { z } from "zod";
import { publicText } from "../fixture.js";
import { check, content, digest, maxCopy } from "../wire.js";
import { policy } from "./limits.js";

export const loopback = "127.0.0.1";
const address = z.string().refine(ip => isIPv4(ip) && (ip === loopback ||
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) && !ip.endsWith(".255") && !ip.endsWith(".0"));
export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const publicKey = z.string().regex(/^[\w-]{59}$/).refine(value => {
  try {
    const key = createPublicKey({ key: Buffer.from(value, "base64url"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519" && key.export({ format: "der", type: "spki" }).toString("base64url") === value;
  } catch { return false; }
});
export const registration = z.strictObject({ format: z.literal("oscilla-device-1"), device: publicKey });
export const issue = z.strictObject({
  request: registration, accept: z.literal(true), confirm: fingerprint, lan: z.boolean().default(false),
  host: address.default(loopback), port: z.int().min(1024).max(65535).default(3342),
  seconds: z.int().min(60).max(86400).default(3600),
});
export const invitation = z.strictObject({
  format: z.literal("oscilla-public-copy-2"), lease: z.uuid(), device: publicKey,
  host: address, port: issue.shape.port.unwrap(), cert: z.string().regex(/^[\w-]{320,2048}$/),
  issued: z.int().positive(), expires: z.int().positive(), trace: z.string().regex(/^tr_[\w-]{3,77}$/),
  bytes: z.int().min(1).max(maxCopy), hash: fingerprint,
});
export type Invitation = z.infer<typeof invitation>;
export const consent = z.strictObject({
  invite: invitation, accept: z.literal(true), confirm: fingerprint, lan: z.boolean().default(false),
  limits: policy.prefault({}),
});
export function describe<T>(data: T) {
  return { data, fingerprint: digest(JSON.stringify(data)) };
}

// Only this locally built public fixture is admissible, even from an authenticated relay.
export function approved(trace: string) {
  return JSON.stringify(content.parse({ kind: "public-trace-v1", origin: "trial-source", trace, text: publicText }));
}
export function review(input: unknown, device: string, now: number) {
  const value = invitation.parse(input);
  check(value.device === device, "WRONG_DEVICE");
  check(value.issued <= now + 30_000 && value.expires > now &&
    value.expires - value.issued <= 86_400_000 && value.expires > value.issued, "EXPIRED");
  const cert = new X509Certificate(Buffer.from(value.cert, "base64url"));
  check(cert.raw.toString("base64url") === value.cert && cert.checkIP(value.host) === value.host &&
    !cert.ca && cert.verify(cert.publicKey) && Date.parse(cert.validFrom) <= now && Date.parse(cert.validTo) >= value.expires, "CERTIFICATE");
  const expected = approved(value.trace);
  check(digest(expected) === value.hash && Buffer.byteLength(expected) === value.bytes, "UNAPPROVED");
  return { host: value.host, port: value.port, bytes: value.bytes, expires: value.expires,
    fingerprint: describe(value).fingerprint, text: publicText };
}
