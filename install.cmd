@echo off
setlocal
chcp 65001 >nul 2>nul
echo Installing / checking runtime...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-windows.ps1" %*
set "CODE=%ERRORLEVEL%"
echo.
if not "%CODE%"=="0" (
  echo Installation failed. Exit code: %CODE%
  pause
) else (
  echo Installation complete. Run ai-setup.cmd to configure your AI model.
  pause
)
exit /b %CODE%
