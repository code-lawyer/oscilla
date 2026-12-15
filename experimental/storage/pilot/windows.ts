import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { check } from "../wire.js";
import { type WindowsBudget } from "./limits.js";

const shell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
function args() {
  check(process.platform === "win32", "WINDOWS_REQUIRED");
  const script = readFileSync(new URL("./windows.ps1", import.meta.url), "utf8");
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script];
}

export function checkWindows(limits?: WindowsBudget) {
  if (!limits) return;
  check(process.platform === "win32", "WINDOWS_REQUIRED");
  try {
    const result = execFileSync(shell, args(), {
      input: JSON.stringify({ ...limits, probe: true }), encoding: "utf8", windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"], timeout: 15_000,
    });
    if (result === "ready") return;
  } catch { /* Report a single actionable error without exposing paths. */ }
  throw new Error("LIMITS_UNAVAILABLE");
}

const response = z.strictObject({
  workerInJob: z.literal(true), peakBytes: z.int().positive(), cpuPercent: z.int(), memoryMiB: z.int(),
  payload: z.string().max(512),
});
const result = z.union([z.strictObject({ downloaded: z.boolean(), transport: z.literal("TLSv1.3") }),
  z.strictObject({ error: z.string().regex(/^[A-Z_]{2,40}$/) })]);

// Only a fixed worker from this package is launched. The working directory is
// data on stdin, never a command-line argument, and no signing key is passed.
export async function runWindows(home: string, limits: WindowsBudget) {
  const ts = import.meta.url.endsWith(".ts");
  const file = fileURLToPath(new URL(ts ? "./worker.ts" : "./worker.js", import.meta.url));
  const preload = ts ? '--import "' + import.meta.resolve("tsx") + '" ' : "";
  const input = { ...limits, executable: process.execPath, arguments: preload + '"' + file + '"',
    task: Buffer.from(JSON.stringify({ home, limits })).toString("base64url") };
  const text = await new Promise<string>((resolve, reject) => {
    const child = execFile(shell, args(), { encoding: "utf8", windowsHide: true, timeout: 55_000, maxBuffer: 8192 },
      (error, stdout) => error ? reject(new Error("WORKER_FAILED")) : resolve(stdout.trim()));
    child.stdin?.on("error", () => reject(new Error("WORKER_FAILED")));
    child.stdin?.end(JSON.stringify(input));
  });
  check(text !== "ACTIVE_USER", "ACTIVE_USER");
  const { payload, ...resources } = response.parse(JSON.parse(text));
  check(resources.cpuPercent === limits.cpuPercent && resources.memoryMiB === limits.memoryMiB
    && resources.peakBytes <= limits.memoryMiB * 1048576, "LIMITS_UNAVAILABLE");
  const outcome = result.parse(JSON.parse(payload));
  if ("error" in outcome) throw new Error(outcome.error);
  return { ...outcome, resources };
}
