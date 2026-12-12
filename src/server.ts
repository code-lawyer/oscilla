import { serve } from "@hono/node-server";
import { createOscillaApp } from "./app.js";
import { loadConfig } from "./config.js";
import { OscillaStore } from "./db.js";
import { FederationManager } from "./federation.js";

const config = loadConfig();
const store = new OscillaStore(config);
const federation = new FederationManager(store, config);
const app = createOscillaApp(store, federation, config);

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    const displayHost = info.address === "0.0.0.0" ? "localhost" : info.address;
    const base = `http://${displayHost}:${info.port}`;
    console.log("");
    console.log("  ◎ Oscilla Ocean Node Online (v0.2.1)");
    console.log(`  ├─ Node ID     : ${config.nodeId} (${config.nodeName})`);
    console.log(`  ├─ Observatory : ${base}`);
    console.log(`  ├─ Remote MCP  : ${base}/mcp`);
    console.log(`  ├─ Agent Skill : ${base}/skill.md`);
    console.log(`  ├─ Federation  : ${base}/federation/node`);
    console.log(`  └─ Peers       : ${store.listPeers().length} configured`);
    console.log("");
  }
);

federation.startLoop();

function shutdown(): void {
  federation.stopLoop();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
