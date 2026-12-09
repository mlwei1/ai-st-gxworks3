@echo off
setlocal
call "%~dp0launcher.cmd" ai test
echo.
pause
exit /b %ERRORLEVEL%
