@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Codex-Mirage.ps1"
set "mirageExitCode=%ERRORLEVEL%"
if not "%mirageExitCode%"=="0" pause
exit /b %mirageExitCode%
