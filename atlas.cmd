@echo off
rem ATLAS, from one command, without pnpm.
rem
rem This file needs only node, so it works where no package manager is installed. Nothing ATLAS does actually needs pnpm: every script
rem is "node <file>" underneath, and node is the only program this needs. So this calls
rem node directly, and the three commands that went through pnpm's workspace filter call vite and
rem electron from where they are already installed.
rem
rem   atlas              open the application window
rem   atlas web          open ATLAS in your ordinary browser instead
rem   atlas status       is the core running, and on which schema
rem   atlas restart      stop the core and start it again (after an update)
rem   atlas rebuild      rebuild the desktop screens (after an update)
rem   atlas phone        rebuild the phone screens
rem   atlas probe        what AI this machine can run
rem   atlas ai-setup     install Ollama and the local models (asks first)
rem   atlas benchmark    measure the installed models
rem   atlas sync         push and pull the encrypted backup now
rem   atlas data         where the data is, and which backups exist
rem   atlas test         run the test suite
rem   atlas apk          build the Android app
rem
rem Every PowerShell call is on one line on purpose: caret continuations inside a quoted -Command
rem get mangled by cmd. The file is plain ASCII for the same kind of reason.

setlocal
set "REPO=%~dp0"
set "CMD=%~1"
if "%CMD%"=="" set "CMD=app"

if /i "%CMD%"=="app" goto app
if /i "%CMD%"=="web" goto web
if /i "%CMD%"=="status" goto status
if /i "%CMD%"=="restart" goto restart
if /i "%CMD%"=="rebuild" goto rebuild
if /i "%CMD%"=="phone" goto phone
if /i "%CMD%"=="probe" goto probe
if /i "%CMD%"=="ai-setup" goto aisetup
if /i "%CMD%"=="benchmark" goto benchmark
if /i "%CMD%"=="sync" goto sync
if /i "%CMD%"=="data" goto data
if /i "%CMD%"=="test" goto test
if /i "%CMD%"=="apk" goto apk
if /i "%CMD%"=="help" goto help
echo Unknown command "%CMD%".
goto help

:app
if not exist "%REPO%apps\shell\node_modules\electron\dist\electron.exe" (
  echo The desktop window is not installed. Opening ATLAS in your browser instead.
  goto web
)
start "" "%REPO%apps\shell\node_modules\electron\dist\electron.exe" "%REPO%apps\shell"
goto end

:web
call :ensurecore
start "" "http://127.0.0.1:4317/"
goto end

:status
powershell -NoProfile -Command "try { $s = Invoke-RestMethod 'http://127.0.0.1:4317/api/session' -TimeoutSec 3; Write-Host ('Core is running. Schema ' + $s.schemaVersion + ', data in ' + $s.dataDir + ', today ' + $s.today) } catch { Write-Host 'Core is NOT running. Start it with:  atlas restart' }"
goto end

:restart
call "%REPO%restart.cmd"
goto end

:rebuild
call "%REPO%rebuild.cmd"
goto end

:phone
pushd "%REPO%apps\mobile"
node "node_modules\vite\bin\vite.js" build
popd
goto end

:probe
node "%REPO%tools\hw-probe\src\cli.ts"
goto end

:aisetup
node "%REPO%tools\hw-probe\src\setup-local-ai.ts"
goto end

:benchmark
rem Five cloud models at most (four requests each from a free daily allowance); skip any measured this month.
node "%REPO%tools\hw-probe\src\cli.ts" --benchmark --cloud 5 --fresh 30
goto end

:sync
node "%REPO%packages\sync\src\cli.ts"
goto end

:data
node "%REPO%packages\store\src\cli\atlas-data.ts" info
goto end

:apk
node "%REPO%tools\phone-apk\build.mjs"
goto end

:test
pushd "%REPO%"
node "node_modules\vitest\vitest.mjs" run
popd
goto end

:ensurecore
powershell -NoProfile -Command "try { Invoke-RestMethod 'http://127.0.0.1:4317/api/session' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo The core was not running - starting it.
  call "%REPO%restart.cmd"
)
exit /b 0

:help
echo.
echo   atlas              open the application window
echo   atlas web          open ATLAS in your browser instead
echo   atlas status       is the core running
echo   atlas restart      stop the core and start it again
echo   atlas rebuild      rebuild the desktop screens
echo   atlas phone        rebuild the phone screens
echo   atlas probe        what AI this machine can run
echo   atlas ai-setup     install Ollama and local models (asks first)
echo   atlas benchmark    measure the installed models
echo   atlas sync         push and pull the encrypted backup now
echo   atlas data         where the data is, which backups exist
echo   atlas test         run the test suite
echo   atlas apk          build the Android app (ATLAS-phone.apk)
echo.

:end
endlocal
