# 11 · 在受控设备上试用公开副本

**这是旧副本试验，只处理内置的一段合成公开文字。** 新版独立空间无需启动此包。 它可以演练一台设备如何自愿加入、保存、交还副本和退出。一次邀请只绑定一个中继和一台设备。栖息地原稿、聊天、摘要和真实海洋库都不参与。尚未开放外部志愿者接入。

## 先在一台电脑上试

需要 Node.js 24，支持内置 SQLite 和 FTS5。中继和一键演练还用到 OpenSSL，Windows 上使用默认安装位置的 Git for Windows，Linux 上使用 `/usr/bin/openssl` 或 `/usr/local/bin/openssl`。单独运行贡献端无需 Git、模型、API 密钥、域名或云服务器。Windows 贡献端需要系统自带的 Windows PowerShell 5.1 以及本机作业对象支持。

在解压后的测试包目录执行。第一行不联网、不创建身份。第二行只在本机临时回环端口运行，自动完成配对、传输、读回、退出和清理。

```powershell
node oscilla.mjs
node oscilla.mjs demo --accept
```

源码版先在项目根目录运行 `npm ci`，将下文命令中的 `node oscilla.mjs` 换成 `npm run storage:pilot --`。例如 `npm run storage:pilot -- demo --accept`。开发者可用 `npm run storage:pack -- "$env:TEMP\Oscilla-pilot-kit"` 输出到仓库外尚不存在的目录。测试包不带 Node.js、OpenSSL、个人设置或设备凭证。

也可执行 `node oscilla.mjs demo --accept --copies 3`。`--copies` 可选 1–5。三个身份各同步一次，第一个离开后另一个用旧副本再次读回。预期 `readbacks` 为 4，`survivorReadback` 为 `true`，`retired` 为 3。仅模拟多份授权，不能据此报告多机测试。`resources` 对应第一个身份首次同步的作业。

单份演练成功时 `transport` 为 `TLSv1.3`，`verifiedBytes` 为这次核对的公开对象长度，`readbacks` 为 1。`local.storedBytes` 归零，`revoked`、`sourceAvailable` 和 `cleaned` 均为 `true`。这些值表示本次演练已完成，来源原件在退出时仍可读。最后关闭临时中继、删除演练目录。强制结束或断电可能遗留 `oscilla-rehearsal-*` 目录，请按本次运行逐一核对。每条命令末尾可加 `--json` 取得单行结果。

## 在两个终端分步操作

下面先让两个终端位于同一台 Windows 测试机，均打开解压目录。每个角色都需要一个**还不存在**的本地子目录，父目录需已存在。避免同步盘、网络盘、链接与共享目录。每次重做请换新目录。不要以管理员身份运行。

### 一、贡献者创建申请

```powershell
$d = Join-Path $env:LOCALAPPDATA 'Oscilla-device-01'
node oscilla.mjs device prepare --home $d
```

`prepare` 仅在本机生成独立设备身份。把输出中的 `request.oscilla-pair.json` 交给中继操作者。请另用已知可信的联系渠道核对终端输出的完整 64 位小写十六进制指纹。指纹按解析后的固定字段计算，与直接对文件含换行的字节求哈希有区别。

只交付指定的配对文件，**不要发送整个目录或任何 SQLite 文件**。申请含设备公钥。邀请另含地址、证书、授权编号、时间、对象编号、摘要和长度，属于可关联的实验元数据，请勿公开上传。没有可信的独立核对渠道就停在这一步。

### 二、中继操作者签发邀请

在中继终端执行。`Read-Host` 的输入来自另一条已核实的渠道。同机试用时可以直接核对上一个终端。默认有效期 3600 秒，从生成邀请开始计时。

```powershell
$r = Join-Path $env:LOCALAPPDATA 'Oscilla-relay-01'
$request = Join-Path $env:LOCALAPPDATA 'Oscilla-device-01\request.oscilla-pair.json'
$deviceHash = Read-Host '已单独核对的设备指纹'
node oscilla.mjs relay prepare --home $r --request $request --confirm $deviceHash --port 3342 --seconds 3600 --accept
```

将 `invitation.oscilla-pair.json` 交回贡献者，另行提供本次邀请指纹。保持中继终端打开，接着运行以下命令。看到 `listening` 后才可以同步。输入 `stop` 或按 Ctrl+C 停止监听。停止监听保留已有授权，可在有效期内用同一目录重新启动。

```powershell
node oscilla.mjs relay serve --home $r
```

### 三、贡献者核对、加入和同步

回到贡献者终端。先预览全文、中继地址、截止时间和本机预算，确认认识中继操作者，并愿意让对方看到连接 IP、设备公钥、授权编号、请求时间、公开副本内容及读回结果。核对邀请指纹，确认后再单独执行加入命令。`review` 和 `join` 都不会发起网络请求，`sync` 每次只运行一轮。

```powershell
$invite = Join-Path $env:LOCALAPPDATA 'Oscilla-relay-01\invitation.oscilla-pair.json'
$policy = @('--daily-kib','512','--copy-bytes','2048','--cpu-percent','25','--memory-mib','384')
node oscilla.mjs device review --home $d --invite $invite @policy
$inviteHash = Read-Host '已单独核对的邀请指纹'
node oscilla.mjs device join --home $d --invite $invite --confirm $inviteHash --accept
node oscilla.mjs device sync --home $d
node oscilla.mjs device status --home $d
```

设备主动连接中继，没有贡献端入站服务。首次同步领取副本、保存、按随机挑战重新读回，来源端逐字节比对。再次同步复用已有副本，重新读回。`lastVerified` 记录最近成功时刻，单位为 Unix 毫秒。即使设备已经离线，这个历史时间仍可能存在。中继操作者可另开终端用 `node oscilla.mjs relay status --home $r` 查看下载和读回次数，需先在该终端定义同一 `$r`。

### 四、暂停、恢复和退出

```powershell
node oscilla.mjs device pause --home $d
node oscilla.mjs device limits --home $d --daily-kib 256 --reserve-mib 64
node oscilla.mjs device resume --home $d
node oscilla.mjs device sync --home $d
node oscilla.mjs device leave --home $d
node oscilla.mjs device notify --home $d
```

- 暂停可从另一终端发出。它撤销当前同步任务，保留已有副本和当日用量。恢复会重验有效期、存储和本机限制。恢复本身不发起同步。
- `leave` 先在本机停用、删除副本和设备私钥，不等网络。`pending` 表示尚未取得中继回执，仅保留已签好的单用途撤销请求及发送所需的邀请信息。`notify` 由贡献者明确发起，可以稍后再试，收到回执后为 `confirmed`。它不重新启用设备。
- 如果设备私钥缺失、损坏或与设备不符，仍可执行 `leave` 清理本机。`revocation: manual` 表示本机无法签署撤销通知。将 `deviceFingerprint` 经已核对的渠道交给中继操作者，由对方在 `relay status` 中匹配申请指纹，按相应的 `lease` 撤销，或等待授权到期。此时不要执行 `notify`，也不能记为已获远端确认。
- 中继操作者可独立执行 `node oscilla.mjs relay revoke --home $r --all`，立即拒绝后续数据请求。离线设备会在下一次有效联系时得知撤销并清理。双方到期后拒绝新同步，设备在下次打开或检查状态时清理，显示 `expired`。到期不等同于已收到撤销回执。
- 退出不会删除来源原件或个人作品。若要更换设备密钥、地址、证书或授权期限，请先退出并撤销旧邀请，再用全新目录双向确认。此包不安装服务、开机启动项或计划任务。结束后停止中继，核对本机状态及未完成的回执，按角色分别移除已确认的专用目录和配对文件，再移除测试包。数据库逻辑删除不能保证底层介质或备份已擦除。

## 切换到两台受控测试机

先取得两台设备操作者的明确同意，并核对两台机器的系统时钟。使用隔离的可信测试局域网，在两台机器上分别解压同一份测试包。贡献端限 Windows。只在授权的本地测试范围内进行，禁止公网映射、代理转发和真实用户数据。

1. 贡献者执行第一步。手工传递申请文件，在中继端将 `$request` 改为收到文件的本地路径。仍须独立核对指纹。
2. 中继操作者在 `relay prepare` 后增加 `--host 192.168.1.20 --lan`，把示例 IP 换成本机指定的私网 IPv4 地址。端口可选 1024–65535，授权为 60–86400 秒。`relay serve` 和后续的 `relay add` 也要加 `--lan`。不会自动更改防火墙。中继端需已有仅限受控网络的可达条件。
3. 将邀请文件交回设备，在设备端把 `$invite` 改为收到文件的本地路径。先 `review`，确认地址、期限、内容、预算与邀请指纹，然后在 `device join` 增加 `--lan`。`sync` 只能使用这份已确认的邀请。
4. 分别断开和重启中继，核对离线提示和恢复后的 `downloaded: false`。在设备上暂停、重启并复查暂停状态。退出后分别检查本机和中继。请分开记录真实网络传输、进程重启和整机断电。

默认仅允许 `127.0.0.1`。私网模式只接受 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16` 中末段非 0 和 255 的 IPv4 字面量。地址范围本身不能保证网络可信。没有域名发现、重定向或回退到明文的路径。配对时绑定中继自签名证书和 IP，TLS 1.3 连接还要匹配证书原始字节。设备用单独的 Ed25519 密钥签名，消息绑定授权号、序号及随机请求号。读回另含一次性挑战。见 [Node.js 服务器身份核对](https://nodejs.org/api/tls.html#tlscheckserveridentityhostname-cert)。

## 让其他受控设备保存同一份材料

一个中继会话最多签发五份邀请，包含已经撤销的名额。每台设备都先单独执行 `device prepare`，交付自己的申请，独立核对指纹。中继操作者另开一个终端，使用原来的 `$r`，把 `$request` 和 `$deviceHash` 换成新设备的申请路径与独立核对的指纹。中继运行中也可以签发。

```powershell
node oscilla.mjs relay add --home $r --request $request --confirm $deviceHash --accept
node oscilla.mjs relay status --home $r
```

新邀请的文件名包含独立授权号。只交给对应设备，并为这份邀请再核对一次指纹。每台设备仍要逐台预览、自行加入和同步。共用相同的公开原件、端点、证书与截止时刻，新增设备不会延长会话。每台设备有独立的签名密钥、请求次序、读回挑战、限额和退出记录。

在 `grants` 中用 `deviceFingerprint` 核对申请人。`lease` 是该授权的编号。要单独撤销一台设备，可执行以下命令。其余设备仍可同步。

```powershell
$lease = Read-Host '要撤销的授权编号'
node oscilla.mjs relay revoke --home $r --lease $lease
```

要停止整份材料的分发并拒绝新增邀请，明确使用 `relay revoke --home $r --all`。这会保留原件和各自的撤销状态，监听中的中继还可以答复撤销通知。`stopped` 表示已停止整批分发。`revoked` 表示现有邀请均已撤销。按 `readbacks`、`downloads` 和 `lastVerified` 查看各自的历史记录，不能把它们当作在线副本数量。测试时可让第一台设备离开，然后在第二台设备主动同步，单独确认仍能读回。

## 额度与观测

在 `device review` 传入预算参数。设备在本机记下这次邀请的指纹和完整预算，后一次预览会替换前一次。`device join` 可以省略预算参数，沿用预览值。要改预算或换邀请，先重新预览，核对后再加入。已加入的设备先暂停，用 `device limits` 修改。应用不会自动轮询、重试、放宽上限或在时段开始后自行启动。

| 选项 | 默认与范围 | 实际约束 |
|---|---|---|
| `--copy-bytes` | 2048，1–2048 B | 单份正文及来源信息的序列化字节数。`storedBytes` 和 `remainingCopyBytes` 只计算副本 |
| `--reserve-mib` | 32，32–1048576 MiB | 每次传输前和保存前检查本地可用磁盘，额外留 1 MiB 给小型数据库和回滚日志。未对整块磁盘做隔离 |
| `--daily-kib` | 1024，128–1048576 KiB | 按 UTC 日为应用请求记账，跨进程保存，用完停止。最后 32 KiB 留给撤销 |
| `--window-utc` | `all` 或 `22:00-06:00` 等 | 含开始、不含结束，允许跨午夜。时段外不开始或继续数据同步 |
| `--cpu-percent` | 25，1–100 | Windows 作业对象内的 CPU 硬上限百分比 |
| `--memory-mib` | 384，256–2048 MiB | Windows 作业对象总提交内存上限。`resources.peakBytes` 为该作业的峰值 |
| `--idle-seconds` | 0，0–86400 | 0 允许手动立即执行。正值要求当前 Windows 会话已空闲足够时间，恢复输入时请求中断 |

- 同一设备同时只做一轮同步。每次请求尝试前记 32 KiB，包括失败、重启或中断。首次完整同步三次，复核两次，撤销一次。`traffic` 列出已扣和剩余额度，`sentBytes`、`receivedBytes` 只统计成功收发的应用报文。系统流量还包含握手、重传及失败响应等。此处没有网卡级流量硬上限。账本不随重启清空，退回已用日期之前会拒绝新请求。
- Windows 加入前先检查能否应用所选限制。同步时先设置并回读上限，确认固定工作进程进入作业，才发放任务。范围涵盖受限阶段的监督进程及其子进程。命令行启动、编译监督器、查看状态、中继、单独的撤销通知及整机其他程序不计入这个作业。空闲检测每约 100 毫秒检查当前会话，不能替代全机活动检测。见 [Windows 作业对象](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)、[CPU 速率控制](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_cpu_rate_control_information)和[最后输入时间](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo)。
- 目录和文件检查本机权限，SQLite 保存设备密钥与公开副本，未提供静态加密。设备只接受本地能重新构造并校验的固定合成内容。贡献者不能借此承诺长期可用性。访客没有文件接口、远程命令、计算、转发或访问物理内存的权限。

## 常见状态和恢复

| 状态或错误 | 处理方法 |
|---|---|
| `off`、`ready`、`verified` | 依次表示未加入、已授权待同步、本机副本完整且曾通过读回。副本缺失时不会显示为 `verified`，`lastVerified` 只记录历史。`target` 标明中继和有效期 |
| `working`、`BUSY`、`interrupted` | 一次只接受一个任务。强制终止后最多等 25 秒让本地任务租约失效，再手动同步。暂停和退出可直接中断 |
| `offline`、`OFFLINE` | 保留已验的本地副本，检查中继和原来的端口。恢复同一个中继后重试。每次尝试占用预算 |
| `waiting`、`ACTIVE_USER`、`OUTSIDE_HOURS` | 当前用户有输入或处于时段之外。条件允许后再主动同步 |
| `limited`、`DAILY_LIMIT`、`DISK_LOW`、`COPY_LIMIT` | 核对额度、空间余量或 UTC 日期。缩额不会自动丢弃已有副本 |
| `paused`、`PAUSED` | 暂停会跨重启保留，明确执行 `device resume` 才解除 |
| `REVIEW_FIRST`、`REVIEW_CHANGED` | 重新核对本次邀请与资源预算，再明确确认加入 |
| `WITHDRAWAL_RESERVE` | 缩减日预算后应仍能支付已记账的请求，另留 32 KiB 供撤销。若不足，原预算和暂停状态不变。可以直接退出 |
| `stopped`、`IDENTITY_UNAVAILABLE` | 无法使用本机密钥。已加入时先 `leave`，按上文处理撤销，然后用新目录重新申请 |
| `stopped`、`INTEGRITY` | 不发送损坏的副本。先暂停，再用 `device limits --home $d --drop-copy` 明确丢弃这份副本。恢复后重新同步。`--drop-copy` 在仍有足够配额时也会丢弃副本 |
| `UNTRUSTED`、`PAIRING_MISMATCH`、`WRONG_DEVICE` | 停止，独立核对操作者、申请、邀请和证书。不要跳过核验或关闭 TLS 验证 |
| `LIMITS_UNAVAILABLE`、`WORKER_FAILED`、`WINDOWS_REQUIRED` | 检查系统是否支持预算、当前用户权限及可用资源。无法确认限制时不要继续接入 |
| `MISSING`、`EXISTS`、`STORAGE` | 核对角色、目录、所有者和文件权限。禁止用现有个人目录试错 |
| `exited`、`expired` | 复查 `hasIdentity`、`storedBytes` 和 `revocation`。退回未加入状态需要重新申请 |

此版可验证一次读回和本机清理流程。仍需单独验证多台物理电脑、长时间资源峰值、安装升级与回退、举报处置、备份恢复，以及离线设备的真实退场情况。请勿用于对外招募、私人记忆或公网托管。
