# BotMeld V6 桌面与移动端全端视觉与交互设计交接稿（交付 Codex · React 客户端同步基线）

> 作者：Antigravity | 日期：2026-12-18  
> 依据：[docs/conversation-navigation.md](../docs/conversation-navigation.md)、[docs/windows-design-brief.md](../docs/windows-design-brief.md)、[prototype/README.md](../prototype/README.md)、[prototype/requirements.md](../prototype/requirements.md)、[UI_DESIGN_SPEC.md](./UI_DESIGN_SPEC.md)、[HANDOFF_CODEX_UI_V2.md](./HANDOFF_CODEX_UI_V2.md)，以及对当前唯一真相源原型 [prototype/BotMeld.html](../prototype/BotMeld.html) 在 `320 / 375 / 390 / 430 / 768 / 1280 / 1440 / 1920` 八档宽度 × 三套配色 × 明暗双模式下的逐屏实机审计与打磨。  
> 原型基线校验和（SHA-256）：`32f724867a1d8b6d5b98b396393a5393f04de9d0959363231b7b28d47b8674ff`  
> 开发边界：本轮仅修改 [prototype/BotMeld.html](../prototype/BotMeld.html) 与 `antigravity/` 文档，**未触动 `clients/` 与 `server/` 任何源码**。

---

## 一、本轮核心设计目标与视觉调整总览

本轮围绕「**自然轻盈的即时通讯体验 × 有生命力的常驻宠物工作空间 × 清晰克制的专业 Agent 工作台**」三重气质，对 Codex 新落地的桌面顶部、手机三页架构、双工作面板与独立对话体系进行了系统级视觉重塑，彻底消除「功能验证期后台感」与多处窄屏/中屏重叠裁切。

### 1.1 桌面与跨端对话顶栏（`chatHeading()` `L13848` · CSS `L8946–L9230`）
- **常驻 Bot 居中宠物舞台（`.pet-head` / `.bot-face`）**：
  - 宠物头像置于 `50×50px` 柔和主题色径向光晕舞台（`.pet-stage`，读取 `petOf(o).color` 注入 `--pet-hue`）；工作中外缘轻现 `2s` 柔和呼吸环（`.is-busy`），断线时低饱和提示（`.is-offline`）。
  - **可发现性优化**：悬停 `.bot-face` 时背景泛起微纸感圆角卡片、宠物轻浮 `translateY(-1.5px) scale(1.04)`、名字旁浮现轻巧 `›` 引导符；当右侧「工作」栏或移动端工作面板打开时，`.bot-face.is-open` 保持淡主色高亮描边（由 `side()` 与 `drawSheet()` 实时同步）。
  - **彻底修复 `#botSignal` 错位与平板 `768px` 重叠 Bug**：废除原先 `position: absolute; right: 90px/48px` 的浮动定位（其在 `768px` 会直接压住设置按钮），将 `#botSignal` 纳入 `.identity-sub`，与项目入口胶囊（`.project-route`）水平并排成一体化语义副行（如 `📁 睡眠与记忆 ›` + `• 等你回复`）。
  - **零重复提示原则**：展开态已有 `#botSignal` 语义胶囊时，隐藏宠物头顶的重复琥珀点；仅在手机压缩顶栏（`.pet-head.compact`，此时 `#botSignal` 隐藏）才在 `30px` 宠物右上角亮起 `7.5px` 琥珀微点。
- **Worker 专业执行顶栏（`.worker-head`）**：
  - 收拢为 `54px` 单行 Codex 工程风顶栏：左置 `28px` 黏黏球头像 + 粗体名 + 等宽微标签 `Worker`（`.worker-head-pill`），去除原先叠在名字下方的小字与多余底渐隐，与下方 `.work-context` 工作范围条无缝衔接。
- **独立对话编辑风顶栏（`.quick-head`）**：
  - 居中呈现话题标题（置顶带琥珀图钉）+ 轻圆角模型切换胶囊（`.quick-model`，带主色圆点 + `Codex · GPT · 默认 ▾`）；同时修复 `.chat-flow .work-meta` 中 `Codex09:06` 粘连问题，并将独立对话输入框占位符改为自然的 `继续讨论这个话题…`。

### 1.2 移动端三页原生应用重构（`phoneHome()` `L13693` · `phoneRow()` `L13672`）
- **顶部工具栏（`.home-top`）**：采用 `26px` 紧字距大标题 + 毛玻璃半透吸顶底；「小眼睛」升级为带文字与明确开关态的微胶囊（`.eye-switch.is-on` 淡主色「👁 独立」 / `.is-off` 虚线静灰「🙈 已隐」）；右侧搜索与新建采用统一 `38×38px` 轻圆形按钮。
- **收件箱瘦身（`.inbox-line`）**：压缩为 `44px` 轻量分诊条（有待办时淡琥珀暖底 + 暖色图标匣 + 计数胶囊 + `待你决定与提醒`；无待办时回归极静中性条），不再抢占首屏主体空间。
- **三类会话一眼可辨（`.phone-contact`）**：
  - **项目 Bot**：`44px` 完整宠物头像 + 名字右侧内嵌轻量项目微标签（`.phone-tag.is-proj`，如 `睡眠与记忆`），把整条第二行完全还给最新消息正文预览；
  - **全局 Bot**：`44px` 完整宠物头像 + 纯净姓名 + 完整预览，呈现长期私人伙伴感；
  - **独立对话**：`44×44px` 圆角方章图标（`.quick-icon`，`border-radius: 14px`，置顶转暖琥珀）区别于圆形宠物头像 + 引擎微标签（`.phone-tag.is-quick`，如 `Codex`）+ 左滑露出带图标的 `归档 / 删除` 双操作；
  - **兼容稀疏与密集列表**：`68px` 舒适行高 + `0.5px` 内缩分割线（`left: 62px`，末行隐藏），实测 3 位助手与 16+ 位助手均节奏舒朗、不拥挤、不空洞。
- **均衡三页底栏 + 悬浮新建独立对话 FAB（`.home-bottom` / `.phone-new`）**：
  - 底部三主导航（`消息 / 项目 / 我的`）采用严格等宽 `repeat(3, minmax(0, 1fr))` 磨砂底栏 + 选中图标胶囊底色（`.nav-pill-ico`），彻底消除切换页签时的横向位移与触控粘滞悬停态；
  - 快速新建独立对话按钮（`.phone-new`）改为定位在底栏右上方的 `52×52px` 悬浮圆钮（`right: 16px; bottom: calc(100% + 14px)`），在消息页滚动区底部留出 `86px` 避让高度，确保长列表末项不被遮挡。
- **「项目」页与「我的」页**：
  - `项目` 页：升级为圆角项目卡片（`.home-project`），呈现独立图标匣、统筹者与常驻人数、**清晰无遮挡的常驻 Bot 迷你头像列（`.hp-avatars`）**与待处理徽标；
  - `我的` 页：顶部品牌身份卡（`.home-mark`）集成在线状态与三色系快捷圆点（`themeStrip(false)`，避免与右上角明暗按钮重复 `switchMode`），下方按「内容与整理 / 工作台与偏好 / 协作与审阅」三组原生圆角卡片组织。

### 1.3 移动端对话页、压缩顶栏与输入区（CSS `L9565–L9615` / `L10605–L10680`）
- **展开 ↔ 压缩丝滑形态**：聚焦输入或上翻阅读时，`.pet-head.compact` 收敛为 `50px` 毛玻璃单行栏（`28px` 宠物 + 姓名 + 紧凑项目胶囊 + 仅在压缩态出现的宠物角标琥珀点），零布局跳动。
- **输入区单行铁律（`320px` 零换行）**：收紧移动端工具栏为 `flex-wrap: nowrap`，为引擎胶囊新增微型额度色点 `.engine-qdot`（绿/琥珀/红/灰），按容器宽度分四档优雅降级：
  - `> 635px`：`Claude Code · Sonnet` + 额度环 + `84%`
  - `469–635px`：`Claude Code` + 额度环 + `84%`
  - `361–468px`：`• Claude 84%`
  - `≤ 360px`（含 `320px`）：`• 84%`，实测 `320 / 375 / 390 / 430` 四档宽度全部单行齐平（`wrapped: false, overflow: false`）。

### 1.4 双工作面板重塑（`botWork()` `L13773` · `overview()` `L18186` · `memberRail()` `L13757`）
- **Bot 工作面板（桌面右栏「工作」& 手机半屏/全屏 `#botSheet`）**：
  - 顶部活体状态横幅：桌面端 `.work-bot-banner` 合并展示头像 + 实时状态胶囊（`2 项等你决定` / `跟进 N 项任务` / `待命中`）+ 右置紧凑项目胶囊；移动端 `.sheet-title` 呈现副标题实时计数 + 圆形设置/关闭钮。
  - **等你决定（优先层）**：直接呈现真实 Worker 黏黏球头像（`28px`）+ `提问 / 申请写入` 语义微标 + 来源时间，点击直达处理。
  - **委派的 Worker & 快捷入口**：替代原先裸文本堆叠，统一为 `.work-card-list` 与 `.work-shortcuts` 哑光圆角分组卡 + `0.5px` 内缩分割线；半屏底部 `.all-work` 升级为柔和主色展开胶囊。
- **Project 工作面板（桌面右栏「总览」& 手机全屏 `aside.phone-project`）**：
  - **修复桌面右栏 6 页签裁切 Bug**：优化 `.inspector` 顶栏间距与字号（`12px`, `padding: 0 4.5px`, 右侧 3 图标 `25×25px`），实测在 `1280 / 1440 / 1920` 下 `工作 / 总览 / 共享板 / 成员 / 文件 / 记忆` 六个页签全部完整显示（`clipped: false`）。
  - **手机项目顶栏与常驻 Bot 团队条（`.phone-project-top` / `.phone-roster-wrap`）**：顶栏副标题实时展示「N 位常驻 · M 项待处理」；常驻成员装入柔和圆角托盘，当前成员以微浮白卡高亮，「全部成员」置于同尺寸 `40px` 虚线圆槽中实现像素级基线对齐。
  - **项目概览信息层次**：顶部增加一行轻量 `.proj-pulse` 脉搏芯片（待处理 / 进行中 / 在途任务）；待处理接入真实 Worker 头像；项目成果、最近动态、项目与外部协作全部统一为 `15px` 圆角柔和分组卡。

### 1.5 独立对话全链路视觉升级（`quickHistory()` / `quickMenu()` / `handoffPicker()` / `quickLink()`）
- 桌面左栏 `.quick-nav-group` 增加细左引导轨，`eye-switch` 明确着色表达显隐态；
- Bot 对话中的独立对话来源引用（`quickLink()`）升级为柔和圆角引用卡片（`.chat-source`，含图标匣、话题名、时间与箭头；已删除呈虚线静默胶囊）；
- 历史记录与批量整理弹窗、管理菜单、交接目标选择器（按「项目助手 / 全局助手」分组）、项目成员快切器（`memberPicker()`）全部统一为 `.quick-history-card` / `.rich-row` 卡片语法；归档撤销 `#toast` 升级为悬浮胶囊 + 内嵌圆角「撤销」按钮。

---

## 二、布局原则与信息架构规则

1. **视觉重心守恒**：桌面三栏下，中间对话区底色恒为最高明度 `--bm-paper`，正文阅读列限宽居中（Bot IM `650px` / Worker `760px`），超宽屏（`1920px`）保持舒适居中不拉成通栏。
2. **身份与工作分离**：顶栏只放「我正在和谁聊 + 她属于哪个项目 + 当前活体状态」，引擎/模型与额度下沉到输入区（独立对话保留在顶栏）；点头像进入个人工作面板，点项目名进入项目工作面板，不意外改变当前发言对象。
3. **单一提醒原则**：同一状态不在同一视口内重复叠标（如展开顶栏不叠加头像角标，仅在压缩顶栏无 `#botSignal` 时亮起单点；列表行只用 1 枚琥珀数字或 1 颗未读圆点）。
4. **触控悬停隔离**：所有移动端可见控件的悬停底色必须包裹在 `@media (hover: hover)` 内，防止 iOS/Android 点击后残留灰色粘滞底色。

---

## 三、响应式规则矩阵（`320px` – `1920px`）

| 断点 / 视口 | 布局形态 | 顶栏策略 | 输入区策略（`@container`） | 工作面板与导航 |
| --- | --- | --- | --- | --- |
| **`≥ 1280px`** (`1280 / 1440 / 1920`) | 三栏可拖拽分栏（左 `264px` / 中 `1fr` / 右 `306–352px`） | 居中 `50px` 宠物舞台 + 项目胶囊 + 行内 `#botSignal` | 完整引擎名 + 模型名 + 额度环 + `%` | 右栏 6 页签全显零裁切；点头像切「工作」，点项目切「总览」 |
| **`1080–1279px`** | 三栏自适应（保底对话区 `352px`） | 同上，`.identity` 最大 `min(440px, 52vw)` | 容器 `≤ 635px` 自动隐藏模型名保留引擎与 `%` | 拖拽越过吸附阈值自动收起/铺满 |
| **`760–1079px`** (`768px` 平板) | 两栏（左栏常驻 + 对话主区，右栏抽屉覆盖） | 同居中宠物舞台，行内 `#botSignal` 绝不与右侧按钮重叠 | 同上（单行不换行） | 右栏点击抽屉展开并记忆页签 |
| **`375–759px`** (`375 / 390 / 430` 手机) | 单页聚焦：底栏三页首页 ↔ 全屏对话 | 展开态 `82px` 居中宠物；聚焦/上翻压缩为 `50px` 毛玻璃单行 | `flex-wrap: nowrap`，显示 `• Claude 84%` | 点头像开半屏/全屏 `#botSheet`；点项目进全屏 `aside.phone-project`；长按项目名快切成员 |
| **`320–360px`** (`320px` 超窄屏) | 同手机单页，收紧外边距至 `12px` | 保持居中，项目胶囊自动截断 | 隐藏引擎短名，保留 `• 84%` 色点 + 百分比，发送钮单行不折行 | FAB 缩至 `48×48px`，全屏零横向溢出 |

---

## 四、关键尺寸、排版与色彩令牌规范

| 元素 / 组件 | 桌面端基准 | 移动端基准 | 圆角 / 线框规范 |
| --- | --- | --- | --- |
| 常驻 Bot 顶栏头像 / 舞台 | `46px` / `50px` 径向光晕 | 展开 `43px` / 压缩 `28px` | 圆形舞台；外层按钮 `18px`（压缩 `999px`） |
| Worker 顶栏头像 / 高度 | `28px` / `54px` 单行 | `28px` / `54px` 单行 | `Worker` 标签 `6px` 圆角，等宽 `10.5px` |
| 手机首页会话行 | — | 行高 `≥ 68px`，头像 `44px`，独立方章 `44px` | 独立方章 `14px`；内缩分割线 `0.5px` (`left: 62px`) |
| 手机底部导航 / FAB | — | 三等分栏高 `≥ 48px` + `safe-area-bottom`；FAB `52px` (`320px` 为 `48px`) | 选中图标胶囊 `46×28px / 999px`；FAB `50%` |
| 手机半屏工作面板 | — | `min(64dvh, 580px)` → 全屏 `100%` | 半屏顶角 `24px 24px 0 0`；全屏 `0` + `safe-area-top` |
| 分组卡片（工作面板 / 项目总览 / 我的 / 弹窗） | 内边距 `10–12px` | 同左，触控行高 `≥ 46–52px` | 外卡 `15–17px`；内部项间 `0.5px` 内缩分割线 |
| 六套主题与暗色隔离 | 严格保持 6 套原有 `--bm-accent` / `--bm-paper` | 同左 | **严禁使用裸 `.dark`**，一律限定 `body.dark`；数字/时间统一 `tabular-nums` |

---

## 五、动效与手势规范

- **顶栏压缩与宠物舞台**：头像尺寸、舞台缩放与顶栏高度使用 `220ms cubic-bezier(0.2, 0.9, 0.2, 1)`；工作中宠物外环 `bm-head-ring` `2s ease-in-out infinite`。
- **手机半屏抽屉（`#botSheet`）**：入场 `work-up` `210ms`；高度展开/收起 `240ms`；拖拽仅绑定在 `.grip` 与 `.sheet-title`（`touch-action: none`），避免与内部 `.work-body` 滚动冲突；位移超过 `42px` 吸附切换 `half ↔ full ↔ closed`。
- **独立对话左滑手势（`.swipe-row`）**：水平位移 `> 36px` 展开 `134px` 双操作区（`归档 / 删除`）并淡出底部分割线；长滑超过行宽 `60%` 直接触发归档并弹出带「撤销」胶囊的 `#toast`；长按 `470ms`（桌面右键）呼出管理菜单。
- **减弱动态效果（`prefers-reduced-motion: reduce`）**：统一关闭 `#botSheet *`、`.swipe-row`、`.conversation-head *`、`.home-bottom .phone-new` 与 `.pet-stage::after` 全部动画与过渡。

---

## 六、正式 React + TypeScript 客户端同步清单（Electron + Capacitor）

供 Codex 在共享前端工程（React + TS，桌面 Electron / 移动 Capacitor）中逐项对齐落地：

### 6.1 推荐共享组件拆分
1. **`ConversationHeader`（三态策略组件）**：
   - `ResidentBotHeader`（居中 `CompanionStage` + `ProjectRoutePill` + 行内 `BotPresencePill`，移动端接入滚动/输入聚焦态 `compact` 切换）；
   - `WorkerSessionHeader`（单行 `WorkerOrb` + `Worker` 等宽标签 + 紧贴下方的 `WorkerContextBar`）；
   - `StandaloneChatHeader`（话题标题 + 置顶标 + `ModelPickerPill` + 归档/更多操作）。
2. **`MobileHomeShell`（仅 `< 760px` 激活）**：
   - `MobileTopBar`（带状态胶囊 `StandaloneVisibilityToggle`）+ `SlimInboxStrip` + `ConversationListItem`（按 `globalBot / projectBot / standalone` 差异化渲染）+ `BalancedBottomNav` + `FloatingComposeFab`；
   - `MobileProjectsTab`（项目卡 + `ResidentAvatarRow`）与 `MobileMeTab`（品牌/色板卡 + 三组原生设置卡）。
3. **`BotWorkPanel` & `ProjectWorkPanel`（同一内容体，双端容器壳）**：
   - 桌面挂载至可调宽 `RightInspector`（6 页签不裁切）；
   - 移动挂载至 `BottomSheetTray`（半屏/全屏手势，Bot 工作）与 `FullScreenProjectSheet`（顶部 `ResidentMemberRail` + 项目 5 页签，Project 工作）。
4. **`ComposerBar`（容器查询自适应）**：
   - 保证 Bot 会话下发送按钮恒为发送、后台运行不锁定输入；按容器宽度四档平滑收起模型名/引擎短名并切入 `QuotaStatusDot`，确保 `320px` 单行零换行。
5. **`StandaloneChatModals`**：
   - `StandaloneHistoryModal`（搜索、多选批量归档/删除、最近与已归档分组）、`StandaloneActionSheet`、`HandoffBotPicker`（项目助手/全局助手分组）、`StandaloneSourceCitation`（引用卡片与已删除虚线态）。

### 6.2 需在原生/服务端补齐的平台能力（HTML 原型仅模拟）
- **移动端安全区与软键盘**：Capacitor iOS/Android 需接入 `Keyboard` 插件与 `viewport-fit=cover`，保证软键盘弹起时 `.pet-head.compact` 触发且输入区贴合键盘顶边无跳跃；接入系统硬件返回键映射 `phoneBack()` 栈。
- **手势触觉反馈（Haptics）**：在长按项目名快切成员、左滑越过 `60%` 自动归档阈值、半屏工作面板吸附切换时触发轻震动（`ImpactStyle.Light`）。
- **状态同步与权限边界**：独立对话的持久化、7 天自动归档定时任务、仅由真人显式请求触发的按需检索、幂等交接与删除后旧引用失效，均由 Server 权威执行并多端同步。

### 6.3 必须保留的交互与回归测试契约
- 保留全部既有 `data-do` 动作与选择器（`.pet-head.compact`、`#phoneHome .phone-contact`、`.phone-roster button`、`.work-body [data-do^=viewRequest]`、`#pane [data-work-desk]`、`.swipe-row`、`#phoneHome [data-do="switchMode"]` 唯一性、`#send .engine` 含余量百分比）；
- 严禁修改 6 套主题的 `--bm-accent` 与 `--bm-paper` 基准值，严禁引入裸 `.dark` 或外部 HTTP(S) 资源；
- 建议 Codex 在 `verify-mobile.cjs` / `verify-polish.cjs` 中追加两条长期断言：① `1280 / 1440` 右栏 `.inspector .tabs` 末页签 `clipped === false`；② `320 / 375` `#send .compose-tools` 单行 `maxTopDiff <= 10` 且无溢出。

---

## 七、实测验证结果（Antigravity 2026-12-18 实跑全绿）

1. **全量 16 组 Playwright 回归套件（含 `--require ./prototype/audit-playwright.cjs` 审计预加载）— `16 / 16` 全绿，`errors: 0`，`external: 0`**：
   - `[1] prototype/verify-mobile.cjs`（`pages: 3`：`390 / 320 / 1440` 全通过）
   - `[2] prototype/verify.cjs --all`（`pages: 2`：`390 / 1440` 全部 104 项通过）
   - `[3] prototype/verify-polish.cjs`（`pages: 1`：V2 7 大项全通过）
   - `[4] prototype/verify-conversations.cjs`（`pages: 4`：`1440 / 390 / 320 / 768`）
   - `[5] prototype/verify-workers.cjs`（`pages: 4`：`1440 / 390 / 768 / 320`）
   - `[6] prototype/verify-questions.cjs`（`pages: 4`：`390 / 1440 / 320 / 768`）
   - `[7] prototype/verify-workbench.cjs`（`pages: 1`）
   - `[8] prototype/verify-team.cjs`（`pages: 1`）
   - `[9] prototype/verify-messages.cjs`（`pages: 2`：`390 / 1440`）
   - `[10] prototype/verify-integration.cjs`（`pages: 3`：`390 / 1440 / 320`）
   - `[11] prototype/verify-roles.cjs`（`pages: 3`：`390 / 1440 / 320`）
   - `[12] prototype/verify-access.cjs`（`pages: 3`：`390 / 1440 / 320`）
   - `[13] prototype/verify-browser.cjs`（`pages: 3`：`390 / 1440 / 320`）
   - `[14] prototype/verify-input.cjs`（`pages: 6`：`390 / 320 / 1440`）
   - `[15] prototype/verify-speech.cjs`（`pages: 4`：`390 / 1440 / 320 / 768`）
   - `[16] prototype/verify-services.cjs`（`pages: 4`：`390 / 1440 / 320 / 768`）
2. **静态与开发边界核验**：
   - `bareDark = 0`、`extUrl = 0`；
   - 原型 SHA-256：`32f724867a1d8b6d5b98b396393a5393f04de9d0959363231b7b28d47b8674ff`；
   - `clients/` 与 `server/` 全程未修改，未执行 `git commit` / `push`。
3. **实机八档宽度 × 六套主题几何与视觉复核**（`320 / 375 / 390 / 430 / 768 / 1280 / 1440 / 1920` × 柔雾/温润/星砚 × 浅/深）：
   - 桌面右栏 6 页签：`1280`（`231/231`）、`1440`（`242/242`）、`1920`（`263/263`）全部 `clipped: false`；
   - 平板 `768px`：`#botSignal` 右缘 `617px <` 设置按钮左缘 `670px`（零重叠）；
   - 手机输入区：`320 / 375 / 390 / 430` 全部 `overflow: false, wrapped: false, maxTopDiff: 2`；
   - 手机列表密度：实测 3 位常驻助手与 16+ 位多项目密集助手均排版清晰、底部 FAB 无遮挡。
