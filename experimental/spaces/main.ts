import { createInterface } from "node:readline";
import { demo } from "./demo.js";
import { hostSpace, startHub } from "./hub.js";
import { readTicket, writeTickets } from "./tickets.js";
import { loopback } from "./transport.js";
import { parseArgs } from "node:util";
import { HabitatError } from "../../src/habitat/common.js";
import { Space } from "./space.js";

class Usage extends Error {}
function check(condition: unknown): asserts condition {
  if (!condition) throw new Usage();
}
const flags = {
  home: { type: "string" }, name: { type: "string" }, topic: { type: "string" },
  "quota-kib": { type: "string" }, ticket: { type: "string" },
  accept: { type: "boolean" }, "allow-write": { type: "boolean" }, json: { type: "boolean" },
} as const;

function options(args: string[], permitted: string[]) {
  try {
    const { values, tokens } = parseArgs({ args, options: flags, tokens: true });
    check(tokens.length === Object.keys(values).length);
    check(Object.keys(values).every(k => k === "json" || permitted.includes(k)));
    return values;
  } catch { throw new Usage(); }
}

const json = process.argv.includes("--json");
function show(value: object, hint: string) {
  if (!json) console.log(hint);
  console.log(JSON.stringify(value, null, json ? undefined : 2));
}

async function waitForStop(stopped: Promise<void>, status?: () => object) {
  const reader = createInterface({ input: process.stdin, terminal: false });
  const stop = () => reader.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const done = new Promise<void>(resolve => reader.once("close", resolve));
    reader.on("line", line => {
      if (line.trim() === "stop") stop();
      else if (line.trim() === "status" && status) show(status(), "本接待进程的空间状态");
    });
    await Promise.race([done, stopped]);
  } finally {
    stop();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.stdin.pause();
  }
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!action || action === "--help" || action === "--json") {
    check(!args.length);
    return show({ state: "off" }, [
      "独立空间默认关闭。仅使用可向受邀访客公开的非敏感材料。",
      "demo --accept                         在两个临时空间演练来访与重开",
      "init --home 新目录 --name 空间名       建立专属空间，可加 --topic 主题 --quota-kib 容量",
      "status --home 目录                     查看已用容量和待摘录数量",
      "hub --accept [--home 目录]             启动本机枢纽，可同时接待一个空间。允许留文加 --allow-write",
      "host --home 目录 --ticket 接待票据 --accept   接待访客，默认只读。允许留文加 --allow-write",
      "summarize --home 目录 --accept          在本机整理一批短摘录",
    ].join("\n"));
  }
  if (action === "demo") {
    check(options(args, ["accept"]).accept);
    return show(await demo(), "单机脚本演练完成。两处各留一篇，停止其中一处后另一处仍可读。原空间重开后，新访客取回了原稿。已清理临时空间。");
  }
  if (action === "hub") {
    const v = options(args, ["accept", "home", "allow-write"]);
    check(v.accept && (!v["allow-write"] || v.home));
    const hub = await startHub();
    let local: Space | undefined;
    let live: Awaited<ReturnType<typeof hostSpace>> | undefined;
    try {
      if (v.home !== undefined) {
        check(v.home.trim());
        local = Space.open(v.home, !!v["allow-write"]);
        live = await hostSpace(local, hub.tickets.host);
      }
      const files = writeTickets(hub.tickets);
      try {
        show({ state: "listening", host: loopback, expires: hub.tickets.read.expires, ...files.paths, local: local?.status() },
          "枢纽仅在本机接待，30 分钟后关闭。票据路径仅交给对应进程。输入 stop 关闭。");
        await waitForStop(live ? Promise.race([hub.stopped, live.stopped]) : hub.stopped, local?.status.bind(local));
      } finally { files.clear(); }
    } finally {
      await hub.close();
      await live?.close();
      local?.close();
    }
    return;
  }
  if (action === "host") {
    const v = options(args, ["home", "ticket", "accept", "allow-write"]);
    check(v.home && v.ticket && v.accept);
    const auth = readTicket(v.ticket);
    if (auth.role !== "host") throw new HabitatError("DENIED");
    const space = Space.open(v.home, !!v["allow-write"]);
    try {
      const live = await hostSpace(space, auth);
      try {
        show({ state: "online", ...space.status() }, "已开放受邀来访。输入 status 查看容量和访客数，输入 stop 停止接待并保留作品。");
        await waitForStop(live.stopped, () => space.status());
      } finally { await live.close(); }
      return show({ state: "offline", retained: true }, "已停止接待，作品仍保留在原设备。");
    } finally { space.close(); }
  }
  if (action === "summarize") {
    const { home, accept } = options(args, ["home", "accept"]);
    check(home && accept);
    const space = Space.open(home);
    try { return show(await space.summarize(), "本机已完成一批摘录，原稿保留。"); }
    finally { space.close(); }
  }
  if (action === "init") {
    const v = options(args, ["home", "name", "topic", "quota-kib"]);
    const size = v["quota-kib"] ?? "1024";
    check(v.home && v.name?.trim() && /^[1-9]\d{0,4}$/.test(size) && Number(size) <= 10240);
    const info = Space.create(v.home, { name: v.name, topic: v.topic, quotaKiB: Number(size) });
    return show({ state: "created", ...info }, "已在本机创建空白空间，未开放来访。");
  }
  if (action === "status") {
    const { home } = options(args, ["home"]);
    check(home);
    const space = Space.open(home);
    try {
      const { used, quota, summary_pending } = space.status();
      return show({ ...space.card, writable: undefined, used, quota, summary_pending }, "本地容量以字节计。在线状态请在接待窗口查询。");
    } finally { space.close(); }
  }
  throw new Usage();
}

main().catch(error => {
  const code = error instanceof Usage ? "USAGE" : error instanceof HabitatError ? error.code : "UNAVAILABLE";
  show({ ok: false, error: code }, "操作未完成。请核对命令、专用目录和访问权限，参阅 docs/12-independent-spaces.md。");
  process.exitCode = code === "USAGE" ? 2 : 1;
});
