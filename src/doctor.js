import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { config } from "./config.js";
import { AppServerClient } from "./app-server-client.js";
import { desktopInfo, desktopEndpointSupport, desktopConnected } from "./desktop.js";
import { safeError } from "./security.js";

const exec = promisify(execFile);
const report = {
  node: process.version,
  endpoint: config.endpoint,
  stateFile: config.stateFile,
  checks: {},
};

if (existsSync(config.stateFile)) {
  try {
    report.state = JSON.parse(await readFile(config.stateFile, "utf8"));
  } catch (error) {
    report.stateError = safeError(error);
  }
}

if (!process.argv.includes("--endpoint-only")) {
  try {
    const desktop = await desktopInfo();
    report.desktop = {
      version: desktop.version,
      externalEndpointPresent: await desktopEndpointSupport(desktop.archive),
      bundledCli: (await exec(desktop.codex, ["--version"], { windowsHide: true })).stdout.trim(),
      connectedToSharedEndpoint: await desktopConnected(config.endpoint),
    };
    if (!report.desktop.connectedToSharedEndpoint) process.exitCode = 1;
  } catch (error) {
    report.desktop = { error: safeError(error) };
    process.exitCode = 1;
  }
}

const client = new AppServerClient({ endpoint: config.endpoint, requestTimeoutMs: 3000 });
try {
  await client.connect();
  await client.request("thread/list", { limit: 1 });
  report.checks.codex = "连接和会话查询通过";
} catch (error) {
  report.checks.codex = safeError(error);
  process.exitCode = 1;
} finally {
  await client.close();
}

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
