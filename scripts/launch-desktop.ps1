param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$Package = Get-AppxPackage -Name OpenAI.Codex
if (-not $Package) { throw '未找到 Codex 桌面 App' }
$DesktopExe = Join-Path $Package.InstallLocation 'app\ChatGPT.exe'
$DesktopProcesses = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" | Where-Object { $_.ExecutablePath -eq $DesktopExe })
$HostConfigText = & node --input-type=module -e "import {config} from './src/config.js'; console.log(JSON.stringify({endpoint:config.endpoint,stateFile:config.stateFile,dataDir:config.dataDir}).replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));"
if ($LASTEXITCODE -ne 0) { throw '本机共享底座配置检查失败，请核对 Node.js 环境。' }
$HostConfig = $HostConfigText | ConvertFrom-Json
$Endpoint = $HostConfig.endpoint
$StatePath = $HostConfig.stateFile
$SharedState = if (Test-Path -LiteralPath $StatePath) { Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json } else { $null }
$NeedsCompatibilityRestart = $SharedState -and $SharedState.desktopCompatibilityVersion -ne 2
$DesktopShared = $false
if ($DesktopProcesses.Count -gt 0) {
  $null = & node (Join-Path $PSScriptRoot 'wait-desktop.js') --check-only $Endpoint
  if ($LASTEXITCODE -eq 0) { $DesktopShared = $true }
  elseif ($LASTEXITCODE -ne 2) { throw '无法核对桌面连接，请运行 npm run doctor 检查。' }
}
$HasPreviousHost = $false
if ($SharedState) {
  $PreviousHost = Get-CimInstance Win32_Process -Filter "ProcessId=$($SharedState.pid)" -ErrorAction SilentlyContinue
  $ExpectedHost = Join-Path $Root 'src\shared-host.js'
  $HasPreviousHost = $PreviousHost -and $PreviousHost.ExecutablePath -like '*\node.exe' -and $PreviousHost.CommandLine.Contains($ExpectedHost)
}
if ($CheckOnly) {
  ConvertTo-Json @{
    desktopVersion = "$($Package.Version)"
    desktopRunning = ($DesktopProcesses.Count -gt 0)
    desktopShared = $DesktopShared
    hostRunning = $HasPreviousHost
    endpoint = $Endpoint
    stateFile = $StatePath
    requiresFullExit = ($DesktopProcesses.Count -gt 0 -and (-not $DesktopShared -or -not $HasPreviousHost -or $NeedsCompatibilityRestart))
    starts = @('shared-listener', 'codex-desktop', 'shared-app-server')
  } -Compress
  exit 0
}
if ($DesktopProcesses.Count -gt 0 -and -not $DesktopShared) {
  throw '请保存工作并完全退出 Codex 桌面 App，再运行底座启动器。启动器不会强制结束你的桌面任务。'
}
if ($DesktopProcesses.Count -gt 0 -and $DesktopShared -and -not $HasPreviousHost) {
  throw '当前桌面连接的是旧版或其他位置的共享服务；请保存工作并完全退出 Codex 桌面 App 后，再用新底座启动器启动。'
}
if ($DesktopProcesses.Count -gt 0 -and $NeedsCompatibilityRestart) {
  throw '本次桌面工具兼容升级需要完整退出桌面，再从底座启动器启动；旧共享底座会在确认没有任务后自动替换。'
}
if ($env:CODEX_APP_SERVER_FORCE_CLI -eq '1') {
  throw '当前进程设置了 CODEX_APP_SERVER_FORCE_CLI=1，与共享连接冲突。请在未设置此变量的终端启动。'
}
if (-not $DesktopShared) {
  if ($HasPreviousHost) {
    & node (Join-Path $PSScriptRoot 'check-idle.js') $SharedState.endpoint
    if ($LASTEXITCODE -ne 0) { throw '旧共享底座仍有任务或状态无法确认，未重启。' }
    & (Join-Path $PSScriptRoot 'stop-host.ps1') -Force
  }
  & (Join-Path $PSScriptRoot 'start-host.ps1') -PrepareDesktop
  if ($LASTEXITCODE -ne 0) { throw '共享端口准备失败，未启动桌面。' }
  $PreviousEndpoint = $env:CODEX_APP_SERVER_WS_URL
  $PreviousDaemon = $env:CODEX_APP_SERVER_USE_LOCAL_DAEMON
  try {
    $env:CODEX_APP_SERVER_WS_URL = $Endpoint
    # 此标记使桌面给共享会话传递其原有的 Computer Use 配置。
    $env:CODEX_APP_SERVER_USE_LOCAL_DAEMON = '1'
    $StartedDesktop = Start-Process -FilePath $DesktopExe -WorkingDirectory $Root -PassThru
  } finally {
    $env:CODEX_APP_SERVER_WS_URL = $PreviousEndpoint
    $env:CODEX_APP_SERVER_USE_LOCAL_DAEMON = $PreviousDaemon
  }
  & (Join-Path $PSScriptRoot 'start-host.ps1') -DesktopPid $StartedDesktop.Id
  if ($LASTEXITCODE -ne 0) { throw '共享底座启动失败，请检查 data/host.stderr.log。' }
  & node (Join-Path $PSScriptRoot 'wait-desktop.js') $Endpoint
  if ($LASTEXITCODE -ne 0) { throw '桌面尚未连接共享底座，请检查桌面和 data/host.stderr.log。' }
} else {
  $DesktopContextText = & (Join-Path $PSScriptRoot 'read-desktop-context.ps1') -DesktopPid $SharedState.desktopPid
  if ($LASTEXITCODE -ne 0) { throw '桌面工具管道未就绪，未启动共享底座。' }
  $PreviousContext = $env:CODEX_DESKTOP_HOST_CONTEXT
  try {
    $env:CODEX_DESKTOP_HOST_CONTEXT = $DesktopContextText
    & (Join-Path $PSScriptRoot 'start-host.ps1')
    if ($LASTEXITCODE -ne 0) { throw '共享底座检查失败' }
  } finally {
    $env:CODEX_DESKTOP_HOST_CONTEXT = $PreviousContext
  }
  Write-Output 'Codex 桌面已连接共享底座，复用现有桌面和共享服务。'
}
Write-Output "共享底座运行就绪：$Endpoint（状态文件：$StatePath）"
