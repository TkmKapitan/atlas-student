@echo off
rem Restart the core.
rem
rem Closing the ATLAS window does NOT stop the core - that is deliberate (the phone talks to it,
rem and the backup pushes on a timer), but it means a change to anything outside the desktop
rem client keeps running the old code until the core itself is restarted. Migrations are the
rem sharp edge: they only run at core startup.
rem
rem So: stop whatever is serving, then start it again the way the logon launcher does - hidden,
rem bound to every interface so the phone can still reach it.
rem
rem Every PowerShell call below is on one line on purpose. Caret continuations inside a quoted
rem -Command argument get mangled by cmd, which is how the first version of this file managed to
rem try to run a command called "wershell".

setlocal
set "REPO=%~dp0"
set "ENTRY=%REPO%tools\atlas-run\src\cli.ts"

echo Stopping the core...
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*atlas-run*cli.ts*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"

rem Let the port come free before rebinding it.
powershell -NoProfile -Command "Start-Sleep -Milliseconds 1200"

echo Starting it again...
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath 'node' -ArgumentList ('\"%ENTRY%\"', '--bind', '0.0.0.0') -WorkingDirectory '%REPO%'"

rem Waited for rather than slept on: the core pulls the encrypted backup before it serves
rem anything, so a fixed three-second pause reported a failure on every healthy restart.
echo Waiting for it to come up...
powershell -NoProfile -Command "$up = $null; foreach ($i in 1..60) { Start-Sleep -Seconds 1; try { $up = Invoke-RestMethod 'http://127.0.0.1:4317/api/session' -TimeoutSec 2; break } catch { } }; if ($up) { Write-Host ('Core is up. Schema version ' + $up.schemaVersion + ', data in ' + $up.dataDir) } else { Write-Host 'Core still has not answered. Run  node tools\atlas-run\src\cli.ts  in a window to see why.' }"

endlocal
