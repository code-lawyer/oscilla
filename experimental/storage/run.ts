import { fork } from "node:child_process";
import { once } from "node:events";
import { z } from "zod";
import { TrialDevice } from "./device.js";
import { check, host, invitation } from "./wire.js";

const state = z.strictObject({ phase: z.string(), confirmed: z.int(), sourceAvailable: z.boolean() });

export async function runTrial() {
  const device = new TrialDevice();
  const child = fork(new URL("./authority.ts", import.meta.url), [], {
    execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true,
  });
  const stop = new AbortController();
  const done = new Promise<number | null>(resolve => {
    child.once("exit", code => { stop.abort(); resolve(code); });
    child.on("error", () => { stop.abort(); resolve(null); });
  });
  const cancel = () => { stop.abort(); void device.leave(); };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  async function ask(message: string) {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
    const reply = once(child, "message", { signal });
    if (child.connected && !signal.aborted) child.send(message);
    return (await reply)[0] as unknown;
  }
  try {
    check(child.pid && child.pid !== process.pid);
    await device.accept(invitation.parse(await ask(device.publicKey)));
    const bytes = device.storedBytes;
    const stored = state.parse(await ask("status"));
    check(stored.phase === "stored" && stored.confirmed === 0);
    await device.readBack();
    const read = state.parse(await ask("status"));
    check(read.phase === "verified" && read.confirmed === 1);
    const { cleaned, revoked } = await device.leave();
    const exit = state.parse(await ask("status"));
    check(cleaned && revoked && exit.phase === "revoked" && exit.confirmed === 0 && exit.sourceAvailable);
    return { state: "finished", processes: 2, host, bytes, confirmedAfterStore: stored.confirmed,
      confirmedAfterRead: read.confirmed, confirmedAfterExit: exit.confirmed, cleaned, revoked, sourceAvailable: exit.sourceAvailable };
  } finally {
    await device.leave();
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill(), 3000);
    const code = await done;
    clearTimeout(timer);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    check(code === 0, "RELAY_EXIT");
  }
}
