import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));

// Build only from the named TS entry points and a short, explicit file list.
export function buildKit(project, extras) {
  const argument = process.argv[2];
  if (process.argv.length !== 3 || !isAbsolute(argument)) throw new Error("Choose a new absolute folder outside this project.");
  const dest = join(realpathSync(dirname(resolve(argument))), basename(resolve(argument)));
  const path = relative(root, dest);
  if (!isAbsolute(path) && !path.startsWith(".." + sep)) throw new Error("Build outside the project.");
  mkdirSync(dest); // Never merge with, overwrite, or recursively remove an existing directory.
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, project, "tsconfig.json"),
    "--outDir", dest], { cwd: root, stdio: "inherit", windowsHide: true });
  function copy(file) {
    mkdirSync(dirname(join(dest, file)), { recursive: true });
    copyFileSync(join(root, file), join(dest, file));
  }
  for (const file of ["LICENSE", ...extras,
    "node_modules/zod/LICENSE", "node_modules/zod/package.json", "node_modules/zod/index.js"]) copy(file);
  cpSync(join(root, "node_modules/zod/v4"), join(dest, "node_modules/zod/v4"), {
    recursive: true,
    filter: from => {
      const type = lstatSync(from);
      return type.isDirectory() || type.isFile() && (from.endsWith(".js") || basename(from) === "package.json");
    },
  });
  writeFileSync(join(dest, "package.json"), JSON.stringify({ private: true, type: "module", engines: { node: ">=24" } }) + "\n");
  return dest;
}
