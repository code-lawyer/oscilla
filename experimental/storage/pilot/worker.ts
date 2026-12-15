import { createInterface } from "node:readline";
import { z } from "zod";
import { Device } from "./device.js";
import { windowsBudget } from "./limits.js";

const input = createInterface({ input: process.stdin, terminal: false });
const cancel = new AbortController();
const stop = () => cancel.abort(new Error("ACTIVE_USER"));
input.once("line", async line => {
  input.on("line", stop);
  input.on("close", stop);
  try {
    const task = z.strictObject({ home: z.string(), limits: windowsBudget })
      .parse(JSON.parse(Buffer.from(line, "base64url").toString("utf8")));
    const { downloaded, transport } = await Device.runWithinJob(task.home, task.limits, cancel.signal);
    console.log(JSON.stringify({ downloaded, transport }));
  } catch (error) {
    console.log(JSON.stringify({ error: error instanceof Error && /^[A-Z_]{2,40}$/.test(error.message)
      ? error.message : "WORKER_FAILED" }));
  } finally {
    input.close();
    process.stdin.destroy();
  }
});
