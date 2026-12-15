import { z } from "zod";
import { digest, HabitatError, id, label, parse, ref, requireThat, type Session } from "./common.js";
import type { SummaryModel } from "../bridge/summary-model.js";
import type { HabitatDatabase } from "./database.js";
import { pagination, type Library } from "./library.js";
import { relayBudget, versionRef, type MemoryRef } from "./memory.js";

export const summaryQuery = z.strictObject({
  topic: label.max(32).optional(), cursor: z.string().max(100).optional(),
});
type Row = MemoryRef & { seq: number; name: string; body_bytes: number };
const current = `FROM objects o JOIN revisions r ON r.entry_id=o.id AND r.revision=o.head
  LEFT JOIN summaries s ON s.entry_id=o.id AND s.revision=r.revision
  WHERE o.space=? AND o.kind='entry'`;
const tagged = " AND EXISTS (SELECT 1 FROM json_each(r.tags) WHERE value=?)";
const preview = z.strictObject({
  method: z.enum(["extract", "model"]), versions: z.array(versionRef).min(1).max(4),
});
type Plan = z.infer<typeof preview> & { ticket: string; batch_id: string; expires: number; max_charge: number };
type Reading = Awaited<ReturnType<SummaryModel["interpret"]>>;
type Batch = { grant: Session; plan: Plan; cancel: AbortController; completed: number };
const baseCharge = 512;
const confirmation = z.strictObject({ ticket: ref.startsWith("op_"), confirmed: z.literal(true) });
const cancellation = z.strictObject({ batch_id: ref.startsWith("op_") });
const withdrawal = versionRef.extend({ id: ref.startsWith("summary_") });
type Card = Omit<Row, "body_bytes"> & { id: string; created: number; body: string; checksum: string; state: string;
  processor: string | null; interpretation: string | null; writer: string; body_visit: string | null };

const excerptLimit = 128;
function excerpts(body: string) {
  const chars = Array.from(body);
  if (chars.length <= excerptLimit) return [body];
  // With only one omitted character there can be only one real gap.
  if (chars.length === excerptLimit + 1) return [chars.slice(0, 64).join(""), chars.slice(-64).join("")];
  const center = Math.floor(chars.length / 2);
  return [chars.slice(0, 40), chars.slice(center - 24, center + 24), chars.slice(-40)].map(part => part.join(""));
}

export class Summaries {
  private readonly plans = new WeakMap<Session, Plan>();
  private readonly running = new Map<string, Batch>();
  constructor(private readonly db: HabitatDatabase, private readonly library: Library,
              private readonly now: () => number, private readonly model?: SummaryModel) {}

  progress(space: string) {
    const job = this.running.get(space);
    return job ? { batch_id: job.plan.batch_id, completed: job.completed, total: job.plan.versions.length } : null;
  }

  counts(space: string, topic?: string) {
    const row = this.db.get<{ pending: number; ready: number }>(
      "SELECT count(*)-count(s.id) AS pending,count(s.id) AS ready " + current + (topic ? tagged : ""),
      space, ...(topic ? [topic] : []))!;
    return { ...row, due: row.pending >= 20 };
  }

  queue(grant: Session, input: unknown) {
    const { topic, cursor } = parse(summaryQuery, input);
    const { after, seal } = pagination(grant, JSON.stringify(["summary_queue", topic]), cursor);
    const rows = this.db.all<Row>(
      `SELECT r.seq,o.id AS entry_id,r.revision,o.name,length(CAST(r.body AS BLOB)) AS body_bytes ` +
      current + (topic ? tagged : "") + " AND s.id IS NULL AND r.seq>? ORDER BY r.seq LIMIT 9",
      grant.space, ...(topic ? [topic] : []), Number(after));
    return { ...this.counts(grant.space, topic), active: this.progress(grant.space),
      model: this.model ? { endpoint: this.model.endpoint, name: this.model.name } : null,
      items: rows.slice(0, 8).map(({ seq, ...row }) => row),
      next: rows.length > 8 ? seal(String(rows[7].seq)) : null };
  }

  list(grant: Session, input: unknown) {
    const { topic, cursor } = parse(summaryQuery, input);
    const { after, seal } = pagination(grant, JSON.stringify(["summaries", topic]), cursor);
    const rows = this.db.all<Card>(
      `SELECT s.rowid AS seq,o.id AS entry_id,r.revision,o.name,r.body,r.checksum,
        coalesce((SELECT state FROM revision_provenance WHERE revision=r.revision),'unreviewed') AS state,
        coalesce((SELECT writer FROM revision_provenance WHERE revision=r.revision),'legacy') AS writer,
        (SELECT body_visit FROM revision_visits WHERE revision=r.revision) AS body_visit,
        s.id,s.created,s.processor,s.interpretation ` + current + (topic ? tagged : "") +
      " AND s.id IS NOT NULL AND s.rowid<? ORDER BY s.rowid DESC LIMIT 9",
      grant.space, ...(topic ? [topic] : []), after ? Number(after) : Number.MAX_SAFE_INTEGER);
    const items = rows.slice(0, 8).map(row => {
      requireThat(row.checksum === digest(row.body), "UNAVAILABLE");
      return { entry_id: row.entry_id, revision: row.revision, name: row.name, state: row.state,
        writer: row.writer, body_visit: row.body_visit,
        created: row.created, excerpts: excerpts(row.body), interpretation: row.interpretation,
        ...(grant.role === "control" ? { id: row.id, processor: row.processor } : {}) };
    });
    return { items, next: rows.length > 8 ? seal(String(rows[7].seq)) : null };
  }

  private sources(grant: Session, versions: MemoryRef[]) {
    const works = versions.map(pointer => {
      const work = this.library.read(grant, pointer);
      requireThat(work.revision === work.head && !this.db.get(
        "SELECT 1 FROM summaries WHERE entry_id=? AND revision=?", work.entry_id, work.revision), "CONFLICT");
      return work;
    });
    const body_bytes = works.reduce((sum, work) => sum + Buffer.byteLength(work.body), 0);
    requireThat(body_bytes <= relayBudget, "LIMIT");
    return { works, body_bytes };
  }

  preview(grant: Session, input: unknown) {
    const { method, versions } = parse(preview, input);
    requireThat(new Set(versions.map(v => v.entry_id)).size === versions.length, "INVALID");
    const model = method === "model" ? this.model : undefined;
    requireThat(method === "extract" || model, "OFFLINE");
    const { works, body_bytes } = this.db.snapshot(() => this.sources(grant, versions));
    let request_bytes = 0;
    const items = works.map((work, i) => {
      if (model) request_bytes += Buffer.byteLength(model.payload(work.body, work.provenance.state));
      return { ...versions[i], name: work.name, state: work.provenance.state, body_bytes: Buffer.byteLength(work.body),
        full_excerpt: Array.from(work.body).length <= excerptLimit };
    });
    const ticket = id("op"), batch_id = id("op"), expires = Math.min(grant.expires, this.now() + 180_000);
    const max_charge = versions.length * (baseCharge + (model ? 240 * 4 + Buffer.byteLength(model.name) : 0));
    // No copies of source text or actual bearer credentials in the preview.
    this.plans.set(grant, { method, versions, ticket, batch_id, expires, max_charge });
    return { items, body_bytes, request_bytes, ticket, batch_id, expires, method, max_charge, processor: model?.name ?? null,
      endpoint: model?.endpoint ?? null, max_requests: model ? versions.length : 0,
      max_output_tokens: model ? versions.length * model.maxTokens : 0 };
  }

  private consume(grant: Session, input: unknown) {
    const { ticket } = parse(confirmation, input);
    const plan = this.plans.get(grant);
    requireThat(plan && plan.ticket === ticket && plan.expires > this.now(), "DENIED");
    this.plans.delete(grant);
    return plan;
  }

  withdraw(grant: Session, input: unknown) {
    const { id, entry_id, revision } = parse(withdrawal, input);
    const work = this.library.object(grant.space, entry_id, "entry");
    requireThat(work.head === revision && this.db.get(
      "SELECT 1 FROM summaries WHERE id=? AND entry_id=? AND revision=?", id, entry_id, revision), "CONFLICT");
    this.db.erase(grant.space, id);
    return { status: "withdrawn" };
  }

  stop(grant: Session, input: unknown) {
    const { batch_id } = parse(cancellation, input);
    // A stop can overtake the run on a second connection. It must also be
    // harmless if a delayed click arrives after the next batch has started.
    if (this.plans.get(grant)?.batch_id === batch_id) {
      this.plans.delete(grant);
      return { stopped: true };
    }
    const job = this.running.get(grant.space);
    if (job?.plan.batch_id !== batch_id) return { stopped: false };
    job.cancel.abort(new HabitatError("STOPPED"));
    return { stopped: true };
  }

  revoke(grant: Session) {
    this.plans.delete(grant);
    const job = this.running.get(grant.space);
    if (job?.grant === grant) job.cancel.abort(new HabitatError("DENIED"));
  }

  invalidateStale() {
    for (const [space, job] of this.running) {
      if (job.plan.versions.some(v => !this.db.get("SELECT 1 FROM objects WHERE space=? AND id=? AND head=?",
        space, v.entry_id, v.revision))) job.cancel.abort(new HabitatError("CONFLICT"));
    }
  }

  private release(job: Batch) {
    this.db.run("DELETE FROM summary_leases WHERE space=? AND batch=?", job.grant.space, job.plan.batch_id);
  }

  private releaseInterrupted(job: Batch) {
    // A crashed or unavailable database can leave a lease until its deadline.
    // Never mask the original failure or release another service's newer job.
    try { this.release(job); } catch { /* expires in at most one batch interval */ }
  }

  close() {
    for (const job of this.running.values()) {
      job.cancel.abort(new HabitatError("STOPPED"));
      this.releaseInterrupted(job);
    }
    this.running.clear();
  }

  async run(grant: Session, input: unknown, guard: (cost: number) => void,
            write: <T>(operation: () => T) => T, disconnect?: AbortSignal) {
    requireThat(!this.running.has(grant.space), "BUSY");
    const plan = this.consume(grant, input);
    const job = { grant, plan, cancel: new AbortController(), completed: 0 };
    const now = this.now();
    const until = Math.min(now + 90_000, grant.expires);
    const deadline = AbortSignal.timeout(Math.max(1, until - now));
    const signal = AbortSignal.any([job.cancel.signal, deadline, ...(disconnect ? [disconnect] : [])]);
    const check = () => {
      if (signal.aborted) throw signal.reason instanceof HabitatError ? signal.reason : new HabitatError("STOPPED");
      guard(plan.max_charge);
      requireThat(this.db.get("SELECT 1 FROM summary_leases WHERE space=? AND batch=? AND expires>?",
        grant.space, plan.batch_id, this.now()), "STOPPED");
    };
    // Serialize admission across services without a transaction over model I/O.
    this.db.write(() => {
      guard(plan.max_charge);
      const lease = this.db.run(`INSERT INTO summary_leases(space,batch,expires) VALUES(?,?,?)
        ON CONFLICT(space) DO UPDATE SET batch=excluded.batch, expires=excluded.expires
        WHERE summary_leases.expires<=?`, grant.space, plan.batch_id, until, now);
      requireThat(lease.changes, "BUSY");
    });
    const readings: Reading[] = [];
    this.running.set(grant.space, job);
    try {
      if (plan.method === "model") {
        const model = this.model!;
        for (const i of plan.versions.keys()) {
          // No queued copies of raw material. Revalidate the whole batch before
          // every send, then release the database before waiting on the model.
          const payload = this.db.snapshot(() => {
            check();
            const work = this.sources(grant, plan.versions).works[i];
            return model.payload(work.body, work.provenance.state);
          });
          readings.push(await model.interpret(payload, signal));
          job.completed++;
        }
      }
      return write(() => {
        check();
        const saved = this.commit(grant, plan, readings);
        this.release(job);
        return saved;
      });
    } catch (error) {
      if (this.running.get(grant.space) === job) this.releaseInterrupted(job);
      throw error;
    } finally {
      this.running.delete(grant.space);
    }
  }

  private commit(grant: Session, plan: Plan, readings: Reading[]) {
    this.sources(grant, plan.versions);
    const processor = plan.method === "model" ? this.model!.name : null;
    requireThat(readings.length === (processor ? plan.versions.length : 0), "INVALID");
    const costs = plan.versions.map((_, i) => baseCharge + Buffer.byteLength(processor ?? "") +
      Buffer.byteLength(readings[i]?.interpretation ?? ""));
    const charge = costs.reduce((a, b) => a + b, 0);
    requireThat(charge <= plan.max_charge, "LIMIT");
    const update = this.db.run("UPDATE spaces SET used=used+? WHERE id=? AND used+?<=quota", charge, grant.space, charge);
    requireThat(update.changes, "QUOTA");
    for (const [i, source] of plan.versions.entries()) {
      this.db.run("INSERT INTO summaries(id,entry_id,revision,created,processor,interpretation,charge) VALUES(?,?,?,?,?,?,?)",
        id("summary"), source.entry_id, source.revision, this.now(), processor, readings[i]?.interpretation ?? null, costs[i]);
    }
    const tokens = (key: "prompt_tokens" | "completion_tokens") => readings.every(r => r.usage)
      ? readings.reduce((n, r) => n + r.usage![key], 0) : null;
    return { saved: plan.versions.length, charge, requests: readings.length,
      input_tokens: tokens("prompt_tokens"), output_tokens: tokens("completion_tokens") };
  }
}
