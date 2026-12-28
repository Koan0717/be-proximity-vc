@echo off
setlocal
set "RELEASE_EXE=%~dp0app\build\windows\x64\runner\Release\be_proximity_vc_app.exe"
set "DEBUG_EXE=%~dp0app\build\windows\x64\runner\Debug\be_proximity_vc_app.exe"
if exist "%RELEASE_EXE%" (
  start "" "%RELEASE_EXE%"
  exit /b 0
)
if exist "%DEBUG_EXE%" (
  start "" "%DEBUG_EXE%"
  exit /b 0
)
echo Windows アプリがまだビルドされていません。
echo app フォルダで "flutter build windows --release" を実行してください。
pause
exit /b 1
