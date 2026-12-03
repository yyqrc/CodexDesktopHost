import { spawn, execFile } from "node:child_process";
import { mkdir, writeFile, rename, access } from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { promisify } from "node:util";
import { config, localEndpoint } from "./config.js";
import { AppServerClient } from "./app-server-client.js";
import { desktopInfo, desktopToolsEnvironment } from "./desktop.js";
import { safeError } from "./security.js";
import { startupRelay } from "./startup-relay.js";

let child;
let relay;
let stderrTail = "";

try {
  const endpoint = localEndpoint(config.endpoint);
  const desktop = await desktopInfo();
  const executable = config.codexPath || desktop.codex;
  const state = {
    schemaVersion: 1,
    hostRoot: config.root,
    pid: process.pid,
    endpoint,
    desktopVersion: desktop.version,
    desktopCompatibilityVersion: 2,
    executable,
    startedAt: new Date().toISOString(),
  };

  await mkdir(path.dirname(config.stateFile), { recursive: true });
  await mkdir(config.dataDir, { recursive: true });

  async function saveState(patch) {
    Object.assign(state, patch);
    const temporary = `${config.stateFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state, null, 2));
    await rename(temporary, config.stateFile);
  }

  relay = await startupRelay(endpoint);
  let context;
  if (process.argv.includes("--await-desktop")) {
    await saveState({ phase: "waiting-desktop" });
    process.stdout.write(`共享端口已监听，等待桌面工具管道：${endpoint}\n`);
    const { stdout } = await promisify(execFile)(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", path.join(config.root, "scripts", "read-desktop-context.ps1")],
      { windowsHide: true, timeout: 25_000 },
    );
    context = JSON.parse(stdout.replace(/^\uFEFF/, "").trim());
  } else {
    context = JSON.parse(process.env.CODEX_DESKTOP_HOST_CONTEXT || "null");
  }

  const environment = desktopToolsEnvironment(desktop, context);
  await access(environment.CODEX_MCP_NODE_PATH);

  // 实际运行时只监听另一个回环端口；公共端口一直由本进程持有，
  // 避免桌面早到时拒绝连接，也避免交接端口时已有连接被切断。
  const reservation = net.createServer();
  await new Promise((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const runtimePort = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const runtimeEndpoint = `ws://127.0.0.1:${runtimePort}`;

  child = spawn(executable, ["app-server", "--listen", runtimeEndpoint], {
    windowsHide: true,
    stdio: ["pipe", "ignore", "pipe"],
    env: environment,
  });
  child.stderr.on("data", (data) => {
    stderrTail = (stderrTail + data.toString()).slice(-4000);
  });
  child.on("error", (error) => {
    process.stderr.write(`${safeError(error)}\n`);
    process.exitCode = 1;
    void relay.close();
  });
  child.on("exit", (code) => {
    process.exitCode = code || 0;
    void relay.close();
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { child.kill(); });

  let ready = false;
  for (let i = 0; i < 30 && child.exitCode === null; i++) {
    const probe = new AppServerClient({ endpoint: runtimeEndpoint, requestTimeoutMs: 1000 });
    try {
      await probe.connect();
      ready = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      await probe.close();
    }
  }
  if (!ready) {
    child.kill();
    throw new Error(`共享 app-server 未能就绪：${safeError(stderrTail || "请检查端口和配套运行时")}`);
  }

  const { stdout } = await promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `Get-NetTCPConnection -State Listen -LocalPort ${runtimePort} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess | ConvertTo-Json -Compress`],
    { windowsHide: true },
  );
  const owners = stdout.trim() ? JSON.parse(stdout) : [];
  if (child.exitCode !== null || !(Array.isArray(owners) ? owners : [owners]).includes(child.pid)) {
    throw new Error("共享端口的监听进程不属于本次启动，已停止启动");
  }

  relay.connect(runtimeEndpoint);
  await saveState({
    phase: "ready",
    childPid: child.pid,
    desktopPid: context.desktopPid,
    toolsPipePath: context.toolsPipePath,
  });
  process.stdout.write(`Codex Desktop 共享底座已就绪：${endpoint}\n桌面版本：${desktop.version}\n状态文件：${config.stateFile}\n`);
} catch (error) {
  child?.kill();
  await relay?.close();
  process.stderr.write(`${safeError(error)}\n`);
  process.exitCode = 1;
}
