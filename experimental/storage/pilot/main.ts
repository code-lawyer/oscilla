import { check } from "../wire.js";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { demo } from "./demo.js";
import { Device } from "./device.js";
import { Relay } from "./relay.js";
import { block, type Limits, maxContributors, policy, windowsBudget } from "./limits.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const usage = import.meta.url.endsWith(".ts") ? "npm run storage:pilot --" : "node oscilla.mjs";
function print(value: object, title: string) {
  if (!json) console.log(title);
  console.log(JSON.stringify(value, null, json ? undefined : 2));
}

const booleans = new Set(["accept", "lan", "json", "drop-copy", "all"]);
const limits = ["copy-bytes", "reserve-mib", "daily-kib", "window-utc", "memory-mib", "cpu-percent", "idle-seconds"];
const flags: Record<string, string[]> = {
  "device prepare": [], "device status": [], "device review": ["invite", ...limits],
  "device join": ["invite", "confirm", "lan", "accept", ...limits],
  "device pause": [], "device resume": [], "device sync": [], "device leave": [], "device notify": [],
  "device limits": [...limits, "drop-copy"],
  "relay prepare": ["request", "confirm", "accept", "host", "port", "seconds", "lan"],
  "relay add": ["request", "confirm", "accept", "lan"],
  "relay serve": ["lan"], "relay status": [], "relay revoke": ["lease", "all"],
};
function options(allowed: string[], rehearsal = false) {
  const names = rehearsal ? ["json", ...allowed] : ["home", "json", ...allowed];
  const values: Record<string, string> = Object.create(null);
  for (let i = rehearsal ? 1 : 2; i < args.length; i++) {
    const name = args[i].slice(2);
    check(args[i].startsWith("--") && names.includes(name) && !(name in values), "USAGE");
    const value = booleans.has(name) ? "yes" : args[++i];
    check(value && !value.startsWith("--"), "USAGE");
    values[name] = value;
  }
  if (!rehearsal) check(values.home, "USAGE");
  return values;
}

function handoff(name: string) {
  check(name, "USAGE");
  const file = resolve(name);
  check(!file.startsWith("\\\\"), "PAIRING_FILE");
  const entry = lstatSync(file);
  check(entry.isFile() && entry.size > 0 && entry.size <= 8192, "PAIRING_FILE");
  return JSON.parse(readFileSync(file, "utf8"));
}

function savePair(home: string, name: string, pair: { data: unknown; fingerprint: string }) {
  const file = join(resolve(home), name + ".oscilla-pair.json");
  writeFileSync(file, JSON.stringify(pair.data) + "\n", { mode: 0o600, flag: "wx" });
  print({ file, fingerprint: pair.fingerprint }, "只交付这一份公开配对文件，指纹请通过另一条可信渠道核对。切勿交出整个目录。");
}

function number(value?: string) {
  if (value === undefined) return undefined;
  check(/^\d{1,10}$/.test(value), "USAGE");
  return Number(value);
}
function localPolicy(v: Record<string, string>, prior?: Limits) {
  const windows = process.platform === "win32" || ["memory-mib", "cpu-percent", "idle-seconds"].some(key => key in v);
  return policy.parse({
    copyBytes: number(v["copy-bytes"]) ?? prior?.copyBytes,
    reserveMiB: number(v["reserve-mib"]) ?? prior?.reserveMiB,
    dailyKiB: number(v["daily-kib"]) ?? prior?.dailyKiB,
    windowUTC: v["window-utc"] ?? prior?.windowUTC,
    windows: windows ? windowsBudget.parse({
      memoryMiB: number(v["memory-mib"]) ?? prior?.windows?.memoryMiB,
      cpuPercent: number(v["cpu-percent"]) ?? prior?.windows?.cpuPercent,
      idleSeconds: number(v["idle-seconds"]) ?? prior?.windows?.idleSeconds,
    }) : undefined,
  });
}

async function serve(relay: Relay, lan: boolean) {
  const server = await relay.listen(lan);
  const { host, port, expires } = relay.invitation().data;
  try {
    print({ state: "listening", host, port, expires }, "中继已启动。输入 stop 或按 Ctrl+C 停止，授权到期也会停止。");
    await new Promise<void>(resolve => {
      const input = createInterface({ input: process.stdin, terminal: false });
      const finish = () => {
        clearTimeout(timer);
        input.close();
        process.stdin.pause();
        process.off("SIGINT", finish);
        process.off("SIGTERM", finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(0, expires - Date.now()));
      input.on("line", value => { if (value.trim() === "stop") finish(); });
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);
    });
  } finally { await server.close(); }
}

async function main() {
  const requested = args.filter(arg => arg !== "--json");
  if (!requested.length || (requested.length === 1 && requested[0] === "--help")) {
    print({ state: "off", usage, scope: "one synthetic public trace" }, "尚未加入。仅处理一份合成公开材料。");
    if (!json) console.log([
      "本机演练  " + usage + " demo --accept [--copies 1至" + maxContributors + "]",
      "设备端  device prepare | review | join | status | sync | pause | limits | resume | leave | notify",
      "中继端  relay prepare | add | serve | status | revoke (--lease 编号 或 --all)",
      "两个角色各用单独的新目录。每条命令指定 --home，首次请阅读 docs/11-storage-pilot.md。",
      "加入需要 --accept 和已独立核对的 --confirm。回环地址以外还需要双方显式选择 --lan。",
    ].join("\n"));
    return;
  }
  if (args[0] === "demo") {
    const v = options(["accept", "copies"], true);
    const copies = number(v.copies) ?? 1;
    check(v.accept && copies >= 1 && copies <= maxContributors, "USAGE");
    return print(await demo(localPolicy({}), copies), "本机演练完成。各身份已读回公开副本、退出并清理临时目录。");
  }
  const [role, action] = args;
  const command = role + " " + action;
  const permitted = flags[command];
  check(permitted, "USAGE");
  const v = options(permitted);
  if (command === "relay prepare" || command === "relay add") check(v.request && v.confirm && v.accept, "USAGE");
  if (command === "relay revoke") check(!!v.lease !== !!v.all, "USAGE");
  if (command === "device review") check(v.invite, "USAGE");
  if (command === "device join") check(v.invite && v.confirm && v.accept, "USAGE");
  if (command === "device limits") check(v["drop-copy"] || limits.some(name => name in v), "USAGE");
  if (role === "relay") {
    const relay = action === "prepare" ? Relay.prepare(v.home, {
      request: handoff(v.request), confirm: v.confirm, accept: !!v.accept, host: v.host, port: number(v.port),
      seconds: number(v.seconds), lan: !!v.lan,
    }) : Relay.open(v.home);
    try {
      if (action === "prepare") return savePair(v.home, "invitation", relay.invitation());
      if (action === "add") {
        const next = relay.add({ request: handoff(v.request), confirm: v.confirm, accept: !!v.accept, lan: !!v.lan });
        return savePair(v.home, "invitation-" + next.data.lease, next);
      }
      if (action === "serve") return await serve(relay, !!v.lan);
      print(action === "revoke" ? relay.revoke(v.lease) : relay.status(), "中继记录只表示最近核验结果，不能据此推断实时在线。");
    } finally { relay.close(); }
    return;
  }
  const device = action === "prepare" ? Device.prepare(v.home) : Device.open(v.home);
  try {
    if (action === "prepare") return savePair(v.home, "request", device.request());
    if (action === "review") {
      const limits = localPolicy(v);
      const info = device.review(handoff(v.invite), limits);
      const unit = block / 1024;
      return print({ ...info, expiresUTC: new Date(info.expires).toISOString(), limits,
        startsAutomatically: false,
        charge: { initialKiB: 3 * unit, readbackKiB: 2 * unit, withdrawalKiB: unit,
          accounting: "每次尝试先扣 " + unit + " KiB。按 UTC 日记账，仅约束应用请求，不代表网卡实际字节。" },
        visibility: "中继可见连接 IP、设备公钥、授权号、请求时间、公开正文和读回结果。凭证及副本保存在本机受限目录，未做静态加密。",
        exit: "device leave 可离线清理本机。device notify 单独通知中继。来源原件保留。",
      }, "核对中继地址、运营者、期限、预算和独立收到的指纹。尚未联网。");
    }
    if (action === "join") device.join({
      invite: handoff(v.invite), confirm: v.confirm, accept: !!v.accept, lan: !!v.lan,
      limits: localPolicy(v, device.reviewedLimits(v.confirm)),
    });
    if (action === "sync") return print(await device.sync(), "已完成加密回读与来源核验。");
    if (action === "limits") device.configure(localPolicy(v, device.status().limits), !!v["drop-copy"]);
    if (action === "pause") device.pause();
    if (action === "resume") device.resume();
    if (action === "leave") device.leave();
    if (action === "notify") await device.notify();
    const state = device.status();
    print(state, state.revocation === "pending" ? "本机已退出并清理。远端尚未确认，可用 device notify 单独补交撤销请求。"
      : state.revocation === "manual" ? "本机已退出并清理。无法签署撤销请求，请让中继按申请指纹撤销，或等待邀请到期。"
      : "设备状态");
  } finally { device.close(); }
}

try { await main(); }
catch (error) {
  const reason = error instanceof Error && /^[A-Z_]{2,40}$/.test(error.message) ? error.message : "INVALID";
  print({ ok: false, error: reason }, reason === "REVIEW_FIRST" || reason === "REVIEW_CHANGED"
    ? "请先用 device review 核对本次邀请和预算。加入时可省略已预览的预算参数，要改动时请重新预览。"
    : reason === "WITHDRAWAL_RESERVE"
    ? "本次缩额会用尽撤销预留。设备保持暂停，额度未改。可直接离线退出，或为今日已用量再留 32 KiB。"
    : "未完成，请核对命令、授权和设备状态。");
  process.exitCode = reason === "USAGE" || reason === "INVALID" ? 2 : 1;
}
