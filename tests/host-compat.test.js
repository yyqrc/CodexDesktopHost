import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { loadConfig, localEndpoint } from "../src/config.js";
import { desktopToolsEnvironment } from "../src/desktop.js";

const desktop = { version: "fixture", codex: path.join(os.tmpdir(), "codex-package", "resources", "codex.exe") };
const context = { desktopPid: 123, desktopVersion: "fixture", toolsPipePath: "\\\\.\\pipe\\codex-app-tools-11111111-2222-3333-4444-555555555555" };

test("只允许本机回环 WebSocket 地址，拒绝公网、凭据和路径", () => {
  assert.equal(localEndpoint("ws://127.0.0.1:45231"), "ws://127.0.0.1:45231");
  assert.equal(localEndpoint("ws://[::1]:45231"), "ws://[::1]:45231");
  for (const bad of ["http://127.0.0.1:45231", "ws://0.0.0.0:45231", "ws://example.com:45231", "ws://127.0.0.1:45231/extra", "ws://user:pass@127.0.0.1:45231"]) {
    assert.throws(() => localEndpoint(bad));
  }
});

test("默认状态文件位于用户目录 .codex-desktop-host/state.json 且可被环境变量覆盖", () => {
  const defaults = loadConfig({}, "D:\\CodexDesktopHost");
  assert.equal(defaults.stateFile, path.join(os.homedir(), ".codex-desktop-host", "state.json"));
  const custom = loadConfig({ CODEX_DESKTOP_HOST_STATE_DIR: "C:\\temp\\custom-host", CODEX_DESKTOP_HOST_ENDPOINT: "ws://127.0.0.1:46000" }, "D:\\CodexDesktopHost");
  assert.equal(custom.stateFile, path.resolve("C:\\temp\\custom-host", "state.json"));
  assert.equal(custom.endpoint, "ws://127.0.0.1:46000");
});

test("共享底座继承当前桌面工具管道和配套 Node，保留原有认证环境", () => {
  const base = { FIXTURE_AUTH: "unchanged", CODEX_APP_TOOLS_PIPE_PATH: "stale" };
  const env = desktopToolsEnvironment(desktop, context, base);
  assert.equal(env.CODEX_APP_TOOLS_PIPE_PATH, context.toolsPipePath);
  assert.equal(env.CODEX_MCP_NODE_PATH, path.join(path.dirname(desktop.codex), "cua_node", "bin", "node.exe"));
  assert.equal(env.FIXTURE_AUTH, "unchanged");
  assert.equal(base.CODEX_APP_TOOLS_PIPE_PATH, "stale");
});

test("拒绝错误桌面版本、无效进程和非桌面工具管道", () => {
  for (const patch of [{ desktopVersion: "other" }, { desktopPid: -1 }, { toolsPipePath: "\\\\.\\pipe\\unrelated" }, { toolsPipePath: "\\\\.\\pipe\\codex-app-tools-invalid" }]) {
    assert.throws(() => desktopToolsEnvironment(desktop, { ...context, ...patch }, {}));
  }
});
