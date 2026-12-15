import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildKit } from "../../kit.mjs";

const pilot = "experimental/storage/pilot";
const dest = buildKit(pilot, ["docs/11-storage-pilot.md", pilot + "/windows.ps1"]);
writeFileSync(join(dest, "oscilla.mjs"), 'import "./' + pilot + '/main.js";\n');
writeFileSync(join(dest, "README.md"), [
  "# Oscilla 受邀存储测试包", "",
  "需要 Node.js 24。中继端和本机演练另需 OpenSSL。Windows 可用默认位置的 Git for Windows。无需 npm 安装。",
  "在解压目录运行 `node oscilla.mjs` 查看入口，`node oscilla.mjs demo --accept` 仅演练本机合成副本。", "",
  "本包仅供受控测试，使用前阅读[配对、限制与退出](./docs/11-storage-pilot.md)。不要开公网端口或交付私人资料。", "",
].join("\n"));
console.log(dest);
