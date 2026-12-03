import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { open, access } from "node:fs/promises";

const exec = promisify(execFile);

export function desktopToolsEnvironment(desktop, context, base = process.env) {
  const prefix = "\\\\.\\pipe\\codex-app-tools-";
  if (!context || !Number.isSafeInteger(context.desktopPid) || context.desktopPid <= 0 ||
      typeof context.toolsPipePath !== "string" || !context.toolsPipePath.startsWith(prefix) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(context.toolsPipePath.slice(prefix.length)) ||
      context.desktopVersion !== desktop.version) {
    throw new Error("缺少当前桌面的工具管道信息，请通过桌面共享底座启动器启动。");
  }
  const resources = path.dirname(desktop.codex);
  const node = path.join(resources, "cua_node", "bin", "node.exe");
  return {
    ...base,
    CODEX_APP_TOOLS_PIPE_PATH: context.toolsPipePath,
    CODEX_MCP_NODE_PATH: node,
    CODEX_BROWSER_USE_NODE_PATH: node,
    CODEX_ELECTRON_RESOURCES_PATH: resources,
  };
}

export async function desktopInfo() {
  if (process.platform !== "win32") throw new Error("CodexDesktopHost 仅支持 Windows");
  const { stdout } = await exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", "Get-AppxPackage -Name OpenAI.Codex | Select-Object Version,InstallLocation | ConvertTo-Json -Compress"],
    { windowsHide: true },
  );
  if (!stdout.trim()) throw new Error("未找到 Windows Codex 桌面 App");
  const info = JSON.parse(stdout);
  const appDir = path.join(info.InstallLocation, "app");
  const executable = path.join(appDir, "ChatGPT.exe");
  const codex = path.join(appDir, "resources", "codex.exe");
  await access(executable);
  await access(codex);
  return { version: info.Version, executable, codex, archive: path.join(appDir, "resources", "app.asar") };
}

export async function desktopEndpointSupport(archive) {
  const file = await open(archive, "r");
  try {
    const prefix = Buffer.alloc(16);
    await file.read(prefix, 0, 16, 0);
    const headerSize = prefix.readUInt32LE(12);
    if (headerSize > 32 * 1024 * 1024) throw new Error("无法识别桌面资源格式");
    const header = Buffer.alloc(headerSize);
    await file.read(header, 0, headerSize, 16);
    const tree = JSON.parse(header.toString());
    const entries = tree.files?.[".vite"]?.files?.build?.files || {};
    const base = 8 + prefix.readUInt32LE(4);
    for (const [name, item] of Object.entries(entries)) {
      if (!name.endsWith(".js") || item.unpacked || item.size > 16 * 1024 * 1024) continue;
      const data = Buffer.alloc(item.size);
      await file.read(data, 0, data.length, base + Number(item.offset));
      if (data.includes(Buffer.from("CODEX_APP_SERVER_WS_URL"))) return true;
    }
    return false;
  } finally {
    await file.close();
  }
}

export async function desktopConnected(endpoint) {
  const port = Number(new URL(endpoint).port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const desktop = await desktopInfo();
  const script = `Get-NetTCPConnection -State Established -RemotePort ${port} -ErrorAction SilentlyContinue | ForEach-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).Path } | ConvertTo-Json -Compress; exit 0`;
  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
  if (!stdout.trim()) return false;
  const paths = JSON.parse(stdout);
  return (Array.isArray(paths) ? paths : [paths]).some((value) => value?.toLowerCase() === desktop.executable.toLowerCase());
}
