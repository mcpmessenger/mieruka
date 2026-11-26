# start-soak.ps1 - start the Glazyr soak loop detached from this terminal.
#
#   powershell -ExecutionPolicy Bypass -File harness\diagnostics\start-soak.ps1 `
#     [-Checkout <path>] [-Runs 300] [-Scenarios s1,s2] [-Stacks glazyr] [-GapMs 15000]
#
# The process is created through WMI (Win32_Process.Create), so it is not a
# child of this shell or of Kiro and keeps running after both are closed.
#
# Control files live in $env:LOCALAPPDATA\mieruka-soak:
#   New-Item -ItemType File "$env:LOCALAPPDATA\mieruka-soak\PAUSE"   # before filming
#   Remove-Item "$env:LOCALAPPDATA\mieruka-soak\PAUSE"               # after filming
#   New-Item -ItemType File "$env:LOCALAPPDATA\mieruka-soak\STOP"    # end the soak
#   Get-Content "$env:LOCALAPPDATA\mieruka-soak\current-status.txt"  # what it is doing now

param(
  [string]$Checkout  = (Join-Path $env:TEMP 'mieruka-clean'),
  [int]   $Runs      = 300,
  [string]$Scenarios = 's1,s2',
  [string]$Stacks    = 'glazyr',
  [int]   $GapMs     = 15000
)

$root = Join-Path $env:LOCALAPPDATA 'mieruka-soak'
New-Item -ItemType Directory -Force $root | Out-Null
$pidFile = Join-Path $root 'soak.pid'

if (Test-Path $pidFile) {
  $old = [int](Get-Content $pidFile)
  if (Get-Process -Id $old -ErrorAction SilentlyContinue) {
    Write-Error "A soak is already running (pid $old). Create $root\STOP to end it first."
    exit 1
  }
}
Remove-Item (Join-Path $root 'STOP') -ErrorAction SilentlyContinue

$node = (Get-Command node).Source
$cmd  = "`"$node`" harness/diagnostics/soak.mjs --runs $Runs --scenarios $Scenarios --stacks $Stacks --gap-ms $GapMs --log-root `"$root`""
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = (Resolve-Path $Checkout).Path }
if ($r.ReturnValue -ne 0) { Write-Error "Win32_Process.Create failed: $($r.ReturnValue)"; exit 1 }

Set-Content $pidFile $r.ProcessId
Write-Output "Soak started: pid $($r.ProcessId), checkout $Checkout, $Runs runs of $Scenarios on $Stacks."
Write-Output "Logs: $root\<session>\  (runs.jsonl, failures\, summary.json, soak.log, status.txt)"
Write-Output "Status: Get-Content `"$root\current-status.txt`""
