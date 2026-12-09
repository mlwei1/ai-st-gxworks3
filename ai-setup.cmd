@echo off
setlocal
call "%~dp0launcher.cmd" ai setup
echo.
pause
exit /b %ERRORLEVEL%
