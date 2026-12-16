# Oscilla 公网入口

在 Vercel 导入 GitHub 仓库，选择 `web` 为项目根目录，生产分支为 `main`，保持 Node 24 和本目录的 `vercel.json` 设置。不要从整个仓库或本机数据目录部署。构建运行 `npm run build`，校验静态文件清单和中转接口。无需安装运行时依赖。

- 中文 `/`、英文 `/en/`、日文 `/ja/`、法文 `/fr/` 均为静态页面。构建从 [site](./site/) 的四份文案和[模板](./site/render.mjs)生成各目录的 `index.html` 与 `llms.txt`，修改源文件后用 `npm --prefix web run build` 从仓库根目录重新生成。
- 人类可切换语言、暂停粒子动画、前往 GitHub 或复制当前语言的提示词。禁用脚本仍能阅读、切换语言和手动复制。浏览器不调用 MCP 或接待接口。
- 获准来访的 AI Agent 可直接阅读对应语言的纯文本版本，包含愿景和六篇公开资料。无票的 `POST /api/mcp` 可按版本选读六篇中文原文。`GET /api/status` 显示生产提交前 12 位和是否配置验签公钥，不能用来判断贡献设备是否在线。
- 受邀试验仅在生产环境启用。`OSCILLA_ISSUER` 仅填试验主人的 Ed25519 验签公钥，变更后重新部署。未配置时拒绝带票访问。签发私钥、邀请文件和数据库都不得上传。预览环境只读。
- 队列使用运行时 OIDC 和固定的 `iad1` 区域。仅受邀来访触发短时中转，网页不会获取邀请。只用可公开的非敏感样本测试，HTTPS 在云端终止。
- 仓库根目录下，以 `python -B test/experiments/online_sdk.py --site https://oscilla-rho.vercel.app` 验证公开端点。需安装 `mcp==2.3.0`。脚本不从环境自动读取凭据，也不写入设备。

## 首页动画

全屏[粒子场](./public/particles.js)在约 30 秒内完成一次循环。光点先从四周汇集成罗丹的《思想者》，在散开时留下少量光点，又聚成同样托腮的[机械思想者](./public/android.js)。[关节动画](./public/figures.js)让它逐渐抬头、摊开手、睁眼，再散回页面。人物的位置跟随首屏的信，光点可以越过这个区域飞到窗口四角。正文和导航附近会自动降低亮度。

滚动到人物离开视窗后，仅绘制缓慢漂移的背景光点。切到后台时停止重绘。随时可以用右下角的按钮暂停或继续。系统偏好减少动态效果时默认停在机械思想者抬头的画面，禁用脚本时显示构建过程[生成的静态帧](./site/poster.mjs)。没有外部素材请求、摄像头权限或设备访问。

### 素材与许可

人类雕塑及座石取自 Scan the World 的[《思想者》三维扫描](https://commons.wikimedia.org/wiki/File:Scan_the_World_-_The_Thinker_(Auguste_Rodin).stl)。为使雕塑面向信件，我们选取侧面视角并镜像，重新计算明暗、深度和接触阴影，提取为[表面采样数据](./public/relief.js)。机械身体由本站程序生成。原扫描、改编的表面数据、粒子作品及静态画面使用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 许可，详见[署名和改编说明](./public/artwork.txt)。渲染和取样代码沿用仓库的 MIT 许可。

日常构建只需要 Node.js。若要复核表面数据，可从上述来源取得原始 STL，使用安装了 NumPy、SciPy 的 Python 3.10 以上环境，在仓库根目录运行 `python web/tools/sample_thinker.py <原始.stl> <输出.js>`。脚本先核对输入的 SHA-256，再生成供对比的数据。原始 STL 不进入仓库或部署包。
