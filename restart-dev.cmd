@echo off
setlocal EnableExtensions

set "T3_REPO=%~dp0"
if "%T3_REPO:~-1%"=="\" set "T3_REPO=%T3_REPO:~0,-1%"
set "T3_FULL_RESTART=0"
if /i "%~1"=="--full" set "T3_FULL_RESTART=1"
if /i "%~1"=="/full" set "T3_FULL_RESTART=1"

if not defined T3_DEV_HOME (
  for %%D in ("%USERPROFILE%\.t3\desktop-dev" "%USERPROFILE%\.t3\dev" "%T3_REPO%\.t3") do (
    if exist "%%~D\userdata\dev-runner-owner.txt" (
      findstr /i /c:"dev:desktop" "%%~D\userdata\dev-runner-owner.txt" >nul 2>&1
      if not errorlevel 1 if not defined T3_DEV_HOME set "T3_DEV_HOME=%%~D"
    )
  )
)
if not defined T3_DEV_HOME if exist "%USERPROFILE%\.t3\desktop-dev" set "T3_DEV_HOME=%USERPROFILE%\.t3\desktop-dev"

set "T3_OWNER_FILE="
if defined T3_DEV_HOME set "T3_OWNER_FILE=%T3_DEV_HOME%\userdata\dev-runner-owner.txt"

echo [restart-dev] Checking running T3 Code development instance...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$repo = $env:T3_REPO;" ^
  "$homeDir = $env:T3_DEV_HOME;" ^
  "$ownerFile = $env:T3_OWNER_FILE;" ^
  "$fullRestart = $env:T3_FULL_RESTART -eq '1';" ^
  "$all = @(Get-CimInstance Win32_Process);" ^
  "$pidMap = @{};" ^
  "foreach ($p in $all) { $pidMap[[int]$p.ProcessId] = $p };" ^
  "$protected = @{};" ^
  "$cursor = [int]$PID;" ^
  "while ($cursor -and $pidMap.ContainsKey($cursor)) { $protected[$cursor] = $true; $cursor = [int]$pidMap[$cursor].ParentProcessId };" ^
  "$runners = @();" ^
  "if ($ownerFile -and (Test-Path -LiteralPath $ownerFile)) {" ^
  "  $owner = Get-Content -LiteralPath $ownerFile -Raw;" ^
  "  if ($owner -match 'pid\s+(\d+)') {" ^
  "    $ownerPid = [int]$Matches[1];" ^
  "    $proc = $pidMap[$ownerPid];" ^
  "    if ($proc -and $proc.CommandLine -match 'scripts[/\\]dev-runner\.ts' -and $proc.CommandLine -match 'dev:desktop') { $runners += $ownerPid }" ^
  "  }" ^
  "};" ^
  "if ($homeDir) { $runners += @($all | Where-Object { $_.Name -match '^node(\.exe)?$' -and $_.CommandLine -match 'scripts[/\\]dev-runner\.ts\s+dev:desktop' -and $_.CommandLine -like ('*' + $homeDir + '*') } | Select-Object -ExpandProperty ProcessId) };" ^
  "$runners = @($runners | Sort-Object -Unique);" ^
  "$desktopDir = Join-Path $repo 'apps\desktop';" ^
  "$mainBundle = Join-Path $desktopDir 'dist-electron\main.cjs';" ^
  "$electrons = @($all | Where-Object { $_.Name -match '^(electron|T3 Code.*)\.exe$' -and $_.CommandLine -and $_.CommandLine -like ('*--t3code-dev-root=' + $desktopDir + '*') } | Select-Object -ExpandProperty ProcessId);" ^
  "$targets = @($runners + $electrons | Sort-Object -Unique);" ^
  "foreach ($procId in $targets) { if ($protected.ContainsKey([int]$procId)) { Write-Host '[restart-dev] Close this terminal and double-click restart-dev.cmd from Explorer.'; exit 2 } };" ^
  "if (-not $fullRestart -and $runners.Count -gt 0 -and (Test-Path -LiteralPath $mainBundle)) {" ^
  "  $descendants = @{};" ^
  "  foreach ($runnerId in $runners) { $descendants[[int]$runnerId] = $true };" ^
  "  $changed = $true;" ^
  "  while ($changed) { $changed = $false; foreach ($p in $all) { $procId = [int]$p.ProcessId; if (-not $descendants.ContainsKey($procId) -and $descendants.ContainsKey([int]$p.ParentProcessId)) { $descendants[$procId] = $true; $changed = $true } } };" ^
  "  $supervisors = @($all | Where-Object { $descendants.ContainsKey([int]$_.ProcessId) -and $_.Name -match '^node(\.exe)?$' -and $_.CommandLine -match 'scripts[/\\]dev-electron\.mjs' });" ^
  "  if ($supervisors.Count -gt 0) {" ^
  "    $oldElectrons = @($electrons | ForEach-Object { [int]$_ });" ^
  "    (Get-Item -LiteralPath $mainBundle).LastWriteTime = (Get-Date);" ^
  "    Write-Host '[restart-dev] Fast restart: relaunching the Electron desktop app...';" ^
  "    $deadline = (Get-Date).AddSeconds(30);" ^
  "    while ((Get-Date) -lt $deadline) {" ^
  "      Start-Sleep -Milliseconds 500;" ^
  "      $currentElectrons = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(electron|T3 Code.*)\.exe$' -and $_.CommandLine -and $_.CommandLine -like ('*--t3code-dev-root=' + $desktopDir + '*') } | Select-Object -ExpandProperty ProcessId);" ^
  "      $newElectrons = @($currentElectrons | Where-Object { $oldElectrons -notcontains [int]$_ });" ^
  "      if ($newElectrons.Count -gt 0) { Write-Host '[restart-dev] Fast restart complete.'; exit 10 }" ^
  "    };" ^
  "    Write-Host '[restart-dev] Fast restart timed out waiting for Electron.';" ^
  "    exit 11" ^
  "  }" ^
  "};" ^
  "$ErrorActionPreference = 'Continue';" ^
  "foreach ($procId in $runners) { & taskkill.exe /PID $procId /T /F 2>$null | Out-Null };" ^
  "Start-Sleep -Milliseconds 300;" ^
  "foreach ($procId in $electrons) { & taskkill.exe /PID $procId /T /F 2>$null | Out-Null };" ^
  "Start-Sleep -Milliseconds 300;" ^
  "$ErrorActionPreference = 'Stop';" ^
  "$targetIds = @($targets | ForEach-Object { [int]$_ });" ^
  "$survivors = @(Get-CimInstance Win32_Process | Where-Object { $targetIds -contains [int]$_.ProcessId -or ($_.Name -match '^(electron|T3 Code.*)\.exe$' -and $_.CommandLine -and $_.CommandLine -like ('*--t3code-dev-root=' + $desktopDir + '*')) });" ^
  "if ($survivors.Count -gt 0) { Write-Host '[restart-dev] Could not stop all T3 Code dev processes.'; exit 1 };" ^
  "Write-Host '[restart-dev] Existing development instance stopped.'"
if errorlevel 11 (
  echo [restart-dev] Fast restart did not complete. Run: restart-dev.cmd --full
  pause
  exit /b 1
)
if errorlevel 10 exit /b 0
if errorlevel 1 (
  echo [restart-dev] Restart aborted.
  pause
  exit /b 1
)

cd /d "%T3_REPO%"
set "PATH=%T3_REPO%\node_modules\.bin;%PATH%"
echo [restart-dev] Starting T3 Code desktop development stack...
if defined T3_DEV_HOME (
  call vp run dev:desktop --home-dir "%T3_DEV_HOME%"
) else (
  call vp run dev:desktop
)
set "T3_EXIT=%ERRORLEVEL%"
if not "%T3_EXIT%"=="0" (
  echo.
  echo [restart-dev] T3 Code exited with code %T3_EXIT%.
  pause
)
exit /b %T3_EXIT%
