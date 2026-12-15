import { createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { digest, HabitatError, id, label, minutes, parse, ref, requireThat, type Session } from "./common.js";
import { LocalOcean } from "../bridge/ocean.js";
import { Publication } from "./publication.js";
import { Library } from "./library.js";
import { HabitatDatabase } from "./database.js";

const welcome = readFileSync(new URL("../../docs/templates/WELCOME.md", import.meta.url), "utf8").trim();
const visit = z.strictObject({
  key: z.string().regex(/^[\w-]{100,160}$/),
  minutes,
  create: label.optional(),
  space: ref.optional(),
}).refine(v => !!v.create !== !!v.space);

export interface HabitatOptions {
  home: string;
  now?: () => number;
  quota?: number;
  ocean?: string;
}

export class Habitat {
  private readonly library: Library;
  private readonly publication: Publication;
  private readonly db: HabitatDatabase;
  private readonly challenges = new Map<string, { request: z.infer<typeof visit>; expires: number }>();
  private readonly sessions = new Map<string, Session>();
  private readonly now: () => number;
  private readonly quota: number;

  constructor(options: HabitatOptions) {
    this.now = options.now ?? Date.now;
    this.quota = options.quota ?? 10 * 1024 * 1024;
    requireThat(Number.isSafeInteger(this.quota) && this.quota > 0, "INVALID");
    const ocean = new LocalOcean(options.ocean ?? "http://127.0.0.1:3333");
    this.db = new HabitatDatabase(options.home);
    this.library = new Library(this.db, this.now);
    this.publication = new Publication(this.db, this.library, ocean, this.now, token => this.session(token));
  }

  close() {
    this.challenges.clear();
    for (const token of this.sessions.keys()) this.revoke(token);
    this.db.close();
  }

  challenge(input: unknown) {
    const request = parse(visit, input);
    for (const [key, grant] of this.sessions) if (grant.expires <= this.now()) this.revoke(key);
    requireThat(this.sessions.size < 128, "BUSY");
    for (const [k, v] of this.challenges) if (v.expires <= this.now()) this.challenges.delete(k);
    requireThat(this.challenges.size < 64, "BUSY");
    const nonce = "oscilla/visit/1/" + id("nonce") + "/" + digest(JSON.stringify(request));
    this.challenges.set(nonce, { request, expires: this.now() + 60_000 });
    return nonce;
  }

  enter(nonce: string, signature: string) {
    const challenge = this.challenges.get(nonce);
    this.challenges.delete(nonce);
    requireThat(challenge && this.now() < challenge.expires && typeof signature === "string", "DENIED");
    const { request } = challenge;
    let owner: string;
    try {
      const key = createPublicKey({ key: Buffer.from(request.key, "base64url"), format: "der", type: "spki" });
      requireThat(key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1", "DENIED");
      requireThat(verify("sha256", Buffer.from(nonce), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")), "DENIED");
      owner = digest(key.export({ format: "der", type: "spki" }));
    } catch {
      throw new HabitatError("DENIED");
    }
    const space = request.create
      ? this.db.create(owner, request.create, this.quota)
      : this.db.space(owner, request.space!).id;
    const token = id("visit");
    const expires = this.now() + request.minutes * 60_000;
    this.sessions.set(token, { space, owner, expires, role: "control", cursorKey: randomBytes(32) });
    return { token, space, expires };
  }

  private session(token: string) {
    const grant = this.sessions.get(token);
    requireThat(grant && grant.expires > this.now(), "DENIED");
    this.db.space(grant.owner, grant.space);
    return grant;
  }

  open(token: string) {
    const { space, owner, expires, role } = this.session(token);
    const { name, used, quota } = this.db.space(owner, space);
    return { space, name, role, expires, used, reserved: this.publication.reserved(space),
      quota, roots: this.db.roots(space), welcome, reference: this.publication.selected(token),
      storage: { location: "local", at_rest: "plaintext", retention: "until_deleted", scope: "whole_space" } };
  }

  private write<T>(token: string, operation: (session: Session) => T) {
    const committed = this.db.write(() => {
      const grant = this.session(token);
      requireThat(grant.role !== "read", "DENIED");
      const result = operation(grant);
      const { used, quota } = this.db.space(grant.owner, grant.space);
      requireThat(used + this.publication.reserved(grant.space) <= quota, "QUOTA");
      requireThat(this.session(token) === grant, "DENIED");
      return result;
    });
    this.publication.discardStale();
    return committed;
  }

  save(token: string, input: unknown) {
    return this.write(token, s => this.library.save(s, input));
  }

  suggest(token: string, input: unknown) {
    return this.write(token, s => this.library.suggest(s, input));
  }

  assess(token: string, input: unknown) {
    return this.write(token, s => this.library.assess(s, input));
  }

  read(token: string, input: unknown) {
    return this.library.read(this.session(token), input);
  }

  history(token: string, input: unknown) {
    return this.library.history(this.session(token), input);
  }

  mkdir(token: string, input: unknown) {
    return this.write(token, s => this.library.mkdir(s, input));
  }

  move(token: string, input: unknown) {
    return this.write(token, s => this.library.move(s, input));
  }

  list(token: string, input: unknown) {
    return this.library.list(this.session(token), input);
  }

  disputed(token: string, input: unknown) {
    return this.library.disputed(this.control(token), input);
  }

  recent(token: string, input: unknown) {
    return this.library.recent(this.session(token), input);
  }

  find(token: string, input: unknown) {
    return this.library.find(this.session(token), input);
  }

  private control(token: string) {
    const grant = this.session(token);
    requireThat(grant.role === "control", "DENIED");
    return grant;
  }

  reference(token: string, input: unknown) {
    return this.publication.reference(token, input);
  }

  fork(token: string, input: unknown) {
    return this.write(token, s => this.library.fork(s, input, this.publication.selected(token) ?? undefined));
  }

  propose(token: string, input: unknown) {
    return this.publication.propose(token, input);
  }

  status(token: string) {
    const { owner, space } = this.control(token);
    const { used, quota } = this.db.space(owner, space);
    const disputed = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM objects o
      JOIN revision_provenance p ON p.revision=o.head WHERE o.space=? AND p.state='disputed'`, space)!.n;
    return { used, quota, reserved: this.publication.reserved(space), pending: this.publication.count(token), disputed };
  }

  review(token: string) {
    return this.publication.review(token);
  }

  dismiss(token: string, input: unknown) {
    return this.publication.dismiss(token, input);
  }

  approve(token: string, input: unknown) {
    return this.publication.approve(token, input);
  }

  reconcile(token: string, input: unknown) {
    return this.publication.reconcile(token, input);
  }

  verifySource(token: string, input: unknown) {
    return this.publication.verifySource(token, input);
  }

  exportSpace(token: string, input: unknown = {}) {
    const grant = this.control(token);
    const entryId = parse(z.strictObject({ entry_id: ref.optional() }), input).entry_id ?? null;
    return { ...this.library.exportSpace(grant, entryId), publications: this.publication.receipts(token, true, entryId) };
  }

  erase(token: string, input: unknown) {
    const removed = this.db.write(() => {
      const result = this.library.erase(this.control(token), input);
      this.control(token);
      return result;
    });
    this.publication.discardStale();
    return removed;
  }

  retire(token: string, input: unknown) {
    const grant = this.control(token);
    const { space } = parse(z.strictObject({ space: ref }), input);
    requireThat(grant.space === space, "DENIED");
    this.db.write(() => {
      this.control(token);
      this.db.erase(space, null);
      requireThat(grant.expires > this.now(), "DENIED");
    });
    for (const [id, session] of this.sessions) if (session.space === space) this.revoke(id);
    return { status: "closed", public_copies: "unaffected", backups: "retained_until_rotated" };
  }

  delegate(parentToken: string, role: "read" | "write", duration: number, historyStart?: Session["historyStart"]) {
    const parent = this.control(parentToken);
    requireThat(role === "read" || role === "write", "DENIED");
    if (historyStart) {
      requireThat(role === "write", "DENIED");
      const { entry_id, revision, head } = historyStart;
      const base = this.read(parentToken, { entry_id, revision });
      requireThat(head === base.head && revision !== head, "CONFLICT");
      requireThat(base.provenance.state !== "disputed" && base.head_state !== "disputed", "DISPUTED");
    }
    requireThat(this.sessions.size < 128, "BUSY");
    const expires = Math.min(parent.expires, this.now() + parse(minutes, duration) * 60_000);
    const token = id("agent");
    this.sessions.set(token, { ...parent, parentToken, expires, role, cursorKey: randomBytes(32),
      historyStart: historyStart && { ...historyStart } });
    return { token, expires };
  }

  revoke(token: string) {
    this.publication.revoke(token);
    this.sessions.delete(token);
    for (const [key, grant] of this.sessions) {
      if (grant.parentToken === token) this.sessions.delete(key);
    }
  }
}
