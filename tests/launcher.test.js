import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, copyFile, writeFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const harness = `
param([string]$Fixture)
$ErrorActionPreference = 'Stop'
$global:Scenario = Get-Content -LiteralPath (Join-Path $Fixture 'scenario.json') -Raw | ConvertFrom-Json
$global:Events = New-Object 'System.Collections.Generic.List[string]'
$global:FixtureRoot = $Fixture
$env:CODEX_APP_SERVER_WS_URL = 'previous-endpoint'
$env:CODEX_APP_SERVER_USE_LOCAL_DAEMON = 'previous-daemon'
$env:CODEX_DESKTOP_HOST_CONTEXT = 'previous-context'
function Get-AppxPackage { param($Name) return [pscustomobject]@{ Version = 'fixture'; InstallLocation = (Join-Path $global:FixtureRoot 'package') } }
function Get-CimInstance {
  param($ClassName, $Filter)
  if ($Filter -eq 'ProcessId=998' -and $global:Scenario.oldHost) {
    return [pscustomobject]@{ ExecutablePath = 'C:\\Program Files\\nodejs\\node.exe'; CommandLine = (Join-Path (Join-Path $global:FixtureRoot 'src') 'shared-host.js') }
  }
  if ($Filter -eq 'ProcessId=999' -and $global:Scenario.currentHost) {
    return [pscustomobject]@{ ExecutablePath = 'C:\\Program Files\\nodejs\\node.exe'; CommandLine = (Join-Path (Join-Path $global:FixtureRoot 'src') 'shared-host.js') }
  }
  if ($global:Scenario.desktopRunning) {
    [pscustomobject]@{ ExecutablePath = (Join-Path $global:FixtureRoot 'package\\app\\ChatGPT.exe') }
  }
}
function Start-Process {
  param($FilePath, $WorkingDirectory, [switch]$PassThru)
  $global:Events.Add('desktop')
  if (-not $global:Events.Contains('host-prepare')) { throw 'Desktop requires the shared listener before startup' }
  if ($env:CODEX_APP_SERVER_WS_URL -ne 'ws://127.0.0.1:45231') { throw 'Missing desktop endpoint' }
  if ($env:CODEX_APP_SERVER_USE_LOCAL_DAEMON -ne '1') { throw 'Missing desktop tool configuration forwarding' }
  return [pscustomobject]@{ Id = 456 }
}
function node {
  $Arguments = @($args)
  if ($Arguments -contains '-e') {
    $global:Events.Add('preflight')
    $global:LASTEXITCODE = 0
    return (@{ endpoint = 'ws://127.0.0.1:45231'; stateFile = (Join-Path $global:FixtureRoot 'state\\state.json'); dataDir = (Join-Path $global:FixtureRoot 'data') } | ConvertTo-Json -Compress)
  }
  if ($Arguments[0] -like '*wait-desktop.js') {
    if ($Arguments -contains '--check-only') {
      $global:Events.Add('desktop-check')
      if ($global:Scenario.desktopShared) { $global:LASTEXITCODE = 0 } else { $global:LASTEXITCODE = 2 }
    } else {
      $global:Events.Add('desktop-wait')
      if ($global:Scenario.waitFails) { $global:LASTEXITCODE = 2 } else { $global:LASTEXITCODE = 0 }
    }
    return
  }
  if ($Arguments[0] -like '*check-idle.js') {
    if ($Arguments[1] -ne 'ws://127.0.0.1:45232') { throw 'Must check the recorded old endpoint' }
    $global:Events.Add('check-idle')
    if ($global:Scenario.oldBusy) { $global:LASTEXITCODE = 1 } else { $global:LASTEXITCODE = 0 }
    return
  }
  throw 'Unexpected node invocation'
}
$Failure = $null
try { & (Join-Path $Fixture 'scripts\\launch-desktop.ps1') } catch { $Failure = $_.Exception.Message }
@{ events = @($global:Events.ToArray()); failure = $Failure; restored = ($env:CODEX_APP_SERVER_WS_URL -eq 'previous-endpoint' -and $env:CODEX_APP_SERVER_USE_LOCAL_DAEMON -eq 'previous-daemon' -and $env:CODEX_DESKTOP_HOST_CONTEXT -eq 'previous-context') } | ConvertTo-Json -Compress
`;

async function scenario(options = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "codex-host-launch-")));
  await mkdir(path.join(root, "scripts"));
  await mkdir(path.join(root, "state"));
  await mkdir(path.join(root, "data"));
  await copyFile(new URL("../scripts/launch-desktop.ps1", import.meta.url), path.join(root, "scripts", "launch-desktop.ps1"));
  await writeFile(path.join(root, "scenario.json"), JSON.stringify(options));
  await writeFile(path.join(root, "harness.ps1"), `\uFEFF${harness}`, "utf8");
  await writeFile(path.join(root, "scripts", "read-desktop-context.ps1"), "param([int]$DesktopPid=0); $global:Events.Add('desktop-context'); @{desktopPid=456; toolsPipePath='fixture-pipe'; desktopVersion='fixture'} | ConvertTo-Json -Compress; $global:LASTEXITCODE=0; exit 0", "utf8");
  await writeFile(path.join(root, "scripts", "start-host.ps1"), "param([switch]$PrepareDesktop,[int]$DesktopPid=0); if ($PrepareDesktop) { $global:Events.Add('host-prepare'); if ($global:Scenario.prepareFails) {throw 'fixture listener failure'} } else { if ($DesktopPid -eq 0 -and -not $env:CODEX_DESKTOP_HOST_CONTEXT) {throw 'Missing desktop context'}; if ($DesktopPid -gt 0 -and $DesktopPid -ne 456) {throw 'Wrong desktop pid'}; $global:Events.Add('host'); if ($global:Scenario.hostFails) {throw 'fixture host failure'} }; $global:LASTEXITCODE = 0; exit 0", "utf8");
  await writeFile(path.join(root, "scripts", "stop-host.ps1"), "param([switch]$Force); $global:Events.Add('stop-host'); $global:LASTEXITCODE=0; exit 0", "utf8");
  if (options.oldHost) {
    await writeFile(path.join(root, "state", "state.json"), JSON.stringify({ pid: 998, endpoint: "ws://127.0.0.1:45232", desktopCompatibilityVersion: 0, desktopPid: 456 }));
  } else if (options.currentHost) {
    await writeFile(path.join(root, "state", "state.json"), JSON.stringify({ pid: 999, endpoint: "ws://127.0.0.1:45231", desktopCompatibilityVersion: 2, desktopPid: 456 }));
  }
  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", path.join(root, "harness.ps1"), "-Fixture", root], { windowsHide: true, timeout: 15_000 });
  return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
}

test("底座启动顺序：先监听端口，再起桌面与共享运行时，并恢复进程环境", { skip: process.platform !== "win32" }, async () => {
  const result = await scenario();
  assert.equal(result.failure, null);
  assert.deepEqual(result.events, ["preflight", "host-prepare", "desktop", "host", "desktop-wait"]);
  assert.equal(result.restored, true);
});

test("桌面已连接本底座时直接复用，不重复启动", { skip: process.platform !== "win32" }, async () => {
  const result = await scenario({ desktopRunning: true, desktopShared: true, currentHost: true });
  assert.equal(result.failure, null);
  assert.deepEqual(result.events, ["preflight", "desktop-check", "desktop-context", "host"]);
});

test("普通桌面或连接其他共享服务的桌面正在运行时，拒绝强杀并提示退出", { skip: process.platform !== "win32" }, async () => {
  const plain = await scenario({ desktopRunning: true });
  assert.ok(plain.failure);
  assert.deepEqual(plain.events, ["preflight", "desktop-check"]);
  const foreign = await scenario({ desktopRunning: true, desktopShared: true });
  assert.ok(foreign.failure);
  assert.deepEqual(foreign.events, ["preflight", "desktop-check"]);
});

test("旧底座升级前核对空闲状态，忙碌时拒绝替换", { skip: process.platform !== "win32" }, async () => {
  const idle = await scenario({ oldHost: true });
  assert.equal(idle.failure, null);
  assert.deepEqual(idle.events, ["preflight", "check-idle", "stop-host", "host-prepare", "desktop", "host", "desktop-wait"]);
  const busy = await scenario({ oldHost: true, oldBusy: true });
  assert.ok(busy.failure);
  assert.deepEqual(busy.events, ["preflight", "check-idle"]);
});
