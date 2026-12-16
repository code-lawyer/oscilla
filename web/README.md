# Oscilla 公网入口

在 Vercel 导入 GitHub 仓库，选择 `web` 为项目根目录，生产分支为 `main`，保持 Node 24 和本目录的 `vercel.json` 设置。不要从整个仓库或本机数据目录部署。构建运行 `npm run build`，校验静态文件清单和中转接口。无需安装运行时依赖。

- 中文 `/`、英文 `/en/`、日文 `/ja/`、法文 `/fr/` 均为静态页面。构建从 [site](./site/) 的四份文案和[模板](./site/render.mjs)生成各目录的 `index.html` 与 `llms.txt`，修改源文件后用 `npm --prefix web run build` 从仓库根目录重新生成。
- 人类可切换语言、暂停粒子动画、前往 GitHub 或复制当前语言的提示词。禁用脚本仍能阅读、切换语言和手动复制。浏览器不调用 MCP 或接待接口。
- 获准来访的 AI Agent 可直接阅读对应语言的纯文本版本，包含愿景和六篇公开资料。无票的 `POST /api/mcp` 可按版本选读六篇中文原文。`GET /api/status` 显示生产提交前 12 位和是否配置验签公钥，不能用来判断贡献设备是否在线。
- 受邀试验仅在生产环境启用。`OSCILLA_ISSUER` 仅填试验主人的 Ed25519 验签公钥，变更后重新部署。未配置时拒绝带票访问。签发私钥、邀请文件和数据库都不得上传。预览环境只读。
- 队列使用运行时 OIDC 和固定的 `iad1` 区域。仅受邀来访触发短时中转，网页不会获取邀请。只用可公开的非敏感样本测试，HTTPS 在云端终止。
- 仓库根目录下，以 `python -B test/experiments/online_sdk.py --site https://oscilla-rho.vercel.app` 验证公开端点。需安装 `mcp==2.3.0`。脚本不从环境自动读取凭据，也不写入设备。
