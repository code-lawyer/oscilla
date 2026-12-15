import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import fs, { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Habitat } from "../src/habitat/service.js";
import { identity, visit } from "./habitat-fixture.js";

test("a new private home can be retried after a low-space refusal, without losing a later visit", t => {
  const folder = mkdtempSync(join(tmpdir(), "oscilla-storage-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const home = join(folder, "private");
  const stat = fs.statfsSync;
  const low = () => t.mock.method(fs, "statfsSync", () => ({ ...stat(folder), bavail: 1 }));
  const first = low();
  assert.throws(() => new Habitat({ home }).close(), /QUOTA/);
  first.mock.restore();
  const h = new Habitat({ home });
  const key = identity();
  const { space } = visit(h, key);
  h.close();
  const again = low();
  assert.throws(() => new Habitat({ home }).close(), /QUOTA/);
  again.mock.restore();
  const resumed = new Habitat({ home });
  try { assert.equal(visit(resumed, key, space).space, space); } finally { resumed.close(); }
});

test("startup rejects an additional hard link to the primary before use", t => {
  const folder = mkdtempSync(join(tmpdir(), "oscilla-storage-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const home = join(folder, "private");
  new Habitat({ home }).close();
  linkSync(join(home, "habitat.sqlite"), join(folder, "alias.db"));
  assert.throws(() => new Habitat({ home }).close(), /UNAVAILABLE/);
});

for (const target of ["", "habitat.sqlite", "retirements.sqlite"]) {
  test(`startup refuses a shared ${target || "home"} before opening private data`, t => {
    const folder = mkdtempSync(join(tmpdir(), "oscilla-storage-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const home = join(folder, "本机资料 [private] & test");
    new Habitat({ home }).close();
    new Habitat({ home }).close();
    const file = join(home, target);
    const original = readFileSync(join(home, "habitat.sqlite"));
    if (process.platform === "win32") {
      // Grant the Windows Users group read permission on this empty fixture only.
      execFileSync("icacls.exe", [file, "/grant", "*S-1-5-32-545:(R)"], { windowsHide: true });
    } else chmodSync(file, target ? 0o640 : 0o750);
    assert.throws(() => new Habitat({ home }).close(), /PRIVATE_STORAGE/);
    assert.deepEqual(readFileSync(join(home, "habitat.sqlite")), original);
    assert.throws(() => new Habitat({ home }).close(), /PRIVATE_STORAGE/);
  });
}
