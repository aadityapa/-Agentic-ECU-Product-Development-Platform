@echo off
rem Installs and starts the Karnex Bench Bridge: the AI Studio page (aistudio.karnexgroup.com or localhost:4114)
rem reaches Karnex VBS on this PC through it. Listens on 127.0.0.1:5088; forwards to vbs serve on 127.0.0.1:5087.
rem   setup-bench-bridge.bat            install, ask for the VBS token, start, start with Windows
rem Needs Python 3.9 or later (python.org or the Microsoft Store). Nothing is needed on the AWS server.
setlocal
set "DEST=%LOCALAPPDATA%\Karnex\BenchBridge"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
where py >nul 2>&1 && (set "PY=py -3") || (set "PY=python")
%PY% --version >nul 2>&1
if errorlevel 1 goto no_python
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0bench_bridge\bench_bridge.py" "%DEST%\bench_bridge.py" >nul
if errorlevel 1 goto failed
if exist "%DEST%\vbs.token" goto have_token
echo.
echo The bridge sends VBS the token that vbs serve runs with (vbs serve --port 5087 --token ^<secret^>).
echo Type it now (it is kept in %DEST%\vbs.token), or press Enter to skip:
set "VBS_TOKEN="
set /p "VBS_TOKEN=VBS token: "
if not "%VBS_TOKEN%"=="" (>"%DEST%\vbs.token" echo %VBS_TOKEN%)
set "VBS_TOKEN="
:have_token
> "%STARTUP%\Karnex Bench Bridge.bat" echo @start "Karnex Bench Bridge" /min %PY% "%DEST%\bench_bridge.py"
taskkill /FI "WINDOWTITLE eq Karnex Bench Bridge*" >nul 2>&1
start "Karnex Bench Bridge" /min %PY% "%DEST%\bench_bridge.py"
echo.
echo Done. The Karnex Bench Bridge runs on http://127.0.0.1:5088 and starts with Windows.
echo In AI Studio: Test Environment ^> Pair with the bridge, and say Yes in the dialog on this PC.
goto end
:no_python
echo Python 3 is not installed. Get it from https://www.python.org/downloads/ and run this again.
goto end
:failed
echo Could not copy bench_bridge.py to %DEST%.
:end
echo.
pause
endlocal
