import { parseArgs } from "node:util";
import { HabitatError, requireThat } from "../../src/habitat/common.js";
import { Space } from "../spaces/space.js";
import { createPilot, loadPilot } from "./identity.js";
import { host } from "./host.js";

const json = process.argv.includes("--json");
function show(value: object, hint: string) {
  if (!json) console.log(hint);
  console.log(JSON.stringify(value, null, json ? undefined : 2));
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!action || action === "--help") {
    return show({ state: "off" }, [
      "公网受邀试验默认关闭。只使用可公开的非敏感合成内容。以下命令都要加 --site https://站点域名 --home 专用目录。",
      "init                        在新目录建立独立身份和两个测试空间，仅输出验签公钥",
      "status                      查看本机配额、待整理数量和验签公钥，不联网",
      "host --accept               通过出站 HTTPS 临时接待，只读。另加 --allow-write 才签发留文邀请",
      "接待期间输入 invite read 或 invite write 单独加发。用 status 查看编号，revoke read-1 只撤销该访客。",
      "revoke read 或 revoke write 撤销相应角色全部邀请。每轮最多签发 16 张访客票，含已撤销票。",
      "summarize --accept          本地生成一批可回溯的摘录，不联网",
      "首次接待前将公钥设为 Vercel 生产变量 OSCILLA_ISSUER 并部署。不要上传私钥或邀请。",
    ].join("\n"));
  }
  const { tokens, values } = parseArgs({ args, tokens: true, options: {
    site: { type: "string" }, home: { type: "string" }, accept: { type: "boolean" },
    "allow-write": { type: "boolean" }, json: { type: "boolean" },
  } });
  const { site, home, accept } = values;
  requireThat(site && home && tokens.length === Object.keys(values).length &&
    ["init", "status", "host", "summarize"].includes(action) &&
    (action === "host" || !values["allow-write"]) &&
    (action === "host" || action === "summarize" ? accept : !accept), "INVALID");
  if (action === "init") return show(createPilot(home, site), "已创建两个独立空间。仅将 issuer 公钥配置到生产站点。");
  const pilot = loadPilot(home, site);
  if (action === "host") {
    await host(pilot, values["allow-write"] === true, show);
    return show({ state: "closed" }, "本轮接待结束，已清理临时邀请并保留本机作品。");
  }
  const spaces = [];
  for (const { path, space } of pilot.entries) {
    const room = Space.open(path);
    try {
      requireThat(room.card.space === space, "DENIED");
      const summaries = action === "summarize" ? await room.summarize() : undefined;
      const { used, quota, name, summary_pending } = room.status();
      spaces.push({ space, name, used, quota, summary_pending, summaries });
    } finally { room.close(); }
  }
  show({ origin: pilot.origin, issuer: pilot.issuer, spaces }, "本机试验空间");
}

main().catch(e => {
  const error = e instanceof HabitatError ? e.code : e?.code?.startsWith?.("ERR_PARSE_ARGS") ? "INVALID" : "UNAVAILABLE";
  show({ state: "failed", error }, "操作未完成。请检查参数、专用目录、生产公钥和 HTTPS 连接。");
  process.exitCode = 1;
});
