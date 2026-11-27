@echo off
rem Records the ATLAS tour from the running application and makes tour\ATLAS-tanitim.mp4.
rem The core must be running (atlas.cmd). Needs ffmpeg on the PATH.
setlocal
cd /d "%~dp0..\.."
if not exist tour mkdir tour
if not exist tools\tour\phone-data.mts (
  echo The phone half of the tour needs demo data, and its generator is not written yet.
  exit /b 1
)
node tools\tour\phone-data.mts tour\phone-data.json || exit /b 1
apps\shell\node_modules\electron\dist\electron.exe tools\tour\tour.cjs || exit /b 1
ffmpeg -y -loglevel error -f concat -safe 0 -i tour\frames.txt -vf "fps=30,format=yuv420p" -vcodec libx264 -crf 20 -preset medium -movflags +faststart tour\ATLAS-tanitim.mp4 || exit /b 1
echo Done: %cd%\tour\ATLAS-tanitim.mp4
