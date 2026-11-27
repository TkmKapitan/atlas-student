@echo off
rem Rebuild the desktop client without pnpm.
rem
rem This file needs only node, so it works where no package manager is installed. Nothing about the build actually needs pnpm: the script it would
rem have run is `vite build`, and vite is already installed under apps\desktop. So this calls
rem node on it directly, which is the only program this needs.
rem
rem Run it from anywhere: double-click, or type  rebuild  in this folder.

setlocal
cd /d "%~dp0apps\desktop" || exit /b 1

echo Building the desktop client...
node "node_modules\vite\bin\vite.js" build
if errorlevel 1 (
  echo.
  echo BUILD FAILED. Nothing was replaced; the previous build is still in place.
  exit /b 1
)

echo.
echo Done. Close ATLAS completely and open it again to pick this up.
endlocal
