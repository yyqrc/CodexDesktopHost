param([switch]$PrepareDesktop, [int]$DesktopPid = 0)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$HostConfig = (& node --input-type=module -e "import {config} from './src/config.js'; console.log(JSON.stringify(config).replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));") | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '读取共享底座配置失败' }
$Data = $HostConfig.dataDir
$StatePath = $HostConfig.stateFile

function Wait-Host([int]$HostPid) {
  for ($Attempt = 0; $Attempt -lt 120; $Attempt++) {
    $HostProcess = Get-Process -Id $HostPid -ErrorAction SilentlyContinue
    if (-not $HostProcess) { throw '共享底座启动失败；请检查 data/host.stderr.log' }
    if (Test-Path -LiteralPath $StatePath) {
      $ReadyState = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
      if ($ReadyState.pid -eq $HostPid) {
        if ($ReadyState.desktopCompatibilityVersion -ne 2) { throw '旧共享底座需要完整退出桌面后，由底座启动器替换。' }
        if ($PrepareDesktop -and $ReadyState.phase -eq 'waiting-desktop') {
          Write-Output "共享端口已就绪，PID=$HostPid，等待桌面工具管道"
          return
        }
        if ($ReadyState.phase -eq 'ready') {
          if ($DesktopPid -gt 0 -and $ReadyState.desktopPid -ne $DesktopPid) { throw '共享底座的工具管道不属于本次桌面进程，已停止启动。' }
          if ($DesktopPid -eq 0 -and $env:CODEX_DESKTOP_HOST_CONTEXT) {
            $DesktopContext = $env:CODEX_DESKTOP_HOST_CONTEXT | ConvertFrom-Json
            if ($ReadyState.desktopPid -ne $DesktopContext.desktopPid -or $ReadyState.toolsPipePath -ne $DesktopContext.toolsPipePath) {
              throw '已有共享底座未连接本次桌面工具管道，请完整退出桌面后重新启动。'
            }
          }
          & node src/doctor.js --endpoint-only
          if ($LASTEXITCODE -ne 0) { throw '共享接口未通过检查；请检查 data/host.stderr.log' }
          Write-Output "共享底座已就绪，PID=$HostPid"
          return
        }
      }
    }
    Start-Sleep -Milliseconds 250
  }
  throw '共享底座尚未就绪；请检查 data/host.stderr.log'
}

if (Test-Path -LiteralPath $StatePath) {
  $HostState = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
  $HostProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($HostState.pid)" -ErrorAction SilentlyContinue
  $ExpectedScript = Join-Path $Root 'src\shared-host.js'
  if ($HostProcess -and $HostProcess.ExecutablePath -like '*\node.exe' -and $HostProcess.CommandLine.Contains($ExpectedScript)) {
    Wait-Host $HostState.pid
    exit 0
  }
}
if ($DesktopPid -gt 0) { throw '本次共享底座已退出，未另建服务；请查看 data/host.stderr.log。' }
if (-not $PrepareDesktop -and -not $env:CODEX_DESKTOP_HOST_CONTEXT) { throw '请使用桌面底座启动器（启动桌面底座.bat）启动。' }
New-Item -ItemType Directory -Path $Data -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $StatePath) -Force | Out-Null
$Entry = Join-Path $Root 'src\shared-host.js'
$Arguments = @('"' + $Entry + '"')
if ($PrepareDesktop) { $Arguments += '--await-desktop' }
$TaskProcess = Start-Process -FilePath 'node.exe' -ArgumentList $Arguments -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Data 'host.stdout.log') -RedirectStandardError (Join-Path $Data 'host.stderr.log') -PassThru
Wait-Host $TaskProcess.Id
exit 0
