@echo off
setlocal
pushd "%~dp0.." || exit /b 1
for /f "delims=" %%B in ('git branch --show-current') do set "buyingBranch=%%B"
if /i not "%buyingBranch%"=="development" (
  echo Open the development checkout before publishing Buying.
  goto :failed
)
echo Building the development website...
call npm.cmd run build:web
if errorlevel 1 goto :failed
echo Publishing the development site through Expo...
call eas.cmd deploy --alias development --environment development
if errorlevel 1 goto :failed
echo Open https://jspl-farmingmain--development.expo.app/buying
popd
pause
exit /b 0
:failed
echo Development publishing stopped. Read the message above.
popd
pause
exit /b 1
