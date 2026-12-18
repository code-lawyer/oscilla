@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
echo Oscilla T20  A 机接待端  /  仅限合成数据
echo 1 仅检查站点和本机身份
echo 2 开放只读访问，最长 10 分钟
echo 3 允许访客追加合成短文，最长 10 分钟
echo 0 退出
set "mode="
choice /c 0123 /n /t 60 /d 0 /m "请选择："
if errorlevel 255 exit /b 1
if errorlevel 4 (set "mode=write") else if errorlevel 3 (set "mode=read") else if errorlevel 2 (set "mode=check")
if not defined mode exit /b 0
node --import tsx experimental/t20/host.mjs %mode%
set "result=%errorlevel%"
pause
exit /b %result%
