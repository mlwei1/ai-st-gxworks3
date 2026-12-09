@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul

set "ROOT=%~dp0"
cd /d "%ROOT%"
set "NODE=%ROOT%runtime\node\node.exe"

if exist "%NODE%" goto run
set "NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js not found.
  echo Run install.cmd first to install portable Node.js, or install Node.js 22.6+.
  echo.
  pause
  exit /b 1
)

:run
"%NODE%" --experimental-strip-types --no-warnings "%ROOT%src\cli.ts" %*
exit /b %ERRORLEVEL%
