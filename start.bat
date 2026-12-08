@echo off
setlocal
title ECU AI Development Assistant
rem ---------------------------------------------------------------------------
rem  Starts the ECU AI Development Assistant.
rem    Backend  : FastAPI on http://localhost:8009
rem    Frontend : Vite on  http://localhost:4114  (opens in the browser)
rem  Other computers on the same network can open http://<this PC's IP>:4114.
rem  Set LAN=0 below to keep the app on this computer only.
rem  First run installs what is missing (Python venv + npm packages).
rem  Close the two server windows to stop the app. Running this file again
rem  restarts both servers.
rem  Note: no ( ) blocks are used because the folder name contains brackets.
rem ---------------------------------------------------------------------------

set "ROOT=%~dp0"
set "BACKEND=%ROOT%backend"
set "FRONTEND=%ROOT%frontend"
set "VPY=%BACKEND%\.venv\Scripts\python.exe"
set "BACKEND_PORT=8009"
set "FRONTEND_PORT=4114"
set "LAN=1"
set "FE_HOST=0.0.0.0"
if "%LAN%"=="0" set "FE_HOST=127.0.0.1"

echo.
echo  ECU AI Development Assistant
echo  ============================
echo.

rem ---------------- Backend: Python virtual environment ----------------
if not exist "%VPY%" goto make_venv
"%VPY%" -c "import sys" >nul 2>&1
if errorlevel 1 goto make_venv
goto check_deps

:make_venv
echo [1/4] Creating Python environment...
set "SYSPY="
where py >nul 2>&1
if not errorlevel 1 set "SYSPY=py -3"
if defined SYSPY goto have_syspy
where python >nul 2>&1
if not errorlevel 1 set "SYSPY=python"
if defined SYSPY goto have_syspy
echo.
echo  ERROR: Python 3.10+ was not found. Install it from https://www.python.org
echo         (tick "Add python.exe to PATH") and run start.bat again.
goto fail

:have_syspy
if exist "%BACKEND%\.venv" rmdir /s /q "%BACKEND%\.venv"
%SYSPY% -m venv "%BACKEND%\.venv"
if errorlevel 1 goto venv_failed
goto install_deps

:venv_failed
echo  ERROR: could not create the Python environment.
goto fail

:check_deps
"%VPY%" -c "import fastapi, uvicorn, pydantic, multipart, openpyxl, pypdf, docx, anthropic" >nul 2>&1
if not errorlevel 1 goto backend_ready

:install_deps
echo [2/4] Installing backend packages (first run only)...
pushd "%BACKEND%"
"%VPY%" -m pip install --upgrade pip >nul
"%VPY%" -m pip install -e ".[ai]"
set "PIPERR=%errorlevel%"
popd
if not "%PIPERR%"=="0" goto pip_failed
goto backend_ready

:pip_failed
echo  ERROR: backend package install failed (see messages above).
goto fail

:backend_ready
echo [1/4] Python environment ......... OK
echo [2/4] Backend packages ........... OK

rem ---------------- Frontend: npm packages ----------------
where npm >nul 2>&1
if errorlevel 1 goto no_node
if not exist "%FRONTEND%\node_modules\.bin\vite.cmd" goto install_frontend
rem The 3D view needs the three.js package; install it if this copy predates it.
if not exist "%FRONTEND%\node_modules\three\package.json" goto install_frontend
goto frontend_ready

:install_frontend
echo [3/4] Installing frontend packages (needs internet, one time)...
pushd "%FRONTEND%"
call npm install --no-audit --no-fund
set "NPMERR=%errorlevel%"
popd
if not "%NPMERR%"=="0" goto npm_failed
goto frontend_ready

:no_node
echo  ERROR: Node.js was not found. Install the LTS version from https://nodejs.org
echo         and run start.bat again.
goto fail

:npm_failed
echo  ERROR: frontend package install failed (see messages above).
goto fail

:frontend_ready
echo [3/4] Frontend packages .......... OK

rem ---------------- Stop servers left from an earlier run ----------------
rem An old backend keeps serving the old code, and the new screens then fail.
taskkill /FI "WINDOWTITLE eq ECU Backend*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq ECU Frontend*" /T /F >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%BACKEND_PORT% .*LISTENING"') do taskkill /PID %%p /T /F >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%FRONTEND_PORT% .*LISTENING"') do taskkill /PID %%p /T /F >nul 2>&1

rem A copy started by another Windows account cannot be stopped from here. The
rem browser would then keep reaching that copy, which works in the other
rem account: other Documents folder, other K-Stack licence, windows not shown.
timeout /t 1 /nobreak >nul
set "BUSY="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%BACKEND_PORT% .*LISTENING"') do set "BUSY=%%p"
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%FRONTEND_PORT% .*LISTENING"') do set "BUSY=%%p"
if defined BUSY goto port_busy

rem ---------------- Launch both servers ----------------
rem --reload restarts the backend by itself whenever its code changes.
echo [4/4] Starting servers...
start "ECU Backend  (port %BACKEND_PORT%)" /D "%BACKEND%" cmd /k ".venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port %BACKEND_PORT% --reload --reload-dir app"
start "ECU Frontend (port %FRONTEND_PORT%)" /D "%FRONTEND%" cmd /k "npm run dev -- --host %FE_HOST% --port %FRONTEND_PORT% --strictPort"

rem ---------------- K-Stack Local Agent ----------------
rem "K-Stack on this PC" in the app talks to the agent of the K-Stack installation. It is started
rem with the app when it is installed here, and the local addresses of the app are added to the
rem addresses the agent answers. Set KSTACK_AGENT to KStack.Agent.exe if it is somewhere else.
set "KAGENT="
if defined KSTACK_AGENT if exist "%KSTACK_AGENT%" set "KAGENT=%KSTACK_AGENT%"
if not defined KAGENT if exist "C:\KStack-Install\agent\KStack.Agent.exe" set "KAGENT=C:\KStack-Install\agent\KStack.Agent.exe"
if not defined KAGENT if exist "%ProgramFiles%\KSTACK Configurator\agent\KStack.Agent.exe" set "KAGENT=%ProgramFiles%\KSTACK Configurator\agent\KStack.Agent.exe"
if not defined KAGENT if exist "%LOCALAPPDATA%\Programs\KSTACK Configurator\agent\KStack.Agent.exe" set "KAGENT=%LOCALAPPDATA%\Programs\KSTACK Configurator\agent\KStack.Agent.exe"
if not defined KAGENT goto no_agent
if exist "%ROOT%tools\allow-this-studio.bat" call "%ROOT%tools\allow-this-studio.bat" /quiet >nul 2>&1
tasklist /FI "IMAGENAME eq KStack.Agent.exe" 2>nul | find /I "KStack.Agent.exe" >nul 2>&1
if not errorlevel 1 goto agent_running
start "" "%KAGENT%"
echo        K-Stack Local Agent ....... started
goto agent_done
:agent_running
echo        K-Stack Local Agent ....... already running
goto agent_done
:no_agent
echo        K-Stack Local Agent ....... not installed on this PC ("K-Stack on this PC" will not answer)
:agent_done

rem Wait (up to ~60 s) for the backend health check, then open the browser.
set /a TRIES=0
:wait_backend
set /a TRIES+=1
curl -s -o nul -f http://127.0.0.1:%BACKEND_PORT%/api/health >nul 2>&1
if not errorlevel 1 goto open_browser
if %TRIES% GEQ 30 goto open_anyway
timeout /t 2 /nobreak >nul
goto wait_backend

:open_anyway
echo  Backend did not answer yet - check the "ECU Backend" window for errors.

:open_browser
timeout /t 2 /nobreak >nul
start "" "http://localhost:%FRONTEND_PORT%"
echo.
echo  App running:  http://localhost:%FRONTEND_PORT%
echo  API docs:     http://localhost:%BACKEND_PORT%/docs
if "%LAN%"=="0" goto lan_done
rem Let other computers in: one Windows Firewall rule for the app's port, on
rem private and domain networks only. Needs administrator rights once.
netsh advfirewall firewall show rule name="ECU AI Assistant" >nul 2>&1
if not errorlevel 1 goto lan_urls
netsh advfirewall firewall add rule name="ECU AI Assistant" dir=in action=allow protocol=TCP localport=%FRONTEND_PORT% profile=private,domain >nul 2>&1
if not errorlevel 1 goto lan_urls
echo.
echo  NOTE: Windows Firewall may block other computers. If they cannot open the
echo        app, right-click start.bat, choose "Run as administrator" once, or
echo        click "Allow access" when Windows asks about Node.js.
:lan_urls
echo.
echo  From other computers on this network, open:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /C:"IPv4"') do for /f "tokens=1" %%b in ("%%a") do echo     http://%%b:%FRONTEND_PORT%
echo  The app has no login: anyone on the network who opens it can use it.
:lan_done
echo  Close the "ECU Backend" and "ECU Frontend" windows to stop.
echo.
timeout /t 20 >nul
endlocal
exit /b 0

:port_busy
echo.
echo  ERROR: the app is already running under another Windows account on this
echo         computer (process %BUSY%), and this account (%USERNAME%) cannot stop it.
echo         Sign in to that account and close its two server windows, or sign
echo         that account out (Task Manager, Users tab), then run start.bat again.
goto fail

:fail
echo.
pause
endlocal
exit /b 1
