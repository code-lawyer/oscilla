@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
set "NODE_OPTIONS="
echo Oscilla T20  B 机访客端  /  不开放本机存储
echo 将收到的临时访客文件放入 Tickets 文件夹。结束后删除副本。
echo 1 只检查站点，不使用邀请
echo 2 只读访问两个空间
echo 3 追加一篇合成短文，回读并检查隔离
echo 4 检查 A 机停接后的离线返回
echo 0 退出
set "mode="
choice /c 01234 /n /t 60 /d 0 /m "请选择："
if errorlevel 255 exit /b 1
if errorlevel 5 (set "mode=offline") else if errorlevel 4 (set "mode=write") else if errorlevel 3 (set "mode=read") else if errorlevel 2 (set "mode=check")
if not defined mode exit /b 0
".\node.exe" visitor.mjs %mode%
set "result=%errorlevel%"
pause
exit /b %result%
