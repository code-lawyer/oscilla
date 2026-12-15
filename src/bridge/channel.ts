import { HabitatError, id, requireThat } from "../habitat/common.js";
import { portNumber } from "./connection.js";
import { readLocalJson, requestLocal } from "./loopback.js";

// One opaque device secret per process. It is never a tool argument, URL or
// model message. Pairing is a distinct, operator-side action.
export class Channel {
  private readonly base = "http://127.0.0.1:" + portNumber() + "/agent/";
  private readonly key = id("device");
  private joined = false;

  async send(action: string, data: unknown = {}) {
    requireThat(/^[a-z_]+$/.test(action), "INVALID");
    const response = await requestLocal(this.base + action, {
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: "Bearer " + this.key, "X-Oscilla-Local": "1" },
      body: JSON.stringify(data),
    });
    const status = response.statusCode ?? 0;
    const ok = status >= 200 && status < 300;
    if (status >= 300 && status < 400) { response.destroy(); throw new HabitatError("OFFLINE"); }
    const result = await readLocalJson(response, 192 * 1024);
    if (ok && action === "join") this.joined = true;
    if (ok && action === "leave") this.joined = false;
    if (!ok && (!result || typeof result !== "object" || !("error" in result))) throw new HabitatError("DENIED");
    return { ok, status, result };
  }

  async close() {
    if (this.joined) await this.send("leave").catch(() => {});
  }
}
