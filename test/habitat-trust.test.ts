import { strict as assert } from "node:assert";
import { test, type TestContext } from "node:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Habitat } from "../src/habitat/service.js";
import { identity, visit } from "./habitat-fixture.js";

function setup(t: TestContext, quota?: number) {
  const h = new Habitat({ home: ":memory:", quota });
  t.after(() => h.close());
  const owner = identity();
  const { token, space } = visit(h, owner);
  const agent = h.delegate(token, "write", 5).token;
  const reader = h.delegate(token, "read", 5).token;
  const parent = h.open(token).roots[0].id;
  return { h, token, owner, agent, reader, parent, space };
}

const claim = "旧纸张让误读率下降了 37%。";
const body = "展板换纸的构想。\n\n" + claim;
const title = "展板记录";

test("a metadata-only historical continuation cannot take the current writer's credit", t => {
  const { h, token, agent, parent } = setup(t);
  const base = h.save(agent, { name: title, body: "A", parent, operation_id: "draft" });
  const { entry_id } = base;
  const current = h.save(token, { entry_id, expected_revision: base.revision, body: "B", operation_id: "change" });
  const pin = { entry_id, revision: base.revision, head: current.revision };
  const writer = h.delegate(token, "write", 2, pin).token;
  const same = h.save(writer, { entry_id, expected_revision: current.revision, based_on: base.revision,
    operation_id: "tags", body: "B", tags: ["补充"] });
  assert.equal(h.read(token, { entry_id }).provenance.writer, "control");
  h.save(token, { entry_id, expected_revision: same.revision, based_on: base.revision, operation_id: "restore", body: "A" });
  assert.equal(h.read(token, { entry_id }).provenance.writer, "agent");
});

test("a historical continuation keeps the latest dispute, and never grants an agent a disputed start", t => {
  const { h, token, parent } = setup(t);
  const { entry_id, revision } = h.save(token, { name: title, body, parent, operation_id: "draft" });
  const first = h.assess(token, { entry_id, expected_revision: revision, state: "disputed", note: "初次核对", operation_id: "one" });
  const latest = h.assess(token, { entry_id, expected_revision: first.revision,
    state: "disputed", note: "当前依据", operation_id: "two" });
  const pin = { entry_id, revision, head: latest.revision };
  assert.throws(() => h.delegate(token, "write", 2, pin), /DISPUTED/);
  h.save(token, { entry_id, expected_revision: latest.revision, based_on: first.revision,
    body: "先回到旧稿", operation_id: "again" });
  const changed = h.read(token, { entry_id });
  assert.equal(changed.provenance.state, "disputed");
  assert.equal(changed.assessment_note, "当前依据");
  const cleared = h.assess(token, { entry_id, expected_revision: changed.revision,
    state: "unreviewed", note: "", operation_id: "clear" });
  assert.throws(() => h.delegate(token, "write", 2, { ...pin, head: cleared.revision, revision: first.revision }), /DISPUTED/);
  h.save(token, { entry_id, expected_revision: cleared.revision, based_on: first.revision,
    body: "再次核对", operation_id: "restore" });
  assert.equal(h.read(token, { entry_id }).provenance.state, "disputed");
});

test("provenance comes from the authorized writing channel, not a note, tags or a model claim", t => {
  const { h, token, agent, reader, parent } = setup(t);
  const input = { name: title, body, parent, reason: "经人类核验", tags: ["已证实"], operation_id: "draft" };
  assert.throws(() => h.save(agent, { ...input, provenance: { state: "checked" } }), /INVALID/);
  const { entry_id, revision } = h.save(agent, input);
  assert.deepEqual(h.read(token, { entry_id }).provenance,
    { writer: "agent", state: "unreviewed", marked_here: false, quote: null });
  const next = h.save(token, { entry_id, expected_revision: revision, body: "尚无测试数据。", operation_id: "edit" });
  assert.equal(h.read(reader, { entry_id, revision }).provenance.writer, "agent");
  const current = h.read(agent, { entry_id, revision: next.revision });
  assert.equal(current.provenance.writer, "control");
  assert.equal(current.provenance.state, "unreviewed");
});

test("only control can assess a specific current revision, without revealing the private basis", t => {
  const { h, token, agent, reader, parent } = setup(t);
  const original = h.save(agent, { name: title, body, parent, operation_id: "draft" });
  const { entry_id, revision } = original;
  const request = { entry_id, expected_revision: revision, operation_id: "verify",
    state: "checked", quote: claim, note: "核对来源 BASIS-ONLY，样表 2。" };
  for (const other of [agent, reader]) assert.throws(() => h.assess(other, request), /DENIED/);
  assert.throws(() => h.assess(visit(h, identity()).token, request), /UNAVAILABLE/);
  for (const invalid of [{ quote: "原作没有这句话" }, { quote: " " }, { note: " " }, { state: "verified" },
    { state: "fiction" }, { reason: "new" }, { note: "x".repeat(501) }, { quote: "x".repeat(401) }]) {
    assert.throws(() => h.assess(token, { ...request, ...invalid }), /INVALID/);
  }
  const saved = h.assess(token, request);
  assert.equal(saved.previous, revision);
  assert.notEqual(saved.revision, revision);
  assert.deepEqual(h.assess(token, request), saved);
  assert.throws(() => h.assess(token, { ...request, operation_id: "stale" }), /CONFLICT/);
  const current = h.read(token, { entry_id });
  assert.equal(current.body, body);
  assert.equal(current.assessment_note, request.note);
  assert.deepEqual(current.provenance, { writer: "agent", state: "checked", marked_here: true, quote: claim });
  for (const other of [agent, reader]) {
    const view = h.read(other, { entry_id });
    assert.deepEqual(view.provenance, current.provenance);
    assert.ok(!("assessment_note" in view));
    assert.doesNotMatch(JSON.stringify(view), /BASIS-ONLY/);
  }
  assert.equal(h.read(reader, { entry_id, revision }).provenance.state, "unreviewed");
});

test("checked text never certifies a later edit, while cautions survive rewrites until explicit release", t => {
  const { h, token, agent, parent, reader } = setup(t);
  let n = 0;
  const { entry_id } = h.save(agent, { name: title, parent, body, operation_id: "draft" });
  const read = () => h.read(token, { entry_id });
  const next = () => ({ entry_id, expected_revision: read().revision, operation_id: "op" + ++n });
  const mark = (state: string) => h.assess(token, { ...next(), state, note: "PRIVATE " + state,
    ...(["checked", "disputed"].includes(state) ? { quote: claim } : {}) });
  const edit = (text: string, who = agent) => h.save(who, { ...next(), body: text, tags: ["已核实"] });
  mark("checked");
  edit(body + "\n另有 75% 的差异。");
  assert.equal(read().provenance.state, "unreviewed");
  assert.equal(read().provenance.quote, null);
  assert.equal(read().assessment_note, null);
  mark("disputed");
  assert.throws(() => edit(body + "\n未经核查的补充。"), /DISPUTED/);
  edit(body + "\n继续补充。", token);
  assert.deepEqual(read().provenance, { state: "disputed", writer: "control", marked_here: false, quote: claim });
  assert.equal(read().assessment_note, "PRIVATE disputed");
  edit("移除了旧说法，有待复核。", token);
  const changed = h.read(reader, { entry_id });
  assert.deepEqual(changed.provenance, { state: "disputed", writer: "control", marked_here: false, quote: null });
  assert.doesNotMatch(JSON.stringify(changed), /PRIVATE|37%/);
  assert.equal(read().assessment_note, "PRIVATE disputed");
  mark("unreviewed");
  assert.equal(read().provenance.state, "unreviewed");
  for (const state of ["hypothesis", "fiction"]) {
    mark(state);
    edit("此处续写 " + state);
    assert.equal(read().provenance.state, state);
    assert.equal(read().provenance.marked_here, false);
    edit(read().body, token);
    assert.equal(read().provenance.writer, "agent");
  }
});

test("older versions keep their attribution and surface a newer warning, with no note in search, metadata or export", t => {
  const { h, token, agent, reader, parent } = setup(t);
  const first = h.save(agent, { name: title, body, parent, operation_id: "draft" });
  const { entry_id } = first;
  const accepted = h.assess(token, { entry_id, expected_revision: first.revision,
    operation_id: "one", state: "checked", quote: claim, note: "NOTE-111" });
  const warning = h.assess(token, { entry_id, expected_revision: accepted.revision,
    operation_id: "two", state: "disputed", quote: claim, note: "NOTE-222" });
  const old = h.read(reader, { entry_id, revision: accepted.revision });
  assert.equal(old.provenance.state, "checked");
  assert.equal(old.head_state, "disputed");
  assert.equal(h.read(token, { entry_id, revision: accepted.revision }).assessment_note, "NOTE-111");
  const history = h.history(agent, { entry_id }).items;
  assert.deepEqual(history.map(v => v.state), ["disputed", "checked", "unreviewed"]);
  assert.doesNotMatch(JSON.stringify(history), /NOTE-|37%/);
  for (const who of [reader, token]) assert.equal(h.find(who, { query: "NOTE-" }).items.length, 0);
  assert.equal(h.find(token, { query: title }).items[0].state, "disputed");
  assert.equal(h.list(token, { parent }).items[0].state, "disputed");
  const local = h.exportSpace(token, { entry_id });
  assert.deepEqual(local.versions.map(v => v.provenance.state), ["unreviewed", "checked", "disputed"]);
  assert.deepEqual(local.versions.map(v => v.provenance.writer), ["agent", "agent", "agent"]);
  assert.doesNotMatch(JSON.stringify(local), /NOTE-|assessment_note/);
  assert.equal(local.versions.at(-1)?.revision, warning.revision);
  assert.equal(h.open(token).used > 0, true);
  h.erase(token, { id: entry_id, head: warning.revision });
  assert.equal(h.open(token).used, 0);
  assert.throws(() => h.read(token, { entry_id, revision: warning.revision }), /UNAVAILABLE/);
  assert.equal(h.exportSpace(token).versions.length, 0);
});

test("a failed assessment preserves quota and the current review; a successful one survives restart and deletion", t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-mark-"));
  const home = join(sandbox, "private");
  let h = new Habitat({ home, quota: 2400 });
  t.after(() => { h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const owner = identity();
  const { token, space } = visit(h, owner);
  const first = h.save(token, { name: title, parent: h.open(token).roots[1].id, body, operation_id: "first" });
  const { entry_id, revision } = first;
  const pending = h.propose(token, { entry_id, revision, content: claim, agent_alias: "test" });
  const before = h.status(token);
  const dispute = { entry_id, expected_revision: revision, operation_id: "review", state: "disputed", quote: claim };
  assert.throws(() => h.assess(token, { ...dispute, note: "试".repeat(500) }), /QUOTA/);
  assert.deepEqual(h.status(token), before);
  assert.deepEqual(h.review(token).pending, [pending]);
  assert.equal(h.read(token, { entry_id }).head, revision);
  const input = { ...dispute, note: "仅限本机" };
  const marked = h.assess(token, input);
  assert.equal(h.status(token).reserved, 0);
  const charged = h.status(token).used;
  assert.ok(charged > before.used);
  h.close();
  h = new Habitat({ home });
  const signed = visit(h, owner, space);
  assert.deepEqual(h.assess(signed.token, input), marked);
  assert.equal(h.status(signed.token).used, charged);
  assert.equal(h.read(signed.token, { entry_id }).assessment_note, "仅限本机");
  assert.equal(h.read(signed.token, { entry_id }).provenance.state, "disputed");
  h.erase(signed.token, { id: entry_id, head: marked.revision });
  assert.throws(() => h.assess(signed.token, input), /CONFLICT/);
  assert.equal(h.status(signed.token).used, 0);
});

test("an Agent cannot replace a disputed work and may submit a check without feeding it to later agents", t => {
  const { h, token, agent, reader, parent } = setup(t);
  const { entry_id, revision } = h.save(agent, { name: title, parent, body, operation_id: "seed" });
  const { revision: flagged } = h.assess(token, { entry_id, expected_revision: revision, operation_id: "hold",
    state: "disputed", note: "OPERATOR-ONLY", quote: claim });
  const update = { entry_id, expected_revision: flagged, operation_id: "next", body: body + "\n又增长了三成。" };
  assert.throws(() => h.save(agent, update), /DISPUTED/);
  assert.throws(() => h.save(agent, { ...update, body, tags: ["归档"] }), /DISPUTED/);
  const input = { entry_id, expected_revision: flagged, operation_id: "idea", plan: "CHECK-ONLY 先找原始读数。" };
  for (const role of [reader, token]) assert.throws(() => h.suggest(role, input), /DENIED/);
  assert.throws(() => h.suggest(agent, { ...input, expected_revision: revision }), /CONFLICT/);
  for (const bad of [{ plan: "" }, { plan: " " }, { plan: "a".repeat(2001) }, { state: "checked" }]) {
    assert.throws(() => h.suggest(agent, { ...input, ...bad }), /INVALID/);
  }
  const before = h.open(token).used;
  const receipt = h.suggest(agent, input);
  assert.equal(receipt.status, "suggested");
  assert.equal(receipt.revision, flagged);
  assert.ok(h.open(token).used > before);
  assert.deepEqual(h.suggest(agent, input), receipt);
  assert.throws(() => h.suggest(agent, { ...input, plan: "重用旧回执" }), /CONFLICT/);
  const current = h.read(token, { entry_id });
  assert.equal(current.revision, flagged);
  assert.equal(current.body, body);
  assert.equal(current.suggestions!.length, 1);
  assert.equal(current.suggestions![0].plan, input.plan);
  assert.equal(current.suggestions![0].id, receipt.id);
  assert.equal(h.history(token, { entry_id }).items[0].suggestion_count, 1);
  assert.ok(!("suggestion_count" in h.history(agent, { entry_id }).items[0]));
  for (const role of [agent, reader]) {
    const item = h.read(role, { entry_id });
    assert.ok(!("suggestions" in item));
    assert.doesNotMatch(JSON.stringify([item, h.history(role, { entry_id }), h.recent(role, {})]), /OPERATOR-ONLY|CHECK-ONLY/);
    assert.deepEqual(h.find(role, { query: "CHECK-ONLY" }).items, []);
  }
  assert.equal(h.exportSpace(token).suggestions[0].plan, input.plan);
  const other = h.save(agent, { name: "另一篇", parent, body, operation_id: "different" });
  assert.deepEqual(h.exportSpace(token, { entry_id: other.entry_id }).suggestions, []);
  assert.throws(() => h.suggest(agent, { ...input, operation_id: "unmarked",
    entry_id: other.entry_id, expected_revision: other.revision }), /INVALID/);
  const reviewed = h.save(token, update);
  assert.equal(h.read(token, { entry_id }).provenance.state, "disputed");
  assert.deepEqual(h.read(token, { entry_id }).suggestions, []);
  assert.equal(h.read(token, { entry_id, revision: flagged }).suggestions![0].plan, input.plan);
  assert.throws(() => h.suggest(agent, { ...input, operation_id: "late" }), /CONFLICT/);
  h.erase(token, { id: entry_id, head: reviewed.revision });
  assert.deepEqual(h.exportSpace(token).suggestions, []);
  assert.throws(() => h.suggest(agent, input), /CONFLICT/);
});

test("checking plans are bounded per revision, quota-safe, persistent and removed with their work", t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-plans-"));
  const home = join(sandbox, "private");
  let h = new Habitat({ home, quota: 10_000 });
  t.after(() => { h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const key = identity();
  const { token, space } = visit(h, key);
  const editor = h.delegate(token, "write", 4).token;
  const parent = h.open(token).roots[0].id;
  const { entry_id, revision } = h.save(token, { parent, name: title, body, operation_id: "draft" });
  const mark = h.assess(token, { entry_id, expected_revision: revision, state: "disputed", note: "原始读数呢？",
    operation_id: "flag" });
  const suggest = (n: number) => ({ entry_id, expected_revision: mark.revision, operation_id: "plan" + n, plan: "核对 " + n });
  const first = h.suggest(editor, suggest(0));
  for (let i = 1; i <= 5; i++) h.suggest(editor, suggest(i));
  const before = h.status(token);
  assert.throws(() => h.suggest(editor, { ...suggest(6), plan: "问".repeat(2000) }), /QUOTA/);
  assert.deepEqual(h.status(token), before);
  h.suggest(editor, suggest(6));
  h.suggest(editor, suggest(7));
  assert.throws(() => h.suggest(editor, suggest(8)), /LIMIT/);
  const used = h.open(token).used;
  h.close();
  h = new Habitat({ home });
  const fresh = visit(h, key, space).token;
  const other = h.delegate(fresh, "write", 4).token;
  assert.deepEqual(h.suggest(other, suggest(0)), first);
  assert.equal(h.read(fresh, { entry_id }).suggestions!.length, 8);
  assert.equal(h.open(fresh).used, used);
  assert.throws(() => h.suggest(editor, suggest(8)), /DENIED/);
  h.erase(fresh, { id: entry_id, head: mark.revision });
  assert.deepEqual(h.exportSpace(fresh).suggestions, []);
  assert.throws(() => h.suggest(other, suggest(0)), /CONFLICT/);
  assert.equal(h.open(fresh).used, 0);
});

test("only the controller can find current disputes across folders, without exposing raw claims and plans", t => {
  const { h, token, parent, agent, reader } = setup(t);
  const second = h.open(token).roots[1].id;
  const holds = [parent, second].map((folder, n) => {
    const { entry_id, revision } = h.save(agent, { name: title + n, body, parent: folder, operation_id: "draft" + n });
    const marked = h.assess(token, { entry_id, expected_revision: revision, operation_id: "flag" + n,
      state: "disputed", quote: claim, note: "CONTROL-NOTE" });
    h.suggest(agent, { entry_id, expected_revision: marked.revision, operation_id: "idea" + n, plan: "CHECK-THIS" });
    return marked;
  });
  h.save(agent, { parent, name: "别的笔记", body, operation_id: "plain" });
  const other = visit(h, identity()).token;
  assert.equal(h.disputed(other, {}).items.length, 0);
  for (const who of [agent, reader]) assert.throws(() => h.disputed(who, {}), /DENIED/);
  const first = h.disputed(token, { limit: 1 });
  assert.ok(first.next);
  const rest = h.disputed(token, { cursor: first.next });
  assert.equal(rest.items.length, 1);
  const all = [...first.items, ...rest.items];
  assert.deepEqual(all.map(v => v.id).sort(), holds.map(v => v.entry_id).sort());
  assert.ok(all.every(v => v.state === "disputed" && v.suggestion_count === 1));
  assert.doesNotMatch(JSON.stringify(all), /37%|CHECK-THIS|CONTROL-NOTE/);
  assert.ok(!("suggestion_count" in h.list(agent, { parent }).items[0]));
  assert.throws(() => h.list(token, { parent, cursor: first.next }), /INVALID/);
  assert.equal(h.status(token).disputed, 2);
  h.assess(token, { entry_id: holds[0].entry_id, expected_revision: holds[0].revision,
    operation_id: "clear", state: "hypothesis" });
  assert.equal(h.status(token).disputed, 1);
  assert.deepEqual(h.disputed(token, {}).items.map(v => v.id), [holds[1].entry_id]);
});

test("restoring an older main file does not revive erased marks, checking plans, or their receipt IDs", t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-check-restore-"));
  const home = join(sandbox, "private");
  const file = join(home, "habitat.sqlite");
  const snapshot = join(home, "earlier.sqlite");
  const key = identity();
  let h = new Habitat({ home });
  t.after(() => { h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const { token, space } = visit(h, key);
  const parent = h.open(token).roots[0].id;
  h.save(token, { name: "保留", parent, body: "未删除的文字", operation_id: "keep" });
  const expected = h.open(token).used;
  const { entry_id, revision } = h.save(token, { parent, name: title, body, operation_id: "draft" });
  const mark = { entry_id, expected_revision: revision, operation_id: "flag",
    state: "disputed", note: "LOCAL-NOTE", quote: claim };
  const head = h.assess(token, mark).revision;
  const plan = { entry_id, expected_revision: head, operation_id: "check", plan: "PRIVATE-PLAN" };
  h.suggest(h.delegate(token, "write", 2).token, plan);
  const edited = h.save(token, { entry_id, expected_revision: head, body: body + "待考", operation_id: "edit" });
  h.close();
  copyFileSync(file, snapshot);
  h = new Habitat({ home });
  h.erase(visit(h, key, space).token, { id: entry_id, head: edited.revision });
  h.close();
  copyFileSync(snapshot, file);
  h = new Habitat({ home });
  const owner = visit(h, key, space).token;
  assert.equal(h.open(owner).used, expected);
  assert.equal(h.status(owner).disputed, 0);
  const restored = h.exportSpace(owner);
  assert.deepEqual(restored.suggestions, []);
  assert.deepEqual(restored.versions.map(v => v.body), ["未删除的文字"]);
  assert.throws(() => h.read(owner, { entry_id, revision: head }), /UNAVAILABLE/);
  assert.throws(() => h.assess(owner, mark), /CONFLICT/);
  assert.throws(() => h.suggest(h.delegate(owner, "write", 1).token, plan), /CONFLICT/);
});
