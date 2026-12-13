@echo off
cd /d "%~dp0.."
call npm install --no-audit --no-fund --prefer-offline
if errorlevel 1 (
  echo FAIL > install-done.txt
  exit /b 1
)
echo DONE > install-done.txt
