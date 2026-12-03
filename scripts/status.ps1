$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$HostConfig = (& node --input-type=module -e "import {config} from './src/config.js'; console.log(JSON.stringify(config).replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));") | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '读取共享底座配置失败' }
$StatePath = $HostConfig.stateFile
$Running = $false
$State = $null
if (Test-Path -LiteralPath $StatePath) {
  $State = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
  $HostProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($State.pid)" -ErrorAction SilentlyContinue
  $ExpectedScript = Join-Path $Root 'src\shared-host.js'
  if ($HostProcess -and $HostProcess.ExecutablePath -like '*\node.exe' -and $HostProcess.CommandLine.Contains($ExpectedScript)) {
    $Running = $true
  }
}
$DesktopConnected = $false
if ($Running) {
  $null = & node (Join-Path $PSScriptRoot 'wait-desktop.js') --check-only $State.endpoint
  if ($LASTEXITCODE -eq 0) { $DesktopConnected = $true }
}
ConvertTo-Json @{
  running = $Running
  desktopConnected = $DesktopConnected
  endpoint = if ($State -and $State.endpoint) { $State.endpoint } else { $HostConfig.endpoint }
  stateFile = $StatePath
  pid = if ($Running) { $State.pid } else { $null }
  childPid = if ($Running) { $State.childPid } else { $null }
  desktopPid = if ($Running) { $State.desktopPid } else { $null }
  phase = if ($Running) { $State.phase } else { $null }
} -Compress
