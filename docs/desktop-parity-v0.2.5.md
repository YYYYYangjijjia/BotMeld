# Windows v0.2.5 与 HTML 原型的功能差异

核对日期为 2026-12-18。对比发布标签 `v0.2.5`（`5f3ee75`）中的 Electron、共享 React 界面和配套 Server，与[原型验收清单](../prototype/requirements.md)的 104 项。结论针对这一版，后续版本以各自记录为准。

## 两个容易误以为消失的功能

| 项目 | 正式端实际表现 | 缺口和判断 |
| --- | --- | --- |
| [左下角监控](../prototype/BotMeld.html#L12834) | [左栏底部](../clients/src/Navigation.tsx#L248)显示连接、外观、设置及适用时的更新提示。[全局设置](../clients/src/Preferences.tsx#L87)可以查看设备与 Codex 用量 | 原型用模拟数据演示网站、主机和 GPU。缺真实采集、状态过期、详情和个人置顶。Server 自用的内存压力判断只服务于调度。产品仍保留[左栏置顶要求](project-integration.md#L133) |
| [形象工坊](../prototype/BotMeld.html#L22067) | 在聊天顶部打开成员设置，先选形象，再点最后的调色盘改色。[六个预设](../clients/src/Profiles.tsx#L59)切换时会重设颜色。[表情](../clients/src/portraits.ts#L5)随状态变化。Worker 可跟随创建者、独立覆盖或恢复继承 | [Server 形象字段](../server/src/work/model.ts#L145)只接收种类和颜色。配饰随种类固定。缺独立配饰选择、五种状态预览、命名保存与复用。Worker 的随身工具另行保存 |

检查了发布标签之前共享客户端的提交历史，未找到这两个完整入口上线后又删除的证据。原型演示、正式端实现、明确延后和永久取消是四种不同结论。本次没有找到永久取消这两项的决定。

## 内置 Harness 到了哪一步

[架构分工](project-integration.md#L44)把持续协作放在 BotMeld Server，保留引擎原生的执行能力。当前已经走通单一 Codex 引擎下的多成员协作。发布版没有能脱离 Codex、仅配置通用模型 API 就独立运行的推理和工具执行循环。自研这类引擎也不是这份计划的前提。

| 问题 | v0.2.5 的实际路径 |
| --- | --- |
| Alice 如何知道自己的职责 | [启动会话](../server/src/runtime.ts#L880)时组合成员身份、职责、工作指令和角色规则，按身份提供工具。Bot 通过 [work_list](../server/src/work/tools.ts#L225) 按需看目录、委托和输入来源。模型决定是否派工，Server 校验作用域和版本。指令不能保证每次都做出理想选择 |
| Bob 工作时 Alice 能不能聊天 | [普通收信与显式控制](../server/src/runtime.ts#L408)分开处理。委派返回任务标识，Worker 独立执行。默认最多 4 个引擎进程，Worker 最多 3 个，调度优先给 Bot。资源或额度不足时仍可能等待。[进程调度](../server/src/runtime.ts#L1165) |
| 谁负责持续跟进 | [任务服务](../server/src/work/service.ts)、[共享板](../server/src/work/board.ts)和[请求路由](../server/src/work/requests.ts)管理依赖、订阅、交付、验收、返工与干预。支持一次性定时唤醒和静默处理。提问、审批沿实际委派链回到入口，不依赖中间 Bot 在线 |
| 谁执行模型轮次和命令 | [Codex 启动器](../server/src/codex/host.ts#L41)通过本机 App Server 的 stdio 接入。[原生线程](../server/src/codex/session.ts#L155)负责模型轮次、原生工具、压缩与恢复。受管 Worker 和引擎原生子代理有各自的生命周期 |
| 为什么某些原生功能不见了 | 发布版启动配置默认使用只读沙箱，关闭网页搜索、应用、原生记忆和原生多代理，显式停用读取到的外部 MCP 与插件。原生多代理有服务端开关。报告走受管交付工具。这里说明源码默认值，不推断每台运行主机上的实际配置，也不影响另开原生客户端的配置 |
| 哪些能力仍在计划里 | 项目接管、Git 写入、长期目标、自动记忆整理、周期简报、跨引擎续作和服务扩展。现有[模拟交接实现](../server/src/handoff.ts)和[交接测试](../server/test/handoff.test.ts)不能替代接入第二个真实引擎 |

## 如何看下面的清单

**已接入 25 项，部分 47 项，缺失 31 项，原型专用 1 项。**

“已接入”表示核心操作有正式调用路径。“部分”表示可用一个子集，或能从其他入口做一部分。“缺失”表示未找到该项的正式操作链路。“原型专用”只服务设计审阅。每项工作量不同，数量不代表开发完成百分比。

- **明确分期**　[第一版计划](v0.1-plan.md#L9)先用 Windows 与 Codex 验证协作。[后续验收](v0.1-plan.md#L256)列出原生进程接管、多引擎与原生团队、持续跟进、定时简报、长期记忆、Dreaming 和 Git。长期 Goal、备用引擎列为实验项。[OneDrive 归档](v0.1-plan.md#L153)为后续可选项。
- **发布边界**　[客户端说明](../clients/README.md#已接入的功能)已注明若干限制。SSH 隧道已发布，自动通过 SSH 取码再转 HTTPS 是本地开发内容。状态概览、听写、浏览器等仍需把演示行为接到真实服务。除有明确记录的取舍外，不猜测缺口的原因。
- **建议顺序**　先让形象工坊可保存和复用，并由真实指标驱动少量可置顶的监控卡。随后补齐已有仓库接入、受控工具和网页访问，让全局助手能按周期汇总进展。持续记忆和跨引擎接续单独验收。

## A · 对话与个人助手

[Conversation.tsx](../clients/src/Conversation.tsx) · [Messages.tsx](../clients/src/Messages.tsx) · [QuickChats.tsx](../clients/src/QuickChats.tsx) · [Preferences.tsx](../clients/src/Preferences.tsx#L523) · [messages.ts](../server/src/messages.ts) · [independent.ts](../server/src/independent.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [A1](../prototype/requirements.md#L32) | 独立对话 | 部分 | 真实独立会话，可选 Codex 模型和推理强度，能重开。没有第二种引擎可选。 |
| [A2](../prototype/requirements.md#L33) | 实时对话与连发 | 已接入 | 双向气泡、按日分组、换行、流式呈现与连续发送。Worker 另有执行控制。 |
| [A3](../prototype/requirements.md#L34) | 忙时收信 | 已接入 | Server 先持久化普通私聊，再按状态插话或等待。未投递的输入可更正或撤回。 |
| [A4](../prototype/requirements.md#L35) | 搜索、引用和草稿 | 部分 | 可搜历史、引用和保留草稿。独立对话可交接已发送内容，缺把未发草稿追加给协调者的快捷操作。 |
| [A5](../prototype/requirements.md#L36) | 多个 Global Bot | 已接入 | 可建多个全局助手，分开保存会话、提醒和手动笔记。自动记忆见 E1。 |
| [A6](../prototype/requirements.md#L37) | 定时与跨项目简报 | 部分 | 能添加、取消一次性提醒，到时进收件箱或唤醒 Bot。缺重复周期、多项目简报、试跑、编辑与暂停计划。 |
| [A7](../prototype/requirements.md#L38) | 提醒与收件箱 | 已接入 | 收件箱显示问题、审批、完成、额度等事件，有回跳、已读与历史。应用退出后需重开查收。 |
| [A8](../prototype/requirements.md#L39) | 私聊回执、修改与撤回 | 已接入 | 能看到接收、送达引擎、响应等实际阶段，支持引用、修改、撤回、暂停及停止。回执无法证明模型理解了消息。 |

## B · 项目与团队

[Profiles.tsx](../clients/src/Profiles.tsx) · [Inspector.tsx](../clients/src/Inspector.tsx) · [graph.ts](../clients/src/graph.ts) · [ledger.ts](../server/src/work/ledger.ts) · [runtime.ts](../server/src/runtime.ts#L1132)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [B1](../prototype/requirements.md#L49) | 新建项目 | 部分 | 模板创建项目及协调者，进入主会话。目录自动分配，不能自选既有仓库，引擎限 Codex。 |
| [B2](../prototype/requirements.md#L50) | 多位常驻 Bot | 部分 | 可添加、私聊和委派多位 Bot，可选不同 Codex 模型。缺按成员选不同引擎。 |
| [B3](../prototype/requirements.md#L51) | 长期 Worker | 已接入 | Worker 可置顶、取消、归档和唤醒。待处理按原委托汇总，显示与运行分离。 |
| [B4](../prototype/requirements.md#L52) | 跨项目助手 | 已接入 | 同一全局助手加入不同项目会得到各自的成员和独立会话，可从授权页进入。 |
| [B5](../prototype/requirements.md#L53) | 职责与授权 | 部分 | 能改职责、指令、项目访问和处理单次审批。缺成员交接约定、细粒度授权及统一的变更历史。 |
| [B6](../prototype/requirements.md#L54) | 原生与受管成员 | 部分 | 有受管 Worker，能显示引擎上报的子代理活动。原生多代理默认关闭，缺团队发现、关联与接管。 |
| [B7](../prototype/requirements.md#L55) | 引擎交接 | 部分 | 空闲时可换 Codex 模型和推理强度。跨引擎切换、差量交接与切回原线程仍缺真实的第二适配器。 |
| [B8](../prototype/requirements.md#L56) | Worker 自动归档与复用 | 已接入 | 验收后未置顶且符合条件的 Worker 会自动归档。同一工作可续用，独立复核可新开。 |
| [B9](../prototype/requirements.md#L57) | 组织结构与动态协作 | 部分 | 有工位、组织图、缩放和动态协作图。连线来自委派、执行和点名，缺逐条依赖、时间与来源追溯。 |

## C · 任务与执行

[Work.tsx](../clients/src/Work.tsx) · [Questions.tsx](../clients/src/Questions.tsx) · [service.ts](../server/src/work/service.ts) · [links.ts](../server/src/work/links.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [C1](../prototype/requirements.md#L67) | 委派与执行分离 | 已接入 | 常驻 Bot 可创建或复用 Worker、委托同伴。执行会话独立，入口能继续收信。 |
| [C2](../prototype/requirements.md#L68) | 工具、命令和文件 | 已接入 | 工具活动按时间展开，展示可获得的命令、输出、退出码、文件变化。长日志有截断提示。 |
| [C3](../prototype/requirements.md#L69) | 成果交回与返工 | 部分 | 可读各版报告、要求修改、验收或新开独立复核。缺派工时单列审阅人及并排比较版本。 |
| [C4](../prototype/requirements.md#L70) | 领取与改派 | 部分 | 负责人可分派，暂停或待核对时可按规则改派，有活动记录。缺公开待领取池和成员交还流程。 |
| [C5](../prototype/requirements.md#L71) | 依赖与去重 | 已接入 | 已显式关联的前置任务验收后自动推进，服务端检查来源和重复命令。 |
| [C6](../prototype/requirements.md#L72) | 失败与重试 | 部分 | 有执行异常、日志、补充要求与恢复。缺原型中针对失败步骤的直接修正重试。 |
| [C7](../prototype/requirements.md#L73) | 结果未知 | 已接入 | 中断结果不明会阻塞。人工核对后另行恢复，不能保证从原生进程中断处继续。 |
| [C8](../prototype/requirements.md#L74) | 审批与退回 | 已接入 | 入口 Bot、Worker 和收件箱共用请求与版本。允许的批准、拒绝或取消由引擎决定。 |

## D · 共享板与成果

[Board.tsx](../clients/src/Board.tsx) · [ProjectFiles.tsx](../clients/src/ProjectFiles.tsx) · [board.ts](../server/src/work/board.ts) · [tools.ts](../server/src/work/tools.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [D1](../prototype/requirements.md#L84) | 订阅与回复策略 | 部分 | 有按来源、类别、一次或持续、是否唤醒的订阅，可由人覆盖。缺独立的群聊回复策略设置。 |
| [D2](../prototype/requirements.md#L85) | 直接介入 | 已接入 | 可发普通消息、引用及点名，按成员投递，暂停状态保留。 |
| [D3](../prototype/requirements.md#L86) | 一次下达全队决定 | 部分 | 可在共享板确认发布全队决定并看投递状态。聊天底部切到全队发送的是普通帖子，决定要在板内发布。 |
| [D4](../prototype/requirements.md#L87) | 决定替代与历史 | 已接入 | 有当前和历史决定，变更保留旧版本，已完成的报告不被重写。 |
| [D5](../prototype/requirements.md#L88) | 文件交接 | 部分 | 共享板能打开按版本关联的报告，Server 可接收报告引用。文件页缺反向引用到共享板的操作。 |
| [D6](../prototype/requirements.md#L89) | 可读项目记录 | 缺失 | 没有把任务、决定和交接路径投影为只读 BOARD.md 的入口。 |
| [D7](../prototype/requirements.md#L90) | 多类型预览 | 部分 | 有 Markdown 消息和报告、受管项目小文本及图片附件预览。缺完整的多标签预览、CSV 表格、JSON 树、Diff 和内嵌网页。 |
| [D8](../prototype/requirements.md#L91) | 工作目录与 Git | 部分 | 有受管工作目录和只读浏览。协调者未接入 Git 同步、提交、独立 worktree、合并与清理。 |
| [D9](../prototype/requirements.md#L92) | 共享板撤回与逐人回执 | 已接入 | 有投递详情、更正、撤回和旧引用失效提示。已执行操作需要另行处置。 |
| [D10](../prototype/requirements.md#L93) | 多级派工与撤回 | 部分 | 已声明来源变更会传到相关任务，详情能看依据变更与干预。缺一次展开所有受影响任务、回执和旧成果的视图。 |
| [D11](../prototype/requirements.md#L94) | Bot 自主协作 | 已接入 | 模型可按需选择多条消息作依据、派工、转派和复核，人可干预。未声明的关联无法自动还原。 |

## E · 记忆与自主工作

[Memory.tsx](../clients/src/Memory.tsx) · [Preferences.tsx](../clients/src/Preferences.tsx#L375) · [notes.ts](../server/src/notes.ts) · [inbox.ts](../server/src/inbox.ts) · [handoff.ts](../server/src/handoff.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [E1](../prototype/requirements.md#L104) | 三级记忆与上下文 | 部分 | 成员和项目能手写、同步、编辑笔记。没有用户层摘要和自动注入，启动时会加载成员职责与指令。 |
| [E2](../prototype/requirements.md#L105) | 按需共享 | 缺失 | 缺按权限搜索其他助手的长期记忆并引用。独立对话的按需检索是另一条已接入的路径。 |
| [E3](../prototype/requirements.md#L106) | Dreaming | 缺失 | 缺定期整理、来源核对、候选修改和分层写回。 |
| [E4](../prototype/requirements.md#L107) | 自主推进与停止 | 部分 | 有验收、返工上限及重复报告停滞保护。缺项目目标、时限和停止条件的统一设置。 |
| [E5](../prototype/requirements.md#L108) | 长期 Goal · Beta | 缺失 | 没有跨天 Goal 模式或开关。一次提醒不能维护长期目标。 |
| [E6](../prototype/requirements.md#L109) | 额度查询与恢复 | 部分 | 有 Codex 主次额度百分比、重置时间、耗尽提醒和额度更新后的状态处理。缺多引擎并列与切换策略。 |
| [E7](../prototype/requirements.md#L110) | 备用引擎 · Beta | 缺失 | 没有备用引擎、自动切回或试验开关。 |

## F · 连接与审阅

[Connect.tsx](../clients/src/Connect.tsx) · [Updates.tsx](../clients/src/Updates.tsx) · [client.ts](../clients/src/client.ts) · [layout.tsx](../clients/src/layout.tsx) · [windows-release.md](windows-release.md)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [F1](../prototype/requirements.md#L120) | 自托管与安装 | 部分 | 有自托管说明、Windows 安装包、内置 SSH 隧道和客户端更新。缺客户端远程安装及升级 Server 的向导。 |
| [F2](../prototype/requirements.md#L121) | 多入口配对 | 部分 | 支持自有 HTTPS、回环地址或 SSH 隧道配合一次性配对码。缺扫码与邀请链接。SSH 自动取码不在该版本。 |
| [F3](../prototype/requirements.md#L122) | 连接错误与重签 | 已接入 | 有连接错误分类、实例和协议校验、邀请过期、设备撤销、重新配对与引擎状态入口。 |
| [F4](../prototype/requirements.md#L123) | 跨端接续 | 部分 | 已有多设备同步、请求去重与设备撤销。窄屏共享 UI 可试，缺 Android 和 iOS 原生客户端。 |
| [F5](../prototype/requirements.md#L124) | 断线与补齐 | 已接入 | 普通私聊断线可暂存和重试，重连补齐工作、报告和待办。审批及工作指令需在线，未发附件不跨退出保留。 |
| [F6](../prototype/requirements.md#L125) | 外观与窄屏 | 部分 | 三套色系、明暗和响应式收栏已接入。设置中没有独立字号控制。 |
| [F7](../prototype/requirements.md#L126) | 审阅交接 | 原型专用 | 审阅打勾、笔记导出和单文件交接专供原型设计流程使用。 |
| [F8](../prototype/requirements.md#L127) | 展开整个右侧栏 | 已接入 | 整个右栏可展开、切页和还原，支持 Esc 返回和独立任务详情。 |

## G · 团队配置与协作

[Profiles.tsx](../clients/src/Profiles.tsx#L289) · [portraits.ts](../clients/src/portraits.ts) · [presets.ts](../clients/src/presets.ts) · [tools.ts](../server/src/work/tools.ts) · [model.ts](../server/src/work/model.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [G1](../prototype/requirements.md#L135) | 项目模板与自由组合 | 已接入 | 可选通用、专业、自由模板，编辑成员并查看协调者与成员的结构预览。 |
| [G2](../prototype/requirements.md#L136) | 成员关系与指令 | 部分 | 可设名称、职责、指令、模型与外观。缺任意协作关系编辑和完整启动指令预览。 |
| [G3](../prototype/requirements.md#L137) | 模板库 | 部分 | 可保存和复用创建时的团队草稿。缺把运行中的团队直接另存为模板。预设保存在本机。 |
| [G4](../prototype/requirements.md#L138) | 形象工坊 | 部分 | 六个预设、调色盘和运行时动态表情可用。缺独立配饰、五态试播、命名保存与形象库。详见上文。 |
| [G5](../prototype/requirements.md#L139) | 自动补人 | 部分 | Bot 能自主新建和复用 Worker、找已有 Bot。缺按需新增并去重复用常驻专业 Bot 的模型工具。 |
| [G6](../prototype/requirements.md#L140) | 成员感知 | 部分 | 能只填姓名并按需查成员、职责和工作。缺待分工或技能筛选、切到某位 Bot 视角看目录。 |
| [G7](../prototype/requirements.md#L141) | 三方评议 | 部分 | 有三方幕僚团的成员模板。缺评议阶段、只评不执行的约束和多引擎并行评议。 |
| [G8](../prototype/requirements.md#L142) | 提案迭代 | 缺失 | 没有逐条采纳、保留异议、版本重审及定稿派工。已有的报告返工针对执行任务。 |
| [G9](../prototype/requirements.md#L143) | 角色预设库 | 部分 | 支持按名称保存、更新、删除和复用多套职责指令。缺预设搜索和分类，个人预设不随设备同步。 |
| [G10](../prototype/requirements.md#L144) | 自由分工 | 已接入 | 可直接填职责指令或按任务创建 Worker，角色预设可选，一次性派工不会新增预设。 |
| [G11](../prototype/requirements.md#L145) | 全局负责人委派 | 已接入 | 全局助手可并行委派、跟进、暂停、追加要求、复用或隔离复核。自然语言判断由模型完成，歧义需要澄清。 |

## H · 项目接入与原生协作

[ProjectFiles.tsx](../clients/src/ProjectFiles.tsx) · [Preferences.tsx](../clients/src/Preferences.tsx) · [host.ts](../server/src/codex/host.ts) · [project-integration.md](project-integration.md)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [H1](../prototype/requirements.md#L153) | 接入已有项目 | 缺失 | 不能选择开发中的仓库，预检项目规则、工作区修改或在途会话。 |
| [H2](../prototype/requirements.md#L154) | 集成与移除 | 缺失 | 没有条件式规则入口的预览、增量写入与移除工具。 |
| [H3](../prototype/requirements.md#L155) | 原生 Agent 协作 | 缺失 | 没有发现和关联独立运行的原生 Agent、跨会话查询和回报接口。 |
| [H4](../prototype/requirements.md#L156) | 复用原生环境 | 部分 | 复用服务器 Codex 登录，支持刷新模型与额度。其他引擎和第三方插件授权没有统一检测。 |
| [H5](../prototype/requirements.md#L157) | 个人记忆单向继承 | 缺失 | 受管 Codex 会话启动时关闭原生记忆。缺按 Bot 单向继承、覆盖与恢复默认策略。 |
| [H6](../prototype/requirements.md#L158) | Skills 与插件 | 缺失 | 缺 Skills、插件的项目管理和成员加载界面。受管启动关闭配置里的插件。Worker 随身工具是外观设置。 |
| [H7](../prototype/requirements.md#L159) | 连接与系统服务 | 缺失 | 缺外部 MCP、网盘和系统服务管理。受管启动关闭配置里的外部 MCP，内部协作工具独立提供。 |

## I · 跨项目协作

[Preferences.tsx](../clients/src/Preferences.tsx#L458) · [Inspector.tsx](../clients/src/Inspector.tsx#L376) · [board.ts](../server/src/work/board.ts) · [service.ts](../server/src/work/service.ts#L154) · [team-awareness.md](team-awareness.md)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [I1](../prototype/requirements.md#L165) | 访问与加入 | 已接入 | 可选无权限、只读访问、访问并委派或加入项目，加入后有独立成员会话。 |
| [I2](../prototype/requirements.md#L166) | 跨项目进度 | 部分 | 能按项目或私人范围看已授权工作与报告，Bot 可查询任务。缺按审稿等业务主题筛选与简报汇总。 |
| [I3](../prototype/requirements.md#L167) | 项目消息订阅 | 部分 | 支持项目事件类别、唤醒及订阅。跨多个项目的订阅缺集中管理和来源总览。 |
| [I4](../prototype/requirements.md#L168) | 项目记忆与跟进 | 缺失 | 缺通过全局助手按需引用受权项目笔记与共享范围管理。 |
| [I5](../prototype/requirements.md#L169) | 自主协作对话 | 部分 | 已授权范围内可查任务、主动订阅、到时跟进。缺自主取得访问或加入、多项目持续汇总及按目标退订。 |
| [I6](../prototype/requirements.md#L170) | 人工干预 | 部分 | 人可更改订阅、撤销访问、停止或干预任务。缺跨项目自主决定的统一历史及跟进控制。 |
| [I7](../prototype/requirements.md#L171) | 协作策略 | 缺失 | 现有授权按助手与项目逐项选择。缺全局自主协作默认策略及项目级策略覆盖。 |

## J · 浏览器协作

[Rich.tsx](../clients/src/Rich.tsx) · [platform.ts](../clients/src/platform.ts) · [project-integration.md](project-integration.md)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [J1](../prototype/requirements.md#L177) | 网页访问 | 部分 | 链接经确认可用系统浏览器打开。缺右栏地址栏、前进后退、网页标签与页面状态保留。 |
| [J2](../prototype/requirements.md#L178) | 共享浏览器 | 缺失 | 缺受管共享浏览器、同屏操作与动作记录。 |
| [J3](../prototype/requirements.md#L179) | 接管与交还 | 缺失 | 缺人类接管、撤销旧命令、交还并继续操作。 |
| [J4](../prototype/requirements.md#L180) | 跨引擎接续 | 缺失 | 缺跨引擎或成员接续同一浏览器会话。 |

## K · 听写与附件

[Conversation.tsx](../clients/src/Conversation.tsx#L402) · [Attachments.tsx](../clients/src/Attachments.tsx) · [Board.tsx](../clients/src/Board.tsx) · [uploads.ts](../server/src/uploads.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [K1](../prototype/requirements.md#L186) | 语音草稿 | 缺失 | 没有录音、实时听写、暂停或转为可编辑草稿。 |
| [K2](../prototype/requirements.md#L187) | 转写中断 | 缺失 | 没有断线保留转写片段和重试流程。 |
| [K3](../prototype/requirements.md#L188) | 多文件附件 | 部分 | 私聊支持多选、粘贴、拖放、图片和文本预览及保存原件。其他格式能上传不代表有 Office 或 PDF 专项解析。 |
| [K4](../prototype/requirements.md#L189) | 共享板输入 | 缺失 | 共享板有文本和提及。缺听写与直接添加附件，允许关联报告。 |
| [K5](../prototype/requirements.md#L190) | 粘贴引用 | 部分 | 可粘贴截图和长文本。当前空草稿粘贴超过 1200 字符才转卡，能查看、复制和移除。缺原型的 900 字符或 12 行规则及转回正文。 |
| [K6](../prototype/requirements.md#L191) | 缓存清理 | 部分 | 可查全部或单个对话、按 30 天未取回筛选、保留与批量清理。缺项目汇总与可调天数。 |
| [K7](../prototype/requirements.md#L192) | 转为项目资料 | 缺失 | 可保留缓存和另存本机，缺把附件转为项目目录中独立资产的操作。 |

## L · 提问与消息排版

[Questions.tsx](../clients/src/Questions.tsx#L74) · [Rich.tsx](../clients/src/Rich.tsx) · [requests.ts](../server/src/work/requests.ts)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [L1](../prototype/requirements.md#L198) | 运行中提问 | 部分 | 支持同卡多题、每题选一个建议或填自定义回答。缺同题多选和分步返回。 |
| [L2](../prototype/requirements.md#L199) | 等待你的决定 | 部分 | 等待、稍后处理、明确引用及自由回答已接入。建议与补充共用一个答案值，不能分别保留。 |
| [L3](../prototype/requirements.md#L200) | 开放问题 | 部分 | 支持开放问题、显式目标和离线禁交。弹窗回答保存在组件内，关闭重开无法可靠恢复。 |
| [L4](../prototype/requirements.md#L201) | 科研分析与图表 | 部分 | 有 Markdown、GFM 表格、引用、链接。缺数学公式、交互图表及原始数据切换。 |
| [L5](../prototype/requirements.md#L202) | 代码与差异 | 部分 | 有代码块复制、GFM 任务清单与文件记录，缺专用差异对比和 Mermaid 渲染。 |

## M · 服务连接与语音

[Preferences.tsx](../clients/src/Preferences.tsx#L70) · [platform.ts](../clients/src/platform.ts) · [http.ts](../server/src/http.ts) · [v0.1-plan.md](v0.1-plan.md#L110)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [M1](../prototype/requirements.md#L208) | 服务器连接 | 缺失 | 已有 BotMeld 配对设置。缺 OneDrive 等外部服务授权、连接检测和目录选择。 |
| [M2](../prototype/requirements.md#L209) | 豆包流式识别 | 缺失 | 未接豆包流式识别配置、服务凭据和连接测试。 |
| [M3](../prototype/requirements.md#L210) | 动态热词 | 缺失 | 未接全局、项目热词及成员和文件名动态词表。 |
| [M4](../prototype/requirements.md#L211) | 原生轻整理 | 缺失 | 未接语音服务的原生轻整理和定稿流程。 |
| [M5](../prototype/requirements.md#L212) | 应用授权与范围 | 缺失 | 缺应用级 GitHub 等授权、范围、停用和重授权。发布更新所用 GitHub Releases 与此独立。 |

## N · 服务扩展

[Navigation.tsx](../clients/src/Navigation.tsx) · [Preferences.tsx](../clients/src/Preferences.tsx) · [tools.ts](../server/src/work/tools.ts) · [http.ts](../server/src/http.ts) · [project-integration.md](project-integration.md#L133)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [N1](../prototype/requirements.md#L218) | 通过对话添加服务 | 缺失 | Bot 没有将对话里的监控需求转为配置卡并注册服务的工具。 |
| [N2](../prototype/requirements.md#L219) | 服务目录与模板 | 缺失 | 缺可扩展服务目录、连接模板与默认提供方选择。 |
| [N3](../prototype/requirements.md#L220) | 按描述生成表单 | 缺失 | 缺解析服务描述、生成配置表单并校验适配器的机制。 |
| [N4](../prototype/requirements.md#L221) | 状态概览 | 缺失 | 缺站点、主机、GPU 指标及异常与过期状态详情。 |

## O · 工作台布局与设置

[Navigation.tsx](../clients/src/Navigation.tsx#L248) · [Inspector.tsx](../clients/src/Inspector.tsx) · [layout.tsx](../clients/src/layout.tsx) · [index.tsx](../clients/src/index.tsx)

| 原型项 | 功能 | 状态 | 正式版表现与缺口 |
| --- | --- | --- | --- |
| [O1](../prototype/requirements.md#L227) | 置顶监控 | 缺失 | 左下角缺关注卡片、详情、置顶和取消置顶。没有可在设置中重新打开的开关。 |
| [O2](../prototype/requirements.md#L228) | 分层设置 | 部分 | 成员、项目、全局设置已有分层。成员记忆策略、插件加载与系统服务设置仍缺。 |
| [O3](../prototype/requirements.md#L229) | 桌面分栏 | 已接入 | 左右可拖、吸附、点击还原和双击重置，右栏可展开。有桌面回归覆盖。 |

## 104 项之外的补充检查

- **两个工作面板与独立对话**　[对话页](../clients/src/Conversation.tsx)、[面板范围](../clients/src/PanelScope.tsx)和[导航](../clients/src/useNavigation.ts)共用同一份工作和请求状态。入口头像、项目名、切换成员、独立对话批量整理、隐藏与归档、按本轮明确意图检索及交接已有正式路径。检索走授权和原文词组，不能假定能语义搜遍所有历史。阅读位置和返回历史只保留在当前运行期间。
- **设备操作**　[设备能力](../server/src/capabilities.ts)与[操作回执](../server/src/device-actions.ts)有服务端实现和[模拟设备测试](../server/test/device-actions.test.ts)。共享客户端声明了操作路由，尚缺对应的能力注册、偏好管理和设备执行流程。Windows 目前能显示通知、保存文件和打开链接，不能由 Bot 直接代设手机系统闹钟。
- **需要单独看体验的地方**　主题、宠物、关系图和左右拖动均有正式实现。源码对照和流程测试不能证明动效、触控、图形性能、系统缩放与原型逐像素一致。

## 本轮核验

从发布标签单独提取客户端和 Server，使用本地依赖、临时工作区和隔离账户数据。未触碰线上业务数据。以下测试只衡量覆盖到的路径，不作为 104 项逐条手工验收。

| 验证 | 结果 |
| --- | --- |
| Server 类型检查与测试 | 148 项通过，含委派、版本、请求路由、授权、恢复和独立会话。使用测试引擎 |
| 客户端构建与单元测试 | 构建通过，19 项通过。环境缺少 PowerShell，跳过 1 项独立 SSH 启动脚本测试 |
| Linux Electron 端到端 | [主流程](../clients/test/ui.e2e.ts)、[工作流程](../clients/test/flows.e2e.ts)、[独立对话](../clients/test/quick.e2e.ts)、[导航](../clients/test/navigation.e2e.ts)共 11 项通过。配对隔离的真实 Server，使用协议测试引擎 |
| 额外的临时界面检查 | 打开左栏和全局设置核对监控入口。打开成员设置检查六个形象，选择狐狸、更改颜色、保存并重新打开，确认种类和颜色保留。此检查未加入正式回归，避免将缺少功能固化为要求 |
| 本机 Codex 检查 | 只核对握手、已登录、模型列表及额度返回。没有发起真实推理。[2026-12-17 的联调记录](server-work.md#联调记录)另有真实双 Worker 工作中连续对话、结果唤醒和多级提问的证据 |
| 本轮未验证 | 用户机器上的 Windows 安装包、实际桌面通知送达、Android 和 iOS 真机、外部服务可用性。未重新部署或发布 |
