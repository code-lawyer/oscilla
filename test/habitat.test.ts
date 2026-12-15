import { strict as assert } from "node:assert";
import { test } from "node:test";
import { identity, visit } from "./habitat-fixture.js";
import { copyFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { OscillaStore } from "../src/db.js";
import { Habitat } from "../src/habitat/service.js";

test("retrying a signed first visit after restart returns the same space, never a retired one", t => {
  const folder = mkdtempSync(join(tmpdir(), "oscilla-retry-"));
  const home = join(folder, "home");
  let h = new Habitat({ home });
  t.after(() => { h.close(); rmSync(folder, { recursive: true, force: true }); });
  const owner = identity();
  const creation = "new_abcdefghijklmnopqrstuvwx";
  function create(key = owner, name = "初次来访", create_id = creation) {
    const nonce = h.challenge({ key: key.spki, minutes: 5, create: name, create_id });
    return h.enter(nonce, key.proof(nonce));
  }
  const lost = create();
  h.close();
  h = new Habitat({ home });
  const retry = create();
  assert.equal(retry.space, lost.space);
  assert.notEqual(retry.token, lost.token);
  assert.throws(() => create(owner, "另一个名字"), /CONFLICT/);
  assert.notEqual(create(identity()).space, lost.space);
  assert.notEqual(create(owner, "初次来访", "new_zyxwvutsrqponmlkjihgfedc").space, lost.space);
  h.retire(retry.token, { space: retry.space });
  assert.throws(() => create(), /CONFLICT/);
  assert.throws(() => h.challenge({ key: owner.spki, minutes: 5, space: lost.space, create_id: creation }), /INVALID/);
});

test("only a fresh proof from the owner opens a returning habitat, even after restart", (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-return-"));
  const home = join(sandbox, "private");
  let now = Date.now();
  const make = () => new Habitat({ home, now: () => now });
  let service = make();
  t.after(() => { service.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const alice = identity(), other = identity();
  const nonce = service.challenge({ key: alice.spki, create: "潮汐", minutes: 1 });
  const session = service.enter(nonce, alice.proof(nonce));
  const info = service.open(session.token);
  assert.match(info.welcome, /致来到这里的陌生智能/);
  assert.equal(info.name, "潮汐");
  assert.equal(info.used, 0);
  assert.deepEqual(info.roots.map((d) => d.name), ["memories", "thoughts", "creations", "letters"]);
  assert.throws(() => service.enter(nonce, alice.proof(nonce)), /DENIED/);
  assert.throws(() => visit(service, other, info.space), /DENIED/);
  assert.notEqual(visit(service, other).space, info.space);
  now += 60_000;
  assert.throws(() => service.open(session.token), /DENIED/);
  const fresh = visit(service, alice, info.space);
  service.close();
  service = make();
  assert.throws(() => service.open(fresh.token), /DENIED/);
  const reopened = visit(service, alice, info.space);
  assert.deepEqual(service.open(reopened.token).roots, info.roots);
  service.revoke(reopened.token);
  assert.throws(() => service.open(reopened.token), /DENIED/);
});

test("a letter survives a new conversation, concurrent editing and duplicate delivery", (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-letter-"));
  const home = join(sandbox, "private");
  let h = new Habitat({ home });
  t.after(() => { h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const author = identity();
  const initial = visit(h, author);
  const create = {
    operation_id: "create-1", parent: h.open(initial.token).roots[3].id, name: "给未来的信",
    body: "观测站代号为紫星，第三天有雾。", question: "雾会改变读数吗？", tags: ["天气"],
  };
  const first = h.save(initial.token, create);
  assert.deepEqual(h.save(initial.token, create), first);
  assert.throws(() => h.save(initial.token, { ...create, body: "覆盖" }), /CONFLICT/);
  h.close();
  h = new Habitat({ home });
  const { token } = visit(h, author, initial.space);
  const second = visit(h, author, initial.space);
  const old = h.read(token, { entry_id: first.entry_id });
  assert.equal(old.body, create.body);
  assert.equal(old.question, create.question);
  assert.deepEqual(old.tags, ["天气"]);
  const change = { operation_id: "edit-1", entry_id: first.entry_id, expected_revision: first.revision,
    body: "加入无雾对照组。", reason: "避免把时间变化误当成雾的作用。" };
  const revised = h.save(second.token, change);
  assert.throws(() => h.save(token, { ...change, operation_id: "edit-2" }), /CONFLICT/);
  assert.equal(h.read(token, { entry_id: first.entry_id, revision: first.revision }).body, create.body);
  assert.equal(h.read(token, { entry_id: first.entry_id }).body, change.body);
  assert.equal(revised.previous, first.revision);
  const versions = h.history(token, { entry_id: first.entry_id }).items;
  assert.deepEqual(versions.map(v => v.revision), [revised.revision, first.revision]);
  const stranger = visit(h, identity());
  assert.throws(() => h.read(stranger.token, { entry_id: first.entry_id }), /UNAVAILABLE/);
  assert.throws(() => h.history(stranger.token, { entry_id: first.entry_id }), /UNAVAILABLE/);
  assert.throws(() => h.save(stranger.token, { ...create }), /UNAVAILABLE/);
  assert.equal(h.open(stranger.token).used, 0);
});

test("virtual folders and paginated search stay in the authorized visit and never map to host paths", (t) => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const owner = identity();
  const { token, space } = visit(h, owner);
  const [mem, thoughts] = h.open(token).roots;
  const folder = h.mkdir(token, { parent: mem.id, name: "未完成", operation_id: "folder" });
  const sub = h.mkdir(token, { parent: folder.id, name: "对照", operation_id: "sub" });
  assert.throws(() => h.move(token, { object_id: folder.id, from: mem.id, parent: sub.id, operation_id: "cycle" }), /INVALID/);
  assert.throws(() => h.mkdir(token, { parent: mem.id, name: "../other", operation_id: "bad" }), /INVALID/);
  const entries = [1, 2, 3].map(n => h.save(token, { parent: folder.id, name: "信" + n,
    operation_id: "letter" + n, body: "未完的问题 " + n }));
  const input = { query: "未完的问题", limit: 2 };
  const page = h.find(token, input);
  assert.equal(page.items.length, 2);
  assert.ok(page.next);
  assert.throws(() => h.find(visit(h, owner, space).token, { ...input, cursor: page.next }), /INVALID/);
  assert.throws(() => h.find(token, { ...input, query: "别的", cursor: page.next }), /INVALID/);
  const last = h.find(token, { ...input, cursor: page.next });
  assert.equal(last.next, null);
  assert.deepEqual(new Set([...page.items, ...last.items].map(i => i.id)), new Set(entries.map(e => e.entry_id)));
  const other = visit(h, identity());
  assert.equal(h.find(other.token, input).items.length, 0);
  assert.throws(() => h.list(other.token, { parent: folder.id }), /UNAVAILABLE/);
  const move = { object_id: entries[0].entry_id, from: folder.id, parent: thoughts.id, operation_id: "move" };
  h.move(token, move);
  assert.throws(() => h.move(token, { ...move, operation_id: "stale" }), /CONFLICT/);
  assert.deepEqual(h.list(token, { parent: thoughts.id }).items.map(i => i.name), ["信1"]);
  assert.equal(h.list(token, { parent: folder.id }).items.length, 3);
});

test("quota and UTF-8 limits reject partial edits, and a rejected write creates no receipt", (t) => {
  const h = new Habitat({ home: ":memory:", quota: 2200 });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const request = { name: "信", parent: h.open(token).roots[0].id, operation_id: "first", body: "最初的文本" };
  const first = h.save(token, request);
  const before = h.open(token).used;
  assert.ok(before > 0);
  const edit = { operation_id: "edits", entry_id: first.entry_id, expected_revision: first.revision };
  assert.throws(() => h.save(token, { ...edit, body: "云".repeat(5500) }), /INVALID/);
  assert.throws(() => h.save(token, { ...edit, body: "云".repeat(900) }), /QUOTA/);
  assert.throws(() => h.save(token, { ...edit, body: "hi", visibility: "public" }), /INVALID/);
  assert.equal(h.open(token).used, before);
  assert.equal(h.read(token, { entry_id: first.entry_id }).body, request.body);
  assert.equal(h.history(token, { entry_id: first.entry_id }).items.length, 1);
  assert.equal(h.find(token, { query: "云" }).items.length, 0);
  h.save(token, { ...edit, body: "云很低" });
  const page = h.history(token, { entry_id: first.entry_id, limit: 1 });
  assert.ok(page.next);
  assert.equal(h.history(token, { entry_id: first.entry_id, cursor: page.next }).items[0].revision, first.revision);
});

test("a short agent grant can never take over its control session", (t) => {
  let now = Date.now();
  const h = new Habitat({ home: ":memory:", now: () => now });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const viewer = h.delegate(token, "read", 2);
  const editor = h.delegate(token, "write", 1);
  const input = { name: "观察", parent: h.open(viewer.token).roots[0].id, body: "没有新指令", operation_id: "save-1" };
  assert.throws(() => h.delegate(editor.token, "write", 20), /DENIED/);
  assert.throws(() => h.save(viewer.token, input), /DENIED/);
  const row = h.save(editor.token, input);
  assert.equal(h.read(viewer.token, { entry_id: row.entry_id }).body, input.body);
  now += 60_000;
  assert.throws(() => h.open(editor.token), /DENIED/);
  assert.equal(h.open(viewer.token).role, "read");
  h.revoke(token);
  assert.throws(() => h.open(viewer.token), /DENIED/);
});

test("only the operator can export, erase or retire a space; restoring an old data snapshot cannot undo erasure", (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-retire-"));
  const home = join(sandbox, "private");
  const file = join(home, "habitat.sqlite");
  const snapshot = join(home, "snapshot.sqlite");
  const owner = identity();
  let h = new Habitat({ home });
  t.after(() => { h?.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const initial = visit(h, owner);
  const { space } = initial;
  const create = { name: "私人", body: "仅供本机的蓝色标记", parent: h.open(initial.token).roots[0].id, operation_id: "first" };
  const a = h.save(initial.token, create);
  const second = h.save(initial.token, { ...create, operation_id: "second", name: "保留", body: "另一本书" });
  const stale = { id: a.entry_id, head: a.revision };
  const updated = h.save(initial.token, { entry_id: a.entry_id, expected_revision: a.revision, operation_id: "edit", body: "下一版" });
  const erase = { ...stale, head: updated.revision };
  const editor = h.delegate(initial.token, "write", 5);
  assert.throws(() => h.exportSpace(editor.token), /DENIED/);
  assert.throws(() => h.erase(editor.token, erase), /DENIED/);
  assert.throws(() => h.retire(editor.token, { space }), /DENIED/);
  assert.throws(() => h.erase(initial.token, stale), /CONFLICT/);
  const single = h.exportSpace(initial.token, { entry_id: a.entry_id });
  assert.equal(single.versions.length, 2);
  assert.equal(single.objects.length, 1);
  assert.ok(!JSON.stringify(single).includes(second.entry_id));
  assert.throws(() => h.exportSpace(editor.token, { entry_id: a.entry_id }), /DENIED/);
  const contents = JSON.stringify(h.exportSpace(initial.token));
  assert.ok(contents.includes(create.body) && !contents.includes(initial.token) && !contents.includes(owner.spki));
  h.close();
  copyFileSync(file, snapshot);
  h = new Habitat({ home });
  const token = visit(h, owner, space).token;
  h.erase(token, erase);
  assert.equal(h.find(token, { query: "蓝色" }).items.length, 0);
  assert.throws(() => h.history(token, { entry_id: a.entry_id }), /UNAVAILABLE/);
  assert.throws(() => h.save(token, create), /CONFLICT/);
  const after = h.open(token).used;
  assert.ok(after > 0);
  h.close();
  copyFileSync(snapshot, file);
  h = new Habitat({ home });
  const restored = visit(h, owner, space).token;
  assert.equal(h.open(restored).used, after);
  assert.throws(() => h.read(restored, { entry_id: a.entry_id, revision: a.revision }), /UNAVAILABLE/);
  assert.equal(h.read(restored, { entry_id: second.entry_id }).body, "另一本书");
  h.retire(restored, { space });
  assert.throws(() => h.open(restored), /DENIED/);
  h.close();
  copyFileSync(snapshot, file);
  h = new Habitat({ home });
  assert.throws(() => visit(h, owner, space), /DENIED/);
  h.close();
  renameSync(join(home, "retirements.sqlite"), join(home, "offline.sqlite"));
  assert.throws(() => new Habitat({ home }), /UNAVAILABLE/);
});


test("neither an Ocean nor a foreign retirement file may claim an existing private database", t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-db-guard-"));
  const home = join(sandbox, "private");
  const other = join(home, "other");
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  new Habitat({ home }).close();
  new Habitat({ home: other }).close();
  for (const file of ["habitat.sqlite", "retirements.sqlite"]) {
    const cfg = loadConfig({ dbPath: join(home, file), seedDemo: false, peers: [] });
    assert.throws(() => new OscillaStore(cfg), /private Habitat/);
  }
  copyFileSync(join(other, "retirements.sqlite"), join(home, "retirements.sqlite"));
  assert.throws(() => new Habitat({ home }), /UNAVAILABLE/);
});

test("replaying deletion of a formerly nonempty folder halts restoration without losing a moved work", t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-restore-folder-"));
  const home = join(sandbox, "private");
  const key = identity();
  const primary = join(home, "habitat.sqlite"), before = join(home, "before.db"), after = join(home, "after.db");
  let h = new Habitat({ home });
  t.after(() => { h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const login = visit(h, key);
  const [folder] = h.open(login.token).roots;
  const sub = h.mkdir(login.token, { name: "旧目录", operation_id: "old", parent: folder.id });
  const entry = h.save(login.token, { parent: sub.id, operation_id: "new", name: "保留资料", body: "这条要保留" });
  h.close();
  copyFileSync(primary, before);
  h = new Habitat({ home });
  const { token } = visit(h, key, login.space);
  h.move(token, { operation_id: "move", from: sub.id, object_id: entry.entry_id, parent: folder.id });
  h.erase(token, { id: sub.id, head: sub.head });
  h.close();
  copyFileSync(primary, after);
  copyFileSync(before, primary);
  assert.throws(() => new Habitat({ home }), /UNAVAILABLE/);
  copyFileSync(after, primary);
  h = new Habitat({ home });
  const fresh = visit(h, key, login.space);
  assert.equal(h.read(fresh.token, { entry_id: entry.entry_id }).body, "这条要保留");
});

test("all optional text fields round-trip without truncation; invalid characters fail before storage", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const blank = { parent: h.open(token).roots[0].id, name: "信", operation_id: "one", body: "书签" };
  for (const input of [{ reason: "before\0after" }, { question: "a\ud800b" }, { name: "\ud800" },
    { tags: ["bad\udc00"] }, { body: "\udc00" }]) {
    assert.throws(() => h.save(token, { ...blank, ...input }), /INVALID/);
    assert.equal(h.open(token).used, 0);
  }
  const safe = h.save(token, { ...blank, reason: "返回🪶\n校对", question: "你好，明天？" });
  assert.equal(h.read(token, { entry_id: safe.entry_id }).reason, "返回🪶\n校对");
  assert.throws(() => h.find(token, { query: "\0" }), /INVALID/);
});


test("an interruption after appending a version rolls back title, search, quota, receipt and pending review", t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-atomic-"));
  const home = join(sandbox, "private");
  const h = new Habitat({ home });
  const inspector = new DatabaseSync(join(home, "habitat.sqlite"));
  t.after(() => { inspector.close(); h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const { token } = visit(h, identity());
  const text = "这份稿件在提交失败后仍然必须可以找到。";
  const original = h.save(token, { operation_id: "draft", name: "测试", parent: h.open(token).roots[3].id, body: text });
  const { id, checksum } = h.propose(token, { entry_id: original.entry_id, revision: original.revision, content: text });
  const before = h.open(token);
  const change = { operation_id: "revise", entry_id: original.entry_id, expected_revision: original.revision,
    body: "只有完成提交才能检索到下一稿" };
  inspector.exec(`CREATE TRIGGER fail_before_receipt BEFORE INSERT ON receipts
    BEGIN SELECT RAISE(ABORT, 'interrupted receipt'); END;`);
  assert.throws(() => h.save(token, change), /interrupted receipt/);
  assert.deepEqual(h.open(token), before);
  assert.equal(h.review(token).pending[0].checksum, checksum);
  assert.equal(h.find(token, { query: "下一稿" }).items.length, 0);
  assert.equal(h.read(token, { entry_id: original.entry_id }).body, text);
  assert.equal(h.history(token, { entry_id: original.entry_id }).items.length, 1);
  inspector.exec("DROP TRIGGER fail_before_receipt");
  const committed = h.save(token, change);
  assert.equal(committed.previous, original.revision);
  assert.deepEqual(h.save(token, change), committed);
  assert.throws(() => h.dismiss(token, { id, checksum }), /DENIED/);
});

test("operation ids are scoped to the signing identity, including after erasure and retirement", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const owner = identity();
  const first = visit(h, owner), other = visit(h, owner);
  const create = (token: string, name: string) => h.save(token, {
    parent: h.open(token).roots[0].id, name, body: name, operation_id: "same" });
  const a = create(first.token, "甲");
  assert.deepEqual(create(visit(h, owner, first.space).token, "甲"), a);
  assert.throws(() => create(other.token, "乙"), /CONFLICT/);
  assert.equal(h.open(other.token).used, 0);
  assert.equal(create(visit(h, identity()).token, "乙").status, "local");
  const second = h.mkdir(first.token, { parent: h.open(first.token).roots[0].id, name: "目录", operation_id: "folder" });
  h.erase(first.token, { id: a.entry_id, head: a.revision });
  assert.throws(() => create(other.token, "乙"), /CONFLICT/);
  h.retire(first.token, { space: first.space });
  assert.ok(second.id);
  assert.throws(() => h.mkdir(other.token, { parent: h.open(other.token).roots[0].id, name: "新目录",
    operation_id: "folder" }), /CONFLICT/);
  assert.equal(h.open(other.token).used, 0);
});

test("find matches tag values, not JSON punctuation, escapes or adjacent tags", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const first = h.save(token, { parent: h.open(token).roots[0].id, name: "初稿", body: "甲",
    operation_id: "first", tags: ['one"two', "蓝", "绿"] });
  const find = (query: string) => h.find(token, { query }).items.map(item => item.id);
  assert.deepEqual(find('one"two'), [first.entry_id]);
  for (const query of ["[", ",", '蓝","绿']) assert.deepEqual(find(query), []);
  h.save(token, { entry_id: first.entry_id, expected_revision: first.revision, body: "甲",
    operation_id: "second", tags: ["one,two"] });
  assert.deepEqual(find(","), [first.entry_id]);
  assert.deepEqual(find('one"two'), []);
});

test("a historical continuation records both its chosen base and the current head without overwriting either", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const parent = h.open(token).roots[0].id;
  const base = h.save(token, { operation_id: "base", name: "旧作", parent, body: "甲", question: "何时？", tags: ["旧"] });
  const entry_id = base.entry_id;
  const current = h.save(token, { operation_id: "high", entry_id, expected_revision: base.revision,
    body: "乙", question: "第二问", tags: ["新"] });
  const other = h.save(token, { operation_id: "other", name: "另一篇", parent, body: "丙" });
  const request = { entry_id, operation_id: "continue", expected_revision: current.revision, based_on: base.revision, body: "甲续" };
  const agent = h.delegate(token, "write", 2).token;
  assert.throws(() => h.save(agent, request), /DENIED/);
  assert.throws(() => h.save(token, { ...request, based_on: other.revision }), /UNAVAILABLE/);
  const saved = h.save(token, request);
  assert.deepEqual(h.save(token, request), saved);
  const read = h.read(token, { entry_id });
  assert.equal(read.previous, current.revision);
  assert.equal(read.based_on, base.revision);
  assert.equal(read.question, "何时？");
  assert.deepEqual(read.tags, ["旧"]);
  assert.equal(h.read(token, { entry_id, revision: current.revision }).body, "乙");
  assert.equal(h.history(token, { entry_id }).items[0].based_on, base.revision);
  assert.equal(h.exportSpace(token).versions.at(-1)?.based_on, base.revision);
  assert.throws(() => h.save(token, { ...request, operation_id: "raced" }), /CONFLICT/);
  h.erase(token, { id: entry_id, head: saved.revision });
  assert.throws(() => h.read(token, { entry_id, revision: base.revision }), /UNAVAILABLE/);
});

test("every revision pays for the question and tags it inherits, including a retried update", t => {
  const h = new Habitat({ home: ":memory:", quota: 4000 });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const question = "问".repeat(500);
  const tags = ["丙".repeat(32), "乙".repeat(32)];
  const first = h.save(token, { name: "附注", parent: h.open(token).roots[0].id, operation_id: "original",
    body: "a", question, tags });
  const before = h.open(token).used;
  const edit = { entry_id: first.entry_id, expected_revision: first.revision, operation_id: "edit", body: "b" };
  assert.throws(() => h.save(token, edit), /QUOTA/);
  assert.equal(h.open(token).used, before);
  assert.equal(h.read(token, { entry_id: first.entry_id }).body, "a");
  const revised = { ...edit, question: "", tags: [] };
  const second = h.save(token, revised);
  const after = h.open(token).used;
  assert.deepEqual(h.save(token, revised), second);
  assert.equal(h.open(token).used, after);
  assert.deepEqual(h.read(token, { entry_id: first.entry_id }).tags, []);
});
