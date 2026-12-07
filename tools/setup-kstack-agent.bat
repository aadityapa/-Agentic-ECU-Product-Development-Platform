@echo off
rem Builds, registers and starts the KStack Local Agent in one go.
rem   setup-kstack-agent.bat "<folder of the KSTACK source repository>"
rem The repository is the one that holds src\KStack.Agent (with the p0193 changes applied).
rem Needs the .NET SDK. The agent is installed to C:\KStack-Install\agent.
setlocal
set "REPO=%~1"
set "OUT=C:\KStack-Install"
set "PUB=%USERPROFILE%\Downloads\p0193\scripts\publish.ps1"
if "%REPO%"=="" goto usage
if not exist "%REPO%\src\KStack.Agent\KStack.Agent.csproj" goto no_repo
if not exist "%PUB%" goto no_pub
where dotnet >nul 2>&1
if errorlevel 1 goto no_dotnet
taskkill /IM KStack.Agent.exe /F >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -File "%PUB%" -Repo "%REPO%" -Out "%OUT%"
if errorlevel 1 goto failed
if not exist "%OUT%\agent\KStack.Agent.exe" goto failed
rem "Check this PC" in AI Studio: the agent runs this scan beside its program (GET /api/tools/scan)
copy /Y "%~dp0Scan-ECU-Tools.ps1" "%OUT%\agent\Scan-ECU-Tools.ps1" >nul
"%OUT%\agent\KStack.Agent.exe" -register
call "%~dp0allow-this-studio.bat" /quiet
start "" "%OUT%\agent\KStack.Agent.exe"
echo.
echo Done. The agent is running (tray icon). start.bat starts it from now on.
goto end
:usage
echo Usage: setup-kstack-agent.bat "folder of the KSTACK source repository"
goto end
:no_repo
echo "%REPO%" does not hold src\KStack.Agent\KStack.Agent.csproj - this is not the KSTACK repository with the agent.
goto end
:no_pub
echo publish.ps1 was not found at %PUB%
goto end
:no_dotnet
echo The .NET SDK (dotnet) is not installed. Get it from https://dotnet.microsoft.com/download
goto end
:failed
echo The build failed - see the messages above.
:end
echo.
pause
endlocal
