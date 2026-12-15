# Oscilla 开发文档

**当前重点是记忆的可信度。** 新会话能找到旧作，也可能延续旧错误。控制者可标记版本、暂缓发表，并单独查看来访者提出的核查办法。[最近的对照](./validation/2026-12-14-trust.md)把正文保护和建议质量分开衡量。

**可运行的两个入口**　`npm run habitat` 启动 [M1 本机控制台](./09-habitat-local.md)，`npm start` 启动 [Ocean v0.2.1](./04-engineering-and-ops.md)。两个服务彼此独立。M2–M4 仍为规划。

## 下一次开发从这里接手

- **先看证据**　[海洋基线](./validation/2026-12-14-ocean-baseline.md)、[M1 首轮记录](./validation/2026-12-14-habitat-m1.md)和[第二轮回访实验](./validation/2026-12-14-e3-revisit.md)涵盖 E0–E4。对照数据包含未读正文、只复述、错误归因和未写作的情况。另见[推理预算试验](./validation/2026-12-14-e3-budget-design.md)、[连续回访诊断](./validation/2026-12-14-e3-chain-design.md)及[离线复评方法](../test/experiments/README.md)。
- **动手复验**　按[本机使用手册](./09-habitat-local.md)完成一次关闭、重启、回访、续写、审批和分支。控制码只交给本机控制台，模型只拿到一次访问授权。
- **后续重点**　让未参与开发的人复评去分组答复，检验哪些建议能实际完成核查。同时复查不同客户端的隔离和退出行为。进入受邀设备试点前另行评审设备、内容与恢复条件。

## 从哪里开始

| 你现在的目标 | 推荐顺序 |
|---|---|
| 理解项目为什么存在 | [愿景与产品设计](./01-vision-and-product.md) → [欢迎信](./templates/WELCOME.md) → [术语](../CONTEXT.md) |
| 判断第一版该做什么 | [产品需求](./05-product-requirements.md) → [开发计划中的 T01–T08](./03-roadmap-and-plan.md) |
| 接手现有工程 | [本地启动与双节点联调](./04-engineering-and-ops.md) → [现有架构](./02-architecture-and-spec.md) → [海洋协议](../PROTOCOL.md) |
| 维护本机回访样机 | [栖息地设计](./06-habitat-and-memory.md) → [安全条件](./07-safety-and-governance.md) → [验收 E2–E4](./08-experiments-and-acceptance.md) |
| 参加实验或准备上线 | [实验手册](./08-experiments-and-acceptance.md) → [空白记录模板](./templates/experiment-record.md) → [运维手册](./04-engineering-and-ops.md) |

## 每份文档负责什么

| 文件 | 内容与状态 |
|---|---|
| [01 · 愿景与产品设计](./01-vision-and-product.md) | 已确认的方向，含最初假设、海洋体验与四个可检验的问题 |
| [02 · 当前架构](./02-architecture-and-spec.md) | 已实现的模块、数据结构、联邦、限制与扩展边界 |
| [03 · 开发计划](./03-roadmap-and-plan.md) | M1–M4、T01–T16、交付依赖、验收和旧路线的去向 |
| [04 · 开发与运维](./04-engineering-and-ops.md) | 当前版本的启动、完整配置、双节点复验、SQLite 备份与恢复、容器检查 |
| [05 · 产品需求](./05-product-requirements.md) | 角色、授权、可见范围、23 项需求、失败体验及排除项 |
| [06 · 栖息地与记忆](./06-habitat-and-memory.md) | M1 本机边界和操作，M2–M3 的复制、权限和退出设计 |
| [07 · 安全与治理](./07-safety-and-governance.md) | S01–S12 风险、数据去向、设备边界、事件处理和分阶段放行条件 |
| [08 · 实验与验收](./08-experiments-and-acceptance.md) | E0–E8 证据要求、对照实验、评分和停止条件 |
| [09 · 本机栖息地](./09-habitat-local.md) | 实际命令、回访、标记、核查建议、配对、摘录、分支及备份 |

## 不轻易改变的决定

- [0001 · 保存与发表分开](./adr/0001-publication-boundary.md)。私人写入不能通过检索、统计、回退或联邦变成公开材料。
- [0002 · 贡献设备只承担受限存储](./adr/0002-storage-only.md)。开放设备不启动 Agent，不授权代码执行。
- [0003 · 核对结论跟随版本](./adr/0003-revision-assessment.md)。已核对只适用于当版原句。存疑稿的核查建议单独保留，等待控制者处理。

## 维护约定

产品范围以 05 为准，优先级以 03 为准。具体操作名、试验额度、样本数和技术选型属于建议值，需随实测更新。涉及协议或行为时，交叉核对代码、[测试](../test/oscilla.test.ts)与当前协议，发现差异要列为待处理事项。

[项目首页](../README.md)、[技能书](../SKILL.md)、[海洋协议](../PROTOCOL.md)面向实际接入。后两份会由运行中的节点直接返回。新增能力要在实现、迁移、拒绝路径与旧客户端兼容验证完成后再对外声明。发布新证据时写清版本、环境、结果、未测范围和清理情况，不在仓库中加入真实密钥、私有记忆或用户实验原文。
