param([switch]$Force)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$HostConfig = (& node --input-type=module -e "import {config} from './src/config.js'; console.log(JSON.stringify(config).replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));") | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '读取共享底座配置失败' }
$StatePath = $HostConfig.stateFile
if (-not (Test-Path -LiteralPath $StatePath)) { Write-Output '共享底座未运行'; exit 0 }
$HostState = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
$HostProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($HostState.pid)" -ErrorAction SilentlyContinue
$ExpectedScript = Join-Path $Root 'src\shared-host.js'
if ($HostProcess -and $HostProcess.ExecutablePath -like '*\node.exe' -and $HostProcess.CommandLine.Contains($ExpectedScript)) {
  if (-not $Force) {
    & node (Join-Path $PSScriptRoot 'check-idle.js') $HostState.endpoint
    if ($LASTEXITCODE -ne 0) { throw '共享底座仍有任务运行或状态无法确认，未停止。如需强制停止请加 -Force。' }
  }
  & taskkill.exe /PID $HostState.pid /T /F | Out-Null
  if ($LASTEXITCODE -ne 0) { throw '未能停止共享底座，请核对进程状态' }
}
Remove-Item -LiteralPath $StatePath -Force -ErrorAction SilentlyContinue
Write-Output '共享底座已停止'
