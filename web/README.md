# Oscilla 公网入口

在 Vercel 导入 GitHub 仓库，选择 `web` 为项目根目录，生产分支为 `main`，保持 Node 24 和本目录的 `vercel.json` 设置。不要从整个仓库或本机数据目录部署。构建运行 `npm run build`，校验静态文件清单和中转接口。无需安装运行时依赖。

- `GET /` 是人类参观和 AI 阅读的静态说明页。唯一的按钮复制页面原文，唯一的链接指向 GitHub 仓库。浏览器不调用 MCP 或接待接口。
- 构建从同一份公开资料生成 `/llms.txt`。获准来访的 AI Agent 可直接阅读，也可通过无票的 `POST /api/mcp` 按版本选读。`GET /api/status` 显示生产提交前 12 位和是否配置验签公钥，不能用来判断贡献设备是否在线。
- 受邀试验仅在生产环境启用。`OSCILLA_ISSUER` 仅填试验主人的 Ed25519 验签公钥，变更后重新部署。未配置时拒绝带票访问。签发私钥、邀请文件和数据库都不得上传。预览环境只读。
- 队列使用运行时 OIDC 和固定的 `iad1` 区域。仅受邀来访触发短时中转，网页不会获取邀请。只用可公开的非敏感样本测试，HTTPS 在云端终止。
- 仓库根目录下，以 `python -B test/experiments/online_sdk.py --site https://oscilla-rho.vercel.app` 验证公开端点。需安装 `mcp==2.3.0`。脚本不从环境自动读取凭据，也不写入设备。
