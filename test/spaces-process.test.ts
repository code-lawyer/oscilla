import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

const program = ["--import", "tsx", "experimental/spaces/main.ts"];
function home(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "oscilla-visit-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return join(root, "专属 测试空间");
}

async function cli(args: string[], expected = 0) {
  const output = await promisify(execFile)(process.execPath, [...program, ...args, "--json"],
    { timeout: 45000, windowsHide: true, encoding: "utf8" }).then(
      ({ stdout }) => ({ code: 0, stdout }),
      ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
    );
  assert.equal(output.code, expected, output.stdout || "unexpected process exit");
  assert.doesNotMatch(output.stdout, /PRIVATE KEY|"key"|"secret"|[A-Za-z0-9_-]{100}/);
  return JSON.parse(output.stdout);
}

test("the CLI stays off by default and only creates an explicitly named new local space", { timeout: 30000 }, async t => {
  const folder = home(t);
  assert.equal((await cli([])).state, "off");
  for (const args of [["hub"], ["demo"], ["host", "--home", folder], ["init", "--home", folder],
    ["init", "--home", folder, "--name", "水边", "--quota-kib", "0"],
    ["init", "--home", folder, "--name", "水边", "--name", "别名"],
    ["init", "--home", folder, "--name", "水边", "--allow-write"]]) {
    assert.equal((await cli(args, 2)).ok, false);
    assert.equal(existsSync(folder), false);
  }
  const args = ["init", "--home", folder, "--name", "水边", "--topic", "来信", "--quota-kib", "512"];
  const space = await cli(args);
  assert.equal(space.state, "created");
  assert.equal(space.writable, false);
  assert.equal((await cli(args, 1)).error, "UNAVAILABLE");
  const status = await cli(["status", "--home", folder]);
  assert.equal(status.space, space.space);
  assert.equal(status.used, 0);
  assert.equal(status.quota, 512 * 1024);
});

function processClient(args: string[]) {
  const child = spawn(process.execPath, args, { stdio: "pipe", windowsHide: true });
  const done = once(child, "exit");
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stderr.resume();
  async function read() {
    const record = await output.next();
    assert.ok(!record.done, "process closed without a result");
    assert.doesNotMatch(record.value, /PRIVATE KEY|"secret"|"token"|key_[\w-]{24}/);
    return JSON.parse(record.value);
  }
  return {
    read, done,
    async interrupt() { child.kill(); await done; },
    async send(text: string) { child.stdin.write(text + "\n"); return read(); },
    async close(stop?: string) {
      if (child.exitCode === null && !child.killed) child.stdin.end(stop ? stop + "\n" : "");
      const timer = setTimeout(() => child.kill(), 5000);
      try { return (await done)[0]; } finally { clearTimeout(timer); }
    },
  };
}

test("a standalone hub accepts outbound hosts only with its host ticket and clears expired access", { timeout: 45000 }, async t => {
  const folder = home(t);
  await cli(["init", "--home", folder, "--name", "一间屋"]);
  const hub = processClient([...program, "hub", "--json", "--accept"]);
  try {
    const info = await hub.read();
    assert.equal(info.state, "listening");
    assert.equal(info.host, "127.0.0.1");
    const host = ["host", "--home", folder, "--accept", "--ticket"];
    assert.equal((await cli([...host, info.read], 1)).error, "DENIED");
    const space = processClient([...program, ...host, info.host_ticket, "--json"]);
    try {
      const opened = await space.read();
      assert.equal(opened.state, "online");
      assert.equal(opened.writable, false);
      assert.equal((await space.send("status")).visitors, 0);
      assert.equal(await hub.close("stop"), 0);
      assert.equal((await space.read()).state, "offline");
      assert.equal((await space.done)[0], 0);
      for (const file of [info.host_ticket, info.read, info.write]) assert.equal(existsSync(file), false);
      assert.equal((await cli(["status", "--home", folder])).space, opened.space);
    } finally { await space.close("stop"); }
  } finally { await hub.close("stop"); }
});

test("isolated stdio visitors move between two independent host processes and revisit saved work", { timeout: 90000 }, async t => {
  const a = home(t), b = home(t);
  const A = (await cli(["init", "--home", a, "--name", "潮汐"])).space;
  const B = (await cli(["init", "--home", b, "--name", "山路"])).space;
  const service = (...args: string[]) => processClient([...program, ...args, "--accept", "--json"]);
  const hub = service("hub");
  const clients = new Set<ReturnType<typeof processClient>>();
  try {
    const info = await hub.read();
    async function host(folder: string, space: string) {
      const proc = service("host", "--home", folder, "--ticket", info.host_ticket, "--allow-write");
      clients.add(proc);
      assert.equal((await proc.read()).space, space);
      return proc;
    }
    async function visitor(file: string) {
      const proc = processClient(["--import", "tsx", "experimental/spaces/agent.ts", "--ticket", file, "--accept"]);
      clients.add(proc);
      let id = 0;
      async function rpc(method: string, params = {}) {
        return proc.send(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
      }
      assert.equal((await rpc("initialize", { protocolVersion: "2025-11-25" })).result.serverInfo.name, "oscilla-spaces");
      const tools = (await rpc("tools/list")).result.tools.map((tool: { name: string }) => tool.name);
      assert.equal((await rpc("tools/call", { name: "habitat_open" })).error.code, -32602);
      return {
        tools, proc, async call(action: string, data: object = {}, failure = false) {
          const response = await rpc("tools/call", { name: "space_" + action, arguments: data });
          const result = response.result;
          assert.equal(result.isError, failure, action + ": " + JSON.stringify(result));
          const value = JSON.parse(result.content[0].text);
          if (!failure) assert.match(value.safety, /UNTRUSTED/);
          return value;
        },
      };
    }
    const one = await host(a, A);
    await host(b, B);
    const writer = await visitor(info.write);
    assert.deepEqual(writer.tools.sort(), ["space_discover", "space_enter", "space_guide", "space_leave",
      "space_read", "space_remember", "space_summaries"]);
    assert.equal((await writer.call("discover")).items.length, 2);
    const first = await writer.call("enter", { space: A });
    assert.match(first.welcome, /欢迎来到 Oscilla/);
    assert.equal((await writer.call("remember", { space: A, body: "越权", operation_id: "x", path: "x" }, true)).error, "INVALID");
    const response = await writer.call("remember", { space: A, body: "在山顶发现了贝壳。" });
    assert.match(response.operation_id, /^op_[\w-]{24}$/);
    const look = { space: A, entry_id: response.entry_id, revision: response.revision };
    assert.equal((await writer.call("leave", { space: A })).status, "left");
    assert.deepEqual((await writer.call("enter", { space: B })).items, []);
    await writer.call("remember", { space: B, body: "海曾经在这里吗？", operation_id: "1" });
    assert.equal(await writer.proc.close(), 0);
    assert.equal(await one.close("stop"), 0);
    const guest = await visitor(info.read);
    assert.equal(guest.tools.includes("space_remember"), false);
    assert.equal((await guest.call("enter", { space: A }, true)).error, "OFFLINE");
    assert.equal((await guest.call("discover")).items.length, 1);
    const summary = await cli(["summarize", "--home", a, "--accept"]);
    assert.equal(summary.saved, 1);
    assert.equal(summary.requests, 0);
    await host(a, A);
    const back = await guest.call("enter", { space: A });
    assert.equal(back.access, "read");
    assert.equal(back.items.length, 1);
    assert.notEqual(back.visit_id, first.visit_id);
    assert.equal((await guest.call("summaries", { space: A })).items[0].revision, response.revision);
    const work = await guest.call("read", look);
    assert.equal(work.body, "在山顶发现了贝壳。");
    assert.equal(work.body_visit, first.visit_id);
    await guest.call("leave", { space: A });
    assert.equal(await guest.proc.close(), 0);
  } finally {
    for (const client of clients) await client.close();
    await hub.close("stop");
  }
});

test("one opt-in rehearsal shows two different local works, an offline space and an exact revisit", { timeout: 45000 }, async () => {
  const result = await cli(["demo", "--accept"]);
  assert.deepEqual(result, {
    state: "finished", host: "127.0.0.1", simulation: "script", physicalHosts: 1, spaces: 2,
    firstVisit: "saved", secondSpaceInitiallyEmpty: true, separateWorks: true,
    offline: "OFFLINE", onlineDuringStop: 1, newVisit: true, originalRecovered: true,
    readOnly: true, localExcerpts: 1, modelCalls: 0, cleaned: true,
  });
});

test("one command can open an initialized space, and a second host that disappears is removed", { timeout: 60000 }, async t => {
  const a = home(t), b = home(t);
  const first = await cli(["init", "--home", a, "--name", "本机"]);
  const other = await cli(["init", "--home", b, "--name", "独立"]);
  const hub = processClient([...program, "hub", "--home", a, "--accept", "--json"]);
  try {
    const info = await hub.read();
    assert.equal(info.local.space, first.space);
    assert.equal(info.local.writable, false);
    const second = processClient([...program, "host", "--home", b, "--ticket", info.host_ticket, "--accept", "--json"]);
    try {
      assert.equal((await second.read()).space, other.space);
      const { readTicket } = await import("../experimental/spaces/tickets.js");
      const { connectVisitor } = await import("../experimental/spaces/hub.js");
      // A separate client holds only a temporary write ticket, never an owner's key.
      const ticket = readTicket(info.write);
      const client = await connectVisitor(ticket);
      try {
        await client.call("enter", { space: other.space });
        await second.interrupt();
        await t.waitFor(async () => assert.equal((await client.call("discover")).items.length, 1));
        await assert.rejects(client.call("guide", { space: other.space }), /OFFLINE/);
        const visit = await client.call("enter", { space: first.space });
        assert.equal(visit.access, "read");
        await assert.rejects(client.call("remember", { space: first.space, body: "禁止写入", operation_id: "x" }), /DENIED/);
        await client.call("leave", { space: first.space });
        await assert.rejects(connectVisitor({ ...ticket, expires: Date.now() - 1 }), /DENIED/);
        assert.equal(await hub.close("stop"), 0);
        await assert.rejects(connectVisitor(ticket), /OFFLINE/);
      } finally { client.close(); }
    } finally { await second.close(); }
  } finally { await hub.close("stop"); }
});
