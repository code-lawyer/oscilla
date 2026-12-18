import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createPilot } from "../experimental/online/identity.js";
import { handle } from "../web/lib/http.mjs";
import { site } from "../experimental/t20/common.mjs";

test("T20 launchers use guest files only, confirm a synthetic write, and keep reports free of tickets", {timeout: 95000}, async t => {
  const root = mkdtempSync(join(tmpdir(), "oscilla-t20-"));
  t.after(() => rmSync(root, {recursive:true, force:true, maxRetries:5}));
  const pilot = createPilot(join(root, "Oscilla-Online-Pilot"), site);
  const queues = new Map<string, unknown[]>();
  const broker = {
    async send(key: string, message: unknown) {
      if (!queues.has(key)) queues.set(key, []);
      queues.get(key)!.push(message);
    },
    async take(key: string) { return queues.get(key)?.shift() ?? null; },
  };
  const server = createServer((req,res) => {
    req.headers.host = new URL(site).host;
    if (req.url === "/api/status") return void res.end(JSON.stringify({service:"oscilla",mode:"sample",
      writable:false,invitationKeyConfigured:true,revision:"123456789abc"}));
    void handle(req.url === "/api/exchange" ? "host" : "guest", req, res,
      {VERCEL_ENV:"production", OSCILLA_ISSUER:pilot.issuer}, () => broker);
  }).listen(0,"127.0.0.1");
  t.after(() => {server.closeAllConnections(); server.close();});
  await once(server,"listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  // Redirect only the isolated children. No network or real pilot accounts.
  const hook = join(root,"loopback.mjs");
  writeFileSync(hook, [
    "const send=fetch;",
    "globalThis.fetch=(url,opts)=>{",
    "if(!url.startsWith(" + JSON.stringify(site + "/") + ")) throw Error('unexpected site');",
    "return send('http://127.0.0.1:" + address.port + "'+new URL(url).pathname,opts);};",
  ].join("\n"));
  const env = {...process.env, LOCALAPPDATA:root, NODE_OPTIONS:"--import=" + pathToFileURL(hook).href};
  const child = spawn(process.execPath, ["--import","tsx","experimental/t20/host.mjs","write"],
    {env, windowsHide:true, signal:t.signal});
  const closed = once(child,"close");
  t.after(async () => { if (child.exitCode === null) child.kill(); await closed; });
  const visitor = join(root,"guest");
  mkdirSync(join(visitor,"Tickets"),{recursive:true});
  for (const name of ["visitor.mjs","common.mjs"]) copyFileSync(resolve("experimental/t20",name),join(visitor,name));
  copyFileSync(resolve("test/experiments/online_remote.mjs"),join(visitor,"online_remote.mjs"));
  const paths: string[] = [];
  const ready = Promise.withResolvers<void>();
  createInterface({input:child.stdout}).on("line", line => {
    const match = /^(read-1|write-1) (.+)$/.exec(line);
    if (!match) return;
    paths.push(match[2]);
    if (paths.length === 2) ready.resolve();
  });
  await Promise.race([ready.promise,closed.then(() => {throw Error("Host closed before registration");})]);
  const run = (mode: string) => promisify(execFile)(process.execPath, ["visitor.mjs",mode],
    {cwd:visitor,env,windowsHide:true,timeout:40000,signal:t.signal});
  await assert.rejects(run("read"));
  for (const path of paths) copyFileSync(path, join(visitor,"Tickets",path.split(/[\\/]/).at(-1)!));
  await run("read");
  await run("write");
  child.stdin.end("stop\n");
  assert.equal((await closed)[0],0);
  assert.ok(paths.every(path => !existsSync(path)));
  await run("offline");
  const reports = join(root,"Oscilla-T20","Reports");
  const records = readdirSync(reports).map(name => JSON.parse(readFileSync(join(reports,name),"utf8")));
  assert.deepEqual(records.map(r=>r.state).sort(),["VISIT_FAILED","closed","offline","read-only","saved-read-isolated"]);
  assert.doesNotMatch(JSON.stringify(records), /os1\.|oscilla-space|异地来信|room_|entry_|read_receipt/);
  assert.ok(records.find(r=>r.role==="host").process.replies > 0);
});
