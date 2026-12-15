import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Habitat } from "../habitat/service.js";
import { portNumber } from "./connection.js";
import { createBridge } from "./http.js";

const pass = randomBytes(10).toString("hex").toUpperCase().match(/.{4}/g)!.join("-");
const port = portNumber();
const home = resolve(process.env.HABITAT_HOME || join(process.env.LOCALAPPDATA ||
  join(homedir(), ".local", "share"), "Oscilla", "Habitat"));
const ocean = process.env.HABITAT_OCEAN ?? "http://127.0.0.1:3333";
if (ocean === "http://127.0.0.1:" + port) throw new Error("Choose separate Habitat and Ocean ports");
const modelPort = process.env.HABITAT_SUMMARY_PORT, name = process.env.HABITAT_SUMMARY_MODEL;
if ((modelPort === undefined) !== (name === undefined)) {
  throw new Error("Set both HABITAT_SUMMARY_PORT and HABITAT_SUMMARY_MODEL or neither");
}
const summaryModel = modelPort !== undefined ? { port: portNumber(modelPort), name: name! } : undefined;
if (summaryModel?.port === port) throw new Error("Choose separate Habitat and summary model ports");
const habitat = new Habitat({ home, ocean, summaryModel });
const server = createBridge(habitat, pass);
server.once("error", () => {
  habitat.close();
  console.error("Habitat could not start. Check HABITAT_PORT and the private directory.");
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => {
  console.log("Oscilla Habitat · 本机实验");
  console.log("http://127.0.0.1:" + port);
  console.log("本次控制码  " + pass);
  console.log("仅输入本机控制台。请勿交给模型、录屏或分享终端。按 Ctrl+C 停止。");
});
function stop() {
  habitat.stopVisits();
  server.close(() => habitat.close());
  server.closeIdleConnections();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
