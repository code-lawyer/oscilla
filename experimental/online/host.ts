import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { HabitatError, requireThat } from "../../src/habitat/common.js";
import { Desk } from "./desk.js";
import { writeInvites } from "./invites.js";
import type { Pilot } from "./identity.js";

// Logical HTTPS body budget, independent of the two storage quotas. Never count or log a ticket's value.
export class Traffic {
  requests = 0;
  emptyPolls = 0;
  replies = 0;
  discarded = 0;
  sent = 0;
  received = 0;
  add(direction: "sent" | "received", bytes: number) {
    requireThat(this.sent + this.received + bytes <= 4 * 1024 * 1024, "QUOTA");
    this[direction] += bytes;
  }
}

// Keep the active interval comfortably below the 8 s write proof and 12 s message lifetime.
export function pollDelay(idle: number) {
  return idle < 4 ? 650 : idle < 8 ? 1300 : 2600;
}

async function exchange(origin: string, token: string, body: object, stop: AbortSignal, meter: Traffic) {
  const payload = JSON.stringify(body);
  meter.add("sent", Buffer.byteLength(payload));
  meter.requests++;
  const response = await fetch(origin + "/api/exchange", {
    method: "POST", redirect: "error", signal: AbortSignal.any([stop, AbortSignal.timeout(6000)]),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: payload,
  });
  if (response.status !== 200 || !response.body || !response.headers.get("content-type")?.startsWith("application/json")) {
    await response.body?.cancel();
    throw new HabitatError([401, 403].includes(response.status) ? "DENIED" : "UNAVAILABLE");
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response.body) {
    meter.add("received", part.length);
    size += part.length;
    requireThat(size <= 192 * 1024, "INVALID");
    parts.push(Buffer.from(part));
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

export async function host(pilot: Pilot, writable: boolean, show: (value: object, hint: string) => void,
                           input: Readable = process.stdin,
                           pause: (ms: number, signal: AbortSignal) => Promise<void> =
                             (ms, signal) => wait(ms, undefined, { signal })) {
  const start = performance.now(), cpu = process.cpuUsage(), meter = new Traffic();
  const desk = new Desk(pilot, writable);
  const stop = new AbortController();
  let stopAt = 0;
  const abort = () => {
    if (!stop.signal.aborted) stopAt = performance.now();
    stop.abort();
  };
  const reader = createInterface({ input, terminal: false });
  const timer = setTimeout(abort, Math.max(0, desk.expires - Date.now()));
  reader.once("close", abort);
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  let files: ReturnType<typeof writeInvites> | undefined;
  const poll = () => exchange(pilot.origin, desk.host, { op: "poll" }, stop.signal, meter);
  let online = false;
  try {
    // Do not hand out a ticket until the signed production route has answered.
    const first = await poll();
    requireThat(first?.message === null, "UNAVAILABLE");
    if (stop.signal.aborted) return;
    const active = writeInvites(desk.invites);
    files = active;
    const status = () => ({
      spaces: desk.status(),
      roles: [...new Set(desk.invites.map(i => i.role))],
      guests: desk.invites.map(({ slot, role }) => ({ slot, role, file: active.paths[slot] })),
    });
    online = true;
    reader.on("line", line => {
      if (stop.signal.aborted) return;
      const command = line.trim();
      if (command === "stop") return abort();
      try {
        if (command === "invite read" || command === "invite write") {
          const invite = desk.invite(command === "invite write" ? "write" : "read");
          try { active.add(invite); }
          catch (error) { desk.revoke(invite.slot); throw error; }
        } else if (command.startsWith("revoke ")) {
          const slots = desk.revoke(command.slice(7));
          for (const slot of slots) active.remove(slot);
        } else if (command === "off a" || command === "off b") desk.disable(command.endsWith("a") ? 0 : 1);
        else if (command === "on a" || command === "on b") desk.enable(command.endsWith("a") ? 0 : 1);
        else requireThat(command === "status", "INVALID");
        show({ state: "status", ...status() }, "当前接待状态");
      } catch (e) {
        show({ state: "rejected", error: e instanceof HabitatError ? e.code : "UNAVAILABLE" },
          "操作未完成，请检查接待状态。");
      }
    });
    show({ state: "online", origin: pilot.origin, expires: desk.expires, read: active.paths["read-1"],
      ...(writable ? { write: active.paths["write-1"] } : {}), ...status() },
      "仅限非敏感测试。邀请文件等同临时凭证，请勿公开。最多接待十分钟。\n" +
      "输入 status、off a、on a、off b、on b 或 stop。invite read / invite write 签发新票。\n" +
      "revoke read-1 仅撤销指定编号，revoke read / revoke write 撤销该角色全部邀请。");
    let errors = 0;
    let idle = 0;
    while (!stop.signal.aborted && Date.now() < desk.expires) {
      await pause(pollDelay(idle), stop.signal);
      if (stop.signal.aborted || Date.now() >= desk.expires) break;
      try {
        const request = await poll();
        if (stop.signal.aborted || Date.now() >= desk.expires) break;
        requireThat(request && Object.hasOwn(request, "message"), "INVALID");
        if (request.message === null) {
          idle++;
          meter.emptyPolls++;
          errors = 0;
          continue;
        }
        idle = 0;
        const message = desk.handle(request.message);
        if (message) {
          const reply = await exchange(pilot.origin, desk.host, { op: "reply", message }, stop.signal, meter);
          requireThat(reply?.delivered === true || (reply?.delivered === false && reply.expired === true), "UNAVAILABLE");
          if (reply.delivered) meter.replies++;
          else meter.discarded++;
        } else meter.discarded++;
        errors = 0;
      } catch (e) {
        if (stop.signal.aborted) break;
        // A failed reply never retries the work. Repeated failures end the round.
        if ((e instanceof HabitatError && ["DENIED", "QUOTA"].includes(e.code)) || ++errors >= 3) throw e;
        show({ state: "interrupted" }, "中转暂时中断。若有留文未收到确认，请先回读。");
      }
    }
  } catch (e) {
    if (!stop.signal.aborted) throw e;
  } finally {
    abort();
    clearTimeout(timer);
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    reader.close();
    input.pause();
    try { desk.close(); } finally { files?.clear(); }
    if (online) {
      const usage = process.cpuUsage(cpu);
      show({ state: "metrics", ...meter, elapsedMs: Math.round(performance.now() - start),
        stopMs: Math.ceil(performance.now() - stopAt), cpuMs: Math.round((usage.user + usage.system) / 1000),
        peakRssKiB: process.resourceUsage().maxRSS }, "本轮进程用量，流量仅计 HTTPS 正文。");
    }
  }
}
