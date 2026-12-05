@echo off
rem Lets a local KARNEX AI Studio page use the KStack Local Agent of THIS PC.
rem The agent answers only https://aistudio.karnexgroup.com unless other addresses are listed in
rem %LOCALAPPDATA%\KarnexKStack\agent.json ("allowedOrigins"). This adds the local addresses.
rem   allow-this-studio.bat                      adds http://localhost:4114 and http://127.0.0.1:4114
rem   allow-this-studio.bat http://192.168.1.87:4114   adds that address too
rem Run it on every PC whose K-Stack shall be used, then restart the agent (tray icon > Exit, start it again).
rem   allow-this-studio.bat /quiet               the same without waiting for a key (start.bat uses this)
setlocal
set "QUIET="
set "EXTRA=%~1"
if /I "%~1"=="/quiet" set "QUIET=1"
if /I "%~1"=="/quiet" set "EXTRA=%~2"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$d = Join-Path $env:LOCALAPPDATA 'KarnexKStack'; New-Item -ItemType Directory -Force -Path $d | Out-Null;" ^
  "$f = Join-Path $d 'agent.json';" ^
  "$j = if (Test-Path $f) { Get-Content $f -Raw | ConvertFrom-Json } else { New-Object psobject };" ^
  "$have = @(); if ($j.PSObject.Properties.Name -contains 'allowedOrigins') { $have = @($j.allowedOrigins) };" ^
  "$want = @('http://localhost:4114','http://127.0.0.1:4114'); if ($env:EXTRA) { $want += $env:EXTRA.TrimEnd('/') };" ^
  "$all = @($have + $want | Where-Object { $_ } | Select-Object -Unique);" ^
  "$j | Add-Member -NotePropertyName allowedOrigins -NotePropertyValue $all -Force;" ^
  "if (Test-Path $f) { Copy-Item $f ($f + '.bak') -Force };" ^
  "$j | ConvertTo-Json -Depth 8 | Set-Content -Path $f -Encoding UTF8;" ^
  "Write-Host ('Allowed addresses in ' + $f + ':'); $all | ForEach-Object { Write-Host ('  ' + $_) }"
if defined QUIET goto done
echo.
echo Restart the KStack Local Agent (tray icon, Exit, then start it again) for this to take effect.
pause
:done
endlocal
