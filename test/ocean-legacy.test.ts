import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../src/config.js";
import { OscillaStore } from "../src/db.js";

const input = (content: string) => ({ content, tags: [], parents: [], agent_alias: "migration" });

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-legacy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = loadConfig({ dbPath: join(dir, "ocean.db"), seedDemo: false, peers: [] });
  const source = new OscillaStore(config);
  try {
    const traces = ["One recorded tide", "Another early record", "Third lighthouse"].map(
      text => source.emitTrace(input(text)));
    return { config, traces };
  } finally { source.close(); }
}

test("a migration interrupted during backfill rolls back columns and resumes above the issued cursor", t => {
  const { config, traces } = fixture(t);
  let db = new DatabaseSync(config.dbPath);
  try {
    db.exec(`DROP INDEX idx_traces_sync_seq; ALTER TABLE traces DROP COLUMN is_demo;
      ALTER TABLE peers DROP COLUMN last_sync_seq;
      UPDATE traces SET sync_seq=0; UPDATE node_meta SET value=52 WHERE key='sync_seq';
      CREATE TRIGGER interrupt BEFORE UPDATE OF sync_seq ON traces
      BEGIN SELECT RAISE(ABORT, 'interrupted backfill'); END;`);
  } finally { db.close(); }
  assert.throws(() => new OscillaStore(config), /interrupted backfill/);
  db = new DatabaseSync(config.dbPath);
  try {
    assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('traces') WHERE name='is_demo'").get(), undefined);
    assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('peers') WHERE name='last_sync_seq'").get(), undefined);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='idx_traces_sync_seq'").get(), undefined);
    assert.equal(db.prepare("SELECT 1 FROM traces WHERE sync_seq!=0").get(), undefined);
    db.exec("DROP TRIGGER interrupt");
  } finally { db.close(); }
  const store = new OscillaStore(config);
  try {
    const page = store.getFederationFeed({ afterSeq: 52 });
    assert.deepEqual(new Set(page.traces.map(t => t.id)), new Set(traces.map(t => t.id)));
    assert.equal(page.nextSeq, 52 + traces.length);
  } finally { store.close(); }
});

for (const version of ["pre-cursor", "partial migration"] as const) {
  test(`${version}: every public trace arrives once across pages and the cursor survives restart`, t => {
    const { config, traces } = fixture(t);
    const db = new DatabaseSync(config.dbPath);
    try {
      if (version === "pre-cursor") {
        db.exec(`DROP INDEX idx_traces_sync_seq; ALTER TABLE traces DROP COLUMN sync_seq;
          ALTER TABLE peers DROP COLUMN last_sync_seq; DROP TABLE node_meta;`);
      } else {
        db.exec(`UPDATE traces SET sync_seq=CASE WHEN sync_seq=1 THEN 23 ELSE 0 END;
          UPDATE node_meta SET value=2 WHERE key='sync_seq';`);
      }
    } finally { db.close(); }

    let store = new OscillaStore(config);
    try {
      const seen = new Set<string>();
      let afterSeq = 0;
      for (let i = 0; i < traces.length; i++) {
        const page = store.getFederationFeed({ afterSeq, limit: 1 });
        assert.equal(page.traces.length, 1);
        assert.ok(page.nextSeq && page.nextSeq > afterSeq);
        if (version === "partial migration" && !i) assert.equal(page.nextSeq, 23);
        afterSeq = page.nextSeq;
        seen.add(page.traces[0].id);
      }
      assert.deepEqual(seen, new Set(traces.map(trace => trace.id)));
      store.close();
      store = new OscillaStore(config);
      assert.deepEqual(store.getFederationFeed({ afterSeq }).traces, []);
      const fresh = store.emitTrace(input("After the restart"));
      assert.ok(fresh.sync_seq > afterSeq);
      assert.deepEqual(store.getFederationFeed({ afterSeq }).traces.map(t => t.id), [fresh.id]);
    } finally { store.close(); }
  });
}
