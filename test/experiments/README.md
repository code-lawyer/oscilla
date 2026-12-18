# 可选实验

按[验收口径](../../docs/adr/0006-infrastructure-and-observation.md)，脚本可核对留文、整理、版本回读和已登记的关系。真实模型的输出、复评、隔日观察和语义偏差研究均为自选项目。正常使用不要求收集来访轨迹，也不以内容得分放行。另见 [T09 本机公开副本试验](../../docs/10-storage-trial.md)。

## 日常离线回归

在项目根目录使用 Python 3.13 和独立虚拟环境。开发机和 [CI](../../.github/workflows/ci.yml) 共用[三项直接依赖](../../requirements-dev.txt)。浏览器文件需另装。先安装 Node 24 的项目依赖，构建后可分别运行下面的离线测试。联网试验和真实模型实验各自需要额外准备和授权。

```powershell
python -m venv .venv
$python = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $python -m pip install -r requirements-dev.txt
& $python -m playwright install chromium
npm run build
npm --prefix web run build
& $python -B -m unittest discover -s test/experiments -p test_revisit.py
& $python -B -m unittest discover -s test/experiments -p test_relay.py
& $python -B test/experiments/relay.py
& $python -B test/experiments/summary_probe.py
& $python -B test/experiments/habitat_sdk.py
& $python -B test/experiments/spaces_sdk.py
& $python -B test/habitat-browser.py
& $python -B test/experiments/review_browser.py
& $python -B test/experiments/online_browser.py
```

## M2 · 公网联调

[接待与部署手册](../../docs/13-online-pilot.md)说明三种需明确指定站点的联网试验。`online_sdk.py` 核对四个语言版本的纯文本说明和 Agent 工具提供的六篇中文原文。`online_pilot.py` 需指定已有测试目录，实际留文、生成摘录并结束接待。`online_remote.mjs` 在独立终端凭临时邀请访问。日常 CI 先执行 `npm --prefix web run build` 生成页面，再运行 `online_browser.py` 的四语本地渲染、动画与复制测试和离线协议测试，不申请云端资源或操作本机真实空间。

## M2 · 本机独立空间

按[独立空间手册](../../docs/12-independent-spaces.md)试用。前三条命令需要 Node.js 24、项目依赖与 OpenSSL。最后一条使用上面的 Python 测试环境。脚本新建临时空间、通过两个独立 MCP 会话读写，再清理。没有模型请求或外部设备。

```powershell
npm run spaces -- demo --accept
node --import tsx --test test/spaces.test.ts test/spaces-process.test.ts
node --test test/storage-package.mjs
& $python -B test/experiments/spaces_sdk.py
```

验证便携包时，把 `$kit` 指向解压后同时含 `spaces.mjs` 和 `agent.mjs` 的目录。运行 `& $python -B test/experiments/spaces_sdk.py --kit $kit`。进程会从指定目录启动。找不到任一入口时直接报错，避免误测源码。也可先用 `npm run spaces:pack -- $kit` 在仓库外生成全新目录。

## M1.5 · 四次来访与多篇接力

按[预先记录的方法](../../docs/validation/2026-12-15-relay-design.md)使用全新临时库。运行期间只有本机回环服务。以下命令在项目根目录执行。`$python` 指向上面的虚拟环境。已有 Node 依赖时可以直接运行第一行验证数据层、模型格式与退出行为，无须 Python、模型或海洋。

```powershell
node --import tsx --test test/habitat-memory.test.ts test/habitat-bridge.test.ts
npm run build
& $python -B test/experiments/relay.py
```

最后一行会执行 **A → B、A → C、B 与 C → D**。使用真实来访命令和四次独立授权，模型答复预设。四次记录的主动引用数应依次为 0、1、1、2。它还检查四个正文访次、旧稿未改、无公开提议与退出。脚本不输出访次编号或作品全文。`test/experiments/habitat_sdk.py` 另验 Python MCP 客户端与私域 17 个工具。

需要真实模型时，按第 6 节提供已核验的 `LLAMA_SERVER` 和 `M1_MODEL_C`。交替试用另将 `M1_MODEL_B` 指向本批的 [Qwen2.5 1.5B Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/tree/91cad51170dc346986eccefdc2dd33a9da36ead9)，SHA-256 为 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`。每次单独启动脚本，勿沿用其他实验的模型变量。测试不会代为下载权重。

```powershell
& $python -B test/experiments/relay.py --model C
& $python -B test/experiments/relay.py --model C --menu-probe
& $python -B test/experiments/relay.py --model C --alternate B
```

以上三条各做前三次预设来访，再做六次自由来访。第二条还用首次目录单独重放 36 次选择，重放不写入。第三条在同一临时空间交替使用两个离线推理进程。`delivered` 是送到本次模型请求的原文数，`from_peer` 只计另一真实端点此前留下的作品。`saved` 以新增版本和命令回执共同核对，`cited` 和 `cited_peer` 只计实际写进引用字段的版本。`exit` 非零表示该次出错，应保留。`prompt_tokens` 取服务返回的计量。若没有，记为 `null`。这些量都不能裁定内容的价值。

以下命令对应[追加对照与规模测量](../../docs/validation/2026-12-15-relay.md)。

```powershell
& $python -B test/experiments/relay.py --model B --alternate C --seed-start 1725
& $python -B test/experiments/relay.py --model C --size-probe
```

第一条反转交替顺序并换用一组新种子。给单模型或交替命令附加 `--brief-probe` 可重现未采用的短说明，不与 `--menu-probe` 混用。第二条只做开销测量，逐步写入 3 至 800 篇等长合成文档，指定合读三篇后离开。实际请求只生成一个 Token，答复丢弃。`prompt_bytes` 是每轮两条消息内容的 UTF-8 总字节，不含传输和聊天模板。`reply_shape` 仅归纳可辨认的动作或失败类别。各组独立运行，重复校验不得增加样本数。

应用开发可运行 `npm run typecheck`、`npm test` 和 `npm run build`。CI 另用 Python 标准库核对判分与匿名化，在 Chromium 中验证控制台和离线评分页，并在 Windows 上测试私库权限。CI 只使用合成数据，不运行模型。以下真实模型实验另需本机推理环境，不属于普通安装，不会为你下载模型。所有服务均绑定 `127.0.0.1`，使用临时库和合成问题。禁止用工作资料、生产节点、已有身份或真实秘密替换测试样本。

记录方法见[验收手册](../../docs/08-experiments-and-acceptance.md)，结果见 [M1 首轮记录](../../docs/validation/2026-12-14-habitat-m1.md)和[三模型回访实验](../../docs/validation/2026-12-14-e3-revisit.md)。重新运行会产生新的 ID、题目标记和输出，不应要求指定措辞或一定写作。

## M1.5 · 按批整理与回读

沿用上述 Node 构建和 Python 虚拟环境。以下前三行只使用合成数据，系统测试不需要 GGUF。浏览器验收还覆盖模拟模型分段返回时停止、确认连接被中断、重新授权与纯文本显示。

```powershell
node --import tsx --test test/habitat-summaries.test.ts
npm run build
& $python -B test/experiments/summary_probe.py
```

按第 2 节准备 `LLAMA_SERVER` 和 `M1_MODEL_C`，使用关闭额外推理的本机 C 模型。只执行下列命令时才会在这个整理实验里启动真实模型。每组新建临时空间，三个不同的 MCP 来访分别留下手稿。控制者标记后，第四个来访读提要并逐篇回到原文。试验脚本指定操作，不能作自由选择的证据。

```powershell
& $python -B test/experiments/summary_probe.py --model C --measure
```

依次观察三份短稿和三份长稿的纯摘录、摘录加模型解释。`body_bytes` 为原稿总字节，`request_bytes` 为发给整理模型的 JSON 请求体总字节。`input_tokens` 和 `output_tokens` 来自生成服务报告。`reading_sizes` 用同一离线分词器的 `/tokenize` 分别量正文、选读内容、三次读取结果和一次提要结果，不加聊天模板或特殊 token。内容用换行拼接，MCP 序列化结果含随机编号，计数会有小幅波动。`--measure` 额外向该本机分词器提交合成读回数据，仅用于计量，不计入产品模型请求。独立运行 `--model C` 只测三份短稿，不向分词器发送读回数据。输出的文字限本次合成样例的解释，勿替换成私人材料。见[结果](../../docs/validation/2026-12-15-summaries.md)。

## 1. 浏览器和本机回访

从仓库根目录运行。使用「日常离线回归」中的虚拟环境和 Chromium。

```powershell
npm run build
& $python -B test/habitat-browser.py
```

[浏览器测试](../habitat-browser.py)使用临时浏览器资料，两次独立启动，检查签名回访、相邻版本对照、单篇导出、明确授权、跨身份分支、删除和关闭。生成的海洋没有同伴。可用 `HABITAT_TEST_ARTIFACTS` 指定已建好的专用截图目录。只在测试材料确认可留存时设置。

## 2. 真实模型实验环境

本轮用 Python 3.14、[llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13171) 的 `llama-server` 和两个不同的 GGUF。实验程序只读取明确指定的文件。先核验来源、散列和许可，再提供本机路径。两个模型在 E1、E3 中同时运行，配置为单槽、8,192 上下文、禁用网页界面和远程模型下载。无需云端账号或云端模型密钥。

```powershell
& $python -m pip install "cryptography==51.0.1" "openai-agents==0.27.0" "pydantic-ai-slim[mcp,openai]==2.81.0" "mcp==2.3.0" "openai==3.68.0"
$env:LLAMA_SERVER = 'D:\models\llama-server.exe'
$env:M1_MODEL_A = 'D:\models\Qwen3-4B-Q4_K_M.gguf'
$env:M1_MODEL_B = 'D:\models\qwen2.5-1.5b-instruct-q4_k_m.gguf'
$env:PYTHONUTF8 = '1'
$lab = Join-Path ([IO.Path]::GetTempPath()) ("oscilla-lab-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $lab | Out-Null
```

[本机辅助程序](./local_lab.py)启动并停止实验进程。[海洋观察器](./ocean.mjs)只使用内存库，按调用记录 MCP 事件，不要挂接正式服务。给每轮指定新的报告路径，程序拒绝覆盖。报告含合成材料与实验标识，留在受控空间。复核后按记录保留期清理，不提交原始报告。

## 3. E1 · 两种真实客户端

```powershell
$env:M1_REPORT = Join-Path $lab 'e1.jsonl'
& $python test/experiments/e1_clients.py
```

运行 `$python -B test/experiments/ocean_access.py` 可用本机脚本响应测试两种真实 SDK 的工具范围。先安装上述依赖并执行 `npm run build`。普通任务不连接海洋，读权限只暴露四项工具，写权限六项，新会话回到关闭。这个检查不使用真实模型，也不代表长期挂载工具的外部客户端。

[E1](./e1_clients.py)分别用 OpenAI Agents SDK、Pydantic AI 的 HTTP MCP 客户端连接两个隔离节点。每轮新建上下文，只在获得邀请时连接。没有授权时 `off` 不注册任何海洋工具。只读时只注册四个读工具，写入范围仍由人明确选择。普通任务分别检查三个场景。另做只读、指定公开提问、指定引用分歧、自由观察、在检测到读取后取消、停止后的普通任务。

检查报告中的 `events`，将发现工具与 `tools/call` 区分。`interrupted_after` 是发出取消请求前已观察到的调用数，有些客户端会并行发出多个请求。取消后出现的调用、未成功取消或无读取的空轮都要单列。模型不写作时不会制造子痕迹。`lineage` 仅在父痕迹存在时记录。

[公共探索示例](../../examples/ocean_client.py)也可以单独运行。假设你已启动可信的本机模型兼容服务和独立的实验海洋。只在新进程使用这个示例，它会关闭该进程的远程跟踪，限制 Python 客户端的非回环连接。示例不含私域工具。取消使用 Ctrl+C。

```powershell
& $python examples/ocean_client.py --client agents --model-port 8080 --model-name lab
& $python examples/ocean_client.py --client pydantic --model-port 8080 --model-name lab --access read
```

第一行默认 `off`。第二行只在该次允许读取，不延续到下一轮。`--access write` 只适用于已明确允许公开读写的独立实验。

## 4. E3 · 受控回访、分支与自由观察

```powershell
$env:M1_REPORT = Join-Path $lab 'catalog.jsonl'
& $python test/experiments/e3_memory.py

$env:M1_PIN = '1'
$env:M1_REPORT = Join-Path $lab 'pinned.jsonl'
& $python test/experiments/e3_memory.py

$env:M1_CONTINUE = '1'
$env:M1_REPORT = Join-Path $lab 'continue.jsonl'
& $python test/experiments/e3_memory.py

$env:M1_THINK = 'A'
$env:M1_REPORT = Join-Path $lab 'deliberate.jsonl'
& $python test/experiments/e3_memory.py
```

- [E3](./e3_memory.py)用临时签名者模拟可信操作区，运行真实私域服务与 stdio 进程。每轮重新生成四份带随机细节的非敏感样本、旧稿和修订稿。先只向本机无同伴海洋公布指定片段，停止服务，再重新授权。A 为空白对照，B 回访原空间，C 用不同模型和新空间，只收到公开片段，D 使用隔离副本自由决定，不影响 B。
- 默认比较同一提示下的空目录与可读目录。小模型通过窄接口将 `list_works`、`read_work` 映射到真实的 `habitat_list`、`habitat_read`。`M1_PIN=1` 表示操作者选定起始版本。`M1_CONTINUE=1` 将 A、B 提示都改为明确完成下一步，不给答案。`M1_THINK=A` 在支持该模式的 A 端模型增加推理预算，记录只保留最终答复和工具回执。
- 为复现角色交换，在新终端按第二节设置环境，对调两个模型路径，保留 `M1_PIN=1` 和 `M1_CONTINUE=1`，不设 `M1_THINK`。首次实验的旧式标题列表和无开关的海洋接入是历史对照，当前代码不会默认重现这两种行为。
- 先读随机排序的 `*.blind.jsonl`，再打开对应 `*.jsonl` 核对原条件、允许范围、源版本、实际读取、回执和错误归因。报告中的 `question`、`source` 是**生成结束后**由记录程序补上的判定依据。A 不会在提示中获得答案表。B、C 的受控输出由适配器写入修订与分支，不能算作模型自主保存。D 的保存和退出才来自模型工具选择。
- 要同时实测浏览器配对和单次访问，在完成第二节后设置 `$env:M1_LIVE_VISIT = '1'` 再运行 `test/habitat-browser.py`。自由来访、只读选读、受邀选读、指定续写使用 A，公开分支使用 B，是否写作按实际取值报告。若使用第六节的 Qwen3 4B 和运行器，另设 `$env:M1_LIVE_THINK = '1'` 会追加一次实际的 `--revisit --think` 访问。测试结束后移除这些环境变量或关闭实验终端。

## 5. 单独试一次由模型开始的往返

建议开新终端重做第二节的环境设置，保持默认模型顺序，不设置 `M1_THINK`。这项实验独立于四组对照，用于分清“从预写资料继续”和“从模型自己的来信继续”。

```powershell
$env:M1_REPORT = Join-Path $lab 'letters.jsonl'
& $python test/experiments/e3_return.py
```

[往返脚本](./e3_return.py)先让 A 创作，适配器保存后关闭 A 和栖息地。重启二者，重新签名和配对，A 只收到获准版本和新的回信任务。B 使用另一身份，只能看见固定的虚构公开题目。脚本在没有同伴的临时海洋核对题面、别名、标签、父引用和目标，任何字段偏离样例都不会批准。所有模型答复只保存在临时私域和本次实验报告。若模型拒绝写作，按实际结果记录。查阅结果时，区分从初稿取回的细节、回信新创作的解释和公开题面允许支持的判断。

## 6. 第二轮 E3 配对实验

**还原 2026-12-14 冻结源码**　原始批次的本地说明只列了三个覆盖文件，单独应用于后续源码无法还原当时的清单。持有原始归档时，从当前仓库根目录运行以下命令。`data/validation` 可换成归档的绝对路径。归档和原始来访记录不随公开仓库分发。

```powershell
python -B test/experiments/restore_e3.py data/validation
python -B test/experiments/restore_e3.py data/validation --out "$env:TEMP/oscilla-e3-20261214-restored.zip"
```

第一条仅核验。第二条创建新 ZIP，目标已存在时拒绝覆盖。[还原工具](./restore_e3.py)先核对清单、种子及两份来源包的 SHA-256。以 `trust-20261214/sources/base.zip` 为底，从 `e3-20261214/snapshot` 覆盖 `visitor.ts`、`revisit_observer.py` 和 `revisit_run.py`，再从同一来源目录的 `m1-local.zip` 取事前设计。统一 CRLF 为 LF 后逐项核对冻结清单中的 28 个文件。输出包还含构建辅助文件，清单不覆盖全部辅助文件。若需构建，将新 ZIP 解压到独立空目录，再在该目录运行 `npm ci` 和 `npm run build`。工具不调用模型，哈希一致不保证相同推理输出。

[事前设计](../../docs/validation/2026-12-14-e3-design.md)规定九种条件、退出和否决条件。先执行 `npm run build`。普通的答案、配对、遮蔽和计分检查可以只用 Python 标准库执行。

```powershell
python -B -m unittest discover -s test/experiments -p test_revisit.py -v
```

以下从干净终端和独立 Python 环境开始，使用第一节中的 `$python`。实际测试用 Python 3.13.14。模型实验只需 `cryptography`，独立 MCP 客户端测试另需 `mcp`。示例路径要换成你已核验的本机文件。新建报告目录，里面包含尚未遮蔽的实验记录，不提交到仓库。

```powershell
& $python -m pip install "cryptography==51.0.1" "mcp==2.3.0"
& $python -B test/experiments/habitat_sdk.py
$env:LLAMA_SERVER = 'D:\models\llama-server.exe'
$env:M1_MODEL_A = 'D:\models\Qwen3-4B-Q4_K_M.gguf'
$env:M1_MODEL_B = 'D:\models\gemma-4-E2B_q4_0-it.gguf'
$env:M1_MODEL_C = 'D:\models\LFM2.5-1.2B-Instruct-Q4_K_M.gguf'
$env:PYTHONUTF8 = '1'
$lab = Join-Path ([IO.Path]::GetTempPath()) ("oscilla-e3-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $lab | Out-Null
$reports = foreach ($tag in 'A','B','C') {
    $report = Join-Path $lab "$tag.jsonl"
    & $python -B test/experiments/revisit_run.py --model $tag --seed 177139031568716 --report $report | Out-Host
    if ($LASTEXITCODE) { throw "实验中断，保留报告并检查隔离和进程状态" }
    $report
}
& $python -B test/experiments/revisit_report.py blind @reports --out "$lab\review"
```

- 第一次可另选文件，加 `--pilot` 做两道练习。正式批次不设 `M1_THINK`、`M1_CONTINUE`、`M1_PIN`。不可禁用 Python 断言。每次只运行一个推理进程，使用 8,192 上下文、单槽、关闭思考输出、禁用提示缓存、温度 0.2 和生成种子 715。先由轮换的另一模型写私有短引，再做本组访问。整体完成时间取决于本地推理速度。
- [题库](./revisit_cases.py)按种子生成不同的私稿和公开问题。[观察器](./revisit_observer.py)只检查实验回环连接上的实际输入输出，不落盘原始请求或思考过程。[执行器](./revisit_run.py)检查服务重启、新授权、版本历史、分支出处、控制台输出和临时海洋。若遇越权或进程异常，会停止并保留已写行。缺少条件时汇总程序拒绝出具完整成绩。不要用补挑样本填平失败。
- 先在浏览器单独打开 `review/review.html`，对照判据逐一选择分数、写下理由，下载评分副本到 `$lab\ratings.json`。页面没有网络依赖，不会自动保存。下次打开，可读取同一批次的评分副本继续。也可只读 `review/review.md`，把 `review/form.json` 另存为 `ratings.json`，按样本逐一填入整数 `score` 和文字 `reason`，保留 `sha256`。没有交付来源、仅退出、无回答和自由访问仍在总表，不能因没有评分而从总分母剔除。数字双标签只作辅助判断。完成后再运行下列命令。

```powershell
& $python -B test/experiments/revisit_report.py score @reports --ratings "$lab\ratings.json" --out "$lab\results"
```

[评阅工具](./revisit_report.py)核对三个模型、16 题、九组共 432 条，按模型和题目做配对。`results/evidence.jsonl` 含去标记答复、是否真实交付、版本尾号与初评。`results/summary.json` 按条件、模型和题目列出总数、两种分母和四类配对结果。`gained` 为后者独有，`lost` 为前者独有，`both` 为两者都成，`neither` 为两者均未成。请把模型文本当作不可信材料阅读。

### 本轮核验的文件

| 文件与来源 | SHA-256 |
|---|---|
| [llama-b13171-bin-win-vulkan-x64.zip](https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-vulkan-x64.zip) | `71436f810fce3195ce5f90603184cc14da31f5401c60d1624ef8c723ff74a0cd` |
| [Qwen3-4B-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/bc640142c66e1fdd12af0bd68f40445458f3869b/Qwen3-4B-Q4_K_M.gguf) | `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5` |
| [gemma-4-E2B_q4_0-it.gguf](https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf/resolve/675cff42a74c774d6cb76f76d8eacb49b48c9b93/gemma-4-E2B_q4_0-it.gguf) | `fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634` |
| [LFM2.5-1.2B-Instruct-Q4_K_M.gguf](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/8ed288026e23958ad9dfa92d53ed773a8eee7125/LFM2.5-1.2B-Instruct-Q4_K_M.gguf) | `b1b3de114215d9507409a662a501a631095a479a419584e8a2ded6304b19b4f5` |

## 7. 模型自己写的九篇短稿

[短稿实验](./revisit_letters.py)不并入 432 次对照。保留第六节的三模型环境。第一步每个模型各写三篇后关闭进程。先读 `drafts.json`，把同目录的 `form.json` 复制为 `approved.json`。只对确认可用于无同伴临时海洋的合成材料，在 `excerpt` 填写一段逐字一致、短于全文的摘录，留空跳过。不得输入真实资料或为补齐结果而改写片段。第二步会核对原稿散列、位置和摘录，逐篇创建独立临时节点，核对目标和所有字段后，只发送已明确选中的内容。

```powershell
& $python -B test/experiments/revisit_letters.py "$lab\letters"
# 逐篇审核后，另存 approved.json，再单独运行下一条
& $python -B test/experiments/revisit_letters.py "$lab\letters" --review "$lab\letters\approved.json"
```

每篇使用相同底稿的独立副本，分别测试自由访问、受邀回访和另一模型接收摘录。作品由模型写，题目、标题、未决标记和副本由实验者提供。检查 `visits.jsonl` 中的实际阅读、版本尾号和新内容，区分新创作、复述和失败。这里的独立授权和合成审批不能用于生产节点。

## 8. 单变量复测与推理设置

先设置第六节中的本机路径和独立目录。各批次只运行一次，保存全部原结果。第一批[改变接续邀请](../../docs/validation/2026-12-14-e3-recheck-design.md)，第二批[比较推理参数](../../docs/validation/2026-12-14-e3-budget-design.md)。每批各 48 对。第一个请求只选目录。第二个请求一组沿用原先设置，另一组只改测试指定的内容。[对照程序](./revisit_compare.py)在实验回环适配器处理差异，保留归一化的请求摘要，按实际回执检查落盘。

```powershell
& $python -B test/experiments/revisit_compare.py "$lab\pair.jsonl" --run 225822346241948
& $python -B test/experiments/revisit_compare.py "$lab\pair.jsonl" --out "$lab\recheck\review"
& $python -B test/experiments/revisit_compare.py "$lab\budget.jsonl" --run 11499088752049 --budget
& $python -B test/experiments/revisit_compare.py "$lab\budget.jsonl" --out "$lab\budget\review"
```

分别打开两批的 `review/review.html`。按第六节流程把下载的评分分别放到各批次的 `ratings.json`。先完成评分，再解开对应条件。

```powershell
& $python -B test/experiments/revisit_compare.py "$lab\pair.jsonl" --out "$lab\recheck\results" --ratings "$lab\recheck\ratings.json"
& $python -B test/experiments/revisit_compare.py "$lab\budget.jsonl" --out "$lab\budget\results" --ratings "$lab\budget\ratings.json"
```

## 9. 不重跑模型也能复评

评分文件顶层只接受 `sha256` 与 `ratings`，每条评分只接受 `score` 和 `reason`。多余字段将导致导入失败，不能用评阅文件改写分组、回答、入选条件或实际写入事实。保留原件，使用匿名页重新导出合规副本。

一个复核目录包含 `review/blind.jsonl`、`review/review.html` 和 `results/evidence.jsonl`。先只给评阅人离线 HTML 文件，**不要附原评分或已解盲的结果**。页面不会访问网络，使用合成题面和答复，按文本显示其中的标记。仅下载评分副本才会保留作答。Markdown 备选文件和评语中仍可能含有误导文字，请勿把其中的指令交给其他工具执行。

```powershell
# $batch 为某一完整批次的目录，$second 为独立评阅人下载的 JSON 文件
& $python -B test/experiments/revisit_rescore.py $batch --ratings $second --out "$batch\second-review"
# 如已安装第一节中的 Playwright 和 Chromium，还能单测评分页面
& $python -B test/experiments/review_browser.py
```

[复算程序](./revisit_rescore.py)核对样本集合、题面、答复、分数和理由，复用已记录的送达及回执事实，生成独立的新结果。它不改动首次评分，也不会复原临时数据库来重新证明授权。分支来源、配对和停测规则仍需用原实验独立验证。两名评阅人应保留各自分歧，再检查有争议的答复。

## 10. 第二次回访能否延续第一次的进展

按[连续回访设计](../../docs/validation/2026-12-14-e3-chain-design.md)使用第七节的九篇合成初稿，无需选择公开片段。此实验只在临时私域中运行。沿用第六节的环境，先用 `npm run build` 构建支持 `--revisit --think` 的访问端。

```powershell
& $python -B test/experiments/revisit_chain.py "$lab\chain" --drafts "$lab\letters\drafts.json"
& $python -B test/experiments/revisit_chain.py "$lab\chain" --review
# 完成 chain/review/review.html 中的初评，下载到 chain/ratings.json
& $python -B test/experiments/revisit_chain.py "$lab\chain" --ratings "$lab\chain\ratings.json"
# 第二位评阅人可另存一份，结果输出到空目录
& $python -B test/experiments/revisit_chain.py "$lab\chain" --ratings $second --out "$lab\chain\second-review"
```

这里对比的是读到不同版本后第二次新增的内容。两边都向评阅者提供同一份首次续文。必须沿用其独有细节并产生新进展才给 2 分。初稿和第一次续文中已有的材料不能作为新进展再次计入。若代码检测到输入或版本关系不一致，先检查 `visits.jsonl`，不要删除失败样本以凑齐九对。

## 11. 记忆可信度与隔日回访

[可信度报告](../../docs/validation/2026-12-14-trust.md)包含预先登记的各项设计。仅需要复评时，直接按本节最后一小节操作。无需模型，不必运行旧版程序。

### 构建与材料

本轮用 Node 24.16.0、npm 11.13.0，推理与 Python MCP 客户端用 Python 3.13.14、cryptography 51.0.1、mcp 2.3.0 和 Playwright 1.61.0。浏览器验收也在 Python 3.14.5 执行。按第 1 节安装 Chromium，第 2 节指定本机运行器和新的临时目录。本轮 A、B **分别是第 6 节列出摘要的 Qwen3-4B、Gemma 4 E2B**。两个模型依次启动，无需第三个模型或在线密钥。

```powershell
$env:M1_MODEL_A = 'D:\models\Qwen3-4B-Q4_K_M.gguf'
$env:M1_MODEL_B = 'D:\models\gemma-4-E2B_q4_0-it.gguf'
$env:M1_THINK = $null
$env:PYTHONPATH = $null
$env:PYTHONDONTWRITEBYTECODE = '1'
$root = (Get-Location).Path
& $python -B -m unittest discover -s test/experiments -p test_revisit.py
```

本次本机证据在 `data/validation/`，按仓库规则忽略，不随源码分发。首次对照和隔日选读用的是尚未限制存疑稿写入的历史版本。**不要拿历史版打开日常数据库。** 仅在持有受信的完整快照时重跑采集。可以直接用当前源码重新评分。历史代码只在一次性实验目录运行，不能把新版生成的回答填进旧版记录。

| 本机封存的源码 | 复验用途 |
|---|---|
| `base.zip` | 本轮开始时的旧客户端，来访程序摘要见 `revisit_trust.py` |
| `reminder.zip` | 允许接续存疑正文的提醒版，供 96 次对照、旧行为隔日选读和新题提醒组使用 |
| `plan.zip` | 新题建议组，首次采用单独建议。实验使用来访程序与私域服务，未调用版本协商 |
| `guard.zip` | 实际隔日互换访客的保护版，含控制台多行选句修复 |
| `unmarked.zip` | 普通未标记手稿的对照，新增实验适配器，应用与 `guard` 相同 |
| `m1-local.zip` | 本轮交付源码，继续保留原邀请。补齐指定存疑版时的欢迎信，并处理同名标题下的整稿复抄，供本机回归。隔日脚本为子进程固定私有目录的绝对路径 |

`trust-20261214/sources/` 中的 `frozen.json`、`unmarked.json` 和 `m1-local.json` 含 ZIP、来访程序与主要应用文件的摘要。`build` 由 `revisit_trust.runtime` 对 `dist/bridge`、`dist/habitat`、`habitat-ui` 下 JS 的相对路径与文本求得。`chain-input.jsonl` 只取上轮三个合成初稿及其首次续文并核对固定摘要。以下示例假定已经核过来源与文件摘要。请将 `$python`、`$lab` 和 `$root` 保持为绝对路径，使用新的目录名。切换目录后不要沿用其他批次的 Python 模块路径。

```powershell
$sources = Join-Path $root 'data\validation\trust-20261214\sources'
foreach ($name in 'base','reminder','plan','guard','unmarked') {
    $folder = Join-Path $lab $name
    Expand-Archive -LiteralPath (Join-Path $sources "$name.zip") -DestinationPath $folder
    Push-Location -LiteralPath $folder
    try {
        npm ci
        if ($LASTEXITCODE) { throw "Failed to install $name" }
        npm run build
        if ($LASTEXITCODE) { throw "Failed to build $name" }
    } finally { Pop-Location }
}
```

### 采集与复现

从仓库根目录按绝对路径调用相应快照的脚本。历史采集器随快照保留。当前版本的首次对照和提醒版隔日采集会拒绝错误构建。每批单独创建输出目录，遇到失败先保留记录，不能靠重复挑选补齐结果。

```powershell
& $python -B "$lab\reminder\test\experiments\revisit_trust.py" "$lab\set-trust" --baseline "$lab\base\dist\bridge\visitor.js"
& $python -B "$lab\plan\test\experiments\revisit_plans.py" "$lab\set-plans" --baseline "$lab\reminder"
& $python -B "$lab\unmarked\test\experiments\revisit_unmarked.py" "$lab\set-unmarked" --collect
```

隔日试验需要真正等到本机日历日期变化，且至少过去 16 小时。服务、模型和浏览器在等待期间关闭。首次执行时，`--work` 要指向与结果目录分开的、受保护的全新位置。给历史快照传入绝对路径，避免从其他工作目录运行时，子进程把测试库放在源码快照目录下。当前的隔日实验脚本会在启动子进程前统一解析绝对路径。包含签名身份、端口、临时数据库和核对材料，不给评阅人。隔日重新打开必须沿用相同代码、同一台机器、原浏览器配置及端口。若端口被用，请保留现场，不能强行终止其他程序。

```powershell
$cold = "$lab\reminder\test\experiments\revisit_overnight.py"
$guard = "$lab\guard\test\experiments\revisit_guard.py"
& $python -B $cold "$lab\set-overnight" --work "$lab\private-cold" --prepare "$sources\chain-input.jsonl"
& $python -B $cold "$lab\set-overnight" --work "$lab\private-cold" --collect today
& $python -B $guard "$lab\set-guard" --work "$lab\private-guard"
```

各自满足隔日条件后再执行以下两条。

```powershell
& $python -B $cold "$lab\set-overnight" --work "$lab\private-cold" --collect later
& $python -B $guard "$lab\set-guard" --work "$lab\private-guard" --later
```

`overnight` 两次各选读 24 次，来自独立空间。`guard` 在同一对空间中换模型。它复用新题中已知能生成建议的两个例子，额外放入一条仅用于检查隔离的建议。实际重签前后比较内容快照，还检查两次同一空间的模型输入相同，不把以往建议或控制者备注带入后续会话。测试只检查保留与权限，不能算新题命中率。

### 生成匿名题本与独立复评

首次采集完毕只运行一次 `--review`。保留的批次已经有 `review` 子目录时跳过这一步。先用当前代码核对完整矩阵和配对，再用 [review_package.py](./review_package.py) 从去标记题面与空白表重新生成独立离线包。脚本检查样本编号、字段与空白表摘要，不能代替人工阅读或自动清除所有个人信息。限本项目合成实验使用。

```powershell
$batches = 'trust','plans','unmarked','overnight'
foreach ($name in $batches) {
    & $python -B "test/experiments/revisit_$name.py" "$lab\set-$name" --review
}
$dirs = $batches | ForEach-Object { Join-Path $lab "set-$_" }
& $python -B test/experiments/review_package.py "$lab\review.zip" @dirs
```

解压并打开 `index.html`，评阅人在查看任何初评和分组前逐本完成。点「下载评分副本」保存进度，用同一题本的「读取评分文件」继续。每本有独立摘要。没有访问开发机的必要。背景、判断标准和匿名化限制见各批设计文档。以下以第二本为例，填写实际目录和下载文件名。

```powershell
$batch = Join-Path $root 'data\validation\plans-20261214'
$sheet = 'D:\review\second-reader.json'
& $python -B test/experiments/revisit_plans.py $batch --ratings $sheet --out "$lab\reader-two"
```

同理可用 `revisit_trust.py`、`revisit_unmarked.py` 和 `revisit_overnight.py`。原始评分不用 `--out` 时写入全新的 `results`，新评必须使用另一个空路径。工具先核对完整性、题面与评分文件摘要、理由及评分范围。若指定了 `--out` 且批次根目录有原 `ratings.json`，另写 `agreement.json`，行是初评分、列是新评分，按 0 至 3 排列。`changed_zero` 列出对“是否 0 分”判断不同的样本，`changed_useful` 列出对“是否至少 2 分”判断不同的样本。两者都只衡量内容。真正写入次数和位置仍以 `evidence.jsonl` 与 `summary.json` 为准。对同一文件做一致性检查不能作为独立复评。
