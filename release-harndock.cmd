@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
where pwsh >nul 2>&1
if %errorlevel%==0 (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%release-harndock.ps1" %*
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%release-harndock.ps1" %*
)
exit /b %errorlevel%
