param([int]$DesktopPid = 0)
$ErrorActionPreference = 'Stop'
$Package = Get-AppxPackage -Name OpenAI.Codex
if (-not $Package) { throw '未找到 Codex 桌面 App' }
$DesktopExe = Join-Path $Package.InstallLocation 'app\ChatGPT.exe'
if (-not ('CodexHostPipeOwner' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO.Pipes;
using System.Runtime.InteropServices;
public static class CodexHostPipeOwner {
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool GetNamedPipeServerProcessId(IntPtr handle, out uint pid);
  public static uint Read(string name) {
    using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut)) {
      pipe.Connect(250);
      uint pid;
      if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle.DangerousGetHandle(), out pid))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      return pid;
    }
  }
}
'@
}
for ($Attempt = 0; $Attempt -lt 60; $Attempt++) {
  $Candidates = @()
  foreach ($PipePath in [System.IO.Directory]::GetFiles('\\.\pipe\', 'codex-app-tools-*')) {
    try {
      $OwnerPid = [CodexHostPipeOwner]::Read($PipePath.Substring(9))
      if ($DesktopPid -gt 0 -and $OwnerPid -ne $DesktopPid) { continue }
      $OwnerProcess = Get-Process -Id $OwnerPid -ErrorAction Stop
      if ($OwnerProcess.Path -eq $DesktopExe -and $OwnerProcess.SessionId -eq [System.Diagnostics.Process]::GetCurrentProcess().SessionId) {
        $Candidates += [pscustomobject]@{ desktopPid = [int]$OwnerPid; toolsPipePath = $PipePath; desktopVersion = "$($Package.Version)" }
      }
    } catch { }
  }
  if ($Candidates.Count -eq 1) { $Candidates[0] | ConvertTo-Json -Compress; exit 0 }
  if ($Candidates.Count -gt 1) { throw '找到多个桌面工具管道，无法确定目标，请只保留本次启动的桌面实例。' }
  Start-Sleep -Milliseconds 250
}
throw '桌面工具管道尚未就绪，未启动共享底座。请检查桌面启动日志。'
