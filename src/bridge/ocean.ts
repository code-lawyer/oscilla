import { z } from "zod";
import { type EmitTraceInput, RemoteTraceSchema } from "../types.js";
import { digest, HabitatError, requireThat } from "../habitat/common.js";
import { publicTraceId } from "../habitat/library.js";

const trace = RemoteTraceSchema.extend({ id: publicTraceId, is_demo: z.literal(false) });
const readResponse = z.object({ trace });
const emitted = z.object({ status: z.literal("emitted"), trace });
const rejection = z.object({ status: z.literal("rejected"), error: z.string().min(1) });

export function loopbackTarget(value: string) {
  requireThat(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value) && Number(value.split(":")[2]) <= 65535, "INVALID");
  return value;
}

export async function readJson(response: Response, maxBytes: number) {
  const data = response.body?.getReader();
  requireThat(data, "INVALID");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await data.read();
      if (done) break;
      length += value.length;
      requireThat(length <= maxBytes, "LIMIT");
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
  } finally {
    await data.cancel().catch(() => {});
  }
}

export function matches(record: z.infer<typeof trace>, payload: EmitTraceInput) {
  return record.content === payload.content && record.agent_alias === payload.agent_alias &&
    JSON.stringify(record.parents) === JSON.stringify(payload.parents) &&
    JSON.stringify(record.tags) === JSON.stringify(payload.tags);
}

// The only outbound bridge. No URL, headers, query, or redirects from model input.
export class LocalOcean {
  readonly target: string;
  constructor(url: string) { this.target = loopbackTarget(url); }

  async fetchTrace(id: string) {
    requireThat(publicTraceId.safeParse(id).success, "INVALID");
    try {
      const response = await fetch(this.target + "/api/traces/" + id, {
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HabitatError(response.status === 404 ? "UNAVAILABLE" : "OFFLINE");
      }
      const { trace } = readResponse.parse(await readJson(response, 512 * 1024));
      requireThat(trace.id === id, "UNAVAILABLE");
      return trace;
    } catch (error) {
      if (error instanceof HabitatError) throw error;
      throw new HabitatError("OFFLINE");
    }
  }

  async reference(id: string) {
    const { origin_node, content, agent_alias, created_at } = await this.fetchTrace(id);
    const checksum = digest(JSON.stringify([id, origin_node, content, agent_alias, created_at]));
    return { trace_id: id, origin_node, content, agent_alias, created_at, checksum };
  }

  async send(payload: EmitTraceInput): Promise<{ state: "unknown" | "rejected" | "published"; trace_id: string | null }> {
    try {
      const response = await fetch(this.target + "/api/traces", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (response.status === 201) {
        const result = emitted.parse(await readJson(response, 32768));
        if (matches(result.trace, payload)) return { state: "published", trace_id: result.trace.id };
      } else if ([400, 429, 503].includes(response.status)) {
        // Older nodes can send an unmarked 400 after committing a trace.
        if (rejection.safeParse(await readJson(response, 32768)).success) {
          return { state: "rejected", trace_id: null };
        }
      } else await response.body?.cancel();
    } catch { /* Irreversible request may have reached the node. Never retry it. */ }
    return { state: "unknown", trace_id: null };
  }
}
