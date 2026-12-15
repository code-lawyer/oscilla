import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { HABITAT_ID, RETIREMENTS_ID } from "../database-ids.js";
import { prepareStorage, requireDiskReserve } from "./storage.js";
import { digest, id, requireThat } from "./common.js";

const ROOTS = ["memories", "thoughts", "creations", "letters"];
export type Space = { id: string; owner: string; name: string; used: number; quota: number };
type Directory = { id: string; name: string; head: string };

export class HabitatDatabase {
  private readonly db: DatabaseSync;

  constructor(private readonly home: string) {
    const { file, ledger } = prepareStorage(home);
    this.db = new DatabaseSync(file);
    try {
      const appId = this.get<{ application_id: number }>("PRAGMA application_id")!.application_id;
      requireThat(appId === HABITAT_ID || (appId === 0 && !this.get("SELECT name FROM sqlite_master LIMIT 1")), "UNAVAILABLE");
      this.db.prepare("ATTACH DATABASE ? AS retired").run(ledger);
      const guardId = this.get<{ application_id: number }>("PRAGMA retired.application_id")!.application_id;
      requireThat((appId === 0 && guardId === 0 && !this.get("SELECT name FROM retired.sqlite_master LIMIT 1"))
        || (appId === HABITAT_ID && guardId === RETIREMENTS_ID), "UNAVAILABLE");
      this.db.exec(`
        PRAGMA retired.journal_mode = DELETE;
        PRAGMA retired.synchronous = FULL;
        PRAGMA retired.max_page_count = 16384;
        PRAGMA foreign_keys = ON;
        PRAGMA secure_delete = ON;
        PRAGMA trusted_schema = OFF;
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = FULL;
        PRAGMA temp_store = MEMORY;
        PRAGMA busy_timeout = 2000;
        PRAGMA max_page_count = 65536;
      `);
      const schema = `
        CREATE TABLE IF NOT EXISTS binding (store_id TEXT PRIMARY KEY, applied INTEGER NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS retired.binding (store_id TEXT PRIMARY KEY) STRICT;
        CREATE TABLE IF NOT EXISTS retired.erased (
          serial INTEGER PRIMARY KEY, space TEXT NOT NULL, object_id TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS retired.spent (fingerprint TEXT PRIMARY KEY) STRICT;
        CREATE TABLE IF NOT EXISTS spaces (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL,
          used INTEGER NOT NULL DEFAULT 0, quota INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS owner_spaces ON spaces(owner);
        CREATE TABLE IF NOT EXISTS objects (
          id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          parent TEXT REFERENCES objects(id) ON DELETE CASCADE, name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('folder','entry')), head TEXT NOT NULL,
          UNIQUE (space, parent, name)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS revisions (
          seq INTEGER PRIMARY KEY, revision TEXT UNIQUE NOT NULL, entry_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
          previous TEXT, author TEXT NOT NULL, created INTEGER NOT NULL,
          body TEXT NOT NULL, reason TEXT NOT NULL, question TEXT NOT NULL, tags TEXT NOT NULL,
          checksum TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS entry_history ON revisions(entry_id, seq);
        CREATE TABLE IF NOT EXISTS revision_bases (
          revision TEXT PRIMARY KEY REFERENCES revisions(revision) ON DELETE CASCADE,
          based_on TEXT NOT NULL REFERENCES revisions(revision) ON DELETE CASCADE
        ) STRICT;
        CREATE TABLE IF NOT EXISTS revision_visits (
          revision TEXT PRIMARY KEY REFERENCES revisions(revision) ON DELETE CASCADE,
          recorded_visit TEXT NOT NULL, body_visit TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS memory_links (
          revision TEXT NOT NULL REFERENCES revisions(revision) ON DELETE CASCADE,
          position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 2),
          source_revision TEXT REFERENCES revisions(revision) ON DELETE SET NULL,
          PRIMARY KEY(revision, position), UNIQUE(revision, source_revision)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS memory_backlinks ON memory_links(source_revision, revision);
        CREATE TABLE IF NOT EXISTS summary_leases (
          space TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
          batch TEXT NOT NULL, expires INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS summaries (
          id TEXT PRIMARY KEY, entry_id TEXT UNIQUE NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
          revision TEXT UNIQUE NOT NULL REFERENCES revisions(revision) ON DELETE CASCADE,
          created INTEGER NOT NULL, processor TEXT, interpretation TEXT, charge INTEGER NOT NULL CHECK(charge>0),
          CHECK((processor IS NULL) = (interpretation IS NULL))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS revision_provenance (
          revision TEXT PRIMARY KEY REFERENCES revisions(revision) ON DELETE CASCADE,
          writer TEXT NOT NULL CHECK(writer IN ('agent','control','legacy')),
          state TEXT NOT NULL CHECK(state IN ('unreviewed','hypothesis','fiction','disputed','checked')),
          marked_at TEXT REFERENCES revisions(revision) ON DELETE CASCADE,
          quote TEXT, note TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS check_suggestions (
          id TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions(revision) ON DELETE CASCADE,
          created INTEGER NOT NULL, plan TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS suggestion_revision ON check_suggestions(revision);
        CREATE TABLE IF NOT EXISTS sources (
          entry_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
          trace_id TEXT NOT NULL, origin_node TEXT NOT NULL, checksum TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS publications (
          id TEXT PRIMARY KEY, entry_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
          revision TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('unknown','published','rejected')),
          trace_id TEXT, charge INTEGER NOT NULL, expires INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS publication_entry ON publications(entry_id, created);
        CREATE TABLE IF NOT EXISTS receipts (
          space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, operation_id TEXT NOT NULL,
          object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
          fingerprint TEXT NOT NULL, result TEXT NOT NULL, charge INTEGER NOT NULL,
          PRIMARY KEY(space, operation_id)
        ) STRICT;
      `;
      this.write(() => {
        // Both IDs, the schema and both bindings must commit together. A failed
        // first write must leave a retryable empty pair, never two orphan IDs.
        if (appId === 0) {
          requireThat(!this.get("SELECT 1 FROM sqlite_master LIMIT 1")
            && !this.get("SELECT 1 FROM retired.sqlite_master LIMIT 1"), "UNAVAILABLE");
          this.db.exec(`PRAGMA application_id = ${HABITAT_ID};
            PRAGMA retired.application_id = ${RETIREMENTS_ID};`);
        }
        this.db.exec(schema);
        // An old approval has no known deadline. Do not infer one at upgrade.
        if (!this.get("SELECT 1 FROM pragma_table_info('publications') WHERE name='expires'")) {
          this.db.exec("ALTER TABLE publications ADD COLUMN expires INTEGER");
        }
        if (appId === 0) {
          const store = id("store");
          this.run("INSERT INTO binding VALUES(?,0)", store);
          this.run("INSERT INTO retired.binding VALUES(?)", store);
        }
        const local = this.get<{store_id:string; applied:number}>("SELECT * FROM binding");
        const guard = this.get<{store_id:string}>("SELECT store_id FROM retired.binding");
        requireThat(local && guard && local.store_id === guard.store_id, "UNAVAILABLE");
        const { latest } = this.get<{latest:number}>("SELECT COALESCE(MAX(serial),0) AS latest FROM retired.erased")!;
        requireThat(local.applied <= latest, "UNAVAILABLE");
        for (const item of this.all<{space:string;object_id:string|null}>(
          "SELECT * FROM retired.erased WHERE serial>? ORDER BY serial", local.applied)) {
          this.remove(item.space, item.object_id);
        }
        if (local.applied !== latest) this.run("UPDATE binding SET applied=?", latest);
      });
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  close() { if (this.db.isOpen) this.db.close(); }

  // Keep deletion records separate from data snapshots. Both files participate in
  // the same rollback-journal transaction. No content or name goes into retired.
  erase(space: string, objectId: string | null) {
    const row = this.run("INSERT INTO retired.erased(space,object_id) VALUES(?,?)", space, objectId);
    this.remove(space, objectId);
    this.run("UPDATE binding SET applied=?", row.lastInsertRowid);
  }

  // A summary can be regenerated for the same source. Journal its own ID so
  // replaying an old withdrawal can never delete a newer interpretation.
  invalidateSummary(space: string, entryId: string) {
    const row = this.get<{ id: string }>(`SELECT s.id FROM summaries s JOIN objects o ON s.entry_id=o.id
      WHERE o.space=? AND s.entry_id=?`, space, entryId);
    if (row) this.erase(space, row.id);
  }

  requireUnusedElsewhere(owner: string, space: string, operation: string) {
    // Pre-upgrade deletion fingerprints are scoped to a single space.
    requireThat(!this.get("SELECT 1 FROM retired.spent WHERE fingerprint IN (?,?)",
      digest(space + "/" + operation), digest(owner + "/" + operation)), "CONFLICT");
    requireThat(!this.get(`SELECT 1 FROM spaces s JOIN receipts r ON r.space=s.id
      WHERE s.owner=? AND s.id<>? AND r.operation_id=? LIMIT 1`, owner, space, operation), "CONFLICT");
  }

  private remove(space: string, objectId: string | null) {
    if (objectId?.startsWith("summary_")) {
      const removed = this.get<{ charge: number }>(`DELETE FROM summaries WHERE id=?
        AND entry_id IN (SELECT id FROM objects WHERE space=?) RETURNING charge`, objectId, space);
      if (removed) this.run("UPDATE spaces SET used=used-? WHERE id=?", removed.charge, space);
      return;
    }
    // Keep an anonymous replay barrier even when an entire space is retired.
    for (const r of this.all<{owner:string; operation_id:string}>(
      `SELECT s.owner,r.operation_id FROM receipts r JOIN spaces s ON s.id=r.space
       WHERE r.space=? AND (? IS NULL OR r.object_id=?)`, space, objectId, objectId)) {
      this.run("INSERT OR IGNORE INTO retired.spent VALUES(?)", digest(r.owner + "/" + r.operation_id));
    }
    if (!objectId) {
      this.run("DELETE FROM spaces WHERE id=?", space);
      return;
    }
    // A restored folder may still contain a child moved out after the snapshot.
    // Stop recovery instead of accidentally cascading the folder deletion into it.
    requireThat(!this.get("SELECT 1 FROM objects WHERE parent=? LIMIT 1", objectId), "UNAVAILABLE");
    this.run("DELETE FROM objects WHERE space=? AND id=?", space, objectId);
    this.run(`UPDATE spaces SET used=(SELECT COALESCE(SUM(charge),0) FROM receipts WHERE space=?)
      + (SELECT COALESCE(SUM(p.charge),0) FROM publications p JOIN objects o ON p.entry_id=o.id WHERE o.space=?)
      + (SELECT COALESCE(SUM(s.charge),0) FROM summaries s JOIN objects o ON s.entry_id=o.id WHERE o.space=?)
      WHERE id=?`, space, space, space, space);
  }
  get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...args) as T[];
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }

  write<T>(block: () => T): T {
    requireDiskReserve(this.home);
    return this.transaction("BEGIN IMMEDIATE", block);
  }

  snapshot<T>(block: () => T): T {
    return this.transaction("BEGIN", block);
  }

  private transaction<T>(begin: "BEGIN" | "BEGIN IMMEDIATE", block: () => T): T {
    this.db.exec(begin);
    try {
      const result = block();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  create(owner: string, name: string, quota: number, creation?: string) {
    return this.write(() => {
      // A fresh proof is still required on every retry. Never use the display
      // name for identity, nor revive a creation after the space was retired.
      const space = creation ? "sp_" + digest("create/" + owner + "/" + creation).slice(0, 24) : id("sp");
      if (creation) {
        requireThat(!this.get("SELECT 1 FROM retired.erased WHERE space=? AND object_id IS NULL", space), "CONFLICT");
        const prior = this.get<Space>("SELECT * FROM spaces WHERE id=?", space);
        if (prior) {
          requireThat(prior.owner === owner && prior.name === name, "CONFLICT");
          return prior.id;
        }
      }
      this.run("INSERT INTO spaces(id,owner,name,quota) VALUES(?,?,?,?)", space, owner, name, quota);
      for (const root of ROOTS) {
        this.run("INSERT INTO objects VALUES(?,?,NULL,?,'folder',?)", id("dir"), space, root, id("v"));
      }
      return space;
    });
  }

  space(owner: string, space: string) {
    const result = this.get<Space>("SELECT * FROM spaces WHERE owner=? AND id=?", owner, space);
    requireThat(result, "DENIED");
    return result;
  }

  roots(space: string) {
    return this.all<Directory>("SELECT id,name,head FROM objects WHERE space=? AND parent IS NULL ORDER BY rowid", space);
  }
}
