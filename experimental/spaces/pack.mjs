import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildKit } from "../kit.mjs";

const dest = buildKit("experimental/spaces", ["docs/12-independent-spaces.md", "docs/templates/WELCOME.md"]);
writeFileSync(join(dest, "spaces.mjs"), 'import "./experimental/spaces/main.js";\n');
writeFileSync(join(dest, "agent.mjs"), 'import "./experimental/spaces/agent.js";\n');
writeFileSync(join(dest, "README.md"), [
  "# Oscilla 独立空间 · 本机试用包", "",
  "需要 Node.js 24 和 OpenSSL，Windows 可使用安装在默认位置的 Git for Windows。无需安装 npm 依赖。",
  "在解压目录运行 `node spaces.mjs demo --accept`。这是合成文字的临时演练，不调用真实模型。", "",
  "要保留作品或接入 Agent 请读[独立空间手册](./docs/12-independent-spaces.md)。仅在受信的本机测试，请勿用于私人材料或公网。", "",
].join("\n"));
console.log(dest);
