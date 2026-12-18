import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign, timingSafeEqual, verify, type KeyObject } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { digest, label, parse, ref, requireThat } from "../../src/habitat/common.js";
import { Habitat } from "../../src/habitat/service.js";
import { preparePrivateFiles } from "../../src/habitat/storage.js";
import { tools } from "../../src/habitat/library.js";
import { summaryQuery } from "../../src/habitat/summaries.js";
import { relayBudget, versionRef, type MemoryRef } from "../../src/habitat/memory.js";

const setup = z.strictObject({
  name: label.max(48), topic: label.max(32).optional(),
  quotaKiB: z.int().min(1).max(10 * 1024).default(1024),
});
const owner = z.strictObject({
  format: z.literal("oscilla-space-owner-1"), key: z.string().max(512),
  local: ref.startsWith("sp_"), topic: setup.shape.topic,
});
export const address = ref.startsWith("room_");
export const card = z.strictObject({
  space: address, name: setup.shape.name, topic: setup.shape.topic, writable: z.boolean(),
});
export type Card = z.infer<typeof card>;
const proof = z.strictObject({ card, key: z.string().regex(/^[\w-]{100,160}$/), signature: z.string().regex(/^[\w-]{86}$/) });
const registration = (nonce: string, info: Card) => Buffer.from(JSON.stringify(
  ["oscilla/space/1", nonce, info.space, info.name, info.topic ?? null, info.writable],
));

export function verifyHost(nonce: string, identity: unknown) {
  const { card, key, signature } = parse(proof, identity);
  const publicKey = createPublicKey({ format: "der", type: "spki", key: Buffer.from(key, "base64url") });
  requireThat(publicKey.asymmetricKeyType === "ec" && publicKey.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
    publicKey.export({ format: "der", type: "spki" }).toString("base64url") === key &&
    card.space === "room_" + digest(key).slice(0, 24) &&
    verify("sha256", registration(nonce, card), { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url")), "DENIED");
  return card;
}
export type Access = "read" | "write";
export const readReceipt = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const citation = versionRef.extend({ read_receipt: readReceipt });

// Only the body reply carries this proof. A guide, a summary, or even a host
// lookup followed by a lost reply cannot supply it. Never persist the proof.
function receipt(token: string, space: string, { entry_id, revision }: MemoryRef) {
  return createHmac("sha256", token).update(JSON.stringify(["oscilla/read/1", space, entry_id, revision]))
    .digest("base64url");
}

export const inputs = {
  enter: z.strictObject({ space: address }),
  summaries: summaryQuery.extend({ space: address }),
  guide: tools.guide.extend({ space: address }),
  read: versionRef.extend({ space: address }),
  remember: tools.remember.omit({ if_current: true }).extend({
    space: address, references: z.array(citation).max(3).default([]),
  }),
  leave: z.strictObject({ space: address }),
};
export const command = z.discriminatedUnion("action", [
  inputs.enter.extend({ action: z.literal("enter") }),
  inputs.summaries.extend({ action: z.literal("summaries") }),
  inputs.guide.extend({ action: z.literal("guide") }),
  inputs.read.extend({ action: z.literal("read") }),
  inputs.remember.extend({ action: z.literal("remember") }),
  inputs.leave.extend({ action: z.literal("leave") }),
]);

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
function storage(directory: string, create: boolean) {
  const home = resolve(directory);
  requireThat(directory.trim() && directory !== ":memory:" && !home.startsWith("\\\\") && dirname(home) !== home, "INVALID");
  for (let p = dirname(home); p !== dirname(p); p = dirname(p)) requireThat(stat(p)?.isDirectory(), "UNAVAILABLE");
  const file = join(home, "owner.oscilla-space.json");
  requireThat(create ? !stat(home) : stat(home)?.isDirectory(), "UNAVAILABLE");
  if (!create) {
    for (const path of [file, join(home, "habitat.sqlite"), join(home, "retirements.sqlite")]) {
      const entry = stat(path);
      requireThat(entry?.isFile() && entry.nlink === 1 && entry.size > 0, "UNAVAILABLE");
    }
    requireThat(stat(file)!.size < 2048, "UNAVAILABLE");
  }
  preparePrivateFiles(home, [file], create);
  requireThat(stat(home)?.isDirectory() && stat(file)?.isFile() && stat(file)!.nlink === 1, "UNAVAILABLE");
  return { home, file };
}

function spki(key: KeyObject) {
  return createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");
}

function login(h: Habitat, key: KeyObject, target: { create: string } | { space: string }) {
  const challenge = h.challenge({ key: spki(key), minutes: 60, ...target });
  return h.enter(challenge, sign("sha256", Buffer.from(challenge), {
    key, dsaEncoding: "ieee-p1363",
  }).toString("base64url"));
}

function describe(key: KeyObject, name: string, topic: string | undefined, writable: boolean) {
  return { space: "room_" + digest(spki(key)).slice(0, 24), name, topic, writable };
}

// Never mount an existing private library. A new host starts with a fresh owner,
// a dedicated pair of databases and no delegated control or publication tools.
export class Space {
  private readonly visits = new Map<string, { token: string; expires: number }>();

  private constructor(private readonly h: Habitat, private readonly parent: string,
                      private readonly key: KeyObject, readonly card: Card, readonly expires: number) {}

  static create(directory: string, input: unknown) {
    const { name, topic, quotaKiB } = parse(setup, input);
    const { home, file } = storage(directory, true);
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    const h = new Habitat({ home, quota: quotaKiB * 1024 });
    try {
      const { space } = login(h, key, { create: name });
      const encoded = key.export({ format: "der", type: "pkcs8" }).toString("base64url");
      writeFileSync(file, JSON.stringify({ format: "oscilla-space-owner-1", key: encoded, local: space, topic }));
      return describe(key, name, topic, false);
    } finally { h.close(); }
  }

  static open(directory: string, writable = false) {
    const { home, file } = storage(directory, false);
    const identity = parse(owner, JSON.parse(readFileSync(file, "utf8")));
    const key = createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.from(identity.key, "base64url") });
    const h = new Habitat({ home });
    try {
      const { token, expires } = login(h, key, { space: identity.local });
      return new Space(h, token, key, describe(key, h.open(token).name, identity.topic, writable), expires);
    } catch (error) { h.close(); throw error; }
  }

  register(nonce: string) {
    requireThat(ref.startsWith("nonce_").safeParse(nonce).success, "INVALID");
    const signature = sign("sha256", registration(nonce, this.card), {
      key: this.key, dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    return { card: this.card, key: spki(this.key), signature };
  }

  private prune() {
    for (const [id, active] of this.visits) if (Date.now() >= active.expires) this.end(id);
  }

  status() {
    this.prune();
    const { used, quota, summary_pending } = this.h.status(this.parent);
    return { ...this.card, used, quota, summary_pending, visitors: this.visits.size };
  }

  async summarize() {
    const versions: MemoryRef[] = [];
    let bytes = 0;
    for (const { entry_id, revision, body_bytes } of this.h.summaryQueue(this.parent, {}).items) {
      if (versions.length === 4 || bytes + body_bytes > relayBudget) break;
      versions.push({ entry_id, revision });
      bytes += body_bytes;
    }
    if (!versions.length) return { saved: 0, requests: 0 };
    const { ticket } = this.h.previewSummaries(this.parent, { method: "extract", versions });
    const { saved, requests } = await this.h.runSummaries(this.parent, { ticket, confirmed: true });
    return { saved, requests };
  }

  end(connection: string) {
    const active = this.visits.get(connection);
    if (active) this.h.revoke(active.token);
    this.visits.delete(connection);
  }

  close() {
    this.visits.clear();
    this.h.close();
  }

  visit(connection: string, role: Access, input: unknown) {
    const request = parse(command, input);
    const { action, space, ...data } = request;
    requireThat(space === this.card.space, "UNAVAILABLE");
    this.prune();
    const current = this.visits.get(connection);
    if (action === "enter") {
      requireThat(!current, "CONFLICT");
      const access = this.card.writable && role === "write" ? "write" : "read";
      const grant = this.h.delegate(this.parent, access, 10);
      this.visits.set(connection, grant);
      const { welcome, visit_id, expires } = this.h.open(grant.token);
      return { action, space, welcome, visit_id, expires, access, items: this.h.guide(grant.token, {}).items };
    }
    requireThat(current, "DENIED");
    const { token } = current;
    if (action === "leave") {
      this.end(connection);
      return { action, space, status: "left" };
    }
    if (action === "summaries") return { action, space, ...this.h.listSummaries(token, data) };
    if (action === "guide") return { action, space, ...this.h.guide(token, data) };
    if (action === "read") {
      const { entry_id, revision, body, origin, name, references, tags } = this.h.read(token, data);
      return { action, space, entry_id, revision, name, tags, body, body_visit: origin.body_visit, references,
        read_receipt: receipt(token, space, { entry_id, revision }) };
    }
    requireThat(role === "write" && this.card.writable, "DENIED");
    const references = request.references.map(({ read_receipt, ...ref }) => {
      requireThat(timingSafeEqual(Buffer.from(read_receipt), Buffer.from(receipt(token, space, ref))), "DENIED");
      return ref;
    });
    const note = parse(tools.remember, { ...data, references });
    const operation_id = digest(this.h.open(token).visit_id + "/" + note.operation_id);
    const result = this.h.remember(token, { ...note, operation_id });
    return { action, space, operation_id: note.operation_id, entry_id: result.entry_id, revision: result.revision, status: "saved" };
  }
}
