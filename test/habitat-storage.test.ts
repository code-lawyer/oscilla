import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Habitat } from "../src/habitat/service.js";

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
