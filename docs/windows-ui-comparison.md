# Windows 工作台布局参考

2026-12-16 · [产品速览](../README.md) · Windows 客户端布局讨论稿

## BotMeld 左栏

左栏分为 **Global Bot** 和 **Project** 两个区域。日常提醒按助手找，项目工作先找项目，再找成员。

- **Global Bot** 参考 OpenMausBot 的联系人列表，显示头像、名称、最近消息和未读提示。论文和财经助手各自保留对话。
- **Project** 展开后列出项目里的常驻 Bot。Coordinator 排在首位，其他常驻 Bot 与它同级，均可直接打开。这里借鉴 T3 Code 的项目折叠交互，把下一层换成长期成员。
- **Worker** 跟在对应 Bot 下，沿用 Agentix 的展示规则。置顶的持续显示，未置顶的有问题等你回答时临时出现，回答后收起。已置顶的只更新原行。收起不会结束会话，也不影响其他成员联系和复用它。

**草图中待验证的交互。** 点击项目行只展开或收起，保持当前对话。若收起 Bob 或整个项目，把「待回复」提示移到最近可见的上级。普通未读和待回复分别显示。可从 Bot 对话查看全部 Worker。临时 Chat 暂放在两区上方，作为单独操作。

三个界面都把聊天留在显眼位置。最影响日常操作的区别是**你切换工作时，左边找什么；你留在当前对话时，旁边能看到什么**。

## 工作台交互定稿

| 操作 | 入口与行为 |
| --- | --- |
| 找成员 | 成员页上方的工位直接进入对话，下方的组织图用于调整关系，协作图用于查看实际派工和消息。团队标题旁邀请助手、管理分工。在共享板发起评议和设置订阅，从总览管理目标、关联外部会话。 |
| 看提醒 | 全局助手的时间与未读数上下排列。项目成员使用固定的角色、待处理圆点、展开箭头位置。无提示时保留位置，选中态不改变尺寸。 |
| 管理监控 | 左栏底部固定关注的状态，可折叠、点开详情或取消置顶。弹窗标题留在圆角框内，长内容单独滚动，模型和全局设置的操作区保持可见。 |
| 找时间 | 新事件写入发生时间，按本地日期显示。协作图的时间来自派工或原消息，已读和完成时间另见消息回执。旧笔记没有时间就标明未知。 |

### 桌面分栏

核对了[官方 Linux 版说明](https://learn.chatgpt.com/docs/linux/linux-app)及[发行包索引](https://persistent.oaistatic.com/codex-app-prod/linux/deb/dists/stable/main/binary-amd64/Packages)中 26.1212.42035 的桌面 UI 资源。静态检查覆盖侧栏、工作区分隔线和尺寸计算。该版本的左栏默认 260、正常范围 240–520，收起判断使用最小宽度的一半。工作区使用拖动开始时的宽度，支持指针越过可显示的分栏范围，按 320 的一半判断面板隐藏或铺满。常规模式给另一栏保留 352，统一模式保留 320。未实测 Windows 版，不能据此推断所有版本和平台都相同。

BotMeld 保留左栏默认 264 像素。右栏至少 320，对话区至少 352。到达可读边界后继续跟踪指针，左栏小于 120 或右栏小于 160 时收起。对话区剩余不足 160 时右栏铺满左栏之外的空间。拖动仅影响本栏和对话区。返回分栏多留 12 像素防止抖动，吸附动画为 170 毫秒，减少动态效果时直接切换。这些动效参数由原型选定。普通宽度本地记忆，吸附不覆盖原宽。

### 对照与复用

| 固定快照 | 参考点与成本 |
| --- | --- |
| OpenMausBot | 主参考。BotSettingsDialog、TeamCanvas 和 ChatView 将设置、成员点击、消息时间放在对应对象附近。借用交互即可。SidebarResizeHandle 的头像模式不覆盖双分栏吸附。 |
| T3 Code | SidebarChrome 固定底部区域，ui/sidebar 将拖动位置与可显示宽度分开，SidebarThreadRow 有状态优先级。DiffPanel 在明细中用时间标签。沿用规则，单文件原型自行处理双栏联动和键盘。 |
| Agentix | ThreadsView 把未读提示与置顶成员绑定，Models 按是否跨日区分时间，PaneOverviewView 区分成员和归档。SwiftUI 视图依赖原生平台，借用布局和格式规则。 |

## 共享板变更如何传到下游

多级派工主参考 [T3 Code 的子线程停止遍历](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/ThreadManagementService.ts#L2135-L2205)。它按执行关系定位子线程并去重，直接移植需要完整运行时。BotMeld 按任务保留来源版本，避免停止同一 Worker 的其他任务。[Agentix 的父子分组](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L1739-L1747)适合导航。[OpenMausBot 派工](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/board/dispatcher.ts#L144-L159)可借鉴领取时核对成员状态的原则。上述代码没有提供共享板版本更正的完整实现。

原型按项目内只追加的消息位置、上级任务和前置依赖追踪显式派工。来源消息变更后，执行人、委派人、审阅人、原接收者和统筹者分别接收通知，同一成员只计一次。已完成的产物保留历史依据，待复核期间不能解锁下游。原型用执行轮次和来源版本检查模拟迟到结果。正式服务需持久保存消息 ID、版本、任务与执行编号，派工、重新领取、提交和验收时检查有效性。离线成员恢复时优先补齐变更，未确认的中断要保留待核对状态。

## 输入框与右侧面板

聊天输入框从一行开始。手动换行、粘贴、自动折行和恢复草稿都跟随内容高度，最多八行或视口高度的 30%，取较小者。项目共享板从两行开始。对话中 Shift+Enter 换行，Enter 发送，输入法确认候选字时保留草稿。

右栏将导航、整栏展开和关闭按钮合在同一行。展开时覆盖对话区，保留左侧导航。切换标签保持展开，Esc 还原。任务看板在总览和共享板中保留独立入口。总览用分隔线区分内容。文件视图将打开的文件、原文切换和引用操作放在一行，底部显示路径和来源，预览使用中间全部空间。网页仍在沙箱内。窄屏右栏覆盖会话和输入区。

| 参考项目 | 对照与取舍 |
|---|---|
| [Agentix 输入区](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/Web/app.css#L2179) | 输入框主参考。内容自然增高，八行后滚动。沿用高度原则，原型保留 textarea，免去移植整套可编辑区域与悬浮键盘逻辑。 |
| [T3 Code 编辑器](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/ComposerPromptEditorTiptap.tsx#L1503) · [右栏标签](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/RightPanelTabs.tsx#L1905) | 右栏主参考。[最大化状态](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/RightPanelTabs.tsx#L1709)由父面板处理，可滚动标签与剩余空间中的内容分开。借鉴布局，暂不引入整个富文本编辑器或多面板管理系统。 |
| [OpenMausBot 输入区](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/MentionTextarea.tsx#L67) · [文件预览](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/FilePreviewPanel.tsx#L153) | 宽度变化时重测行高，手机上预览铺满。仅在浏览器不支持内容自适应时用脚本测量，避免重复计算。 |

以上为本地固定版本的代码对照。BotMeld 的具体尺寸以离线原型实测为准。

## 消息纠错、引用与回执

**常驻 Bot 私聊**优先采用 [OpenMausBot 的分段气泡](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/ConversationalReply.tsx)。左右按发送者区分，引用和已读仍指向原消息。输入区只负责发消息，发送键保持原义。后台执行、原生引擎忙碌都不弹出排队或中断选择。点顶栏成员名可暂停或停止。查看执行和干预的入口见[会话分工](team-awareness.md#日常找-bot细节找-worker)。

| 本地参考 | 借鉴与限制 |
|---|---|
| [Agentix 主按钮](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/Web/composer.js#L986-L1018) · [共享板投递](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L615-L693) | Worker、临时 Chat 主按钮和共享板主参考。两者输入就绪时发送，空输入且工作中显示停止。Bot 私聊使用下述常驻发送键。沿用频道序号、订阅和点名规则。其投递进度只说明批次已交付，逐条已读和撤回需要另外实现。 |
| [OpenMausBot 引用](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/ReplyQuote.tsx#L9-L51) · [消息菜单](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/message-menu.tsx#L111-L115) | 引用主参考。作者、摘要、取消与原文跳转独立于草稿。原项目编辑受忙闲状态约束。原型复用交互规则，省去 React 状态和消息存储依赖。 |
| [T3 Code 排队与中断](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/ChatView.tsx#L632-L688) · [回退能力](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/ChatView.tsx#L1675-L1679) | 私聊更正主参考。排队、打断和回退分开处理。检查点回退依赖引擎支持，跨多成员移植成本高，原型只中断关联的响应并保留已生成内容。 |

这三处实现都没有给出多成员已读后可以可靠撤销所有副作用的证据。BotMeld 以失效标记处理共享板撤回。未读成员跳过原消息，已读成员收到失效提示，后续引用不再带出旧正文。已完成的报告及外部操作仍需单独核对。原型使用只追加列表的位置作引用，正式服务应按稳定消息 ID 和版本检查投递、重试、重连和引用。

[Agentix 分栏](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/SwarmPane.swift#L83)会给左栏预留空间，原生分隔条需要平台支持。[OpenMausBot 浏览器](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/BrowserPanel.tsx#L329)在浏览器面板内管理最大化和 Esc，直接移植会将展开逻辑绑定到某一种内容。BotMeld 使用一个共享状态，缩放时保留当前文档。

## 同一件事，三种走法

假设昨天让 Alice 协调实验、Bob 分析数据、Clara 整理文献。今天想确认异常样本怎么处理，顺便查看报告。

| 你想做的事 | Agentix | T3 Code | OpenMausBot |
|---|---|---|---|
| 接着昨天的工作 | 找协调会话，打开对应团队总览 | 找项目下的工作线程，或从进行中列表进入 | 找熟悉的 Bot 或群聊，再看相关任务 |
| 发现有人等你决定 | 未置顶的 Worker 提问时临时出现在协调者下面，回答后退出临时列表 | 从需要处理的线程状态、子任务或审批记录进入 | 从未读、会话预览和聊天内的操作卡进入 |
| 保留主对话，同时问 Bob | 在旁边打开 Bob 的会话 | 若 Bob 对应关联线程，可打开侧边线程。能否发言还取决于线程类型 | 直接切换到 Bob 最自然，也有群聊、分支对话和辅助面板 |
| 核对报告或代码 | 从团队成果进入文件，宽度足够时还能保留成员对话或共享板 | 从线程打开文件、差异、终端等，适合交叉检查 | 可在对话旁预览文件，或按需打开电脑面板 |
| 转去查看每日论文和财经提醒 | 适合把常用会话置顶，频繁活动的 Worker 也会占据列表 | 需要从线程名称、项目和状态辨认工作 | 按助手头像、名称、最后消息找人，定时任务另有入口 |

## Agentix · 让主对话留在原位

**最值得研究的是“谁需要我”如何出现在眼前。** 侧栏组织置顶、自定义分组、最近和归档会话。Worker 常驻与否可以由用户决定。未置顶 Worker 有待答问题时会临时出现在协调者下方，处理完就退回团队总览。这能让人及时介入，同时避免每次派工都永久增加一行。

Mac 宽屏下，左边是会话，中心是当前聊天。右侧总览按需呈现待处理事项、成员关系、进度、成员列表、共享板入口和成果。右侧能切换到某个成员的独立会话。详情区域宽度达到 1,140 pt 且已打开成员或共享板时，还能在旁边打开文件或网页。这个数字是上游三个内容栏最小宽度之和，不含左侧导航。详情区域小于 760 pt 时，右面板覆盖对话。

**代价。** 团队总览、共享板和成员对话要切换，普通笔记本上未必能同时保留全部上下文。主入口跟协调会话绑定，多个平级常驻成员共同参与一个项目时，归属关系还需另外表达。

证据见 [Mac 窗口结构](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/SwarmApp.swift#L1527-L1536)、[提问成员浮出](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/ThreadsView.swift#L183-L226)、[总览顺序](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/PaneOverviewView.swift#L149-L179)、[成员与共享板切换](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/SwarmPane.swift#L905-L927)、[宽度规则](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/SwarmPane.swift#L85-L108)和[三栏最小宽度](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/SwarmApp.swift#L644-L650)。

## T3 Code · 让当前工作的依据留在手边

**最有价值的是从对话直接检查结果。** [上游桌面原图](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/marketing/src/assets/app-desktop.webp)里，左边用项目、标题、分支、状态识别线程，中心显示工作记录和子任务，右边显示工作目录、分支、提交和四个子任务。侧栏有不同组织模式，文件夹模式下不会再重复显示进行中分区。

右侧的线程详情卡和可打开的工具面板承担不同用途。前者给出当前工作概况，后者能显示差异、文件、终端、预览、子 Agent 或关联对话。审查实验脚本时能在聊天旁边对照改动。

**代价。** 当你只想找到负责每周论文的助手，项目名、分支、运行状态和相似的线程名会分散注意力。线程之间的委派关系也无法完整表达一个长期团队的成员关系。

证据见 [侧栏模式](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/Sidebar.tsx#L507-L514)、[线程详情](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/chat/ThreadDetailsPanel.tsx#L265-L326)、[右侧面板类型](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/chat/RightPanelSurfaceContent.tsx#L112-L338)和[可折叠的执行记录](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/web/src/components/chat/TimelineWorkGroupRows.tsx#L535-L550)。

## OpenMausBot · 让长期助手容易找到

**最顺手的是知道找谁、但记不住任务名的时候。** [上游聊天原图](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/docs/screenshots/hero.png)以头像、名字、最后一条消息和时间呈现聊天。顶部显示当前 Bot、模型和新任务入口，底部是一行输入框。侧栏还支持展开任务和文件夹。它有[电脑侧栏](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/docs/screenshots/docs-computer-panel.png)、文件预览和[头像窄栏](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/docs/screenshots/agent-roster-avatar-only.png)，定时任务也有[独立视图](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/docs/screenshots/tasks-routines.png)。

**代价。** 用户若只记得「上周那个项目」，数据分析和文献综述又分别交给不同 Bot，就需要先回忆负责者或找到对应群聊。头像窄栏更省地方，同时牺牲了直接读到最近消息的便利。

证据见 [设计原则](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/DESIGN.md#L18-L29)、[Bot 下的任务分组](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/components/Sidebar.tsx#L460-L489)、[侧栏收窄条件](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/App.tsx#L237-L269)和[主内容与附加面板](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/App.tsx#L539-L592)。

## 复用范围

三家的视图代码分别依赖现有平台和状态模型。Windows 原生界面可以沿用上述交互规则。项目下多位常驻 Bot 的层级、Worker 与 Bot 的对应关系，以及跨层提示需要由 BotMeld 实现。

**核对范围。** 使用本地固定快照。查看了 T3 Code 和 OpenMausBot 上游桌面截图，并在本地浏览器渲染了 Agentix 仓库[自带演示](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/Web/app.js#L7030-L7056)。Agentix 仅聊天区域经过渲染，完整宽屏布局依据 Mac Catalyst 与 SwiftUI 源码。没有在 Windows 上安装或启动三款完整应用。
