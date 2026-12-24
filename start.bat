@echo off
setlocal EnableExtensions
title Chess Arena Local Server
cd /d "%~dp0"

echo Starting Chess Arena local server with COOP/COEP headers...

where py >nul 2>nul
if %ERRORLEVEL%==0 (
    py -3 -c "import sys; exit(0 if sys.version_info[0]>=3 else 1)" >nul 2>nul
    if %ERRORLEVEL%==0 (
        echo Using Python 3 launcher ^(py -3 server.py^)...
        py -3 "%~dp0server.py"
        goto :end
    )
)

where python >nul 2>nul
if %ERRORLEVEL%==0 (
    python -c "import sys; exit(0 if sys.version_info[0]>=3 else 1)" >nul 2>nul
    if %ERRORLEVEL%==0 (
        echo Using Python 3 ^(python server.py^)...
        python "%~dp0server.py"
        goto :end
    )
)

where node >nul 2>nul
if %ERRORLEVEL%==0 (
    echo Python 3 not found. Using Node.js ^(node server.js^)...
    node "%~dp0server.js"
    goto :end
)

where powershell >nul 2>nul
if %ERRORLEVEL%==0 (
    echo Python 3 and Node.js not found. Using built-in Windows PowerShell...
    powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
    goto :end
)

echo ERROR: Could not find Python 3, Node.js, or Windows PowerShell.
echo Please run on Windows 10/11 or install Python 3 from python.org.
pause

:end
endlocal
