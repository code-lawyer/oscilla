import { createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { digest, HabitatError, id, label, minutes, parse, ref, requireThat, type Session } from "./common.js";
import { LocalOcean } from "../bridge/ocean.js";
import { SummaryModel, type SummaryModelConfig } from "../bridge/summary-model.js";
import { Publication } from "./publication.js";
import { Library } from "./library.js";
import { readSet, relayBudget, type MemoryRef } from "./memory.js";
import { HabitatDatabase } from "./database.js";
import { Summaries } from "./summaries.js";
import { observeMemory } from "./observation.js";

const welcome = readFileSync(new URL("../../docs/templates/WELCOME.md", import.meta.url), "utf8").trim();
const visit = z.strictObject({
  key: z.string().regex(/^[\w-]{100,160}$/),
  minutes,
  create: label.optional(),
  create_id: ref.startsWith("new_").optional(),
  space: ref.optional(),
}).refine(v => (!!v.create !== !!v.space) && (!v.create_id || !!v.create));

export interface HabitatOptions {
  home: string;
  now?: () => number;
  quota?: number;
  ocean?: string;
  summaryModel?: SummaryModelConfig;
}

export class Habitat {
  private readonly library: Library;
  private readonly publication: Publication;
  private readonly summaries: Summaries;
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
    const model = options.summaryModel && new SummaryModel(options.summaryModel, ocean.target);
    this.db = new HabitatDatabase(options.home);
    this.library = new Library(this.db, this.now);
    this.summaries = new Summaries(this.db, this.library, this.now, model);
    this.publication = new Publication(this.db, this.library, ocean, this.now, token => this.session(token));
  }

  stopVisits() {
    this.challenges.clear();
    for (const token of this.sessions.keys()) this.revoke(token);
  }

  close() {
    this.stopVisits();
    this.summaries.close();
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
      ? this.db.create(owner, request.create, this.quota, request.create_id)
      : this.db.space(owner, request.space!).id;
    const token = id("visit");
    const expires = this.now() + request.minutes * 60_000;
    this.sessions.set(token, { space, owner, expires, role: "control", cursorKey: randomBytes(32),
      visitId: id("stay"), seen: new Map() });
    return { token, space, expires };
  }

  private session(token: string) {
    const grant = this.sessions.get(token);
    requireThat(grant && grant.expires > this.now(), "DENIED");
    this.db.space(grant.owner, grant.space);
    return grant;
  }

  open(token: string) {
    const { space, owner, expires, role, visitId } = this.session(token);
    const { name, used, quota } = this.db.space(owner, space);
    return { space, name, role, visit_id: visitId, expires, used, reserved: this.publication.reserved(space),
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
    this.summaries.invalidateStale();
    return committed;
  }

  save(token: string, input: unknown) {
    return this.write(token, s => this.library.save(s, input));
  }

  remember(token: string, input: unknown) {
    return this.write(token, s => this.library.remember(s, input));
  }

  suggest(token: string, input: unknown) {
    return this.write(token, s => this.library.suggest(s, input));
  }

  assess(token: string, input: unknown) {
    return this.write(token, s => this.library.assess(s, input));
  }

  read(token: string, input: unknown) {
    const grant = this.session(token);
    const work = this.library.read(grant, input);
    this.delivered(grant, work);
    return work;
  }

  readSet(token: string, input: unknown) {
    const { versions } = parse(readSet, input);
    requireThat(new Set(versions.map(v => v.entry_id)).size === versions.length, "INVALID");
    const grant = this.session(token);
    // No partial reads, even if the last selection has changed or disappeared.
    const works = this.db.snapshot(() => {
      const batch = versions.map(version => this.library.read(grant, version));
      requireThat(batch.every(work => work.revision === work.head), "CONFLICT");
      requireThat(grant.role === "control" ||
        batch.reduce((bytes, work) => bytes + Buffer.byteLength(work.body), 0) <= relayBudget, "LIMIT");
      requireThat(this.session(token) === grant, "DENIED");
      return batch;
    });
    for (const work of works) this.delivered(grant, work);
    return { works };
  }

  private delivered(grant: Session, work: MemoryRef & { head: string }) {
    // A catalog lookup, an internal validation or a read in a sibling session
    // never counts. Bound this per-visit cache even on long-lived MCP sessions.
    const seen = grant.seen;
    seen.delete(work.revision);
    if (seen.size >= 64) seen.delete(seen.keys().next().value!);
    seen.set(work.revision, { entry_id: work.entry_id, head: work.head });
  }

  markdown(token: string, input: unknown) {
    return this.library.markdown(this.control(token), input);
  }

  backlinks(token: string, input: unknown) {
    return this.library.backlinks(this.session(token), input);
  }

  guide(token: string, input: unknown) {
    return this.library.guide(this.session(token), input);
  }

  observe(token: string, input: unknown) {
    return observeMemory(this.db, this.control(token), input);
  }

  summaryQueue(token: string, input: unknown) {
    return this.summaries.queue(this.control(token), input);
  }

  previewSummaries(token: string, input: unknown) {
    return this.summaries.preview(this.control(token), input);
  }

  async runSummaries(token: string, input: unknown, signal?: AbortSignal) {
    const grant = this.control(token);
    return this.summaries.run(grant, input, cost => {
      requireThat(this.control(token) === grant, "DENIED");
      const { used, quota } = this.db.space(grant.owner, grant.space);
      requireThat(used + this.publication.reserved(grant.space) + cost <= quota, "QUOTA");
    }, operation => this.write(token, operation), signal);
  }

  stopSummaries(token: string, input: unknown) {
    return this.summaries.stop(this.control(token), input);
  }

  listSummaries(token: string, input: unknown) {
    return this.summaries.list(this.session(token), input);
  }

  withdrawSummary(token: string, input: unknown) {
    this.control(token);
    return this.write(token, grant => this.summaries.withdraw(grant, input));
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
    const summaries = this.summaries.counts(space);
    return { used, quota, reserved: this.publication.reserved(space), pending: this.publication.count(token), disputed,
      summary_pending: summaries.pending, summary_due: summaries.due, summary_active: this.summaries.progress(space) };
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
    const { space, removed } = this.db.write(() => {
      const grant = this.control(token);
      const removed = this.library.erase(grant, input);
      this.control(token);
      return { space: grant.space, removed };
    });
    // A failed deletion must leave other active readers' selections intact.
    for (const session of this.sessions.values()) {
      if (session.space !== space) continue;
      for (const [revision, material] of session.seen) {
        if (material.entry_id === removed) session.seen.delete(revision);
      }
      if (session.historyStart?.entry_id === removed) delete session.historyStart;
    }
    this.publication.discardStale();
    this.summaries.invalidateStale();
    return { status: "erased", public_copies: "unaffected", backups: "retained_until_rotated" };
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

  delegate(parentToken: string, role: "read" | "write", duration: number, start?: MemoryRef & { head?: string }) {
    const parent = this.control(parentToken);
    requireThat(role === "read" || role === "write", "DENIED");
    let historyStart: Session["historyStart"];
    if (start) {
      const { entry_id, revision, head } = start;
      if (head !== undefined) requireThat(role === "write", "DENIED");
      // Pairing validates a pointer only. A later join delivers the material
      // and records that read exclusively for the receiving visitor.
      const base = this.library.read(parent, { entry_id, revision });
      if (head !== undefined) {
        requireThat(head === base.head && revision !== head, "CONFLICT");
        requireThat(base.provenance.state !== "disputed" && base.head_state !== "disputed", "DISPUTED");
        historyStart = { entry_id, revision, head };
      }
    }
    requireThat(this.sessions.size < 128, "BUSY");
    const expires = Math.min(parent.expires, this.now() + parse(minutes, duration) * 60_000);
    const token = id("agent");
    this.sessions.set(token, { ...parent, parentToken, expires, role, cursorKey: randomBytes(32),
      visitId: id("stay"), seen: new Map(),
      historyStart });
    return { token, expires };
  }

  revoke(token: string) {
    const session = this.sessions.get(token);
    if (session) this.summaries.revoke(session);
    this.publication.revoke(token);
    this.sessions.delete(token);
    for (const [key, grant] of this.sessions) {
      if (grant.parentToken === token) this.sessions.delete(key);
    }
  }
}
