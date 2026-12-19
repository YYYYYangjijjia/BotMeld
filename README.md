# BotMeld

BotMeld 是一个个人自托管的多 Agent 协作工作台。把任务交给常驻 Bot 后，你可以继续与它聊天。Worker 在独立会话里执行任务，需要你决定的事项和最终报告会回到原来的对话。

| 组件 | 当前状态 |
| --- | --- |
| [Linux Server](server/README.md) | Codex、Claude Code 和 Antigravity 均可驱动受管 Bot 和 Worker。原生直连支持 Codex、Claude Code 和只读的 Antigravity。支持连续私聊、后台派工、共享板、文件回报、设备配对和沿委派关系处理提问与审批 |
| [Windows x64 客户端](clients/README.md) | Electron 预览版，使用 React 和 TypeScript。支持安装版和便携版。[已接入功能](clients/README.md#已接入的功能) |
| [交互原型](prototype/README.md) | 在浏览器里打开 [BotMeld.html](prototype/BotMeld.html) 可体验模拟场景。监控站点、主机和显卡数据均为虚构 |
| [iPhone 试用版](docs/ios-distribution.md) | Capacitor 共享客户端，[订阅 iOS 应用源](https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/ios-catalog/source.json)，在手机上签名安装。[配对与多设备验收](docs/mobile-phase-1.md) |
| 其他平台 | Android 工程已初始化，平台功能待接入。[WinUI 工程](clients/windows/BotMeld.csproj) 仅用于早期验证 |

**[下载 Windows x64 客户端](https://github.com/YYYYYangjijjia/BotMeld/releases/latest)**　建议安装 Setup 版，在「设置 → 关于与更新」检查或自动下载新版。安装前会请求确认。便携版通过 ZIP 手动升级。

**[0.3.8 附件和手机交互](docs/mobile-phase-1.md)**　Codex、Claude Code、Antigravity 可按需读取指定附件，派工时只交接选中的材料。请先[备份并更新 Server](server/README.md#升级已有服务)。[iPhone 安装和升级](docs/ios-distribution.md)独立于 Windows 自动更新。

**[桌面预览 0.3.6](docs/capability-discovery.md)**　支持指定引擎独立复核、通过对话调整工作偏好，以及[跨引擎 Skill、MCP 服务与能力发现](docs/capability-discovery.md)。请先[备份并升级 Server](server/README.md#受管能力与备份)。见[开发进度与实测范围](docs/work-continuity.md)。

**[桌面预览 0.3.5](docs/desktop-v0.3.5.md)**　支持跨引擎交接、历史回查、刷新上下文、核心记忆、周期派工、跨项目协作与目录授权。

**[桌面预览 0.3.4](docs/desktop-v0.3.4.md)**　三个引擎都能执行受管任务。支持成员派工偏好、对话调整监控、手动切换连接、网页多标签和[服务器文件浏览](docs/file-previews.md)。请先[升级 Server](server/README.md#升级已有服务)。

**[桌面预览 0.3.1](docs/desktop-parity-v0.3.1.md)**　从「项目 → 接入」选择已有工作目录，在「项目总览 → 外部会话」继续受支持的原生会话。新增左栏监控、形象工坊、共享预设、中英文界面、豆包听写、周期任务和按范围整理记忆。[升级 Server](server/README.md#升级已有服务) · [安装及更新](docs/windows-release.md) · [原生引擎支持情况](docs/desktop-parity-v0.3.1.md#原生会话的实际能力)

English UI is available on the pairing screen and under Settings → Language. Self-hosted installations need the matching Linux Server to enable the new features.

## 开始使用

1. **准备服务端。** 在 Linux 上安装 Node.js 24.15 或以上的 24.x 版本、npm 和 Codex。使用准备运行服务的账户完成 Codex 登录。在仓库根目录执行 `npm ci --prefix server`。仅在可信的单用户环境使用，首次启动前阅读[数据与权限说明](SECURITY.md)。
2. **准备客户端。** 使用来源可信的 Windows x64 安装包或完整解压便携 ZIP。自行构建时参见[打包说明](docs/windows-release.md)。当前安装包未做 Windows 代码签名。更新清单单独使用 Ed25519 签名。
3. **连接。** 在服务器终端运行 `npm run desktop --prefix server`，保持服务运行。多设备日常使用推荐为服务配置[自己的 HTTPS 入口](server/README.md#https-接入)。打开 BotMeld，填写服务地址，粘贴服务器终端签发的一次性配对码。每台设备单独配对。
4. **试用。** 新建全局助手或项目，请助手委派 Worker 核对一组样本。在 Worker 运行期间继续问助手其他问题，再到「工作」查看任务与报告。

没有域名也可以试用。直接在配对页选择[SSH](clients/README.md#个人-ssh-配置)，由桌面端维护连接。当前电脑运行服务时选择「本机」。服务默认只监听回环地址。安装包不预设任何人的主机、域名或账号。

## 项目资料

[开发与测试](CONTRIBUTING.md) · [安全与隐私](SECURITY.md) · [参考项目及许可](docs/third-party.md) · [开发计划](docs/v0.1-plan.md) · [原型功能核对](prototype/requirements.md)

## 许可与贡献

BotMeld 采用源码可用（source-available）模式，社区版遵循 [Sustainable Use License 1.0](LICENSE)。个人自用、非商业用途和企业内部业务可以免费使用及修改。向他人提供软件须同时满足免费与非商业条件，随附许可并保留相关声明。修改版还需显著标注修改。

收费托管、换牌销售、商业再分发等用途需另行取得[商业授权](COMMERCIAL.md)。第三方组件保留各自的许可。首次提交贡献前请阅读 [贡献指南](CONTRIBUTING.md) 和 [贡献者许可协议（CLA）](CLA.md)。

## HTML 原型与产品目标

以下场景包含演示功能。当前桌面版可用范围以[客户端对照表](clients/README.md#已接入的功能)为准。

点左栏「状态概览」中的图钉，常看的监控会留在导航栏底部。点击成员工位打开对话，点击对话顶部的名字设置该成员。项目工具与 Git 从项目名进入，跨项目的连接和默认策略由「BotMeld 设置」管理。桌面分隔线支持拖动、吸附和还原。详见[工作台审阅步骤](prototype/README.md#工作台布局与设置)。

## 运行中提问与消息排版

在原型「场景」体验单选、多选和开放提问。需要决定时仅让依赖步骤等待，能继续的工作仍显示进度。可选建议、补充或只写自己的答案，稍后还能从收件箱找回。另有科研分析和代码差异两组消息示例。见[操作说明](prototype/README.md#运行中提问与消息排版)和[参考项目对比](docs/v0.1-plan.md#运行中提问与消息排版)。原型使用模拟事件。桌面版已实测 Worker 通过入口 Bot 提问，用户可以继续聊天，选中问题再给出定向答复。具体选项按引擎和请求能力显示。

## 服务与状态

从「设置」或「服务器与设备」进入「服务与状态」。状态概览以小卡片展示网站、主机和计算节点的 GPU 状态，点击查看详情。可在私聊中请 Bot 添加监控，也能手动导入新的服务描述。参见[原型操作](prototype/README.md#服务与状态)和[运行时扩展边界](docs/project-integration.md#运行时添加服务)。

切换到「服务连接」。同页查看豆包、OneDrive、Google Drive、GitHub 的服务器状态，调整 BotMeld 听写偏好、热词与成员可用范围。首版选豆包流式识别，B 档直接使用原生定稿。原型仅演示交互，未接入真实服务。见[演示步骤](prototype/README.md#服务连接与动态热词)和[首版方案](docs/v0.1-plan.md#服务连接与语音)。

## 听写与附件

单文件原型支持模拟听写、粘贴截图和长文本、多文件草稿及本地预览。侧栏没有预览器的文件也能附加。真实引擎是否能处理原件，取决于可用工具和文件访问授权。

左侧「附件缓存」只管理用户发出的附件，支持查看最近使用时间、勾选建议清理项、保留或存入项目。当前仅演示本页状态，未接入录音、服务器上传或网盘。见[使用说明](prototype/README.md#听写与附件)和[第一版存储建议](docs/v0.1-plan.md#听写附件和存储)。

## 在右侧栏浏览网页

「文件 → 打开网址」可以访问允许嵌入的网站。「共享浏览器」使用本地文献检索页演示 Agent 操作、暂停、接管、交还和跨引擎接续。通过原型 J1–J4 体验。[浏览器设计与边界](docs/project-integration.md#8-右侧栏与共享浏览器)说明真实服务端需要实现的会话和控制逻辑。

## 默认协作方式

**人交代目标，成员自主协作，人随时可以介入。** 日常只需和入口 Bot 对话。Bot 和 Worker 在授权范围内自己决定订阅、找谁协作、何时唤醒、派工和复核。可以基于多条消息行动，也可以自主发现问题并发起工作。常规协作无需人逐级转发或确认，只有遇到权限、方向冲突或确实需要取舍时才打扰用户。

BotMeld 负责可靠地传递消息、保留任务依据和结果、检查版本和防止重复执行。共享板保存简短进展和文件引用，正文、名册和历史按需查询。用户可以从入口对话、共享板、任务或具体成员会话查看和改变工作。详见[自主派工与人类介入](docs/team-awareness.md#自主派工与人类介入)。

## 已有项目与原生 Agent

采用[方案 C 的接入流程](docs/project-integration.md)。先只读识别已有规则、工作进度和同目录会话。受管会话由 Server 注入身份。自有项目默认预览并追加一小段带标记的 `AGENTS.md` 入口，指向 `.botmeld/AGENTS.md` 与 `.botmeld/STATUS.md`。上游、只读和规则冲突项目默认仅运行时接入。

独立使用的原生 Agent 可按需查看项目进度，关联后通过 MCP 回报结论与文件。接管单独按能力授权。优先沿用服务器原生登录，个人记忆默认单向继承。切回原引擎时尝试恢复会话并补充期间变化。原生插件沿用引擎管理，「服务与状态」管理共享连接，项目和成员各自的「工具与 Skills」显示实际可用范围。

## 30 秒看懂怎么用

| 想做什么 | 打开哪里 | 会留下什么 |
|---|---|---|
| 翻译一段话、临时查一个问题 | **独立对话** · 选模型即可开始 | 一条独立对话，无需建立项目 |
| 每天收论文简报、财经提醒，偶尔追问 | **Global Bot** · 可以分别找科研助手和财经助手 | 各自的历史、记忆、定时任务和通知。一个助手也能管理多个任务 |
| 持续推进研究或开发 | **Project** · 新建即进入主对话，可加入其他常驻 Bot | 目标、团队、共享板、项目记忆、工作目录和版本化成果 |

**对话必须支持实时流式输出。** 引擎开始返回正文时，你就能读到第一段。回答继续生成时，同一条消息持续更新。Windows、Android 和 iOS 均按此验收。

**随时能看见 Agent 在做什么。** 对话里有可折叠的执行记录。收起时仍显示当前动作，展开可看工具调用、命令输出和文件变更。失败或等待你处理时，摘要直接提示。

**先做一个能验证协作的演示。** 一个真实引擎开两个独立会话。A 给 B 派工，B 交回报告，A 能读到结果。你从 B 提交一次全队决定，A 和 B 都能看到来源和执行状态。

## 同一位负责人和同一套工作标准

你可以长期找一位全局论文评审负责人。新稿交给独立 Worker，同稿复审时接续原会话。私下委派无需建项目。默认开启[自主协作](docs/team-awareness.md#全局助手跨项目协作)。说「查进度」只访问，说「跟进到完成」自动订阅并在结束后退订，说「以后由你负责」可自主加入项目，建立独立会话。随时在全局助手的「项目」面板查看理由、调整订阅、退出或关闭访问。原型 I5 可直接试用，I6–I7 演示人工干预和策略。

[角色预设](docs/team-awareness.md#常驻负责人独立执行与可选角色预设)可以留存反复用到的审稿原则，也能给多位 Bot 配置相同标准、不同引擎。临时分工直接描述目标即可。项目文件只保留通用规范，成员职责按会话加载。

## 谁负责什么

新项目可从单人统筹或[团队模板](docs/team-awareness.md)起步。常驻 Bot 可以只填名字加入，之后再分配职责。协作前按需查询项目名册，优先复用合适成员。未发言的新人也能查到，日常会话无需携带全员名单。

```mermaid
flowchart TB
    U["Windows · iOS · Android"] <-->|"同一份会话与事件"| S["BotMeld 自托管服务"]
    S --- Q["Chat · 临时问答"]
    S --- G["Global Bot · 长期职责"]
    S --- P["Project · 持续目标"]
    G -.->|"按需加入多个项目"| M
    subgraph TEAM["一个项目内"]
      C["Coordinator · 默认主对话"]
      M["其他常驻 Bot · 审阅、实验等"]
      B["共享板 · 任务、决定、成果引用"]
      W["可复用 Worker · 独立会话"]
      F["工作目录 · 报告、代码、数据"]
      C <--> B
      M <--> B
      B <--> W
      W --> F
    end
    P -->|"自动创建"| C
    P --- M
    P --- B
```

- **你可以直接找任何成员。** Coordinator 是默认联系人，负责规划、分工、审阅和整合。其他常驻 Bot 也能独立接活、派工。主对话主要保留目标、决策和结果，执行细节留在 Worker 会话。
- **日常推荐直接和 Bot 聊。** 消息随时连发，Bot 将耗时工作交给 Worker，结果回到原对话。想看证据或调整某一步，点执行者进入工作会话，点委派人返回。试用 [HTML 原型](prototype/BotMeld.html) 的「场景 → Bot 私聊 · 委派审稿与主动回报」。详见[两种会话的分工](docs/team-awareness.md#日常找-bot细节找-worker)与 [Server 验收要求](docs/server-conversations.md)。
- **全局 Bot 也能独立派工。** 在「场景 → 全局工作 · 并行调研与审稿」发送示例。左栏点跟进数打开[工作面板](prototype/README.md#试用全局工作面板)，点箭头展开 Worker。委派中的提问与审批[回到最初对话](prototype/README.md#在入口对话处理-worker-请求)。左栏在入口 Bot 汇总，展开后可直接联系 Worker。带工具的小球默认继承创建者的耳型和颜色，详见[自主派工和人类干预](docs/team-awareness.md#全局工作面板与自主派工)。
- **Worker 按工作内容复用。** 独立任务可以并行新建。未置顶的 Worker 在验收通过且没有后续工作时自动归档，延续旧工作可唤醒原成员。记录创建者，允许同一项目的其他成员直接联系。原生 Sub-agent 能否查看、接管取决于引擎，单独标识原生 Swarm 和平台受管会话。
- **成员身份与执行工具分开。** Bot 是谁，Role 是它的职责和指令，Session 保存一段对话，Engine 负责执行。Coordinator 由 Bot 担任。Role 无独立记忆，Workspace 指工作目录，项目用可选分组或标签整理。

## 每个模块主要参考谁

[Windows 工作台布局对比](docs/windows-ui-comparison.md) 记录了左栏的设计方向和三款参考应用的取舍。[Windows 视觉设计简报](docs/windows-design-brief.md) 提供同一场景的界面内容，供 Antigravity 设计主窗口。

点击参考名称可查看对应文档或固定版本源码。每行最后一列是 BotMeld 要实现的体验。

| 模块 | 主参考 | 采用的做法 |
|---|---|---|
| 项目主界面 | [Claude Code Projects][projects] | 自动建立协调会话，旁边看工作中、等你处理、已完成和成果。支持多位常驻成员 |
| 日常 Chat 与全局助手 | [Agentix][chat]、[OpenMausBot][bot] | 快速开聊。全局助手独立于项目，按职责区分历史与提醒，可参与多个项目 |
| 派工与 Worker 生命周期 | [Agentix][lead] | 重活异步委派，主会话保持可交流。完成后可归档、唤醒、再派工 |
| 共享板与自动联动 | [Agentix][board]、[OpenMausBot][dispatch] | 支持群聊回复策略、自主订阅、定向唤醒和明确依赖完成后自动派发，避免重复执行 |
| 人类介入 | [Agentix][steer]、[T3 Code][control] | Bot 私聊随发随收，忙时由系统处理投递。成员菜单提供暂停和停止。Worker 与独立对话保留显式插话、排队与中断，按引擎能力显示 |
| 长期记忆 | [Claude Code][memory]、[OpenMausBot][dream] | 核心摘要与索引自动加载，详情按需读。明确事实及时记录，Dreaming 定期整理，保留原生记忆与压缩 |
| 工作区与 Git | [T3 Code][git] | 默认共享目录。Coordinator 在授权范围内决定何时隔离、拉取、提交、合并、推送和清理。大型数据单独共享 |
| 引擎、模型与交接 | [T3 Code][switch]、[Agentix][handoff] | 优先原生切换和恢复。跨引擎时保留旧历史，用整理后的记录和成果交接，避免中断写入 |
| 额度与恢复 | [OpenMausBot][limits]、[T3 Code][reset] | Bot 能查询可用模型及额度。服务端独立通知和恢复，即使协调者也耗尽额度。无法核实的余量显示未知 |
| 定时任务与多轮推进 | [OpenMausBot][routines]、[Claude Projects][projects]、[Agentix][monitor] | 定时任务分开执行。结果回报后协调者决定下一轮，发现停滞再跟进。是否常设 Monitor 仍可评估 |
| 跨端接续与审批 | [T3 Code][events] | 服务端记录命令回执和事件，设备重新连接后补齐历史。同一请求、同一审批只执行一次 |
| 用户决定与知识边界 | **BotMeld 自行定义** | 区分谁能看到、谁要执行、谁能批准。跨项目和跨 Bot 只按授权与相关性读取 |

## 一次研究任务如何推进

1. **电脑发起。** 在 World Model 项目中要求比较两个方案，明早汇报。Coordinator 派两名 Worker 并行试验，另请审阅 Bot 检查评价方法。
2. **后台执行。** 完整报告放进项目工作目录。共享板记录任务、负责人、依赖、结论、文件路径和版本。审阅者按需打开原始依据，完成后唤醒协调者。
3. **手机改方向。** 在任意 Worker 中说「后续所有实验统一改用指标 B」。服务端记录用户来源、全队范围和被替代的旧决定。相关成员在下一安全点应用，界面显示已采用、待处理或受阻。已完成的实验保留原指标记录。
4. **继续或收尾。** Coordinator 根据结果决定是否追加实验或合并成果。达到目标、触及预算、持续无进展或需要你决定时停止推进并汇报。

**消息可见性与执行范围分开。** 项目内的直接交流默认可在相关频道获知。「你先暂停」只影响当前成员。全队变更需可靠送达。日常操作在授权范围内自主完成，Bot 建议不能代替用户决定或正式审批。

**记忆分为用户、Bot 和项目三类。** 全局助手默认只加载用户核心偏好和自身相关记忆，其他助手的对话和项目资料按权限与需要检索，提醒各自投递。项目会话额外加载项目摘要，保留来源、文件索引和可见性设置。

## 服务端如何支撑三端

**首版采用方案 B，服务端自托管，外部隧道可选。** 用户在主机上安装服务端，Windows 可通过内置 SSH 连接运行中的服务。远程安装、更新和管理属于后续计划。Windows、Android 和 iOS 分别用一次性邀请配对。可通过自有 HTTPS 地址、局域网、私网或已有隧道访问，无需 BotMeld 云账号。Tailscale 可选。详见[从零部署到三端接续](docs/connection.md)。

**跨设备操作采用两条规则。** 普通提醒采用方案 C，由 Server 统一安排，按用户设置通知各端。闹钟、日历、播放音乐、保存文件等设备操作优先遵循本次指定，默认在发出要求的设备执行。当前设备不支持时再查该能力的备用设备，无默认且有多个候选就请用户选择。也可以固定首选或每次询问。

目前可让 Bot 请求在指定设备显示一条本地通知。设备配对后仍需授权，只有目标端回报成功，Bot 才能确认系统已接受通知。把报告保存到另一台电脑、在 Android 手机上设闹钟等操作尚未接入。详见[跨设备操作与权限](docs/device-actions.md)。

| 层次 | 负责什么 |
|---|---|
| 三端客户端 | 共用 React + TypeScript，Electron 与 Capacitor 外壳分别注册本机能力、核对系统权限、执行受支持的操作并回传结果 |
| 协议与客户端 SDK | 共用版本化协议、增量同步规则与测试样例。设备身份、能力清单、操作与回执分开管理 |
| Device MCP | 主参考 [OpenMausBot 的设备工具](docs/device-actions.md#源码依据与复用边界)。Server 按需发现可用能力、选择目标、核对权限和处理重复请求 |
| BotMeld 服务端 · Node.js + TypeScript | 保存权威状态，运行任务、审批、通知、定时唤醒和恢复。纯业务规则可脱离界面和引擎测试 |
| 引擎适配与工作目录 | 接入实际安装的引擎，探测模型、思考强度、额度来源和更新时间。凭据留在服务端，成果落在指定目录 |

**进程管理采用 [A+C](docs/engine-process-study.md#首版运行规则)。** 每个活跃对话按需使用独立引擎进程。空闲回收后保留成员、历史和原生会话绑定，再次工作时优先恢复。Worker 归档另按任务决定。停止时分别核对模型、工具和写入结果，状态未知时暂停自动重试和冲突写入。

**跨引擎交接采用[方案 C2](docs/project-integration.md#同一个-bot-换引擎再切回来)。** 切换时保留 Bot 身份和连续对话。Server 按有效决定、任务、成果引用和最近问答生成交接。即使没有任务，受管 Bot 也能[按需查回较早讨论](docs/work-continuity.md#自主回查)。切回原引擎时优先恢复旧线程，只补期间的相关变化。日常切换无需额外模型生成摘要。

同一引擎可以服务多个独立对话。多引擎阶段可按个人偏好让 Claude Code 协调、Codex 承担重执行、Antigravity / Gemini 独立审阅。服务端重启后先核对原任务，结果未知时避免盲目重跑。

### 默认行为与实验功能

| 情况 | 日常行为 | 已纳入计划的 Beta，默认关闭 |
|---|---|---|
| 自主工作 | 简单任务直接完成。复杂任务围绕本次目标自主多轮推进，完成后汇报 | 长期 Goal 可跨天唤醒、自主发现下一项工作，允许暂停和关闭 |
| 额度耗尽 | 必须提醒。默认等待原引擎恢复，也可设置为等人决定。Bot 和 Worker 分别配置 | 备用引擎自动接管，自动切回独立可选。执行状态不清或存在写入冲突时暂停 |

## 建议开发顺序

[第一版开发计划与源码复用清单](docs/v0.1-plan.md) 细分了单引擎协作的开发顺序、代码来源和验收场景。[第一阶段联调](docs/server-conversations.md#第一阶段联调记录)用隔离工具验证私聊接续。后续[通用 Server 协议](docs/server-work.md)支持多个 Worker、共享板、审批和设备重连。真机通知和跨引擎执行仍需分别联调。

| 阶段 | 可以亲手验证的结果 |
|---|---|
| 0 · Windows 交互原型 | 先用 Antigravity 的主界面定视觉风格，再用示例数据补齐日常和项目流程。能切换对话、找到等回复的 Worker、查看执行过程、从共享板发出全队决定。真实引擎和服务端另行验收 |
| 1 · 单引擎协作 | 建议先在 Windows 工作台跑通 A → B → A 和全队改决定。重发同一条消息只产生一次派工 |
| 2 · 跨端接续 | Android 和 iOS 应用接手电脑发起的任务。验证统一提醒、系统通知跳转、设备能力发现与一次跨设备操作。两端同时审批只生效一次，服务重启能核对进度 |
| 3 · 多引擎项目 | 协调、执行和审阅可换引擎。审阅意见能改变下一轮，Worker 可复用，Git 操作和产物可追踪 |
| 4 · 日常助手与自主工作 | 助手的历史和提醒分开，按需跨项目检索。验证定时任务、记忆整理、多轮停止条件和两个 Beta 的退出与恢复 |

三端可安装应用是交付目标。单文件 HTML 保留为视觉和交互参照。共享 React + TypeScript 工作台已接通 Electron。Android 和 iOS 计划由 Capacitor 加载相同的前端资源。WinUI 工程保留作早期验证。本机共享板随 Server 保存在 SQLite 中。接管已有原生进程仍待单独验证。

## 参考范围

项目体验依据 Anthropic 公开文档。Agentix、T3 Code、OpenMausBot 和 [Matrix Rust SDK](docs/matrix-sdk-review.md) 已分别保存固定快照。审查以源码和测试用例为主，部分独立规则做过局部检查，未运行完整上游产品。Agentix 的私人 Wiki 服务未公开。复制源码前需核对相应许可。

[projects]: https://code.claude.com/docs/en/claude-projects
[memory]: https://code.claude.com/docs/en/memory
[chat]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/HomeView.swift
[lead]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/plugin/skills/orchestrate/SKILL.md
[board]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L317-L341
[steer]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/runner.py#L7453-L7548
[handoff]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L720-L759
[monitor]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/plugin/skills/monitor/SKILL.md
[bot]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/packages/phone-protocol/src/wire.ts#L267-L310
[dispatch]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/board/dispatcher.ts
[dream]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/memory-dream.ts
[limits]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/host/limit-takeover.ts
[routines]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/routines.ts
[control]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/client-runtime/src/state/threadWorkflows.ts#L111-L149
[git]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/contracts/src/orchestratorMcp.ts#L193-L207
[switch]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts
[reset]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/usageLimitRecovery.ts
[events]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Orchestrator.ts#L19110
