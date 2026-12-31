@echo off
setlocal
REM PennyTool v6 Monitor overnight helper.
REM Opens Chrome with homedepot.com so scheduled scans can run.
REM The extension must already be loaded once in this Chrome profile:
REM chrome://extensions, Developer mode on, Load unpacked, pick this folder.
REM Leave the PC on, Chrome open, and signed in to homedepot.com.
REM Turn off PC sleep for overnight scans: Windows Settings, System,
REM Power and battery, Screen and sleep, set sleep to Never while plugged in.

set "CHROME="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if "%CHROME%"=="" (
  echo Chrome was not found in the usual places.
  echo Open Chrome yourself, sign in to homedepot.com, and leave it open.
  pause
  exit /b 1
)

echo Opening the private MAC site and Home Depot.
echo Sign in if needed, check the PennyTool dashboard shows the next scans,
echo then leave the PC on with Chrome open.
start "" "%CHROME%" "https://www.homedepot.com/" "https://mac-penny-intelligence-v8.coopdogg67.chatgpt.site/"
endlocal
