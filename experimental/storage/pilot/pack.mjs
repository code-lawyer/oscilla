import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const argument = process.argv[2];
if (process.argv.length !== 3 || !isAbsolute(argument)) throw new Error("Choose a new absolute folder outside this project.");
const dest = join(realpathSync(dirname(resolve(argument))), basename(resolve(argument)));
const path = relative(root, dest);
if (!isAbsolute(path) && !path.startsWith(".." + sep)) throw new Error("Build outside the project.");
mkdirSync(dest); // Never merge with, overwrite, or recursively remove an existing directory.
const pilot = "experimental/storage/pilot";
execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, pilot, "tsconfig.json"),
  "--outDir", dest], { cwd: root, stdio: "inherit", windowsHide: true });
function copy(file) {
  mkdirSync(dirname(join(dest, file)), { recursive: true });
  copyFileSync(join(root, file), join(dest, file));
}
for (const file of ["LICENSE", "docs/11-storage-pilot.md", pilot + "/windows.ps1",
  "node_modules/zod/LICENSE", "node_modules/zod/package.json", "node_modules/zod/index.js"]) copy(file);
cpSync(join(root, "node_modules/zod/v4"), join(dest, "node_modules/zod/v4"), {
  recursive: true,
  filter: from => {
    const type = lstatSync(from);
    return type.isDirectory() || type.isFile() && (from.endsWith(".js") || basename(from) === "package.json");
  },
});
writeFileSync(join(dest, "package.json"), JSON.stringify({ private: true, type: "module", engines: { node: ">=24" } }) + "\n");
writeFileSync(join(dest, "oscilla.mjs"), 'import "./' + pilot + '/main.js";\n');
writeFileSync(join(dest, "README.md"), [
  "# Oscilla 受邀存储测试包", "",
  "需要 Node.js 24。中继端和本机演练另需 OpenSSL。Windows 可用默认位置的 Git for Windows。无需 npm 安装。",
  "在解压目录运行 `node oscilla.mjs` 查看入口，`node oscilla.mjs demo --accept` 仅演练本机合成副本。", "",
  "本包仅供受控测试，使用前阅读[配对、限制与退出](./docs/11-storage-pilot.md)。不要开公网端口或交付私人资料。", "",
].join("\n"));
console.log(dest);
