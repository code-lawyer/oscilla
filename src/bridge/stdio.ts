import { once } from "node:events";
import { z } from "zod";
import { HabitatError } from "../habitat/common.js";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const request = z.object({
  jsonrpc: z.literal("2.0"), method: z.string().max(120),
  id: z.union([z.string().max(200), z.number().int()]).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});
function failure(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

type StdioTools<K extends string> = {
  prefix: string;
  schemas: Record<K, z.ZodType>;
  descriptions: Record<K, string>;
  enabled?: (action: K) => boolean;
  serverInfo: { name: string; version: string };
  instructions: string;
  invoke: (action: K, args: unknown) => Promise<{ ok: boolean; result: unknown }>;
};

// Transport only. Each caller provides its own fixed tool set, instructions
// and authorization path. No connector gains the other one's tools.
export async function serveTools<K extends string>(options: StdioTools<K>) {
  const available = (Object.keys(options.schemas) as K[]).filter(k => options.enabled?.(k) ?? true).map(name => {
    const { $schema, ...schema } = z.toJSONSchema(options.schemas[name], { io: "input", target: "draft-7" });
    return { name: options.prefix + name, description: options.descriptions[name], inputSchema: { type: "object", ...schema } };
  });
  let initialized = false;
  async function handle(line: Buffer) {
    let value;
    try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)); }
    catch { return failure(null, -32700, "Parse error"); }
    const parsed = request.safeParse(value);
    if (!parsed.success) return failure(null, -32600, "Invalid request");
    const { id, method, params = {} } = parsed.data;
    if (id === undefined) return;
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    if (method === "ping") return ok({});
    if (method === "initialize") {
      initialized = true;
      const version = String(params.protocolVersion);
      return ok({
        protocolVersion: versions.includes(version) ? version : versions[0],
        capabilities: { tools: {} }, serverInfo: options.serverInfo,
        instructions: options.instructions,
      });
    }
    if (!initialized) return failure(id, -32002, "Initialize first");
    if (method === "tools/list") return ok({ tools: available });
    if (method !== "tools/call") return failure(id, -32601, "Method not found");
    const tool = available.find(t => t.name === params.name);
    if (!tool) return failure(id, -32602, "Unknown tool");
    const action = tool.name.slice(options.prefix.length) as K;
    try {
      const response = await options.invoke(action, params.arguments ?? {});
      return ok({ isError: !response.ok, content: [{ type: "text", text: JSON.stringify(response.result) }] });
    } catch (error) {
      const code = error instanceof HabitatError ? error.code : "OFFLINE";
      return ok({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: code }) }] });
    }
  }

  async function emit(response: unknown) {
    if (response && !process.stdout.write(JSON.stringify(response) + "\n")) await once(process.stdout, "drain");
  }
  // Limit memory before splitting or parsing a client-controlled stdio line.
  let buffered = Buffer.alloc(0);
  let dropping = false;
  for await (const bytes of process.stdin) {
    const chunk = Buffer.from(bytes);
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      if (buffered.length + part.length > 100 * 1024) dropping = true;
      if (!dropping) buffered = Buffer.concat([buffered, part]);
      if (end < 0) break;
      if (dropping) await emit(failure(null, -32600, "Request too large"));
      else if (buffered.length) await emit(await handle(buffered));
      buffered = Buffer.alloc(0);
      dropping = false;
      start = end + 1;
    }
  }
}
