// Host-side smoke test. Only use disposable containers and Docker-created volumes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const image = process.argv[2];
assert.match(image ?? "", /^sha256:[a-f0-9]{64}$/, "Pass the local image ID from docker build -q .");
const check = readFileSync(new URL("./ocean-container.mjs", import.meta.url));
const docker = (args, input) => execFileSync("docker", args, { input, maxBuffer: 8 * 1024 * 1024 });
const id = args => docker(args).toString().trim();
const start = (...args) => id(["run", "--detach", "--network", "none", "--env", "NODE_ID=oscilla-ci-smoke",
  "--env", "SYNC_INTERVAL_MS=0", "--env", "EMIT_COOLDOWN_SEC=300", "--env", "SEED_DEMO=false", ...args, image]);
const verify = (container, phase) => JSON.parse(docker(
  ["exec", "-i", container, "node", "--input-type=module", "-", phase], check).toString());
const remove = container => docker(["rm", "--force", "--volumes", container]);

async function healthy(container) {
  for (let i = 0; i < 45; i++) {
    const state = JSON.parse(id(["inspect", "--format", "{{json .State}}", container]));
    assert.ok(state.Running && state.Health, "Expected running container with an image health check");
    if (state.Health.Status === "healthy") return;
    await delay(1000);
  }
  assert.fail("Image health check did not pass");
}

let original, snapshot;
const first = start();
try {
  original = verify(first, "seed");
  snapshot = docker(["exec", first, "cat", "/app/data/snapshot.db"]);
  docker(["restart", first]);
  assert.deepEqual(verify(first, "verify"), original);
  await healthy(first);
  console.log("PASS non-root UID", original.uid, "health, live backup, restart, citations and cooldown");
} finally { remove(first); }

// The source volume is now gone. Write as the image user so the restored DB
// and its WAL are usable without running the application as root.
const volume = id(["volume", "create"]);
const mount = ["--volume", volume + ":/app/data"];
try {
  docker(["run", "--rm", "--network", "none", "-i", ...mount, image, "node", "-e",
    "const fs = require('node:fs'); fs.writeFileSync(process.env.DB_PATH, fs.readFileSync(0), {flag:'wx', mode:0o600})"],
    snapshot);
  const restored = start(...mount);
  try {
    assert.deepEqual(verify(restored, "verify"), original);
    await healthy(restored);
    console.log("PASS fresh volume restore, integrity check, same trace IDs, citations and cooldown");
  } finally { remove(restored); }
} finally { docker(["volume", "rm", volume]); }
