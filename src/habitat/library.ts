import { createHmac } from "node:crypto";
import { z } from "zod";
import { assessmentState, digest, id, label, parse, ref, requireThat, textValue, writer, type Session } from "./common.js";
import type { HabitatDatabase } from "./database.js";
import { guide, memoryGuide, readLinks, recordOrigin, validateLinks, versionRef, type Links, type Origin } from "./memory.js";

const operation = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const content = textValue.min(1).refine(s => s.trim().length > 0 && Buffer.byteLength(s) <= 16 * 1024);
const fields = {
  operation_id: operation, body: content, reason: textValue.max(500).default(""),
  question: textValue.max(500).optional(), tags: z.array(label.max(32)).max(8).optional(),
};
export const createEntry = z.strictObject({ ...fields, parent: ref, name: label });
export const publicTraceId = z.string().regex(/^tr_[a-zA-Z0-9_-]{3,77}$/);
const fork = createEntry.extend({ trace_id: publicTraceId });
export type Source = { trace_id: string; origin_node: string; checksum: string };
const save = z.union([createEntry.extend({ on_conflict: z.literal("number").optional() }),
  z.strictObject({ ...fields, entry_id: ref, expected_revision: ref, based_on: ref.optional() })]);
const read = z.strictObject({ entry_id: ref, revision: ref.optional() });
const remember = z.strictObject({
  operation_id: operation, name: label.max(96).optional(), body: content, tags: fields.tags,
  references: z.array(versionRef).max(3).default([]),
  if_current: z.array(versionRef).max(3).optional(),
});
const page = { limit: z.number().int().min(1).max(50).default(20), cursor: z.string().max(100).optional() };
const backlinks = versionRef.extend(page);
const history = z.strictObject({ entry_id: ref, ...page });
const recent = z.strictObject({});
const list = z.strictObject({ parent: ref, ...page });
const disputes = z.strictObject(page);
const find = z.strictObject({ query: textValue.trim().min(1).max(160), ...page });
const mkdir = z.strictObject({ operation_id: operation, parent: ref, name: label });
const move = z.strictObject({ operation_id: operation, object_id: ref, from: ref, parent: ref });
const suggestion = z.strictObject({
  entry_id: ref, expected_revision: ref, operation_id: operation, plan: textValue.trim().min(1).max(2000),
});
type Suggestion = { id: string; revision: string; created: number; plan: string };
export const tools = { save, suggest: suggestion, read, history, list, recent, find, mkdir, move, fork,
  remember, guide, backlinks };

export function pagination(grant: Session, scope: string, cursor?: string) {
  const seal = (value: string) => value + "." + createHmac("sha256", grant.cursorKey)
    .update(JSON.stringify([scope, value])).digest("base64url");
  requireThat(cursor !== "", "INVALID");
  const after = cursor?.split(".")[0] ?? "";
  requireThat(!cursor || seal(after) === cursor, "INVALID");
  return { after, seal };
}
export type ObjectRow = {
  id: string; space: string; kind: "folder" | "entry"; name: string; head: string; parent: string | null;
};
export interface Revision {
  entry_id: string; revision: string; previous: string | null; created: number;
  based_on: string | null;
  body: string; reason: string; question: string; tags: string; checksum: string;
}
type Save = z.infer<typeof save>;
const assessment = z.strictObject({
  entry_id: ref, expected_revision: ref, operation_id: operation, state: assessmentState,
  quote: textValue.max(400).refine(s => !!s.trim()).optional(),
  note: textValue.trim().max(500).default(""),
}).refine(({ state, quote, note }) => {
  if (state === "checked") return !!quote && !!note;
  if (state === "disputed") return !!note;
  return !quote;
});
const reasons = {
  unreviewed: "恢复为未核实", checked: "核对了选中的原句", fiction: "标为虚构",
  hypothesis: "标为推测", disputed: "标为存疑，暂停发表",
};
type RecordInfo = {
  writer: z.infer<typeof writer>; state: z.infer<typeof assessmentState>;
  marked_at: string | null; quote: string | null; note: string | null;
};
function visibleMark(row: Pick<Revision, "revision" | "body">, record: Omit<RecordInfo, "note">) {
  return { writer: record.writer, state: record.state, marked_here: record.marked_at === row.revision,
    quote: record.quote && row.body.includes(record.quote) ? record.quote : null };
}

export type Saved = { entry_id: string; revision: string; previous: string | null; status: "local" };

export class Library {
  constructor(private readonly db: HabitatDatabase, private readonly now: () => number) {}

  object(space: string, objectId: string, kind?: ObjectRow["kind"]) {
    const row = this.db.get<ObjectRow>("SELECT * FROM objects WHERE space=? AND id=?", space, objectId);
    requireThat(row && (!kind || kind === row.kind), "UNAVAILABLE");
    return row;
  }

  private available(space: string, parent: string, name: string) {
    this.object(space, parent, "folder");
    requireThat(!this.db.get("SELECT 1 FROM objects WHERE space=? AND parent=? AND name=?", space, parent, name), "CONFLICT");
  }

  // Called inside the same transaction as the change and the last permission check.
  private record<T>(grant: Session, action: string, request: { operation_id: string },
                    perform: () => { objectId: string; result: T; storedBytes?: number }): T {
    const { space } = grant;
    this.db.requireUnusedElsewhere(grant.owner, space, request.operation_id);
    const encoded = JSON.stringify(request);
    const fingerprint = digest(action + "|" + encoded);
    const prior = this.db.get<{ fingerprint: string; result: string }>(
      "SELECT fingerprint, result FROM receipts WHERE space=? AND operation_id=?", space, request.operation_id);
    if (prior) {
      requireThat(prior.fingerprint === fingerprint, "CONFLICT");
      return JSON.parse(prior.result) as T;
    }
    const { objectId, result, storedBytes } = perform();
    const receipt = JSON.stringify(result);
    const charge = (storedBytes ?? Buffer.byteLength(encoded)) + Buffer.byteLength(receipt) + 384;
    const updated = this.db.run("UPDATE spaces SET used=used+? WHERE id=? AND used+?<=quota", charge, space, charge);
    requireThat(updated.changes, "QUOTA");
    this.db.run("INSERT INTO receipts VALUES(?,?,?,?,?,?)",
      space, request.operation_id, objectId, fingerprint, receipt, charge);
    return result;
  }

  save(grant: Session, input: unknown) {
    return this.append(grant, parse(save, input));
  }

  private numberedName(space: string, parent: string, title: string, extension = "") {
    const name = title + extension;
    if (!this.db.get("SELECT 1 FROM objects WHERE space=? AND parent=? AND name=?", space, parent, name)) return name;
    // Leave room for the counter without splitting a Unicode surrogate pair.
    const prefix = title.slice(0, 104).replace(/\p{Cs}$/u, "").trimEnd() + " · ";
    const taken = new Set(this.db.all<{ name: string }>(`SELECT name FROM objects WHERE space=? AND parent=?
      AND substr(name,1,length(?))=?`, space, parent, prefix, prefix).map(row => row.name));
    let number = 2;
    while (taken.has(prefix + number + extension)) number++;
    return prefix + number + extension;
  }

  remember(grant: Session, input: unknown) {
    const memory = parse(remember, input);
    const parent = this.db.roots(grant.space).find(folder => folder.name === "memories")?.id;
    requireThat(parent, "UNAVAILABLE");
    // Titles are optional and non-unique. Never use the body as a catalog title.
    const title = memory.name?.replace(/\.md$/i, "").trim() || "无题记忆";
    const name = this.numberedName(grant.space, parent, title, ".md");
    return this.append(grant, { operation_id: memory.operation_id, parent, name, body: memory.body, tags: memory.tags, reason: "" },
      undefined, memory);
  }

  fork(grant: Session, input: unknown, source?: Source) {
    const { trace_id, ...data } = parse(fork, input);
    requireThat(source && trace_id === source.trace_id, "UNAVAILABLE");
    const { origin_node, checksum } = source;
    return this.append(grant, data, { trace_id, origin_node, checksum });
  }

  private append(grant: Session, data: Save, source?: Source, memory?: z.infer<typeof remember>): Saved {
    const { space } = grant;
    const request = memory ?? (source ? { ...data, source } : data);
    return this.record<Saved>(grant, memory ? "remember" : source ? "fork" : "save", request, () => {
      if (memory) {
        validateLinks(this.db, grant, memory.references);
        if (memory.if_current) validateLinks(this.db, grant, memory.if_current, true);
      }
      let links: Links = memory?.references ?? [];
      let bodyVisit: string | null = grant.visitId;
      const revision = id("v");
      let entryId: string, previous: string | null = null;
      let channel: RecordInfo["writer"] = grant.role === "control" ? "control" : "agent";
      let carry: RecordInfo | undefined;
      let question = data.question ?? "", tags = data.tags ?? [];
      if ("entry_id" in data) {
        entryId = data.entry_id;
        const entry = this.object(space, entryId, "entry");
        requireThat(entry.head === data.expected_revision, "CONFLICT");
        previous = entry.head;
        if (data.based_on) {
          const pin = grant.historyStart;
          requireThat(grant.role === "control" || (pin?.entry_id === entryId &&
            pin.head === previous && pin.revision === data.based_on), "DENIED");
          requireThat(data.based_on !== previous, "INVALID");
        }
        const old = this.read(grant, { entry_id: entryId, revision: data.based_on });
        requireThat(grant.role === "control" ||
          (old.head_state !== "disputed" && old.provenance.state !== "disputed"), "DISPUTED");
        question = data.question ?? old.question;
        tags = data.tags ?? old.tags;
        const head = data.based_on ? this.read(grant, { entry_id: entryId }) : old;
        const unchanged = head.body === data.body ? head : old.body === data.body ? old : null;
        if (unchanged) {
          channel = unchanged.provenance.writer;
          bodyVisit = unchanged.origin.body_visit;
        }
        links = (unchanged ?? old).references;
        // A warning survives even a full rewrite. An endorsement applies to exactly one revision.
        const caution = ["disputed", "fiction", "hypothesis"];
        if (caution.includes(old.head_state)) carry = this.recordInfo(previous);
        if ((old.provenance.state === "disputed" && old.head_state !== "disputed") ||
          (!carry && caution.includes(old.provenance.state))) {
          carry = this.recordInfo(old.revision);
        }
        this.db.invalidateSummary(space, entryId);
        this.db.run("UPDATE objects SET head=? WHERE space=? AND id=?", revision, space, entryId);
      } else {
        if (data.on_conflict === "number") {
          data = { ...data, name: this.numberedName(space, data.parent, data.name) };
        }
        this.available(space, data.parent, data.name);
        entryId = id("entry");
        this.db.run("INSERT INTO objects VALUES(?,?,?,?,'entry',?)", entryId, space, data.parent, data.name, revision);
      }
      if (source) this.db.run("INSERT INTO sources VALUES(?,?,?,?)",
        entryId, source.trace_id, source.origin_node, source.checksum);
      this.db.run(`INSERT INTO revisions
        (revision,entry_id,previous,author,created,body,reason,question,tags,checksum)
        VALUES(?,?,?,?,?,?,?,?,?,?)`, revision, entryId, previous, grant.owner, this.now(), data.body,
        data.reason, question, JSON.stringify(tags), digest(data.body));
      if ("based_on" in data && data.based_on) {
        this.db.run("INSERT INTO revision_bases(revision,based_on) VALUES(?,?)", revision, data.based_on);
      }
      this.db.run("INSERT INTO revision_provenance(revision,writer,state,marked_at) VALUES(?,?,?,?)",
        revision, channel, carry?.state ?? "unreviewed", carry?.marked_at ?? null);
      // Each revision stores its own copy of the inherited metadata. Charge the
      // complete revision, while still fingerprinting the client's original request.
      const storedBytes = Buffer.byteLength(JSON.stringify({ ...data, source, question, tags }))
        + recordOrigin(this.db, grant, revision, bodyVisit, links);
      return { objectId: entryId, storedBytes, result: { entry_id: entryId, revision, previous, status: "local" } };
    });
  }

  // A plan is attached to one version for the operator. It is never a revision,
  // a public excerpt, or an input to the next visitor's automatic recall.
  suggest(grant: Session, input: unknown) {
    requireThat(grant.role === "write", "DENIED");
    const data = parse(suggestion, input);
    return this.record(grant, "suggest", data, () => {
      const { entry_id, expected_revision: revision, plan } = data;
      const current = this.read(grant, { entry_id });
      requireThat(current.revision === revision, "CONFLICT");
      requireThat(current.provenance.state === "disputed", "INVALID");
      const total = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM check_suggestions WHERE revision=?", revision);
      requireThat(total && total.n < 8, "LIMIT");
      const key = id("check");
      this.db.run("INSERT INTO check_suggestions VALUES(?,?,?,?)", key, revision, this.now(), plan);
      return { objectId: entry_id, result: { status: "suggested" as const, id: key, entry_id, revision } };
    });
  }

  assess(grant: Session, input: unknown) {
    requireThat(grant.role === "control", "DENIED");
    const data = parse(assessment, input);
    return this.record<Saved>(grant, "assess", data, () => {
      const { entry_id, expected_revision, state, quote, note } = data;
      const current = this.read(grant, { entry_id });
      requireThat(current.revision === expected_revision, "CONFLICT");
      requireThat(!quote || current.body.includes(quote), "INVALID");
      // A mark is a new head. Existing readers and approval previews stay pinned to the old one.
      const revision = id("v"), reason = reasons[state];
      this.db.invalidateSummary(grant.space, entry_id);
      this.db.run("UPDATE objects SET head=? WHERE space=? AND id=?", revision, grant.space, entry_id);
      this.db.run(`INSERT INTO revisions(revision,entry_id,previous,author,created,body,reason,question,tags,checksum)
        SELECT ?,entry_id,revision,?, ?,body,?,question,tags,checksum FROM revisions WHERE entry_id=? AND revision=?`,
        revision, grant.owner, this.now(), reason, entry_id, expected_revision);
      this.db.run("INSERT INTO revision_provenance(revision,writer,state,marked_at,quote,note) VALUES(?,?,?,?,?,?)",
        revision, current.provenance.writer, state, revision, quote ?? null, note || null);
      const storedBytes = Buffer.byteLength(JSON.stringify({ ...data, body: current.body, question: current.question,
        tags: current.tags, reason })) + recordOrigin(this.db, grant, revision, current.origin.body_visit, current.references);
      return { objectId: entry_id, storedBytes, result: { entry_id, revision, previous: expected_revision, status: "local" } };
    });
  }

  private recordInfo(revision: string): RecordInfo {
    return this.db.get<RecordInfo>(`SELECT p.writer,p.state,p.marked_at,m.quote,m.note
      FROM revision_provenance p LEFT JOIN revision_provenance m ON m.revision=p.marked_at
      WHERE p.revision=?`, revision)
      ?? { writer: "legacy", state: "unreviewed", marked_at: null, quote: null, note: null };
  }

  read(grant: Session, input: unknown) {
    const data = parse(read, input);
    const entry = this.object(grant.space, data.entry_id, "entry");
    const row = this.db.get<Revision>(`SELECT entry_id, revision, previous, based_on, created, body, reason, question, tags, checksum
      FROM revisions LEFT JOIN revision_bases USING(revision) WHERE entry_id=? AND revision=?`, entry.id, data.revision ?? entry.head);
    requireThat(row && row.checksum === digest(row.body), "UNAVAILABLE");
    const source = this.db.get<Source>("SELECT trace_id,origin_node,checksum FROM sources WHERE entry_id=?", entry.id);
    const record = this.recordInfo(row.revision);
    const head_state = row.revision === entry.head ? record.state : this.recordInfo(entry.head).state;
    const privateReview = grant.role === "control" ? {
      assessment_note: record.note,
      suggestions: this.db.all<Suggestion>(
        "SELECT id,revision,created,plan FROM check_suggestions WHERE revision=? ORDER BY rowid", row.revision),
    } : {};
    const origin = this.db.get<Origin>("SELECT recorded_visit,body_visit FROM revision_visits WHERE revision=?", row.revision)
      ?? { recorded_visit: null, body_visit: null };
    const references = readLinks(this.db, grant.space, entry.id, row.revision).get(row.revision) ?? [];
    return { ...row, provenance: visibleMark(row, record), origin: { ...origin }, references, head_state, ...privateReview,
      source: source ?? null, name: entry.name, parent: entry.parent, head: entry.head, tags: JSON.parse(row.tags) as string[] };
  }

  markdown(grant: Session, input: unknown) {
    const work = this.read(grant, parse(versionRef, input));
    // Only service-selected keys. Quote user text, preserve line breaks and
    // keep the untrusted body verbatim, including any front matter of its own.
    const quoted = (text: string) => JSON.stringify(text).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
    const header = [
      "---", "format: oscilla-memory-1", "title: " + quoted(work.name),
      "entry_id: " + work.entry_id, "revision: " + work.revision,
      "created: " + JSON.stringify(new Date(work.created).toISOString()),
      "recorded_visit: " + work.origin.recorded_visit, "body_visit: " + work.origin.body_visit,
      "writer: " + work.provenance.writer, "revision_state: " + work.provenance.state,
      ...(work.tags.length ? ["tags: [" + work.tags.map(quoted).join(", ") + "]"] : []),
      ...(work.provenance.state === "checked" && work.provenance.quote
        ? ["checked_quote_only: " + quoted(work.provenance.quote)] : []),
      ...(work.head !== work.revision ? ["current_revision_at_export: " + work.head, "current_state_at_export: " + work.head_state] : []),
      ...(work.previous ? ["previous: " + work.previous] : []),
      ...(work.based_on ? ["based_on: " + work.based_on] : []),
      ...(work.source ? ["public_trace: " + quoted(work.source.trace_id)] : []),
      "references: " + JSON.stringify(work.references), "---", "",
    ].join("\n");
    const day = new Date(work.created).toISOString().slice(0, 10);
    return { filename: "oscilla-memory-" + day + "-" + work.revision.slice(-10) + ".md", text: header + work.body };
  }

  guide(grant: Session, input: unknown) {
    return memoryGuide(this.db, grant, input);
  }

  backlinks(grant: Session, input: unknown) {
    const data = parse(backlinks, input);
    const { entry_id, revision } = data;
    this.object(grant.space, entry_id, "entry");
    requireThat(this.db.get("SELECT 1 FROM revisions WHERE entry_id=? AND revision=?", entry_id, revision), "UNAVAILABLE");
    const page = this.browse(grant, data,
      "o.kind='entry' AND o.head IN (SELECT revision FROM memory_links WHERE source_revision=?)", [revision]);
    if (data.cursor) return page;
    const sources = (readLinks(this.db, grant.space, entry_id, revision).get(revision) ?? []).map(link => {
      if (!link) return null;
      const entry = this.object(grant.space, link.entry_id, "entry");
      return { ...link, name: entry.name, head: entry.head };
    });
    return { ...page, sources };
  }

  mkdir(grant: Session, input: unknown) {
    const data = parse(mkdir, input);
    return this.record(grant, "mkdir", data, () => {
      this.available(grant.space, data.parent, data.name);
      this.checkDepth(grant.space, data.parent);
      const folder = { id: id("dir"), name: data.name, parent: data.parent, head: id("v") };
      this.db.run("INSERT INTO objects VALUES(?,?,?,?,'folder',?)",
        folder.id, grant.space, data.parent, data.name, folder.head);
      return { objectId: folder.id, result: folder };
    });
  }

  private checkDepth(space: string, parent: string, moving?: string) {
    let depth = 0;
    let next: string | null = parent;
    while (next) {
      requireThat(next !== moving && ++depth < 16, "INVALID");
      next = this.object(space, next, "folder").parent;
    }
    if (!moving) return;
    const nested = this.db.get<{ height: number }>(`WITH RECURSIVE tree(id,height) AS (
      SELECT ?,1 UNION ALL SELECT o.id,t.height+1 FROM objects o JOIN tree t ON o.parent=t.id
      WHERE o.kind='folder' AND o.space=?
    ) SELECT max(height) AS height FROM tree`, moving, space);
    requireThat(nested && depth + nested.height <= 16, "INVALID");
  }

  move(grant: Session, input: unknown) {
    const data = parse(move, input);
    return this.record(grant, "move", data, () => {
      const item = this.object(grant.space, data.object_id);
      requireThat(item.parent && item.parent === data.from, "CONFLICT");
      this.available(grant.space, data.parent, item.name);
      if (item.kind === "folder") this.checkDepth(grant.space, data.parent, item.id);
      this.db.run("UPDATE objects SET parent=? WHERE space=? AND id=?", data.parent, grant.space, item.id);
      return { objectId: item.id, result: { id: item.id, parent: data.parent } };
    });
  }

  list(grant: Session, input: unknown) {
    const opts = parse(list, input);
    this.object(grant.space, opts.parent, "folder");
    return this.browse(grant, opts, "o.parent=?", [opts.parent]);
  }

  recent(grant: Session, input: unknown) {
    parse(recent, input);
    // Sequence numbers, unlike wall-clock timestamps, also order same-ms edits.
    const rows = this.db.all<{ id: string; name: string; head: string; question: string }>(
      `SELECT o.id,o.name,o.head,r.question
      FROM objects o JOIN revisions r ON r.revision=o.head AND r.entry_id=o.id
      WHERE o.space=? AND o.kind='entry' ORDER BY r.seq DESC LIMIT 8`, grant.space);
    return { items: rows.map(({ id, name, head, question }) => ({ id, name, head, has_question: !!question.trim() })) };
  }

  find(grant: Session, input: unknown) {
    const opts = parse(find, input);
    const text = opts.query;
    return this.browse(grant, opts, `o.kind='entry' AND (o.id=? OR
      instr(lower(o.name),lower(?)) OR instr(lower(r.body),lower(?))
      OR EXISTS (SELECT 1 FROM json_each(r.tags) WHERE instr(lower(value),lower(?)))
      OR instr(lower(r.question),lower(?)))`, Array(5).fill(text));
  }

  disputed(grant: Session, input: unknown) {
    requireThat(grant.role === "control", "DENIED");
    return this.browse(grant, parse(disputes, input), "o.kind='entry' AND p.state='disputed'", []);
  }

  private browse(grant: Session, { limit, cursor }: {limit: number; cursor?: string}, filter: string, args: string[]) {
    const { after, seal } = pagination(grant, JSON.stringify([filter, args]), cursor);
    const summary = grant.role === "control"
      ? ",(SELECT COUNT(*) FROM check_suggestions s WHERE s.revision=o.head) AS suggestion_count" : "";
    const rows = this.db.all<Omit<ObjectRow, "space"> & {
      created: number | null; state: RecordInfo["state"] | null; suggestion_count?: number;
    }>(
      `SELECT o.id,o.parent,o.name,o.kind,o.head,r.created,
        CASE WHEN o.kind='entry' THEN coalesce(p.state,'unreviewed') END AS state${summary} FROM objects o
      LEFT JOIN revisions r ON r.revision=o.head LEFT JOIN revision_provenance p ON p.revision=r.revision
      WHERE o.space=? AND o.id>? AND ${filter}
      ORDER BY o.id LIMIT ?`, grant.space, after, ...args, limit + 1);
    return { items: rows.slice(0, limit), next: rows.length > limit ? seal(rows[limit-1].id) : null };
  }

  erase(grant: Session, input: unknown) {
    const { id, head } = parse(z.strictObject({ id: ref, head: ref }), input);
    const item = this.object(grant.space, id);
    requireThat(item.parent && item.head === head, "CONFLICT");
    requireThat(!this.db.get("SELECT 1 FROM objects WHERE parent=? LIMIT 1", id), "CONFLICT");
    this.db.erase(grant.space, item.id);
    return item.id;
  }

  exportSpace(grant: Session, entryId: string | null) {
    const { name } = this.db.space(grant.owner, grant.space);
    if (entryId) this.object(grant.space, entryId, "entry");
    const objects = this.db.all(`SELECT id,name,kind,CASE WHEN ? IS NULL THEN parent ELSE NULL END AS parent,head
      FROM objects WHERE space=? AND (? IS NULL OR id=?)`, entryId, grant.space, entryId, entryId);
    const versions = this.db.all<Revision & Omit<RecordInfo, "note"> & Origin>(`SELECT r.entry_id,r.revision,previous,b.based_on,created,body,reason,question,tags,checksum,
      coalesce(p.writer,'legacy') AS writer,coalesce(p.state,'unreviewed') AS state,p.marked_at,m.quote,
      v.recorded_visit,v.body_visit
      FROM revisions r JOIN objects o ON r.entry_id=o.id LEFT JOIN revision_provenance p ON p.revision=r.revision
      LEFT JOIN revision_visits v ON v.revision=r.revision
      LEFT JOIN revision_bases b ON b.revision=r.revision
      LEFT JOIN revision_provenance m ON m.revision=p.marked_at WHERE o.space=? AND (? IS NULL OR o.id=?)
      ORDER BY seq`, grant.space, entryId, entryId);
    const sources = this.db.all("SELECT s.* FROM sources s JOIN objects o ON o.id=s.entry_id WHERE o.space=? AND (? IS NULL OR o.id=?)", grant.space, entryId, entryId);
    const suggestions = this.db.all<Suggestion>(`SELECT s.id,s.revision,s.created,s.plan FROM check_suggestions s
      JOIN revisions r ON s.revision=r.revision JOIN objects o ON o.id=r.entry_id
      WHERE o.space=? AND (? IS NULL OR o.id=?) ORDER BY s.rowid`, grant.space, entryId, entryId);
    const links = readLinks(this.db, grant.space, entryId);
    return { format: "oscilla-habitat-export-1", ...(entryId ? {} : { name }), objects, sources, suggestions,
      versions: versions.map(({ writer, state, marked_at, quote, recorded_visit, body_visit, ...v }) => ({ ...v, tags: JSON.parse(v.tags),
        origin: { recorded_visit, body_visit }, references: links.get(v.revision) ?? [],
        provenance: visibleMark(v, { writer, state, marked_at, quote }) })) };
  }

  history(grant: Session, input: unknown) {
    const data = parse(history, input);
    const entry = this.object(grant.space, data.entry_id, "entry");
    const { after, seal } = pagination(grant, "history/" + entry.id, data.cursor);
    const summary = grant.role === "control"
      ? ",(SELECT COUNT(*) FROM check_suggestions s WHERE s.revision=r.revision) AS suggestion_count" : "";
    const items = this.db.all<Pick<Revision, "revision" | "previous" | "created" | "reason" | "based_on">
      & Pick<RecordInfo, "writer" | "state"> & { suggestion_count?: number }>(
      `SELECT r.revision,previous,b.based_on,created,reason,coalesce(p.writer,'legacy') AS writer,coalesce(p.state,'unreviewed') AS state${summary}
      FROM revisions r LEFT JOIN revision_provenance p ON p.revision=r.revision
      LEFT JOIN revision_bases b ON b.revision=r.revision WHERE entry_id=?
        AND (?='' OR seq < (SELECT seq FROM revisions WHERE entry_id=? AND revision=?))
        ORDER BY seq DESC LIMIT ?`, entry.id, after, entry.id, after, data.limit + 1);
    return { items: items.slice(0, data.limit), next: items.length > data.limit ? seal(items[data.limit-1].revision) : null };
  }
}
