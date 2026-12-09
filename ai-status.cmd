@echo off
setlocal
call "%~dp0launcher.cmd" ai status
echo.
pause
exit /b %ERRORLEVEL%
