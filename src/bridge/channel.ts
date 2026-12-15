import { HabitatError, id, requireThat } from "../habitat/common.js";
import { portNumber } from "./connection.js";
import { readJson } from "./ocean.js";

// One opaque device secret per process. It is never a tool argument, URL or
// model message. Pairing is a distinct, operator-side action.
export class Channel {
  private readonly base = "http://127.0.0.1:" + portNumber() + "/agent/";
  private readonly key = id("device");
  private joined = false;

  async send(action: string, data: unknown = {}) {
    requireThat(/^[a-z_]+$/.test(action), "INVALID");
    const response = await fetch(this.base + action, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.key, "X-Oscilla-Local": "1" },
      body: JSON.stringify(data),
    });
    const result = await readJson(response, 192 * 1024);
    if (response.ok && action === "join") this.joined = true;
    if (response.ok && action === "leave") this.joined = false;
    if (!response.ok && (!result || typeof result !== "object" || !("error" in result))) throw new HabitatError("DENIED");
    return { ok: response.ok, status: response.status, result };
  }

  async close() {
    if (this.joined) await this.send("leave").catch(() => {});
  }
}
