# One-click start for MPS brain. Run by "Start MPS Brain.cmd"; uses mps.ps1 for the real work.
# Checks Postgres, rebuilds the web app if the code is newer than the last build, starts the
# worker and web, waits for the site to answer, then opens it.
#   -Check   only report what would happen; starts and builds nothing
param([switch]$Check)

$repo = Split-Path $PSScriptRoot -Parent
$mps = Join-Path $PSScriptRoot 'mps.ps1'
$url = 'http://localhost:3000'

function Stop-WithError([string]$msg) { Write-Host "PROBLEM: $msg" -ForegroundColor Red; exit 1 }

# 1. Things that must be in place
$pg = Get-Service 'postgresql-x64-17' -ErrorAction SilentlyContinue
if (-not $pg) { Stop-WithError 'PostgreSQL 17 is not installed on this PC.' }
if ($pg.Status -ne 'Running') { Stop-WithError 'the database is stopped. Open Services, start postgresql-x64-17, then try again.' }
if (-not (Test-Path (Join-Path $repo '.env'))) { Stop-WithError "the .env settings file is missing from $repo." }
if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { Stop-WithError 'Node.js was not found.' }
Write-Host 'Database is running.'

# 2. A copy started another way (npm run dev) must not run alongside this one
$runners = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'run-service\.ps1' })
$workerOn = [bool]($runners | Where-Object { $_.CommandLine -match '-Service\s+worker\b' })
$webOn = [bool]($runners | Where-Object { $_.CommandLine -match '-Service\s+web\b' })
$otherWorker = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'src[/\\]main\.ts' }
if ($otherWorker -and -not $workerOn) { Stop-WithError 'a worker started another way is already running. Close it first, so two do not run at once.' }
$portUsed = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($portUsed -and -not $webOn) { Stop-WithError 'another program (perhaps a dev copy of the site) is using port 3000. Close it first.' }

# 3. Is the web build older than the code?
$buildId = Join-Path $repo 'apps\web\.next\BUILD_ID'
$needBuild = $true
if (Test-Path $buildId) {
  $built = (Get-Item $buildId).LastWriteTime
  $paths = @(Join-Path $repo 'apps\web\src') + @(Get-ChildItem (Join-Path $repo 'packages') -Directory | ForEach-Object { Join-Path $_.FullName 'src' })
  $newest = Get-ChildItem ($paths | Where-Object { Test-Path $_ }) -Recurse -File |
    Where-Object { $_.Name -notmatch '\.test\.tsx?$' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $lock = Get-Item (Join-Path $repo 'package-lock.json')
  $needBuild = ($newest.LastWriteTime -gt $built) -or ($lock.LastWriteTime -gt $built)
}

if ($Check) {
  Write-Host "Worker running: $workerOn"
  Write-Host "Web running:    $webOn"
  Write-Host "Web rebuild:    $(if ($needBuild) { 'needed' } else { 'not needed' })"
  exit 0
}

# 4. Start. "mps.ps1 build" starts (or restarts) the worker and web itself once the build is done,
# so don't start the worker before it: that would interrupt whatever job it had begun.
if ($needBuild) {
  Write-Host 'The code has changed since the last build. Building the website, this can take a few minutes...'
  $out = & $mps build 6>&1 | ForEach-Object { Write-Host $_; "$_" }
  if ($out -match 'BUILD FAILED') {
    & $mps start -Only worker
    Stop-WithError 'the website build failed (see above). The worker is running and collecting data, but the site is off.'
  }
} else {
  & $mps start
}

# 5. Wait for the site
Write-Host 'Waiting for the website...'
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5 | Out-Null; $up = $true; break } catch { Start-Sleep 1 }
}
if (-not $up) { & $mps logs; Stop-WithError 'the website did not answer. The latest log lines are above.' }

Write-Host "MPS Brain is running: $url" -ForegroundColor Green
Write-Host 'You can close this window. It stops if you log off or restart the PC.'
Start-Process $url
