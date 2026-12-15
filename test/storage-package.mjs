import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("the portable storage package builds off-tree and rehearses without tsx, npm or a source checkout", { timeout: 90000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "oscilla-portable-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const dest = join(root, "独立 test");
  const opts = { cwd: root, timeout: 40000, windowsHide: true, encoding: "utf8", stdio: "pipe" };
  const pack = () => execFileSync(process.execPath, [resolve("experimental/storage/pilot/pack.mjs"), dest], opts);
  pack();
  assert.throws(pack);
  const entry = join(dest, "oscilla.mjs");
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [entry, ...args, "--json"], opts));
  assert.equal(run().state, "off");
  assert.ok(existsSync(join(dest, "node_modules/zod/LICENSE")));
  assert.ok(readFileSync(join(dest, "docs/11-storage-pilot.md"), "utf8").includes("device leave"));
  assert.deepEqual(readdirSync(join(dest, "node_modules")), ["zod"]);
  const files = readdirSync(dest, { recursive: true });
  assert.ok(!files.some(file => /\.(ts|sqlite|pem|map|oscilla-pair.json)$|^(\.env|data|dist|test|public|habitat-ui)([\\/]|$)/.test(file)));
  const receipt = run("demo", "--accept");
  assert.equal(receipt.transport, "TLSv1.3");
  assert.ok(receipt.verifiedBytes > 0 && receipt.verifiedBytes <= 2048);
  assert.ok(receipt.cleaned && receipt.revoked && receipt.sourceAvailable);
  assert.deepEqual(readdirSync(dest, { recursive: true }), files);
});
