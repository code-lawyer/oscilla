import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { HabitatError, requireThat } from "../../src/habitat/common.js";
import { Desk } from "./desk.js";
import { writeInvites } from "./invites.js";
import type { Pilot } from "./identity.js";

// Logical HTTPS body budget, independent of the two storage quotas. Never count or log a ticket's value.
export class Traffic {
  requests = 0;
  sent = 0;
  received = 0;
  add(direction: "sent" | "received", bytes: number) {
    requireThat(this.sent + this.received + bytes <= 4 * 1024 * 1024, "QUOTA");
    this[direction] += bytes;
  }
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

export async function host(pilot: Pilot, writable: boolean, show: (value: object, hint: string) => void) {
  const start = performance.now(), cpu = process.cpuUsage(), meter = new Traffic();
  const desk = new Desk(pilot, writable);
  const stop = new AbortController();
  let stopAt = 0;
  const abort = () => {
    if (!stop.signal.aborted) stopAt = performance.now();
    stop.abort();
  };
  const reader = createInterface({ input: process.stdin, terminal: false });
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
    files = writeInvites(desk.invites);
    online = true;
    reader.on("line", line => {
      if (stop.signal.aborted) return;
      const command = line.trim();
      if (command === "stop") return abort();
      try {
        if (command === "revoke write" || command === "revoke read") {
          const role = command === "revoke write" ? "write" : "read";
          desk.revoke(role);
          files?.remove(role);
        } else if (command === "off a" || command === "off b") desk.disable(command.endsWith("a") ? 0 : 1);
        else if (command === "on a" || command === "on b") desk.enable(command.endsWith("a") ? 0 : 1);
        else requireThat(command === "status", "INVALID");
        show({ state: "status", spaces: desk.status(), roles: Object.keys(files!.paths) }, "当前接待状态");
      } catch {
        show({ state: "rejected" }, "操作未完成，请检查接待状态。");
      }
    });
    show({ state: "online", origin: pilot.origin, expires: desk.expires, ...files.paths, spaces: desk.status() },
      "仅限非敏感测试。邀请文件等同临时凭证，请勿公开。最多接待十分钟。\n" +
      "输入 status、off a、on a、off b、on b、revoke read、revoke write 或 stop。");
    let errors = 0;
    while (!stop.signal.aborted && Date.now() < desk.expires) {
      await wait(650, undefined, { signal: stop.signal });
      try {
        const request = await poll();
        if (stop.signal.aborted || Date.now() >= desk.expires) break;
        requireThat(request && Object.hasOwn(request, "message"), "INVALID");
        const message = desk.handle(request.message);
        if (message) {
          const reply = await exchange(pilot.origin, desk.host, { op: "reply", message }, stop.signal, meter);
          requireThat(reply?.delivered === true, "UNAVAILABLE");
        }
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
    process.stdin.pause();
    try { desk.close(); } finally { files?.clear(); }
    if (online) {
      const usage = process.cpuUsage(cpu);
      show({ state: "metrics", ...meter, elapsedMs: Math.round(performance.now() - start),
        stopMs: Math.ceil(performance.now() - stopAt), cpuMs: Math.round((usage.user + usage.system) / 1000),
        peakRssKiB: process.resourceUsage().maxRSS }, "本轮进程用量，流量仅计 HTTPS 正文。");
    }
  }
}
