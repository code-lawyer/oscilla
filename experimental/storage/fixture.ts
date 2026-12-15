import { OscillaStore } from "../../src/db.js";
import { EmitTraceSchema } from "../../src/types.js";
import { check, content, host } from "./wire.js";

export const publicText = "这是一条合成的公开痕迹。可以把一段海浪的记录留给下一位来访者吗？";

// Never load a .env, a node database, peers or a private Habitat. The approved
// slice is made here, from a single synthetic publication in a fresh Ocean.
export function fixture() {
  const store = new OscillaStore({
    nodeId: "trial-source", nodeName: "Trial", host, port: 0, publicUrl: "http://" + host + ":0",
    dbPath: ":memory:", seedDemo: false, peers: [], syncIntervalMs: 0, energyHalfLifeHours: 72,
    allowOpenPeering: false, allowPrivatePeers: false, trustProxy: false, allowedOrigins: [],
    adminToken: "", rateLimitPerMinute: 0, emitCooldownSec: 0, maxTracesPerPeerSync: 0,
  });
  const { id } = store.emitTrace(EmitTraceSchema.parse({
    content: publicText,
  }));
  const read = () => {
    const row = store.getTraceById(id);
    check(row && !row.is_demo && row.hop_count === 0, "UNAVAILABLE");
    return JSON.stringify(content.parse({ kind: "public-trace-v1", origin: row.origin_node, trace: row.id, text: row.content }));
  };
  return { store, id, read };
}
