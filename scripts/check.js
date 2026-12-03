import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";

for (const directory of ["src", "scripts", "tests"]) {
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".js")) continue;
    const result = spawnSync(process.execPath, ["--check", `${directory}/${name}`], { stdio: "inherit", windowsHide: true });
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
