@echo off
setlocal EnableExtensions
title Chess Arena Local Server
cd /d "%~dp0"

echo Starting Chess Arena local server with COOP/COEP headers...
echo Keep this window open while playing. Press Ctrl+C to stop.
echo.

if not exist "%~dp0server.py" goto :missing_files
if not exist "%~dp0index.html" goto :missing_files
if not exist "%~dp0engines-manifest.json" goto :missing_files

where py >nul 2>nul
if errorlevel 1 goto :try_python
py -3 -c "import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)" >nul 2>nul
if errorlevel 1 goto :try_python
echo Using Python 3 launcher (py -3 server.py)...
py -3 "%~dp0server.py"
goto :server_exited

:try_python
where python >nul 2>nul
if errorlevel 1 goto :try_node
python -c "import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)" >nul 2>nul
if errorlevel 1 goto :try_node
echo Using Python 3 (python server.py)...
python "%~dp0server.py"
goto :server_exited

:try_node
where node >nul 2>nul
if errorlevel 1 goto :try_powershell
node --version >nul 2>nul
if errorlevel 1 goto :try_powershell
echo Using Node.js (node server.js)...
node "%~dp0server.js"
goto :server_exited

:try_powershell
where powershell >nul 2>nul
if errorlevel 1 goto :no_runtime
echo Using built-in Windows PowerShell (server.ps1)...
powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
goto :server_exited

:missing_files
echo ERROR: start.bat cannot find server.py, index.html, or engines-manifest.json next to it.
echo Please extract the whole ZIP file first: right-click the ZIP file, choose Extract All,
echo then open the extracted folder and double-click start.bat inside that folder.
echo Do not run start.bat from inside the ZIP preview window.
echo.
pause
exit /b 1

:no_runtime
echo ERROR: Could not find a working Python 3, Node.js, or Windows PowerShell.
echo Please run on Windows 10/11, or install Python 3 from python.org and try again.
echo.
pause
exit /b 1

:server_exited
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" goto :done
echo.
echo ERROR: The Chess Arena server stopped with exit code %EXIT_CODE%.
echo Please take a screenshot of this whole window and send it for help.
echo.
pause
exit /b %EXIT_CODE%

:done
endlocal
exit /b 0
