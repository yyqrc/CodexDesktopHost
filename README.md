# CodexDesktopHost

独立的 Windows Codex Desktop 共享 `app-server` 底座，零第三方依赖（仅需 Node.js 22+ 与 Windows Codex 桌面 App）。

本底座只负责一件事：**用兼容方式拉起 Codex 桌面 App 与配套共享 `app-server`，在回环端口 `ws://127.0.0.1:45231` 暴露多客户端入口，并把运行状态写入标准状态文件，供 `WC2Codex`、`SachaOrchestra` 等本机客户端平级复用。**

## 标准发现契约

- 默认状态文件：`%USERPROFILE%\.codex-desktop-host\state.json`
- 可覆盖环境变量：`CODEX_DESKTOP_HOST_STATE_DIR`、`CODEX_DESKTOP_HOST_STATE_FILE`、`CODEX_DESKTOP_HOST_DATA_DIR`、`CODEX_DESKTOP_HOST_ENDPOINT`、`CODEX_DESKTOP_HOST_CODEX_PATH`
- 状态文件字段：`schemaVersion`、`hostRoot`、`pid`、`childPid`、`endpoint`、`desktopVersion`、`desktopCompatibilityVersion`、`desktopPid`、`toolsPipePath`、`executable`、`phase`、`startedAt`

## 日常使用

- 启动/复用共享底座和桌面：双击 `启动桌面底座.bat`，或运行 `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/launch-desktop.ps1`
- 查看状态：`npm run status` 或 `npm run doctor`
- 空闲时停止底座：双击 `停止桌面底座.bat`（有活跃任务会拒绝停止；确需强制停止请手动运行 `scripts/stop-host.ps1 -Force`）
- 运行自检与单测：`npm run verify`

## 安全边界

- 仅允许绑定本机回环地址（`127.0.0.1` / `[::1]`），禁止暴露到公网。
- 端口没有应用层鉴权，同机任意进程均可连接；客户端应严格按自身发起的 `threadId` / `turnId` 过滤事件与请求，不替其他客户端回答审批或动态工具请求。
- `stop-host.ps1` 和升级替换前的空闲检查属于预检（`app-server` 暂无原子排空接口），在确认空闲与结束进程之间仍存在极短竞争窗口，停止底座前请避免从桌面或其他客户端同时发起新任务。
