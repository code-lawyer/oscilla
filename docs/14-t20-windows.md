# T20 · Windows 双机试验

先准备好 B 机再开票。A 机是已有试验身份的接待端，B 机只作访客。两台机器都能出站访问站点即可，无需共享磁盘、入站端口、模型或远程桌面。仅允许可公开的合成内容。站点可见明文。

## 现场操作

1. B 机在个人非共享目录解压 Windows x64 包，双击 Start-T20-B.cmd，选 1。A 机在已安装项目依赖的仓库双击 [Start-T20-A.cmd](../Start-T20-A.cmd)，选 1。两端应显示相同站点版本。此步骤不访问受邀空间，也未确认签发身份已获站点授权。A 机仅使用已登记的本地 Oscilla-Online-Pilot 目录，不创建或替换密钥。
2. 双方就绪后，A 选 3，确认显示上线与截止时间。若只测只读，A 选 2。每轮最多十分钟。只经私密通道传递临时的 read-1.oscilla-space.json，以及明确允许写入时的 write-1.oscilla-space.json。严禁发送签发私钥、整个目录或将票据粘到聊天。
3. B 放入解压目录的 Tickets 文件夹，先选 2 只读。获准追加合成作品后再选 3，检查独立身份回读、作者、读回执与另一空间拒绝读取。中途失败先核对原稿，不重投。若访次中断，请 A 停接后另开一轮。B 选 3 会在 A 的首个空间真实留下一篇测试作品。
4. A 输入 status 查看配额，revoke write 撤销写入，stop 正常结束。B 在旧只读票有效期内选 4 核对 OFFLINE。该状态也可能来自网络故障，结合 A 端记录判断。结束后清除 B 端和传输位置的临时邀请副本。A 正常停接时清理本轮临时票，原稿保留。
5. 两端在 %LOCALAPPDATA%\\Oscilla-T20\\Reports 查看 JSON。报告仅保存在本机，不包含票据、作品或邀请路径。A 的统计包括接待进程 CPU 时间、峰值 RSS、停接延迟、请求数、正文流量及两处 SQLite 文件长度。B 的访问统计仅计访客子进程。失败时可能只有阶段和状态。以上不等同于整机流量、实际分配磁盘或云平台费用。

## 构建与复验

使用 PowerShell 7，指定新目录与 [Node 24.16.0 的许可证](https://raw.githubusercontent.com/nodejs/node/v24.16.0/LICENSE)。打包脚本校验指定 Windows x64 Node 二进制的哈希和签名，仅复制白名单文件与许可证。二进制包不提交到仓库。

~~~powershell
pwsh -File experimental/t20/pack.ps1 -Destination "D:\Oscilla-T20-B" -NodeLicense "D:\node-license.txt"
node --import tsx --test test/t20.test.ts
~~~

[回归测试](../test/t20.test.ts) 使用新建试验身份、独立进程、回环 HTTP 和内存队列，覆盖缺票、只读、合成留文、回读、隔离、停接、离线及报告。没有验证生产队列或第二台实体设备。现场换证、实际断网断电、整机开销、超额停止与恢复见 [E5b](./08-experiments-and-acceptance.md#e5b--两台受控测试机)，本次工具不能单独完成这些验收。
