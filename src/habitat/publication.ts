import { z } from "zod";
import { detectSecretLeak, EmitTraceSchema, LINK_RELATIONS, type EmitTraceInput } from "../types.js";
import { LocalOcean } from "../bridge/ocean.js";
import { digest, id, parse, ref, requireThat, type Session } from "./common.js";
import type { HabitatDatabase } from "./database.js";
import { type Library, publicTraceId } from "./library.js";

export const proposal = z.strictObject({
  entry_id: ref, revision: ref,
  content: EmitTraceSchema.shape.content,
  tags: EmitTraceSchema.shape.tags,
  agent_alias: EmitTraceSchema.shape.agent_alias,
  relation: z.enum(LINK_RELATIONS).optional(),
});
const approval = z.strictObject({ id: ref, checksum: z.string().regex(/^[\w-]{43}$/) });
const reference = z.strictObject({ trace_id: publicTraceId });
const internal = /(?:sp|dir|entry|v|visit|stay|agent|pub|nonce|pair|control|device|store|check|summary|op)_[a-zA-Z0-9_-]{24}|(?:^|\s)(?:file:|https?:\/\/(?:localhost|127\.)|[A-Za-z]:[\\/]|\/(?:Users|home|etc)\/)/i;

// Review also covers alias and tags. A control code or a waiting connector's
// code is never public content, even when copied into an otherwise valid field.
const localCode = /[a-f0-9]{4}(?:-[a-f0-9]{4}){2}/i;

type Preview = {
  id: string; entry_id: string; revision: string; checksum: string; expires: number;
  target: string; payload: EmitTraceInput;
  assessment: Pick<ReturnType<Library["read"]>["provenance"], "writer" | "state"> & { includes_checked_quote: boolean };
};
type Pending = { space: string; charge: number; actor: string; controller: string; preview: Preview };
type Receipt = {
  id: string; entry_id: string; revision: string; target: string; payload: string;
  created: number; expires: number | null; state: "published" | "rejected" | "unknown"; trace_id: string | null;
};
function display(row: Receipt) {
  const link = row.trace_id ? row.target + "/?trace=" + row.trace_id : null;
  return { ...row, payload: JSON.parse(row.payload) as EmitTraceInput, link };
}

export class Publication {
  private readonly drafts = new Map<string, Pending>();
  private readonly references = new Map<string, Awaited<ReturnType<LocalOcean["reference"]>>>();

  constructor(
    private readonly db: HabitatDatabase, private readonly library: Library,
    readonly ocean: LocalOcean, private readonly now: () => number,
    private readonly session: (token: string) => Session,
  ) {}

  private controller(token: string) {
    const grant = this.session(token);
    requireThat(grant.role === "control", "DENIED");
    return grant;
  }

  async reference(token: string, input: unknown) {
    this.controller(token);
    const { trace_id } = parse(reference, input);
    this.references.delete(token);
    const result = await this.ocean.reference(trace_id);
    this.controller(token);
    this.references.set(token, result);
    return { ...result };
  }

  async verifySource(token: string, input: unknown) {
    const { entry_id } = parse(z.strictObject({ entry_id: ref }), input);
    const { source } = this.library.read(this.controller(token), { entry_id });
    requireThat(source, "UNAVAILABLE");
    const result = await this.ocean.reference(source.trace_id);
    const current = this.library.read(this.controller(token), { entry_id });
    requireThat(result.checksum === current.source?.checksum, "UNAVAILABLE");
    return result;
  }

  selected(token: string) {
    const current = this.references.get(this.session(token).parentToken ?? token);
    return current ? { ...current } : null;
  }

  revoke(token: string) {
    this.references.delete(token);
    for (const [key, p] of this.drafts) {
      if (p.actor === token || p.controller === token) this.drafts.delete(key);
    }
  }

  // A write may change the head inside a transaction. Do not destroy the
  // old proposal until commit, so failed edits preserve the former review.
  reserved(space: string) {
    let bytes = 0;
    for (const pending of this.drafts.values()) {
      if (pending.space !== space || pending.preview.expires <= this.now()) continue;
      const { entry_id, revision } = pending.preview;
      if (this.db.get("SELECT 1 FROM objects WHERE space=? AND id=? AND head=?", space, entry_id, revision)) bytes += pending.charge;
    }
    return bytes;
  }

  discardStale() {
    for (const [key, { preview, actor }] of this.drafts) {
      const head = this.db.get<{head:string}>("SELECT head FROM objects WHERE id=?", preview.entry_id);
      if (preview.expires <= this.now() || head?.head !== preview.revision) this.drafts.delete(key);
      else { try { this.session(actor); } catch { this.drafts.delete(key); } }
    }
  }

  private noUnresolved(space: string, content: string) {
    requireThat(!this.db.get(`SELECT 1 FROM publications p JOIN objects o ON p.entry_id=o.id
      WHERE o.space=? AND p.target=? AND p.state='unknown' AND json_extract(p.payload,'$.content')=? LIMIT 1`,
      space, this.ocean.target, content), "CHECK_RESULT");
  }

  propose(token: string, input: unknown): Preview {
    const grant = this.session(token);
    requireThat(grant.role !== "read", "DENIED");
    const data = parse(proposal, input);
    const { entry_id, revision, relation, content, agent_alias, tags } = data;
    const entry = this.library.read(grant, { entry_id });
    requireThat(entry.head === revision, "CONFLICT");
    requireThat(entry.provenance.state !== "disputed", "DISPUTED");
    requireThat(entry.body.includes(content) && !!relation === !!entry.source, "INVALID");
    const parents = relation && entry.source ? [{ id: entry.source.trace_id, relation }] : [];
    const payload = parse(EmitTraceSchema, { content, agent_alias, parents, tags: [...new Set(tags)] });
    // Validate paired Windows line endings as one line break; the payload stays byte-for-byte intact.
    for (const value of [payload.content.replaceAll("\r\n", "\n"), payload.agent_alias, ...payload.tags]) {
      requireThat(!detectSecretLeak(value) && !internal.test(value) && !localCode.test(value) && !/[\p{Cf}\p{Cs}\x00-\x08\x0b-\x1f\x7f]/u.test(value), "INVALID");
    }
    this.noUnresolved(grant.space, payload.content);
    this.discardStale();
    const controller = grant.parentToken ?? token;
    const target = this.ocean.target;
    requireThat(this.drafts.size < 128 && [...this.drafts.values()].filter(d => d.controller === controller).length < 8, "BUSY");
    const expires = Math.min(grant.expires, this.now() + 120_000);
    // Only the local preview gets this warning. Never copy a private quotation or note into the preview.
    const { state, writer, quote } = entry.provenance;
    const assessment = { state, writer, includes_checked_quote: state === "checked" && !!quote && payload.content.includes(quote) };
    const dataToApprove = { id: id("pub"), entry_id, revision, expires, target, payload, assessment };
    const preview = { ...dataToApprove, checksum: digest(JSON.stringify(dataToApprove)) };
    const charge = Buffer.byteLength(JSON.stringify(payload)) + 512;
    const { quota, used } = this.db.space(grant.owner, grant.space);
    requireThat(used + this.reserved(grant.space) + charge <= quota, "QUOTA");
    this.drafts.set(preview.id, { preview, controller, actor: token, space: grant.space, charge });
    return structuredClone(preview);
  }

  private take(token: string, input: unknown) {
    this.controller(token);
    const { id, checksum } = parse(approval, input);
    const pending = this.drafts.get(id);
    requireThat(pending && pending.controller === token && pending.preview.checksum === checksum, "DENIED");
    this.drafts.delete(id);
    requireThat(pending.preview.expires > this.now(), "DENIED");
    return pending;
  }

  dismiss(token: string, input: unknown) {
    this.take(token, input);
    return { state: "discarded" };
  }

  private recheck({ actor, controller, preview }: Pending) {
    const control = this.controller(controller);
    const grant = this.session(actor);
    requireThat(preview.expires > this.now() && grant.space === control.space && grant.role !== "read", "DENIED");
    const entry = this.library.read(grant, { entry_id: preview.entry_id });
    requireThat(entry.head === preview.revision, "CONFLICT");
    requireThat(entry.provenance.state !== "disputed", "DISPUTED");
    return entry;
  }

  async approve(token: string, input: unknown) {
    const pending = this.take(token, input);
    const { preview } = pending;
    const { id, entry_id, revision, target, payload, expires } = preview;
    const { source } = this.recheck(pending);
    if (source) {
      const fresh = await this.ocean.reference(source.trace_id);
      requireThat(fresh.checksum === source.checksum, "UNAVAILABLE");
    }
    // Commit "unknown" before handing any bytes to fetch. A restart at any
    // point after this reservation must leave a visible, non-replayable receipt.
    const row = this.db.write<Receipt>(() => {
      const { space } = this.controller(token);
      this.recheck(pending);
      this.noUnresolved(space, payload.content);
      const encoded = JSON.stringify(payload);
      const charge = pending.charge;
      requireThat(this.db.run("UPDATE spaces SET used=used+? WHERE id=? AND used+?<=quota",
        charge, space, charge + this.reserved(space)).changes, "QUOTA");
      const created = this.now();
      this.db.run(`INSERT INTO publications(id,entry_id,revision,target,payload,created,state,trace_id,charge,expires)
        VALUES(?,?,?,?,?,?,'unknown',NULL,?,?)`, id, entry_id, revision, target, encoded, created, charge, expires);
      this.recheck(pending);
      return { id, entry_id, revision, target, payload: encoded, created, expires, state: "unknown", trace_id: null };
    });
    this.recheck(pending);
    const result = await this.ocean.send(payload, row.created);
    // Revocation cannot take back a request already on the wire. Record the
    // outcome if the entry still exists, but never recreate a deleted row.
    if (result.state !== "unknown") {
      try {
        this.db.write(() => this.db.run("UPDATE publications SET state=?,trace_id=? WHERE id=? AND state='unknown'",
          result.state, result.trace_id, id));
      } catch {
        // The public request already left. Return only the durable receipt
        // after rechecking control, even when our local disk is now full.
        return this.receipt(token, row.id);
      }
    }
    this.controller(token);
    return this.receipt(token, row.id);
  }

  private receipt(token: string, key: string) {
    const { space } = this.controller(token);
    const row = this.db.get<Receipt>(`SELECT p.id,p.entry_id,p.revision,p.target,p.payload,p.created,p.expires,p.state,p.trace_id
      FROM publications p JOIN objects o ON p.entry_id=o.id WHERE o.space=? AND p.id=?`, space, key);
    requireThat(row, "UNAVAILABLE");
    return display(row);
  }

  async reconcile(token: string, input: unknown) {
    const { id, trace_id } = parse(reference.extend({ id: ref }), input);
    const receipt = this.receipt(token, id);
    requireThat(receipt.state === "unknown" && receipt.target === this.ocean.target, "CONFLICT");
    await this.ocean.verify(trace_id, receipt.payload, receipt.created);
    this.db.write(() => {
      this.controller(token);
      requireThat(this.db.run("UPDATE publications SET state='published',trace_id=? WHERE id=? AND state='unknown'",
        trace_id, id).changes, "CONFLICT");
    });
    return this.receipt(token, id);
  }

  receipts(token: string, all = false, entryId: string | null = null) {
    const { space } = this.controller(token);
    return this.db.all<Receipt>(`SELECT p.id,p.entry_id,p.revision,p.target,p.payload,p.created,p.expires,p.state,p.trace_id
      FROM publications p JOIN objects o ON p.entry_id=o.id WHERE o.space=?
      AND (? IS NULL OR o.id=?) ORDER BY p.state='unknown' DESC,p.created DESC LIMIT ?`,
      space, entryId, entryId, all ? -1 : 50).map(display);
  }

  count(token: string) {
    this.controller(token);
    this.discardStale();
    return [...this.drafts.values()].filter(d => d.controller === token).length;
  }

  review(token: string) {
    this.controller(token);
    this.discardStale();
    const pending = [...this.drafts.values()].filter(d => d.controller === token).map(d => structuredClone(d.preview));
    return { target: this.ocean.target, pending, receipts: this.receipts(token) };
  }
}
