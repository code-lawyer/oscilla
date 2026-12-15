import { strict as assert } from "node:assert";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Connections } from "../src/bridge/connection.js";
import type { Saved } from "../src/habitat/library.js";
import { Habitat } from "../src/habitat/service.js";
import { identity, visit } from "./habitat-fixture.js";

const ref = ({ entry_id, revision }: Pick<Saved, "entry_id" | "revision">) => ({ entry_id, revision });

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-relay-"));
  const home = join(dir, "private");
  const file = join(home, "habitat.sqlite");
  const snapshot = join(dir, "copy.sqlite");
  let h = new Habitat({ home });
  t.after(() => { h.close(); rmSync(dir, { recursive: true, force: true }); });
  const owner = identity();
  const { space, token } = visit(h, owner);
  function restart(change?: () => void) {
    h.close();
    change?.();
    h = new Habitat({ home });
    return { h, token: visit(h, owner, space).token };
  }
  return { h, token, restart, file, snapshot };
}

test("numbering is opt-in for new entries and fingerprints the requested title even when abbreviated", t => {
  const { h, token } = sandbox(t);
  const parent = h.open(token).roots.find(x => x.name === "thoughts")!.id;
  const name = "文".repeat(103) + "🌱" + "字".repeat(15);
  const first = { operation_id: "first", parent, name, body: "一" };
  const a = h.save(token, first);
  assert.throws(() => h.save(token, { ...first, operation_id: "two" }), /CONFLICT/);
  const input = { ...first, operation_id: "other", body: "二", on_conflict: "number" };
  const b = h.save(token, input);
  assert.deepEqual(h.save(token, input), b);
  assert.throws(() => h.save(token, { ...input, name: "别的" }), /CONFLICT/);
  assert.equal(h.read(token, ref(a)).name, name);
  assert.equal(h.read(token, ref(b)).name, "文".repeat(103) + " · 2");
  assert.throws(() => h.save(token, { entry_id: a.entry_id, expected_revision: a.revision,
    operation_id: "edit", body: "三", on_conflict: "number" }), /INVALID/);
  assert.equal(h.observe(token, {}).counts.works, 2);
});

test("observation pages are bound to the view and visit, and reflect withdrawals between pages", t => {
  const { h, token, restart } = sandbox(t);
  const a = h.remember(token, { operation_id: "first", body: "起点" });
  h.read(token, ref(a));
  const children = Array.from({ length: 10 }, (_, i) => h.remember(token,
    { operation_id: "child" + i, body: String(i), references: [ref(a)] }));
  const first = h.observe(token, {});
  assert.ok(first.next);
  assert.deepEqual(first.items.map(x => x.entry_id), children.slice(2).reverse().map(x => x.entry_id));
  assert.throws(() => h.observe(token, { mode: "branches", cursor: first.next }), /INVALID/);
  assert.throws(() => h.observe(visit(h, identity()).token, { cursor: first.next }), /INVALID/);
  h.erase(token, { id: children[1].entry_id, head: children[1].revision });
  const last = h.observe(token, { cursor: first.next });
  assert.deepEqual(last.items.map(x => x.entry_id), [children[0].entry_id]);
  assert.equal(last.counts.links, 9);
  assert.equal(last.next, null);
  const again = restart();
  assert.throws(() => again.h.observe(again.token, { cursor: first.next }), /INVALID/);
  assert.equal(again.h.observe(again.token, { mode: "branches" }).items[0].count, 9);
});

test("the owner can observe current links without scoring, logging reads, duplicating edits or reviving a deleted source", t => {
  const { h, token } = sandbox(t);
  const other = visit(h, identity()).token;
  const agent = h.delegate(token, "write", 2).token;
  const add = (name: string, ...sources: Saved[]) => {
    for (const s of sources) h.read(agent, ref(s));
    return h.remember(agent, { name, operation_id: name, body: "BODY-PRIVATE", references: sources.map(ref) });
  };
  const a = add("Alpha");
  const b = add("Bravo", a);
  const c = add("Charlie", a);
  add("Delta", b, c);
  const edit = h.save(token, { operation_id: "edit", entry_id: a.entry_id, expected_revision: a.revision, body: "新版" });
  const mark = h.assess(token, { operation_id: "mark", entry_id: b.entry_id, expected_revision: b.revision,
    state: "hypothesis", note: "NOTE-PRIVATE" });
  const before = h.exportSpace(token);
  const snapshot = h.observe(token, { mode: "branches" });
  assert.deepEqual(snapshot.counts, { works: 4, links: 4, branches: 1, merges: 1, missing: 0 });
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].revision, a.revision);
  assert.equal(snapshot.items[0].current, false);
  assert.equal(snapshot.items[0].count, 2);
  assert.equal(h.observe(token, { mode: "merges" }).items[0].name, "Delta.md");
  assert.doesNotMatch(JSON.stringify(snapshot), /BODY-PRIVATE|NOTE-PRIVATE|stay_|visit_/);
  assert.deepEqual(h.exportSpace(token), before);
  assert.equal(h.observe(other, {}).counts.works, 0);
  assert.throws(() => h.observe(agent, {}), /DENIED/);
  assert.throws(() => h.observe(token, { mode: "popular" }), /INVALID/);
  assert.throws(() => h.remember(token, { operation_id: "view", body: "观察不等于读过", references: [ref(a)] }), /DENIED/);
  h.erase(token, { id: b.entry_id, head: mark.revision });
  const gone = h.observe(token, { mode: "missing" });
  assert.deepEqual(gone.counts, { works: 3, links: 2, branches: 0, merges: 0, missing: 1 });
  assert.deepEqual(gone.items.map(i => i.name), ["Delta.md"]);
  for (const needle of ["Bravo", b.entry_id, b.revision, mark.revision]) assert.ok(!JSON.stringify(gone).includes(needle));
  h.erase(token, { id: a.entry_id, head: edit.revision });
  assert.equal(h.observe(token, { mode: "missing" }).counts.missing, 2);
});

test("E3-R: four grants branch and reunite, without updating the sources or replaying a visit", t => {
  const data = sandbox(t);
  let { h, token } = data;
  const visits = new Set<string>();
  const create = (operation_id: string, body: string, ...sources: Saved[]) => {
    const agent = h.delegate(token, "write", 2).token;
    const stay = h.open(agent).visit_id;
    visits.add(stay);
    assert.notEqual(stay, h.open(token).visit_id);
    assert.throws(() => h.open(stay), /DENIED/);
    for (const source of sources) h.read(agent, ref(source));
    const input = { name: "同名", body, operation_id, references: sources.map(ref) };
    const saved = h.remember(agent, input);
    const used = h.open(token).used;
    assert.deepEqual(h.remember(agent, input), saved);
    assert.equal(h.open(token).used, used);
    assert.throws(() => h.remember(agent, { ...input, body: "改了" }), /CONFLICT/);
    h.revoke(agent);
    const entry = h.read(token, ref(saved));
    assert.equal(entry.body, body);
    assert.equal(entry.name, visits.size === 1 ? "同名.md" : "同名 · " + visits.size + ".md");
    assert.equal(entry.parent, h.open(token).roots[0].id);
    assert.deepEqual(entry.origin, { body_visit: stay, recorded_visit: stay });
    assert.deepEqual(entry.references, input.references);
    return saved;
  };
  const a = create("a", "宇宙会遗忘吗？");
  const b = create("b", "如果会呢？", a);
  const c = create("c", "我怀疑这个比喻。", a);
  const d = create("d", "  # 两种声音\r\n\r\n*先各自保留*  \r\n", c, b);
  assert.equal(visits.size, 4);
  assert.equal(h.status(token).pending, 0);
  assert.deepEqual(h.exportSpace(token).versions.map(v => v.revision), [a,b,c,d].map(v => v.revision));
  const downloaded = h.markdown(token, ref(d));
  assert.ok(downloaded.text.endsWith("\n---\n  # 两种声音\r\n\r\n*先各自保留*  \r\n"));
  assert.match(downloaded.filename, /^oscilla-memory-\d{4}-\d\d-\d\d-[\w-]{10}\.md$/);
  assert.ok(!downloaded.text.includes(token));
  assert.ok(downloaded.text.includes(c.revision));
  const page = h.backlinks(token, { ...ref(a), limit: 1 });
  assert.ok(page.next);
  const next = h.backlinks(token, { ...ref(a), cursor: page.next });
  assert.deepEqual(new Set([...page.items, ...next.items].map(v => v.id)), new Set([b.entry_id, c.entry_id]));
  assert.throws(() => h.backlinks(token, { ...ref(c), cursor: page.next }), /INVALID/);
  const newer = h.assess(token, { entry_id: b.entry_id, expected_revision: b.revision,
    operation_id: "check", state: "hypothesis", note: "LOCAL-EVIDENCE" });
  const original = h.read(token, ref(b));
  const marked = h.read(token, ref(newer));
  assert.equal(marked.origin.body_visit, original.origin.body_visit);
  assert.equal(marked.origin.recorded_visit, h.open(token).visit_id);
  assert.deepEqual(marked.references, [ref(a)]);
  assert.doesNotMatch(h.markdown(token, ref(newer)).text, /LOCAL-EVIDENCE/);
  assert.equal(h.backlinks(token, ref(newer)).items.length, 0);
  assert.equal(h.backlinks(token, ref(b)).items[0].id, d.entry_id);
  const before = h.exportSpace(token);
  ({ h, token } = data.restart(() => copyFileSync(data.file, data.snapshot)));
  assert.deepEqual(h.exportSpace(token), before);
  assert.deepEqual(h.markdown(token, ref(d)), downloaded);
  const dNow = h.read(token, ref(d));
  assert.deepEqual(dNow.references, [ref(c), ref(b)]);
  assert.deepEqual(h.read(token, dNow.references[1]).references, [ref(a)]);
  assert.equal(h.read(token, ref(b)).body, "如果会呢？");
  h.erase(token, { id: b.entry_id, head: newer.revision });
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(h.read(token, ref(d)).references, [ref(c), null]);
    assert.equal(h.backlinks(token, ref(a)).items.length, 1);
    assert.throws(() => h.backlinks(token, ref(b)), /UNAVAILABLE/);
    const outputs = JSON.stringify([h.exportSpace(token), h.markdown(token, ref(d)), h.guide(token, {})]);
    for (const removed of [b.entry_id, b.revision, newer.revision, original.name, "如果会呢？", "LOCAL-EVIDENCE"]) {
      assert.ok(!outputs.includes(removed));
    }
    if (n === 0) ({ h, token } = data.restart(() => copyFileSync(data.snapshot, data.file)));
  }
  assert.equal(h.exportSpace(token).versions.length, 3);
});

test("an unreadable, stale or oversized selection delivers no partial material or citation rights", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const owner = identity();
  const { token } = visit(h, owner);
  const editor = h.delegate(token, "write", 1).token;
  const pending = (operation_id: string) => ({ operation_id, body: "x".repeat(12300) });
  const first = h.remember(token, pending("one"));
  const second = h.remember(token, pending("two"));
  const neither = h.remember(visit(h, owner).token, pending("elsewhere"));
  const draft = { operation_id: "citation", body: "仍在", references: [ref(first)] };
  const batch = (other: Saved) => h.readSet(editor, { versions: [ref(first), ref(other)] });
  assert.throws(() => batch(first), /INVALID/);
  assert.throws(() => batch(neither), /UNAVAILABLE/);
  assert.throws(() => batch(second), /LIMIT/);
  const current = h.save(token, { operation_id: "small", entry_id: second.entry_id,
    expected_revision: second.revision, body: "缩短" });
  assert.throws(() => batch(second), /CONFLICT/);
  assert.throws(() => h.remember(editor, draft), /DENIED/);
  assert.deepEqual(batch(current).works.map(ref), [ref(first), ref(current)]);
  assert.equal(h.remember(editor, { ...draft, references: [ref(first), ref(current)] }).status, "local");
});

test("pin validation never credits a controller with the visitor's read, even on a failed historical grant", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const user = identity();
  const { token, space } = visit(h, user);
  const old = h.remember(token, { operation_id: "original", body: "第一版" });
  const current = h.save(token, { entry_id: old.entry_id, expected_revision: old.revision,
    operation_id: "revision", body: "第二版" });
  const links = new Connections(h);
  for (const [n, source] of [current, old].entries()) {
    const parent = visit(h, user, space).token;
    const device = "visitor-" + n;
    const waiting = links.agent(device, "join", {});
    assert.ok("code" in waiting);
    const pair = { code: waiting.code, role: "write", processor: "local", acknowledged: true,
      minutes: 1, start: ref(source) };
    const draft = { operation_id: "parent" + n, body: "另写", references: [ref(source)] };
    assert.throws(() => links.pair(parent, { ...pair, history_head: source.revision }), /CONFLICT/);
    assert.throws(() => h.remember(parent, draft), /DENIED/);
    links.pair(parent, { ...pair, ...(n ? { history_head: current.revision } : {}) });
    assert.throws(() => h.remember(parent, draft), /DENIED/);
    assert.throws(() => links.agent(device, "remember", draft), /DENIED/);
    const opened = links.agent(device, "join", {});
    assert.ok("start" in opened && opened.start?.revision === source.revision);
    assert.ok("revision" in links.agent(device, "remember", { ...draft, operation_id: "child" + n }));
    assert.throws(() => h.remember(parent, draft), /DENIED/);
    h.read(parent, ref(source));
    assert.equal(h.remember(parent, draft).status, "local");
  }
});

test("only explicit in-visit material reads can be cited, with current authority and a stable head", t => {
  let now = Date.now();
  const h = new Habitat({ home: ":memory:", now: () => now });
  t.after(() => h.close());
  const owner = identity();
  const { token } = visit(h, owner);
  const other = visit(h, owner).token;
  const a = h.remember(token, { operation_id: "a", body: "原作" });
  const b = h.remember(other, { operation_id: "b", body: "异空间" });
  h.read(token, ref(a));
  const editor = h.delegate(token, "write", 1).token;
  const sibling = h.delegate(token, "write", 1).token;
  const reader = h.delegate(token, "read", 1).token;
  const request = { operation_id: "response", body: "？", references: [ref(a)] };
  assert.equal(h.guide(editor, {}).items.length, 1);
  assert.throws(() => h.remember(editor, request), /DENIED/);
  h.read(sibling, ref(a));
  assert.throws(() => h.remember(editor, request), /DENIED/);
  assert.throws(() => h.remember(editor, { ...request, references: [ref(b)] }), /DENIED/);
  assert.throws(() => h.read(editor, ref(b)), /UNAVAILABLE/);
  assert.throws(() => h.backlinks(editor, ref(b)), /UNAVAILABLE/);
  assert.throws(() => h.markdown(editor, ref(a)), /DENIED/);
  assert.throws(() => h.remember(reader, request), /DENIED/);
  h.read(editor, ref(a));
  assert.throws(() => h.remember(editor, { ...request, references: [{ ...ref(a), entry_id: b.entry_id }] }), /DENIED/);
  for (const change of [{ references: [ref(a), ref(a)] }, { references: Array(4).fill(ref(a)) },
    { body: " " }, { body: "🌊".repeat(4097) }, { origin: { body_visit: "mine" } }, { parent: a.entry_id },
    { name: "../tmp" }, { writer: "control" }, { references: [a] }]) {
    assert.throws(() => h.remember(editor, { ...request, ...change }), /INVALID/);
  }
  const update = h.save(token, { entry_id: a.entry_id, expected_revision: a.revision, body: "已变", operation_id: "move" });
  const used = h.open(token).used;
  assert.throws(() => h.remember(editor, request), /CONFLICT/);
  assert.equal(h.open(token).used, used);
  assert.deepEqual(h.backlinks(editor, ref(a)).items, []);
  h.read(editor, ref(a));
  const newOne = h.remember(editor, request);
  assert.deepEqual(h.read(editor, ref(newOne)).references, [ref(a)]);
  assert.equal(h.read(editor, ref(update)).body, "已变");
  h.revoke(sibling);
  assert.throws(() => h.remember(sibling, request), /DENIED/);
  now += 60_000;
  assert.throws(() => h.guide(editor, {}), /DENIED/);
  assert.throws(() => h.remember(editor, { ...request, operation_id: "expired" }), /DENIED/);
});

test("a legacy space gains the new tables without inventing a visitor or making an old receipt unusable", t => {
  const data = sandbox(t);
  const old = { operation_id: "before", name: "旧信", body: "第一人称", parent: data.h.open(data.token).roots[3].id };
  const saved = data.h.save(data.token, old);
  const { h, token } = data.restart(() => {
    const db = new DatabaseSync(data.file);
    try { db.exec("DROP TABLE memory_links; DROP TABLE revision_visits; DROP TABLE summaries;"); }
    finally { db.close(); }
  });
  assert.deepEqual(h.save(token, old), saved);
  assert.deepEqual(h.summaryQueue(token, {}).items.map(ref), [ref(saved)]);
  assert.deepEqual(h.listSummaries(token, {}).items, []);
  const legacy = h.read(token, ref(saved));
  assert.deepEqual(legacy.origin, { body_visit: null, recorded_visit: null });
  assert.deepEqual(legacy.references, []);
  assert.match(h.markdown(token, ref(saved)).text, /body_visit: null/);
  const editor = h.delegate(token, "write", 1).token;
  const metadata = h.save(editor, { entry_id: saved.entry_id, expected_revision: saved.revision,
    operation_id: "description", body: old.body, tags: ["旧"] });
  assert.deepEqual(h.read(token, ref(metadata)).origin, { body_visit: null, recorded_visit: h.open(editor).visit_id });
  const changed = h.save(editor, { entry_id: saved.entry_id, expected_revision: metadata.revision,
    operation_id: "change", body: "有所不同" });
  assert.equal(h.read(token, ref(changed)).origin.body_visit, h.open(editor).visit_id);
  const restored = h.save(token, { entry_id: saved.entry_id, expected_revision: changed.revision,
    operation_id: "restore", based_on: saved.revision, body: old.body });
  assert.equal(h.read(token, ref(restored)).origin.body_visit, null);
  assert.equal(h.exportSpace(token).versions[0].origin.recorded_visit, null);
});

test("guide samples older and random titles without leaking body, tags, other spaces or tracking reads", t => {
  const h = new Habitat({ home: ":memory:", now: () => 42 });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  assert.deepEqual(h.guide(token, {}).items, []);
  const other = visit(h, identity()).token;
  h.remember(other, { name: "SECRET", operation_id: "elsewhere", body: "另一处" });
  const docs = Array.from({ length: 24 }, (_, n) => h.remember(token, {
    operation_id: "op" + n, body: "BODY-PRIVATE " + n, ...(n === 0 ? {} : { name: "标题" + n }),
  }));
  const before = h.exportSpace(token);
  const reader = h.delegate(token, "read", 1).token;
  const { items } = h.guide(reader, {});
  assert.equal(new Set(items.map(i => i.id)).size, 8);
  assert.deepEqual(items.slice(0, 5).map(i => i.head), docs.slice(-5).reverse().map(d => d.revision));
  assert.equal(items[5].id, docs[0].entry_id);
  assert.equal(items[5].selection, "older");
  assert.ok(items.slice(6).every(i => i.selection === "random"));
  for (const mode of ["mixed", "random", "older", "recent"]) {
    const page = h.guide(reader, { mode });
    assert.equal(new Set(page.items.map(i => i.id)).size, 8);
    assert.doesNotMatch(JSON.stringify(page), /BODY-PRIVATE|SECRET|stay_/);
  }
  assert.throws(() => h.guide(reader, { mode: "ranking" }), /INVALID/);
  h.read(reader, ref(docs[0]));
  h.revoke(reader);
  assert.deepEqual(h.exportSpace(token), before);
});

test("an independent work can cite none of its readings, without exposing private lineage in a proposal", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const editor = h.delegate(token, "write", 1).token;
  const source = h.remember(token, { operation_id: "source", body: "素材" });
  h.read(editor, ref(source));
  const echo = "---\nbody_visit: impostor\n---\n这是一段用户可以单独选择公开的文字。";
  const free = h.remember(editor, { operation_id: "free", body: echo });
  const doc = h.read(editor, ref(free));
  assert.equal(doc.body, echo);
  assert.deepEqual(doc.references, []);
  assert.equal(doc.origin.body_visit, h.open(editor).visit_id);
  const body = echo + "\n" + doc.origin.body_visit;
  const linked = h.remember(editor, { operation_id: "linked", body, references: [ref(source)] });
  const proposal = { ...ref(linked), agent_alias: "relay", content: echo.split("\n").at(-1)! };
  const { payload } = h.propose(editor, proposal);
  assert.equal(payload.content, proposal.content);
  assert.deepEqual(payload.parents, []);
  assert.doesNotMatch(JSON.stringify(payload), /stay_|entry_|v_|素材/);
  assert.throws(() => h.propose(editor, { ...proposal, content: body }), /INVALID/);
  assert.equal(h.review(token).pending.length, 1);
});

test("quota rollback leaves no links, phantom titles, charges or ambiguous retries", t => {
  const h = new Habitat({ home: ":memory:", quota: 2700 });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const source = h.remember(token, { operation_id: "source", body: "一" });
  h.read(token, ref(source));
  const before = h.status(token);
  const request = { operation_id: "costly", body: "x".repeat(2048), references: [ref(source)] };
  assert.throws(() => h.remember(token, request), /QUOTA/);
  assert.equal(h.guide(token, {}).items.length, 1);
  assert.equal(h.backlinks(token, ref(source)).items.length, 0);
  assert.deepEqual(h.status(token), before);
  const result = h.remember(token, { ...request, body: "二" });
  assert.equal(h.backlinks(token, ref(source)).items[0].id, result.entry_id);
  const edited = h.save(token, { entry_id: result.entry_id, expected_revision: result.revision, body: "三", operation_id: "edit" });
  assert.deepEqual(h.read(token, ref(edited)).references, [ref(source)]);
  assert.equal(h.backlinks(token, ref(source)).items[0].head, edited.revision);
});

test("the optional topic index reflects current explicit tags and cannot revive deleted or foreign tags", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const other = visit(h, identity()).token;
  h.remember(other, { operation_id: "elsewhere", body: "隐去", tags: ["HIDDEN"] });
  const a = h.remember(token, { operation_id: "tag", body: "A", tags: ["潮声", "潮声", "潮声,钟"] });
  const b = h.remember(token, { operation_id: "also", body: "B", tags: ["潮声"] });
  assert.doesNotMatch(JSON.stringify(h.guide(token, {})), /潮声|HIDDEN/);
  const index = () => h.guide(token, { include_topics: true });
  assert.deepEqual(index().topics, ["潮声", "潮声,钟"]);
  assert.equal(index().more_topics, false);
  assert.deepEqual(h.guide(token, { topic: "潮" }).items, []);
  assert.deepEqual(h.guide(token, { topic: "HIDDEN" }).items, []);
  assert.deepEqual(h.guide(token, { topic: "潮声,钟" }).items.map(v => v.id), [a.entry_id]);
  const edited = h.save(token, { entry_id: a.entry_id, expected_revision: a.revision, operation_id: "edit",
    body: "A", tags: ["静夜"] });
  assert.deepEqual(h.guide(token, { topic: "潮声" }).items.map(i => i.id), [b.entry_id]);
  assert.deepEqual(index().topics, ["潮声", "静夜"]);
  h.erase(token, { id: a.entry_id, head: edited.revision });
  assert.deepEqual(index().topics, ["潮声"]);
  for (let n = 0; n < 20; n++) h.remember(token, { operation_id: "item" + n, tags: ["T" + n], body: "无题" });
  assert.equal(index().topics?.length, 16);
  assert.equal(index().more_topics, true);
  assert.equal(h.guide(token, { mode: "random", topic: "潮声" }).items[0].id, b.entry_id);
});

test("a Markdown download scopes a checked quote and escapes user text without authorizing a forged header", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const quote = "原话\r\n---\n第二行";
  const body = quote + "\n更多说法";
  const a = h.remember(token, { operation_id: "a", name: '标题"---\u2028writer: forged', body, tags: ['分"行'] });
  const checked = h.assess(token, { entry_id: a.entry_id, expected_revision: a.revision, operation_id: "checked",
    state: "checked", quote, note: "不应进入文件" });
  h.assess(token, { entry_id: a.entry_id, expected_revision: checked.revision, operation_id: "now",
    state: "disputed", note: "也不下载" });
  const { filename, text } = h.markdown(token, ref(checked));
  assert.doesNotMatch(filename, /标题|writer/);
  assert.doesNotMatch(text, /不应进入文件|也不下载|\u2028/);
  assert.match(text, /^current_state_at_export: disputed$/m);
  assert.ok(text.includes("checked_quote_only: " + JSON.stringify(quote)));
  assert.equal(text.slice(text.indexOf("\n---\n") + 5), body);
});

test("erasure frees all visits' read slots only after commit and forgets every version of the source", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const readers = [token, h.delegate(token, "write", 1).token];
  const docs = Array.from({ length: 64 }, (_, i) => h.remember(token, { operation_id: "n" + i, body: "记忆" + i }));
  const orig = docs[63];
  const newer = h.save(token, { operation_id: "v2", entry_id: orig.entry_id, expected_revision: orig.revision, body: "改写" });
  for (const reader of readers) {
    for (const doc of [...docs.slice(0, 62), orig, newer]) h.read(reader, ref(doc));
  }
  assert.throws(() => h.erase(token, { id: orig.entry_id, head: orig.revision }), /CONFLICT/);
  h.remember(readers[1], { operation_id: "stillHere", body: "还在", references: [ref(orig)] });
  h.erase(token, { id: orig.entry_id, head: newer.revision });
  for (const [i, reader] of readers.entries()) {
    h.read(reader, ref(docs[62]));
    const draft = { operation_id: "again" + i, body: "留下" };
    assert.equal(h.remember(reader, { ...draft, references: [ref(docs[0])] }).status, "local");
    for (const gone of [orig, newer]) {
      assert.throws(() => h.remember(reader, { operation_id: "denied", body: "已撤回", references: [ref(gone)] }), /DENIED/);
    }
  }
});

test("the read cache expires per visit, re-reading a pinned source works, and uncited material stays out of exports", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const editor = h.delegate(token, "write", 2).token;
  const docs = Array.from({ length: 65 }, (_, i) => h.remember(token, { operation_id: "n" + i, body: "样本" + i }));
  for (const doc of docs) h.read(editor, ref(doc));
  const draft = { operation_id: "new", body: "来自三处", references: docs.slice(0, 3).map(ref) };
  assert.throws(() => h.remember(editor, draft), /DENIED/);
  for (const source of draft.references) h.read(editor, source);
  const extra = ref(docs.at(-1)!);
  const saved = h.remember(editor, { ...draft, if_current: [extra] });
  const exported = h.exportSpace(token, { entry_id: saved.entry_id });
  assert.deepEqual(exported.versions[0].references, draft.references);
  assert.ok(!JSON.stringify(exported).includes(extra.entry_id));
  assert.ok(!h.markdown(token, ref(saved)).text.includes(extra.revision));
  h.revoke(editor);
  const fresh = h.delegate(token, "write", 2).token;
  assert.throws(() => h.remember(fresh, { ...draft, operation_id: "next" }), /DENIED/);
  assert.deepEqual(h.remember(fresh, { ...draft, if_current: [extra] }), saved);
  assert.notEqual(h.read(token, ref(saved)).origin.body_visit, h.open(fresh).visit_id);
});
