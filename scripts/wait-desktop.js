import { performance } from "node:perf_hooks";
import { config, localEndpoint } from "../src/config.js";
import { desktopConnected } from "../src/desktop.js";
import { safeError } from "../src/security.js";

const checkOnly = process.argv.includes("--check-only");
const endpointArg = process.argv.slice(2).find((arg) => !arg.startsWith("-"));
const endpoint = localEndpoint(endpointArg || config.endpoint);
const deadline = performance.now() + (checkOnly ? 0 : 60_000);

try {
  do {
    if (await desktopConnected(endpoint)) {
      process.stdout.write("Codex 桌面已连接共享底座。\n");
      process.exitCode = 0;
      break;
    }
    process.exitCode = 2;
    if (checkOnly || performance.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  } while (true);
  if (process.exitCode === 2 && !checkOnly) {
    process.stderr.write("桌面尚未连接共享底座，请检查桌面和 data/host.stderr.log。\n");
  }
} catch (error) {
  process.stderr.write(`桌面连接检查失败：${safeError(error)}\n`);
  process.exitCode = 1;
}
