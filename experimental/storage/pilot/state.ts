import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PILOT_DATABASE_IDS as app } from "../../../src/database-ids.js";
import { preparePrivateFiles } from "../../../src/habitat/storage.js";
import { check } from "../wire.js";

// One small, private SQLite file per role. The content, consent and counters
// commit together. There are no object paths supplied by peers.
const inspect = (name: string) => fs.lstatSync(name, { throwIfNoEntry: false });

export class State<T> {
  private db: DatabaseSync;
  readonly home: string;
  constructor(directory: string, role: keyof typeof app, initial?: T) {
    const create = initial !== undefined;
    check(directory.trim() && directory !== ":memory:", "DIRECTORY");
    const home = this.home = resolve(directory);
    check(!home.startsWith("\\\\") && home !== dirname(home), "DIRECTORY");
    // Never adopt an existing directory, a junction or an unexpected database.
    check(create ? !inspect(home) : inspect(home)?.isDirectory(), create ? "EXISTS" : "MISSING");
    const parent = dirname(home);
    for (let p = parent; p !== dirname(p); p = dirname(p)) check(inspect(p)?.isDirectory(), "DIRECTORY");
    const file = join(home, role + ".sqlite");
    const files = [file];
    if (create) {
      const stat = fs.statfsSync(parent);
      check(stat.bavail * stat.bsize >= 33 * 1024 * 1024, "DISK_LOW");
    } else {
      for (const suffix of ["", "-journal", "-wal", "-shm"]) {
        const entry = inspect(file + suffix);
        if (suffix && !entry) continue;
        check(entry?.isFile() && entry.nlink === 1 && !suffix.endsWith("wal") && !suffix.endsWith("shm"), "STORAGE");
        if (suffix) files.push(file + suffix);
      }
    }
    try { preparePrivateFiles(home, files, create); }
    catch { throw new Error("STORAGE"); }
    check(inspect(home)?.isDirectory() && inspect(file)?.isFile() && inspect(file)?.nlink === 1, "STORAGE");
    const db = this.db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; PRAGMA temp_store=MEMORY;");
      const id = db.prepare("PRAGMA application_id").get()?.application_id;
      check(id === (create ? 0 : app[role]), "STORAGE");
      db.exec("PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA max_page_count=64;");
      if (create) {
        db.exec("BEGIN IMMEDIATE; PRAGMA application_id=" + app[role] +
          "; CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL) STRICT;");
        db.prepare("INSERT INTO state VALUES(1,?)").run(JSON.stringify(initial));
        db.exec("COMMIT");
      }
      this.read();
    } catch (error) { db.close(); throw error; }
  }

  read(): T {
    const text = this.db.prepare("SELECT data FROM state WHERE id=1").get()?.data;
    check(typeof text === "string" && text.length <= 32_768, "STORAGE");
    return JSON.parse(text);
  }

  update<R>(action: (state: T) => R): R {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const data = this.read();
      const result = action(data);
      const text = JSON.stringify(data);
      check(text.length <= 32_768, "LIMIT");
      this.db.prepare("UPDATE state SET data=? WHERE id=1").run(text);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }
  close() { if (this.db.isOpen) this.db.close(); }
}
