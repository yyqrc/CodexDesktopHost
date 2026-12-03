import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";

export const ROOT = path.resolve(process.env.CODEX_DESKTOP_HOST_ROOT || fileURLToPath(new URL("..", import.meta.url)));

export function localEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== "ws:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || url.search || url.hash || !url.port || url.pathname !== "/") {
    throw new Error("Codex 共享地址必须是本机 ws://127.0.0.1:端口，不允许公网地址、凭据或参数");
  }
  return `${url.protocol}//${url.host}`;
}

export function loadConfig(env = process.env, root = ROOT) {
  const settingsFile = path.join(root, "config.local.json");
  const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : {};
  const stateDir = path.resolve(env.CODEX_DESKTOP_HOST_STATE_DIR || settings.stateDir || path.join(os.homedir(), ".codex-desktop-host"));
  const stateFile = path.resolve(env.CODEX_DESKTOP_HOST_STATE_FILE || settings.stateFile || path.join(stateDir, "state.json"));
  const dataDir = path.resolve(env.CODEX_DESKTOP_HOST_DATA_DIR || settings.dataDir || path.join(root, "data"));
  const endpoint = localEndpoint(env.CODEX_DESKTOP_HOST_ENDPOINT || settings.endpoint || "ws://127.0.0.1:45231");
  const codexPath = env.CODEX_DESKTOP_HOST_CODEX_PATH || settings.codexPath || null;
  return Object.freeze({ root, stateDir, stateFile, dataDir, endpoint, codexPath });
}

export const config = loadConfig();
