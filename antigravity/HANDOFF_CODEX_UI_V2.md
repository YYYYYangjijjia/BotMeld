# BotMeld UI 美学升级与交互对齐 Handoff（交付 Codex）

> 作者：Antigravity | 日期：2026-12-17（含 V3–V5 增量视觉精修：Bot 私聊/Worker 会话、黏黏球形象、入口汇总待处理请求）  
> 依据：用户多轮 UI 审阅与迭代确认、当前已完成并全量验证的离线交互原型 [prototype/BotMeld.html](../prototype/BotMeld.html)、前期视觉基线 [UI_DESIGN_SPEC.md](./UI_DESIGN_SPEC.md)、[产品与架构速览](../README.md)、[日常找 Bot，细节找 Worker](../docs/team-awareness.md)、[Windows 客户端设计简报](../docs/windows-design-brief.md)、[UI V2 对齐报告](../docs/ui-v2-alignment.md)、[第一版范围计划](../docs/v0.1-plan.md)、[Windows 工作台布局对比](../docs/windows-ui-comparison.md)，以及对固定快照 Agentix / T3 Code / OpenMausBot 与 5 个前端图引擎的实证调研。

---

## 一、交接目标与范围定位

本轮 Antigravity 直接在单一真相源原型 [prototype/BotMeld.html](../prototype/BotMeld.html) 上完成了从视觉细节、交互动效到全站信息架构统一性的系统升级（v2 → v7），并已通过全部 **12 组既有 Playwright 回归测试**。

请 Codex 承接本 Handoff 完成**功能与工程对齐**，重点包括：
1. **需求与文档对齐**：核对 [prototype/requirements.md](../prototype/requirements.md)、[prototype/README.md](../prototype/README.md) 及相关设计文档（如 [docs/v0.1-plan.md](../docs/v0.1-plan.md)），同步记录本轮新增的交互能力、持久化字段与数据结构边界（如项目图标/色调、星图坐标与缩放状态、三套主题持久化、弹窗导航栈语义）。
2. **自动化测试对齐**：在现有 12 组 `prototype/verify*.cjs` 基础上，为本轮新增的交互与视觉不变量补充持久回归测试，防止后续功能迭代误回退。
3. **正式客户端对齐**：梳理 `clients/windows/`（WinUI 3）及后续跨端客户端（React + TypeScript / Electron / Capacitor）与本轮新版 UI 规范的差距，按第 4 节美学与交互规范逐项落地或排期。

---

## 二、本轮 UI 迭代与功能变更总览（精确锚点）

以下全部改动均已落地在 [prototype/BotMeld.html](../prototype/BotMeld.html) 中，保持 **100% 离线单文件、零外部网络请求**：

### 2.1 三套主题色系与一键直接切换
- **新增第 3 套配色 `星砚雅青（pal-astral）`（浅/深双模式）**，与原有的 `柔雾纸面（pal-mist）`、`温润书桌（pal-warm）` 共同构成 **3 套色系 × 2 种明暗 = 6 套主题**（CSS：`L4352–L4446`）。
- **一键直切控件（无需弹窗）**：
  - 桌面端左栏底部新增 `.theme-strip`（3 枚双色切面配色圆点 `data-do="switchPal mist|warm|astral"` + 明暗图标按钮 `data-do="switchMode"`），保留原 `Aa`（`data-do="theme"`）用于调字号与完整选择；移动端顶栏 `#top` 同步提供 `switchMode` 快捷切换（JS：`L7204–L7245`、`L9805–L9814`）。
  - 切换主题时通过 `body.theme-shifting` 提供 `220ms` 柔和色彩过渡（`prefers-reduced-motion: reduce` 下自动关闭）。
- **宿主 `<html class="dark">` 串色彻底修复**：将全文件全部裸 `.dark ...` 规则严格收紧为 `body.dark ...`，防止外部宿主环境给 `<html>` 注入 `.dark` 时导致浅色模式局部变黑（详见第 4.1 节红线）。

### 2.2 伴侣头像动态化与注意力视觉语法（方案 2 头顶对称三瓣扇 + 去重方案 A）
- **去重分工原则（彻底消除“信号叠罗汉”）**：
  - **高密度列表位（左栏树、项目行、组织图小节点、搜索/收件箱小头像）**：彻底移除头像上的 `!` 圆标与竖排倒三角，只保留行尾/角标 **1 颗安静的琥珀光点**（普通未读只用低饱和中性数字胶囊），任何位置同框绝不重复叠加；
  - **展示大头像位（工位墙 `.desks .seat.attention`、形象工坊 `#petStage`、3D 星图 `.orb-attn`）**：专享用户定稿的 **「方案 2 · 头顶对称三瓣扇（Crown Fan）」**（3 枚尖端朝内指向头顶、宽底向外呈扇形辐射的圆角倒三角，由统一矢量函数 `crownFanPaths()` 生成）；
  - **动效节奏（轻敲门低频节奏 `crownFanKnock`，`3.2s`）**：安静停留约 `2.1s` → 中瓣先向外舒展、两侧瓣微错峰 `80ms` 跟随轻荡两下 → 回到静息态，兼顾伙伴召唤感与阅读正文时的零干扰（`prefers-reduced-motion: reduce` 自动静止）。
  - 工作中状态（`working`）保持柔和呼吸与多成员错峰眨眼；待处理状态下保留睁大期待眼神与小圆嘴表情。

### 2.3 成员页 · 组织结构（`组织结构`）
- **去白框玻璃层级重构（CSS `L4981–L5363`）**：替换原先死板的纯白方框，改为带成员主题色微透的磨砂玻璃层级节点（`.org.rail .tree-node`）+ 柔和径向底光舞台（`.org-stage-wrap`）+ 底部一体化选中成员检视卡（`.org-inspector`）。
- **平滑缩放（`45%–185%`）**：右下角浮动毛玻璃缩放 HUD（`data-do="orgZoom out|reset|in"`）+ `Ctrl/Cmd + 滚轮`，通过 `setOrgZoomSmooth(p, target)`（`L10969–L10996`）以 rAF 指数插值平滑驱动 `--org-zoom`。
- **就地刷新零回顶（关键交互修复）**：
  - `case 'inspect':`（`L9925–L9944`）在已处于 `成员 → 组织结构` 时不再整页销毁重建 `<aside>`，而是**就地切换 `.tree-node.picked` 并仅替换 `.org-inspector`（`orgInspectorHtml()`）**，伴随 `200ms` 轻浮现（`@keyframes inspectorSwap`），保持 `#pane` 与 `.org-scroll-box` 滚动位置像素级不动。
  - 工位卡片新增 `.current-seat` 顶部主题光条与 `当前` 胶囊徽章，清晰区分「当前对话成员」与「其余成员」。

### 2.4 成员页 · 3D 宇宙协作星图（`协作关系`）
- **渲染与物理架构（CSS `L5364–L5690`，JS `L10856–L11906`）**：
  - **深空 Canvas 层（`.cosmos-canvas`）**：240 颗多景深恒星（`COSMIC_STARS`）+ 径向推拉 3D 景深视差 + 3 层主题星云 + 2 组自动追踪星团重心的 3D 倾斜透视轨道面 + 加色发光贝塞尔能量弧线 + 沿弧线游动的彗星流光光点（Comet Sparks）+ 点击/拖拽引力波纹。
  - **60fps 阻尼弹簧相机（`stepCamera()`）**：
    - 支持在星图区域**直接鼠标滚轮**（及触控板捏合）平滑指数缩放，范围 **`22%–225%`**（`0.22–2.25`），缩放锚点锁定在鼠标指针位置：`targetPan = m - (m - targetPan) * (zNew / zOld)`；
    - 空白星空拖拽漫游带惯性滑行（`panVx/panVy` 每帧 `* 0.89` 衰减），双击空白星空丝滑复位至 `100%` 居中；
    - 右下角浮动深空毛玻璃 HUD（`netZoom out|reset|in` + `resetConstellation`）平滑驱动 `targetZoom/targetPan`。
  - **无界动态拖拽空间 + 全网力耦合**：
    - 移除原先 `[36, W-36]` 狭小硬限位，改为按当前相机 `visibleWorldBounds()` 动态反投影可见宇宙边界；缩远后可把星体自由拖拽到整个深空视口任意角落；
    - 拖拽任一星体实时触发**胡克弹簧（Hookean Spring）+ 库仑斥力（Coulomb Repulsion）**整网联动，关联成员顺滑跟随滑移并自然停驻。
  - **连续语义 LOD——缩远自然化作「星光小光点」**：
    - 每帧计算 `lod = clamp01((zoom - 0.34) / 0.38)` 与 `labelLod = clamp01((zoom - 0.48) / 0.26)`，写入 `.cosmic-world` 的 `--lod`、`--lod-label`、`--inv-hit`、`--label-unscale` 及 `data-lod-dot="1"`（当 `lod < 0.35`）；
    - `zoom ≥ 72%`：完整 3D 玻璃星球 + 伴侣头像 + 3D 土星光环 + 铭牌；
    - `72% → 34%`：头像/光环/标签柔和淡出，星球核心缩放淡化，同时边线锚点半径 `rStart/rEnd` 从 `29..33px` 线性收紧至 `6..7px`；
    - `≤ 34%`：Canvas 屏幕空间无缝绽放锐利**星光小光点 + 4-point 光学十字衍射尖峰（✦）**（待审批/待回复成员保留琥珀脉冲外环）；通过 `--inv-hit` 保证小光点依然好点好拖；悬停/选中/拖拽任一星光点时弹出全尺寸可读铭牌与白色轨道瞄准圈。
  - **兼容所有既有测试断言**：SVG `path[data-from]` 始终保持合法 `M... Q...` 几何路径，并在 `prefers-reduced-motion: reduce` 下自动切换为同步解算与静态帧绘制。

### 2.5 右侧栏状态保活与滚动保护（含 `< 1080px` / 移动端切 Bot 页签记忆）
- **跨 Bot 切换与抽屉重开保留当前右侧页签**：
  - 新增 `tabsFor(o)`、`scopeKindOf(o)` 与 `lastTabByScope`（按 `project / global / worker / temp` 分作用域记忆用户最近停留的有效页签）；
  - **桌面端（`≥ 1080px`）**：同项目或跨项目切换 Bot 时，优先保持当前打开的有效页签（`成员` / `共享板` / `文件` / `记忆`）；若此前手动收起右栏后再切 Bot 或点 `panel` 重开，也恢复原停留页签而非硬跳回「总览」；
  - **移动端与窄屏（`< 1080px`）**：切 Bot 时先收起右抽屉让用户直看对话，同时把切走前停留的页签写入 `lastTabByScope`；再次点击右栏图标（`case 'panel'`）时直接回到原先的 `成员` / `共享板` / `文件` / `记忆` 页，不再回跳「总览」。
- **同页签重绘保留滚动位置**：`side()` 为 `<aside>` 标注 `data-tab` 与 `data-scope`，当同项目同页签触发重绘（如置顶、切模式、保存记忆）时，自动快照并恢复 `#pane`、`.org-scroll-box`、`.network-log`、`.file-preview` 的滚动偏移；切不同页签或不同项目时正常归零。

### 2.6 左侧项目直达编辑与设置中心（Project Hub）
- **无需先进入项目内 Bot 即可管理项目**：
  - 左侧项目行（`.project-row`）悬停显示设置齿轮 `.project-hub-btn`（`data-do="projectHub <pid>"`），同时支持右键菜单直达（`L7384`、`L8864`）。
  - 统一弹窗 `openProjectHub(pid)`（`L7284–L7354`）一屏整合：
    1. **身份自定义**：项目重命名表单（`#projectIdentity`）、10 套离线 SVG 图标（`PROJECT_ICONS`，`data-do="projIcon <pid> <key>"`）、7 种图标色调（`PROJECT_TINTS`，`data-do="projColor <pid> <hex|default>"`）；
    2. **项目记忆直管**：查看现有项目记忆、一键共享/收回（`projShareMemo`）、移除（`projForgetMemo`）及就地新增表单（`#projectMemoAdd`）；
    3. **全部项目级配置入口**：项目目标、项目集成、引擎内团队、项目工具与 Skills、成员职责与权限、项目热词、外部会话、打开共享板、工作区与 Git 摘要（非当前项目时通过 `projRun <pid> <act>` 自动切上下文后进入）。

### 2.7 弹窗栈式导航与方向过渡（`modalStack`）
- **统一页内钻入与返回（`modal()`，`L7040–L7109`）**：
  - 在弹窗已打开状态下跳转到新弹窗上下文时，自动将上一页压入 `modalStack`（含 `title / html / context / action / scrollTop`），并播放右滑入过渡（`nav-forward`，`230ms`）；
  - 弹窗顶栏左上角渲染唯一原生胶囊返回键 `.modal-back`（`‹ 上一级短标题`，`shortModalTitle()` 保证 `BotMeld 开发 · 项目设置` 精简为 `BotMeld 开发`、`BotMeld 设置` 精简为 `设置`）；
  - 点击返回键（`data-do="modalBack"`）弹出栈顶、播放左滑入过渡（`nav-back`），对 `REPLAYABLE_MODAL_CMDS` 自动重放最新实时状态并恢复原滚动位置；
  - 同上下文原地刷新（如重命名、切换置顶）保持栈与滚动不变；弹窗关闭时自动清空栈；
  - **去重双返回按钮**：`modal()` 支持 `opts.backAction / opts.backLabel`，监控详情页 `serviceManage(id)` 将 `serviceBack <id>` 直接承载在顶栏唯一返回胶囊上，移除正文区冗余 `< 状态概览` 链接（同时保持 `verify-services.cjs` 点击 `serviceBack -3` 100% 兼容）。

### 2.8 全站统一化重构与窄屏健壮性修复（v7 独立审阅迭代）
- **全局双行按钮排版修复**：`button.wide .fill small { display: block; margin-top: 2px; line-height: 1.45; }`，彻底消除 `共享板` 任务列表与 `记忆` 页「原生记忆」的主副标题粘连。
- **右侧五页签表面体系对齐**：
  - `共享板`：「任务与依赖」包裹柔和内嵌卡，「成员交接 / BOARD.md」等宽双栏胶囊（`.board-quick-links`），与下方「项目消息」加细分割线；
  - `文件`：`fileRows()` 升级为与「总览」一致的彩色文件类型角标（`.kind.k-*`）+ `0.5px` 内缩分割线 + 胶囊「预览」按钮（`.file-preview-pill`）+ 底栏柔和卡片条（`.file-footer-links`）；
  - `记忆`：`当前上下文`、`用户偏好`、`成员记忆`、`项目记忆` 全部统一为 `.mem-card` 分组卡片（含计数胶囊、右侧箭头策略行与 `+ 添加记忆` 胶囊）。
- **展开共享板（`#board`）分层卡片化**：顶栏底线 + 左侧浅色导航任务轨卡 + 右侧微阴影白底文档详情卡 + `0.5px` 行线。
- **全站弹窗统一视觉语言**：
  - `搜索` 与 `收件箱` 升级为 `.rich-row` 聚光灯风格（接入实时伴侣头像与盾牌/闪电徽章 + `0.5px` 内缩线）；
  - `BotMeld 设置` 引入 `.settings-card` 分组容器对齐「项目设置 Hub」；
  - `选择审阅场景` 重组为「交互能力速测（3×2）」+「端到端工作流与边界模拟（2×5 左对齐卡）」；
  - 统一轻弹入场动效 `@keyframes dialogPop`，表单聚焦改为 `:focus-visible` 避免打开弹窗时出现突兀自动蓝框；
  - `#flow` 增加底部留白避免末条消息附件贴近浮动审批条。
- **窄栏裁切与闪烁滚动条修复**：Worker 状态 `.worker-state { white-space: nowrap }`、左栏底栏 `minmax(0, 1fr)`、聊天顶栏 `@container` 分级隐藏次要元素、`nav .scroll { overflow-x: hidden; overflow-y: auto; }` + 纯 `box-shadow` 脉冲呼吸消除 `.amber` 引发的横向滚动条闪烁；对齐 Agentix 补齐 4-stop 滚动渐变羽化、毛玻璃输入条 `.compose`、流光状态文字（`.delivery.live` / `.seat.working .seat-status`）。

### 2.9 移动端原生触控体验专项升级（`≤ 759px` / 触控设备）
- **原生底部抽屉弹窗（Bottom Sheet + 下滑手势关闭）**：
  - 移动端 `< 760px` 下 `#box` 与 `#studio` 自动贴底全宽展开（顶部 `24px` 圆角、居中顶部拖拽指示条 `::before`、底端 `safe-area-inset-bottom`、平滑上滑入场 `@keyframes sheetSlideUp`）；
  - 支持在弹窗顶栏向下拖拽 `> 72px` 直接关闭弹窗（带实时跟手位移与回弹反馈）；
  - 触控设备上打开非搜索弹窗（如 `项目设置 Hub` / `BotMeld 设置`）禁止自动聚焦输入框，避免软键盘误弹出遮挡半屏或出现突兀聚焦框。
- **底部拇指热区「单手切成员微胶囊」（`.mobile-roster`）**：
  - 仅在 `< 760px` 且当前项目有 `≥ 2` 位成员时显示在底部审批条/输入框正上方；横向可轻滑、带 `18px` 伴侣头像、当前态高亮与待处理琥珀微点，单手一点直切团队成员无需绕路左上角抽屉；桌面端 `≥ 760px` 自动隐藏。
- **左栏项目设置齿轮防重叠重构**：
  - 触控/窄屏下 `.project-row` 切换为 `display: flex`，`.project-hub-btn` 改为流式 `34×34px` 按钮排在折叠箭头右侧，彻底解决原先绝对定位与项目琥珀点重叠的问题。
- **双指捏合缩放（Pinch-to-Zoom）与星图手机避让**：
  - 3D 宇宙协作星图（`.network-plot`）新增多点触控 `pointer` 追踪，支持双指自然捏合缩放（严格锚定双指中点）与同步双指漫游，缩放范围同桌面 `22%–225%` 并无缝触发星光小光点 LOD；
  - 组织结构图（`.org-scroll-box`）同步支持双指 `touch` 平滑捏合缩放（`45%–185%`）；
  - 触控设备自动放大缩放 HUD 按钮至 `30×30px`，并上移星图初始节点环重心留出底部星空安全带，确保 `Alice` 铭牌与右下角缩放栏零遮挡。
- **抽屉侧滑过渡与紧凑双顶栏**：移动端左抽屉 `nav.show` 与右抽屉 `aside` 增加左右侧滑入场过渡，同时收紧 `#top`（`40px`）与 `#chat > header`（`50px`）为手机正文释放更多首屏阅读空间。

---

## 三、新增/扩展的状态字段与交互契约（供 Codex 对齐 Schema 与测试）

### 3.1 新增/扩展的模型与 UI 状态字段

| 作用域 | 字段名 | 类型 / 默认值 | 说明（正式客户端需决策是否持久化） |
| --- | --- | --- | --- |
| Project (`p`) | `p.icon` | `string`（默认 `'folder'`，10 选 1） | 项目自定义图标键：`folder / spark / book / code / flask / palette / compass / bolt / check / globe` |
| Project (`p`) | `p.iconColor` | `string`（默认 `''`） | 项目图标色调 Hex（空串代表默认语义色） |
| Project (`p`) | `p._orgZoom` / `p._orgZoomTarget` | `number`（`0.45–1.85`，默认 `1`） | 组织结构图当前缩放倍率（原型存于内存，客户端可按本地视图偏好保存） |
| Project (`p`) | `p._netZoom` | `number`（`0.22–2.25`，默认 `1`） | 协作星图缩放倍率 |
| Project (`p`) | `p._netPan` | `{ x: number, y: number }` | 协作星图相机平移偏移（屏幕像素） |
| Project (`p`) | `p._orbPos` | `Record<nodeId, { nx, ny }>` | 用户拖拽后的归一化世界坐标（开放宇宙下 `nx / ny` 允许超出 `[0, 1]`） |
| 全局外观 | `palette` / `mode` | `'mist'\|'warm'\|'astral'` × `'light'\|'dark'` | 3 套色系 × 明暗独立切换，需持久化至本地偏好 |
| 弹窗运行时 | `modalStack` / `modalCurrent` | 栈数组（关闭时清空） | 仅会话内导航栈，无需跨重启持久化 |

### 3.2 新增/扩展的 `data-do` 动作与关键 DOM 契约

| `data-do` / 选择器 | 行为契约 | 关键测试/无障碍要求 |
| --- | --- | --- |
| `switchPal <mist\|warm\|astral>` | 立即切换配色并保留当前明暗模式 | 同步更新所有 `.pal-swatch[aria-pressed]` 与弹窗状态 |
| `switchMode` | 立即在浅色/深色间切换并保留当前配色 | 同步更新图标（`sun`/`moon`）与 `aria-pressed` |
| `projectHub <pid>` | 直接打开指定项目的统一设置 Hub（含重命名/图标/色调/记忆/配置） | 左栏 `.project-hub-btn` 可点击，右键项目行等价触发 |
| `projIcon <pid> <key>` / `projColor <pid> <hex\|default>` | 原地更新项目图标/色调并刷新左栏与弹窗 | 同 context 原地刷新，不压新栈、不丢滚动位置 |
| `projShareMemo <pid> <i>` / `projForgetMemo <pid> <i>` | 在 Project Hub 内直接共享/收回或删除项目记忆 | 同 context 原地刷新 |
| `modalBack` | 弹出 `modalStack` 返回上一级弹窗 | 顶栏 `.modal-back` 唯一返回按钮；`serviceManage` 通过 `opts.backAction` 承载 `serviceBack <id>` |
| `orgZoom out\|reset\|in` | 平滑调整组织图缩放（`45%–185%`） | 不影响 `#pane` 滚动位置 |
| `netZoom out\|reset\|in` / `resetConstellation` | 平滑缩放或重置星图节点与相机 | 同步 `.zoom-readout` 与 `.hud-reset.is-idle` |
| `.cosmic-world[data-lod-dot="1"]` | 当 `lod < 0.35`（约 `zoom < 0.47`）自动挂载 | DOM 星球透明化，Canvas 渲染锐利星光小光点 + 悬停反缩放铭牌 |
| `inspect <id>` | 在 `成员 → 组织结构` 中选中成员 | 就地切换 `.picked` 并替换 `.org-inspector`，`#pane.scrollTop` 零跳动 |

---

## 四、美学与交互规范清单（客户端与原型统一基线）

本节在 [UI_DESIGN_SPEC.md](./UI_DESIGN_SPEC.md) 基础上补充本轮定型的**最新强制规范**，二者合并构成 BotMeld 的视觉与交互总规范。

### 4.1 色彩与暗色隔离规范
- **三套内置色系**：
  - `柔雾纸面（mist）`：默认冷白纸感，主强调 `#1A62D6` / Dark `#68A5FF`；
  - `温润书桌（warm）`：暖陶米纸感，主强调 `#9C5A21` / Dark `#DDA04B`；
  - `星砚雅青（astral）`：冷靛星墨感，Light `--bm-ground: #F5F6FB`、`--bm-sidebar: #F1F3FA`、`--bm-accent: #4C57D4`、`--bm-user-bg: #ECEEFE`；Dark `--bm-ground: #0A0C15`、`--bm-paper: #131726`、`--bm-card: #191E31`、`--bm-accent: #8C96FF`、`--bm-user-bg: #20284C`。
- **暗色作用域铁律**：Web/混合端所有暗色样式**必须**限定在 `body.dark`（或明确的应用根节点属性），严禁使用裸 `.dark` 选择器，避免被外部宿主、浏览器插件或 WebView 容器的 `<html class="dark">` 误触发。
- **材质层次**：浅色靠微投影 + 低对比细边；暗色靠明度阶梯 + `inset 0 0.5px 0 rgba(255,255,255,0.08)` 顶部微高光；列表分隔统一优先采用 **`0.5px` 内缩分割线**（左缩进避开头像/图标列）。

### 4.2 排版、留白与信息统一规范
- **双行条目铁律**：凡「主标题 + 次级说明」的双行按钮/列表项，次级 `<small>` 必须独立成块（`display: block; margin-top: 2px`），严禁主副文案同行粘连；所有数字、时间、百分比、版本号、缩放读数强制 `font-variant-numeric: tabular-nums`。
- **右栏卡片统一性**：右栏 `总览 / 共享板 / 成员 / 文件 / 记忆` 五大页签共用同一套柔和内嵌卡片（`border-radius: 16px`、`--bm-card-soft` 底色 + `1px solid var(--bm-line)`）与彩色类型角标（`.kind.k-*`），禁止出现个别页签裸文本列表而其他页签精致卡片的割裂感。
- **弹窗单一视觉与导航语法**：
  - 所有设置类弹窗分组统一使用 `.settings-card` / `.project-hub-card` / `.service-card` 同源卡片；
  - 所有带成员或事项的检索/聚合弹窗（搜索、收件箱）统一带伴侣头像或语义徽章；
  - **单返回原则**：多层级弹窗统一由顶栏左上角 `.modal-back` 胶囊承担返回上一级，**严禁在顶栏和正文同时出现两个返回按钮**；关闭 `×` 只负责退出整个模态窗口。

### 4.3 交互连续性与物理动效规范
- **页签保活与滚动零跳顶**：
  - 切换 Bot 时，右侧栏必须保留当前所在有效页签；
  - 同一页签内的局部筛选、选中、置顶等交互必须保留外层与内层滚动条位置，不得重置回顶。
- **星图物理与语义 LOD 准则**：
  - 缩放必须为连续指数平滑插值（60fps 阻尼追踪，锚定指针），不得离散生硬跳挡；
  - 拖拽边界必须随相机视口动态放开，不得存在与当前缩放脱节的隐形小笼子；
  - 缩远必须平滑过渡到星光小光点形态（淡出复杂 DOM、收紧连线端点、放大隐形命中热区、悬停反缩放显示可读铭牌），保持高信息密度的同时不糊成一团。
- **无障碍与减弱动态效果**：全局尊重 `prefers-reduced-motion: reduce`（原生对应 `UISettings.AnimationsEnabled` / OS Reduced Motion），关闭呼吸、流光、滑动与持续 rAF，星图退化为拖拽/点击触发的同步解算单帧渲染。

### 4.4 反模式红线（绝对不要做）
1. 禁止在任何改动中把裸 `.dark` 重新引回全局样式。
2. 禁止在 `nav .scroll`、右栏 `#pane`、弹窗 `#box` 上通过负水平外边距或外扩动画引发横向滚动条或横向溢出（需满足 `scrollWidth <= clientWidth + 2`）。
3. 禁止在星图中重新加回固定 `[0, W]` 硬限位或离散阶跃缩放。
4. 禁止弹窗子页出现双返回键，或点击顶栏返回直接关闭整窗。
5. 禁止切 Bot 时强制把右栏打回「总览」，或在「组织结构」点击节点时导致页面回顶。
6. 禁止向原型引入任何外部 CDN / HTTP(S) 资源。

---

## 五、交给 Codex 的具体对齐任务与冻结判据

### 5.1 建议执行步骤
1. **核对差异与同步产品文档**：
   - 通读 [prototype/BotMeld.html](../prototype/BotMeld.html) 本轮新增区块（见第 2、3 节锚点），核对是否需要把「项目直达设置中心（重命名/图标/色调/记忆）」「三套配色一键切换」「组织图与星图平滑缩放及星光点 LOD」「弹窗栈式返回」「切换 Bot 保留右侧页签」「组织图点击零回顶」同步写入 [prototype/requirements.md](../prototype/requirements.md) 与 [prototype/README.md](../prototype/README.md)（若扩展 `checks` 项数，请同步保持 `requirements.md` 与 `BotMeld.html` 项数严格一致）。
2. **补充持久化 Playwright 回归测试**（建议在现有 `verify-workbench.cjs` / `verify-team.cjs` / `verify-services.cjs` 或新建独立 `verify-polish.cjs` 中覆盖）：
   - 三套配色 × 明暗一键切换及 `<html class="dark">` 宿主串色免疫验证；
   - 左侧直达 `projectHub` 重命名、换图标、换色调、增删/共享项目记忆；
   - 弹窗多级钻入（如 `服务与状态 → 计算节点 A`、`项目设置 Hub → 项目集成`）存在唯一顶栏返回键、标题简写正确、返回恢复原页与滚动位置；
   - 切换 Bot 保持右侧 `成员` / `共享板` / `记忆` 页签不回跳「总览」；
   - `成员 → 组织结构` 在已下滚状态下点击所有成员节点与置顶按钮，`#pane.scrollTop` 偏差 `≤ 2px`；
   - `协作关系` 滚轮平滑缩至 `≤ 35%` 触发 `data-lod-dot="1"`、开放空间跨旧 `W` 边界拖拽联动全部关联成员、双击空白复位至 `1.00`；
   - 右栏 `共享板 / 文件 / 记忆` 与弹窗 `搜索 / 收件箱 / 设置 / 场景` 在 `1440 / 768 / 390` 下零横向溢出、双行按钮 `<small>` 严格换行不粘连。
3. **对齐客户端数据模型与实施计划**：
   - 检查 `clients/windows/`（WinUI 3）与 [docs/v0.1-plan.md](../docs/v0.1-plan.md) 中对应的项目元数据（`icon` / `iconColor`）、主题偏好（3 套色系 × 明暗）、右栏页签保活、弹窗导航栈及星图/组织图组件规划，列出已对齐项与后续迭代排期。

### 5.2 冻结验收判据（完成前必须逐项通过）
- [ ] **既有 12 组 Playwright 套件 100% 全绿**（`verify.cjs --all` + 其余 11 组 `verify-*.cjs`），零控制台 error，零外部网络请求。
- [ ] **新增回归用例 100% 通过**，完整覆盖第 5.1 节第 2 项列出的全部 7 类行为。
- [ ] **`shared/team-plan.cjs` 原样同步校验**与 `prototype/requirements.md` ↔ `BotMeld.html` 清单项数校验 100% 一致。
- [ ] **`#read-only-preview`** 与离线单文件自包含特性无破坏。

### 5.3 明确不能做的事
- **不得回退**本轮已确认的视觉质感、星图 3D 物理与语义 LOD、组织图零回顶、弹窗栈式单返回键或主题直切功能；如需调整交互契约，先向用户说明理由。
- **不得修改**服务器受保护基础设施或本任务无关目录；**未经用户明确指令不得 `git commit` 或 `git push`**。
- **不得覆写**本 Handoff 文档原件；如发现差异、阻塞或取舍建议，请另写对齐报告或在回复中逐项列出。

### 5.4 Codex 完成后的报告要求
请在对齐完成后向用户汇报：
1. 同步更新了哪些文档 / 测试 / 客户端代码文件（附精确路径）；
2. 新增了哪些自动化断言，以及**实际运行的全部验证命令与结果**；
3. 正式客户端（WinUI 3 / 后续跨端）中哪些规范可直接复用、哪些需要平台原生替换（如 WinUI 3 `CanvasControl` / WebView2 图层策略），以及仍待用户拍板的持久化决策。

---

## 六、待评估的后续增强项（基于 Agentix 实证对比）

以下两项来自对固定快照 `antigravity-swarm-app` 的源码对比，**不在本轮阻塞范围内**，供用户与 Codex 在后续版本拍板：
1. **左栏折叠项目行透出具体提问成员迷你头像**（参考 Agentix `ThreadsView.swift:538-539`）：当前折叠项目行以琥珀点提示待处理，后续可升级为直接显示等待回复的具体 Worker 迷你头像 + `!` 角标，点击一步直达。
2. **超宽屏（`≥ 1140pt`）三内容栏并排能力**（参考 Agentix `SwarmPane.swift:85-108`）：允许宽屏同时并列呈现「主对话 + 成员/共享板 + 文件/网页预览」，提升重度桌面多任务效率。

---

## 七、当前验证基线（Antigravity 2026-12-17 实测通过）

以下命令在仓库根目录运行，使用本地安装的 Playwright（可设置 `NODE_PATH="$PWD/clients/node_modules"`）。交接时验证通过（**13 / 13 全部通过**，0 失败，0 页面报错）：

- 全量 13 组回归套件（含 Codex 新建的 `verify-polish.cjs`）：
  - `node prototype/verify-polish.cjs`（V2 7 大项全绿，含 `.attn-fan .fan-w path` 3 瓣断言）
  - `node prototype/verify.cjs --all`（390 / 1440 全量 104 项通过）
  - `node prototype/verify-workbench.cjs`
  - `node prototype/verify-team.cjs`
  - `node prototype/verify-messages.cjs`
  - `node prototype/verify-integration.cjs`
  - `node prototype/verify-roles.cjs`
  - `node prototype/verify-browser.cjs`
  - `node prototype/verify-access.cjs`
  - `node prototype/verify-input.cjs`
  - `node prototype/verify-questions.cjs`
  - `node prototype/verify-services.cjs`
  - `node prototype/verify-speech.cjs`
- 专项桌面 + 移动端（`390×844` 触控）交互与视觉验证：
  - 移动端切 Bot 后右栏记忆：在 `390×844` 打开 `成员` → 点工位切换 `Bob` 或点底部拇指条切换 `Clara` → 重开右栏均精确恢复 `tab === '成员'`（不再回跳「总览」）；
  - 移动端双指捏合缩放：模拟双指 touch 捏合 `.network-plot`，平滑缩至 `zoom = 0.353` 并自动进入星光小光点形态（`data-lod-dot="1"`）；
  - 移动端原生底部抽屉与齿轮避让：`#box` 贴底全宽（`width = 390, bottomGap = 0`）、无多余自动聚焦；左栏 `睡眠与记忆` 琥珀点（`right: 307`）与齿轮（`left: 341`）零重叠；星图底部 `Alice` 铭牌与缩放栏零遮挡；
  - `组织结构` 滚动锁死：`1366×720` 下连续点击 5 位成员节点 `scrollTop` 保持 `260px`（`0px` 偏移），切换置顶前后保持 `739px`；
  - `协作关系` 3D 星图：滚轮缩至 `22%` 触发 `lod=0, data-lod-dot="1"`；开放空间拖拽 `Bob` 至 `x=1198.1, y=-216.8` 并带动 5 位关联成员联动滑移 `651–975px`；双击空白平稳复位至 `1.00`。

---

## 八、V3 增量迭代：Bot 私聊与 Worker 工作会话视觉与交互精修（2026-12-17）

> 作者：Antigravity | 日期：2026-12-17  
> 依据：用户关于「Bot 私聊（参考 OpenAI dot 即时通讯体验）」与「Worker 工作会话（参考 Codex 专业工作界面）」的明确区分要求、[docs/team-awareness.md](../docs/team-awareness.md)（`日常找 Bot，细节找 Worker`）、[docs/windows-design-brief.md](../docs/windows-design-brief.md)、[docs/ui-v2-alignment.md](../docs/ui-v2-alignment.md)，以及对「场景 → Bot 私聊 · 委派审稿与主动回报（`reviewChat`）」在桌面（`1440×900`）、平板（`768×1024`）、手机（`390×844` & `320×667`）上的全流程实机走查。  
> 原型校验和（SHA-256 前缀）：`40ce6268b2bd`（仅修改 [prototype/BotMeld.html](../prototype/BotMeld.html) 与本文档，**未触碰任何 `server/` 源码**）。

### 8.1 本轮核心改动清单（保留全部 `data-do` 契约、数据结构与业务逻辑）

#### 1. 六套主题专属 IM 气泡与工作台色阶令牌（`L6614–L6666`）
- 严格保留全部 6 套主题原有的 `--bm-accent` 与 `--bm-paper`（不触动 `verify-polish.cjs` 断言），新增 6 组独立表面令牌：`--bm-bot-bubble` / `--bm-bot-bubble-line`、`--bm-user-bubble` / `--bm-user-bubble-line`、`--bm-work-bar`、`--bm-work-well`。
- 解决原版深色模式（尤其是 `星砚雅青深色`）下 Bot 气泡与纸面反差偏灰、浅色模式下 `--bm-span` 偏冷平的问题，使三套色系在明/暗双模式下均呈现柔和纸感与清晰主客分层。
- 顺带收敛 [docs/ui-v2-alignment.md](../docs/ui-v2-alignment.md) 提出的 2 项遗留差异：
  - 将 `.pal-astral.light` (`L4353`) 与 `body.pal-astral.light` 的 `--bm-ground` 统一为 `#f8f9fd`；
  - 修复 `go(id)` (`L8268`) 跨项目切 Bot 时的右栏滚动恢复逻辑：同项目（`o.p && prevO?.p === o.p`）保留 `prevPaneScroll`，跨项目切换时保留兼容页签但将 `#pane.scrollTop` 清零。

#### 2. Bot 私聊（`.bot-flow`，OpenAI dot 风格即时通讯体验，`L6668–L7072`）
- **气泡轮廓、配色与连续分组**：
  - Bot 气泡与用户气泡统一 `border-radius: 20px`、`10px 15px` 呼吸内边距、`line-height: 1.60`、`max-width: min(84%, 54ch)`，配微弱描边与顶部高光，去除生硬卡片阴影。
  - 同轮多段 `.bot-speech > p` 采用完整首/中/尾圆角轮廓（首段 `20 20 20 7`、中段 `7 20 20 7`、尾段 `7 20 20 6`，段距 `4px`）；连续用户消息 `.my-turn + .my-turn` 自动收紧段距并将后续气泡右上角收圆至 `7px`，不同 Bot 回合之间保持 `16px` 呼吸间距（突出主动回报消息的节奏感）。
- **自然出现的微动效（零数据侵入）**：
  - 引入纯内存 `WeakSet` (`seenMessages`) 与 `WeakMap` (`seenSpeechParts`)（`L8799–L8822`、`L12054–L12066`），仅对当前会话新发送/新流式出现的消息与段落附加 `.bm-msg-in` / `.bm-bubble-in`（`230ms cubic-bezier(0.22, 1, 0.36, 1)` 上浮淡入），切会话、刷新或 `prefers-reduced-motion: reduce` 下绝不重播，不污染 `o.messages` 字段结构。
- **克制状态表达与三点错峰输入动画**：
  - 将原纯文本 `'•••'` 升级为 `.bot-speech > .writing:empty::after` 纯 CSS 三层 `radial-gradient` 错峰波浪点（`bm-dot-wave`，无跨平台字体偏移；减弱动态下静止居中）。
  - 时间分隔 `.bot-flow .day` 收敛为 `11.5px` 等宽数字轻标题；用户回执 `.delivery` 与时间戳收敛至 `11px` 柔和低噪层级，`.delivery.live` 仅以 `5.5px` 柔和呼吸点提示处理中。
- **不挤占正文的悬停/触控操作栏**：
  - 无条件声明 `#chat { container-type: inline-size; }`（`L6893`），使桌面（`1440`）与平板（`768`，`#chat` 宽 `504px`）均能命中 `@container (min-width: 420px)`：Bot 气泡操作栏悬浮为右上角毛玻璃微胶囊（不加 `pointer-events: none`，保持直接点击与键盘聚焦无阻塞），彻底消除平板端原先每条 Bot 气泡下方遗留孤立 `09:30` 空行的问题。
  - 手机窄屏（`≤ 600px`）保留行内低噪 `09:30 ↩ 引用` 触控操作条，避免误触与正文挤压。
- **自然融入对话的委派入口与交付物**：
  - `.bot-flow .delegation` 升级为贴合气泡下方的柔和圆角微胶囊（`Worker 头像+名称 | 状态点 + T-n · 状态 ›`），通过 `workStateTone()` 附加 `data-tone="live|warn|done"`，执行中显呼吸蓝点、完成后转柔绿、待处理显暖琥珀，弱化工具面板感。
  - 主动回报消息底部的 `查看任务 T-n` 与 `.file` 交付物按钮统一为同高圆角卡片胶囊，并排对齐且悬停微浮。
  - 发送键在 `botChat(o)` 下始终保持发送，未引入任何停止/排队/暂停控件；暂停与停止仍归属成员设置与任务入口。
- **长文本 / Markdown / 代码 / Diff / 表格 / 图表排版**：
  - 表格首尾列贴边对齐正文并补柔光行悬停；代码块标题栏增加微分层底色；Diff 增删行 `.patch-add` / `.patch-del` 扩展为全行色带（`box-sizing: border-box` 零横向溢出）；引用块增柔色左竖线与微底色；图表/流程卡与提问卡 `#ask-card` 统一轻边框与 `建议` 语义标签。

#### 3. Worker 工作会话（`.work-context` + `.worker-flow`，Codex 专业执行界面，`L7074–L7340`）
- **三层视觉层级清晰的顶部工作范围条（`.work-context`）**：
  - 左侧委派人 `.work-owner` 升级为清晰可点「返回委派人」纸感圆角胶囊按钮；
  - 中部 `.work-goal` 突出任务目标标题；
  - 右侧 `.work-state` 升级为语义状态徽章（`data-tone="live|warn|done"`：执行中带脉冲蓝点、待回复/暂停显暖琥珀、已完成/已归档显柔绿），与 Bot 私聊形成一眼可辨的专业执行感。
  - 顶栏 `恢复` / `唤醒` 按钮升级为与 `置顶` 呼应的柔和主题胶囊；底部归档提示 `.worker-history` 收敛为居中状态胶囊。
- **结构化执行流与实时语法高亮日志（`.worker-flow`）**：
  - 执行流 `.work-meta` 增加左置状态点与等宽任务编号徽章 `.work-tid`（如 `T-1`）；正文阅读宽度拓展至 `760px`。
  - `.worker-flow .log` 升级为 Codex 风格执行记录卡：左置状态色条（执行中蓝 / 完成绿 / 异常琥珀）、标题态小色标、独立微下沉等宽终端区（`--bm-work-well`）。
  - 新增 `formatTraceLines()`（`L15150–L15162`）并在 `traceView()` 与 `tickTasks()` 实时更新处（`L15333–L15336`）同步应用：为 `[HH:MM:SS]`、动作动词（`Search / Read / Review / Edit / Write / Shell / Check / 等待批准`）、`$` 命令行与 `exit 0/1` 赋予语义着色，同时保持 `pre.textContent` 逐字完全不变。
- **右栏「委派」页签统一（`L9755–L9761`、`L7400–L7450`）**：
  - 将 Worker 视图下的「由 XX 委派」与 Bot 视图下的「私下委派」包裹进与 `记忆 / 文件 / 总览` 同源的 `.work-side-card` 卡片，消除原先裸文本割裂感。

#### 4. 整体画面收敛与三端适配
- 增加 `#flow` 底部留白至 `48px` 并收薄 `#chat > footer::before` 羽化高度至 `20px`，解决 Alice 对话底部 `全队决定 #1` 被羽化遮淡的问题。
- 将输入框 `.compose:focus-within` 改为克制的半透明柔光环（取代先前偏重的实线蓝框），并轻量化 `.relay` 与 `.approve` 边框密度。
- 实测适配桌面 `1440×900`、平板 `768×1024`、手机 `390×844` 及超窄 `320×667`，全部容器严格满足 `scrollWidth <= clientWidth + 2`。

### 8.2 本轮实测验证结果（Antigravity 2026-12-17 实跑全绿）

1. **全部 14 套 Playwright 回归测试（含 `audit-playwright.cjs` 审计预加载）— `14 / 14` 全绿，0 控制台 error，0 外部请求**：
   - `[1] prototype/verify.cjs --all`（`pages: 2, errors: 0, external: 0`，390 & 1440 全部 104 项通过）
   - `[2] prototype/verify-access.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[3] prototype/verify-browser.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[4] prototype/verify-conversations.cjs`（`pages: 4, errors: 0, external: 0`，`1440 / 390 / 320 / 768` 四宽度全通过）
   - `[5] prototype/verify-input.cjs`（`pages: 6, errors: 0, external: 0`）
   - `[6] prototype/verify-integration.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[7] prototype/verify-messages.cjs`（`pages: 2, errors: 0, external: 0`）
   - `[8] prototype/verify-polish.cjs`（`pages: 1, errors: 0, external: 0`，V2 7 大项全通过）
   - `[9] prototype/verify-questions.cjs`（`pages: 4, errors: 0, external: 0`）
   - `[10] prototype/verify-roles.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[11] prototype/verify-services.cjs`（`pages: 4, errors: 0, external: 0`）
   - `[12] prototype/verify-speech.cjs`（`pages: 4, errors: 0, external: 0`）
   - `[13] prototype/verify-team.cjs`（`pages: 1, errors: 0, external: 0`）
   - `[14] prototype/verify-workbench.cjs`（`pages: 1, errors: 0, external: 0`）
2. **静态与专项对齐检查（全部通过）**：
   - 裸 `.dark` 选择器：`0`；`<style>` 内外部 HTTP(S) URL：`0`；
   - `1280×430` 跨项目滚动：`Alice → Bob`（同项目）保持 `scrollTop = 120`，`Bob → Lin`（跨项目）保留 `成员` 页签且 `scrollTop = 0`；
   - `星砚雅青浅色` `--bm-ground` 计算值与双规则一致：`#f8f9fd`。
3. **三端与多主题视觉截图实检**：
   - 完整走查了「场景 → Bot 私聊 · 委派审稿与主动回报」（预填 → 三点输入态 → 派工微胶囊与悬停工具条 → 派工中继续聊天 → 进入运行中 Worker 实时高亮日志 → 返回委派人 → 收到主动审稿回报与 `.md` 交付卡 → 归档 Worker 复查），覆盖桌面 `1440×900`（柔雾浅 / 温润浅 / 星砚深 + Alice 科研图表与代码 Diff + 样本核查提问卡）、平板 `768×1024`、手机 `390×844` 及 `320×667`。

### 8.3 仍需 Codex 后续跟进的事项

1. **补齐自动化断言（建议加入 `verify-polish.cjs` / `verify-conversations.cjs`）**：
   - 为 [docs/ui-v2-alignment.md](../docs/ui-v2-alignment.md) 中已修复的「跨项目切 Bot 保留兼容页签但清除旧 `scrollTop`」补上回归断言（可在 `verify-polish.cjs` 的 `tabs()` 中扩展 `1280×430` 校验）。
   - 为本次新增的视觉语义属性补轻断言：`.work-state[data-tone]`、`.delegation[data-tone]`、`.worker-flow .log[data-tone]`、`.log pre .trace-op` 实时着色，以及 `768px` 平板端 `#chat` 容器查询启用后悬停工具条不产生孤立时间戳行。
   - 如需更新 [docs/ui-v2-alignment.md](../docs/ui-v2-alignment.md) 中的基线 SHA-256 与两项已收敛差异状态，请在 Codex 下一轮同步。
2. **正式客户端落地（React + TS 共享层 / Electron Windows / Capacitor 移动端）**：
   - **6 组对话与工作台语义令牌**：将 `--bm-bot-bubble` / `--bm-user-bubble` / `--bm-work-bar` / `--bm-work-well` 纳入共享主题 Token 表，确保 Bot 私聊气泡与 Worker 工作台同源又具清晰用途区分。
   - **Bot IM vs Worker 会话双模板组件**：
     - Bot IM 模板：`MessageBubbleGroup`（连续气泡首/中/尾圆角、三点波浪输入指示、克制回执、悬浮微胶囊操作条、嵌入式 `DelegationCapsule`、发送键恒定为发送）；
     - Worker 模板：`WorkerContextBar`（返回委派人胶囊 + 目标 + 语义状态徽章）、`ExecutionTraceCard`（实时工具调用动词着色与可折叠终端输出）与显式执行控制（停止 / 暂停 / 恢复 / 排队 / 置顶）。
   - **移动端触控与系统集成**：原生端实测 iOS / Android 软键盘弹出时 `#chat > footer` 安全区与底部滚动锚定、长按消息气泡触发引用/修改/撤回（可配合当前行内轻操作条升级为触控上下文菜单），以及系统级 Reduced Motion 与真机 60fps 滚动表现。
3. **本轮未触碰范围确认**：
   - 未修改 `server/` 任何源码；未改动 `shared/team-plan.cjs` 或 `checks` 104 项核对清单；未执行 `git commit` / `git push`。

---

## 九、V4 增量迭代：黏黏球 Worker 形象、左栏按需展开层级与全局 Bot「工作」面板精修（2026-12-17）

> 作者：Antigravity | 日期：2026-12-17  
> 依据：用户本轮对 B 方案 Worker 黏黏球形象（参考《黏黏世界》灵动大眼圆球）、左栏联系人与 Worker 层级、全局 Bot 右栏「工作」面板与任务详情弹窗、聊天任务干预及三端整体品质的优化要求；结合 [UI_DESIGN_SPEC.md](./UI_DESIGN_SPEC.md)、[docs/team-awareness.md](../docs/team-awareness.md)、[prototype/README.md](../prototype/README.md)，以及对「场景 → 全局工作 · 并行调研与审稿（`workDemo`）」在桌面 `1440×900` 与手机 `390×844` 的全流程实机体验与像素审计。  
> 原型校验和（SHA-256 前缀）：`6892c9c2c39e`（仅修改 [prototype/BotMeld.html](../prototype/BotMeld.html) 与本文档，**未触碰任何 `server/` 源码**）。

### 9.1 本轮核心改动清单（严格保留全部 `data-do` 契约、状态模型、继承与干预逻辑）

#### 1. B 方案黏黏球 Worker 形象体系与状态动效（`workerArt()` `L18032–L18120` · CSS `L7590–L7720`）
- **原创黏黏球生命感造型（取消身体、完整继承创建者特征）**：
  - 饱满微弹性圆球廓形 + 清透顶光/色相和谐径向球体光泽（去除了原先浅绿/浅粉球底偏灰暗的泥感阴影），完整继承 6 类创建者 Bot 的配色、耳朵与头顶标志（`琥珀` 猫耳双叶、`小波` 垂耳轻头带、`桃酥` 兔耳、`松果` 熊耳、`阿栗` 狐耳、`米粒` 侧耳天线）。
  - 标志性非对称大眼上移避让右下工具区，搭配深瞳双高光（主高光 + 微次高光）、`asking` 好奇微挑眉、`paused` 舒适闭眼 + `z`、`done` 弯月笑眼 + 亮星。
- **18–24px 小尺寸高辨识度工具体系**：
  - 为 6 种工具（`lens` 放大镜、`wrench` 扳手、`brush` 画笔、`pencil` 铅笔、`graph` 图表、`book` 书本）增加 `paint-order="stroke"` 洁净白光描边与防遮眼右下锚位，并在 `sz < 28` 下自动精简书页细纹等噪点，使 `18px / 24px` 侧栏与气泡内小工具清晰可读、不与眼睛和深浅背景糊成一团。
- **5 种状态精细动效（全量尊重 `prefers-reduced-motion: reduce`）**：
  - 拆出独立 `.orb-pupils` 与 `.pet-eyes` 层级，实现：`idle` 弹性呼吸（`orbSquish`）+ 自然眨眼（`orbBlink`）+ 好奇左顾右盼（`orbGlanceIdle`）；`working` 专注微弹 + 视线跟工具（`orbGlanceWork`）+ 工具轻点工作（`orbInspect`）；`asking` 歪头抬头求关注（`orbAskTilt` / `orbGlanceAsk`）；`paused` 轻降饱和度与慢呼吸（`orbSleep`）；`done` 开心小跳与工具庆祝（`orbHop` / `orbCelebrateTool`）。
- **Worker 形象编辑体验优化（`L18905–L18910`、`L8272–L8315`）**：
  - 在 Worker 编辑器头像下补齐 `换形象` 轻提示（保持 `#memberForm .portrait-button svg` 实时更新契约），并将 `工具` 下拉与 `外形跟随创建者 / 恢复跟随创建者` 整合为清爽的横向浅灰配置条 `.worker-options`。

#### 2. 左侧联系人与按需展开的 Worker 层级（`member()` `L9124–L9170` · CSS `L7722–L7865`）
- **「跟进 N 项工作」与展开箭头精准对齐（零遮挡、零跳动）**：
  - 固定 `.global-shortcuts` 与联系人名左侧严格齐平、右侧与 `contact-meta`（时间/未读数字）严格错开；显式锁定 `.desk-link` 与 `.member-fold` 的 `min-height: 22px; height: 22px`（移动端 `24px`），彻底消除悬停高亮上溢遮挡联系人名称及触控端孤立灰圆的问题。
  - 通过 `data-tone="live|warn|idle"` 为 `跟进 N 项工作` 增加柔和脉冲蓝点、`需要你处理` 呈现暖琥珀点，悬停呈现轻胶囊底色，明确区分「点文字看工作面板」与「点箭头展开 Worker」。
- **全局助手 Worker 统一层级导轨与状态着色**：
  - 为 `nav .global-row + .worker-list` 补齐与项目 Worker 一致的左侧细竖导轨（`border-left: 1.5px solid var(--bm-line)`）；`.worker-row` 头像微升至 `20px` 并锁定名称、图钉 `.pin-mark` 与状态槽位，为 `.worker-state` 按 `data-tone` 赋予克制语义色（浅/深三主题均清晰可辨，不引发布局跳动）。

#### 3. 全局 Bot 右栏「工作」面板与任务详情弹窗（`workPanel()` / `privateTask()` `L19721–L19785` · CSS `L7867–L8245`）
- **轻量、一眼可读的「工作」面板（拒绝密集后台表）**：
  - 以单一轻分组容器 `.desk-list` 承接「正在跟进」与「历史工作」（零卡片套卡片）；每行 `.desk-item` 采用「左侧 `32px` 黏黏球 + 右侧标题/时间首行对齐 + 等宽 `T-n` 编号与实时进度行 + 语义状态徽章/来源胶囊（跨项目/同伴转交）」三层清爽排版。
  - 为 `.desk-item:focus-visible` 采用内嵌聚焦环（`inset 0 0 0 2px var(--bm-accent-ring)`），避免被圆角容器裁切。
- **任务详情弹窗与移动端底部抽屉（`#privateTask`）**：
  - 头部升级为 `44px` 黏黏球 + 标题与内联状态徽章 + 委派路径/引擎信息；本轮要求/独立复核/补充要求收进单一轻底卡片 `.task-brief-card`。
  - 原生只读子代理（`原生子代理 · 去重（只读示例）`）升级为虚线描边 `.log.subagent-readonly` + `只读示例` 胶囊，一眼区分于可控 Worker。
  - 操作栏（`查看 Worker / 置顶 / 暂停·恢复 / 返回负责人`）视觉高度与圆角统一；底部 `工作记录` 以自定义平滑箭头与轻圆点时间轴取代生硬原生 `▶`。

#### 4. 聊天并行委派胶囊、深色对比度与移动端精修（`L8823–L8837`、`L8247–L8355`）
- 聊天中多个并行委派由 `.work-links` 整齐流式排布，Worker 小球微升至 `22px`，为 `warn`（暂停）与 `done`（完成）补齐统一语义圆点；将 `查看工作` 链接统一为柔和次级胶囊。
- 针对深色三主题适度提升次级时间/来源/状态文字对比度；收紧手机端用户消息下方操作与回执间距，保障 `390px` 与 `320px` 下触控舒适且零横向溢出。

### 9.2 本轮实测验证结果（Antigravity 2026-12-17 实跑全绿）

1. **全部 15 套 Playwright 回归测试（含 `audit-playwright.cjs` 审计预加载）— `15 / 15` 全绿，0 控制台 error，0 外部网络请求**：
   - `[1] prototype/verify-workers.cjs`（`pages: 4, errors: 0, external: 0`，`1440 / 390 / 768 / 320` 全通过：黏黏球工具/继承/独立修改/恢复继承、默认收起、工作面板、聊天干预、直接直聊与复审复用）
   - `[2] prototype/verify-conversations.cjs`（`pages: 4, errors: 0, external: 0`，`1440 / 390 / 320 / 768` 全通过）
   - `[3] prototype/verify-roles.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[4] prototype/verify-team.cjs`（`pages: 1, errors: 0, external: 0`）
   - `[5] prototype/verify-polish.cjs`（`pages: 1, errors: 0, external: 0`，V2 7 大项全通过）
   - `[6] prototype/verify-workbench.cjs`（`pages: 1, errors: 0, external: 0`）
   - `[7] prototype/verify-messages.cjs`（`pages: 2, errors: 0, external: 0`）
   - `[8] prototype/verify-access.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[9] prototype/verify-browser.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[10] prototype/verify-input.cjs`（`pages: 6, errors: 0, external: 0`）
   - `[11] prototype/verify-integration.cjs`（`pages: 3, errors: 0, external: 0`）
   - `[12] prototype/verify-questions.cjs`（`pages: 4, errors: 0, external: 0`）
   - `[13] prototype/verify-services.cjs`（`pages: 4, errors: 0, external: 0`）
   - `[14] prototype/verify-speech.cjs`（`pages: 4, errors: 0, external: 0`）
   - `[15] prototype/verify.cjs --all`（`pages: 2, errors: 0, external: 0`，390 & 1440 全部 104 项通过）
2. **静态卫生校验**：裸 `.dark` 选择器 `0` 处；`<style>` 外部 URL `0` 处；`server/` 源码零改动。
3. **三端与多主题视觉截图复检**：覆盖 6 种物种 × 7 种工具 × 5 种神态的 `18px / 24px / 44px / 72px` 黏黏球矩阵、桌面端（柔雾浅 / 温润浅 / 星砚深）`workDemo` 全流程与任务详情弹窗、手机端 `390×844` 聊天/左栏抽屉/右栏「工作」抽屉（浅色 + 星砚深）及 `#privateTask` 底部抽屉。

### 9.3 后续交付 Codex 对齐建议

1. **正式跨端客户端组件复用**：
   - 将 `workerArt()`（6 物种继承 + 6 工具 `18–24px` 描边简化策略 + `.orb-pupils` 独立眨眼/观望层）抽为跨端共享 SVG 组件 `WorkerOrbAvatar`，与常驻 Bot 完整宠物组件 `BotPetAvatar` 共用同一份 `pet` 颜色/物种配置与继承规则。
   - 共享端落地 `GlobalWorkPanel`（`.desk-list` / `.desk-item` / `.desk-badge` / `.desk-source`）与 `TaskDetailSheet`（`.task-brief-card` / `.subagent-readonly` 虚线只读区 / `.task-history-box`），移动端直接复用底部抽屉承载。
2. **回归测试扩展建议**：
   - 可在 `verify-workers.cjs` 或 `verify-polish.cjs` 中补充两项轻量视觉保护：验证 `.global-shortcuts .desk-link` 高度 `<= 26px` 不上溢遮挡联系人标题，以及 `#privateTask .subagent-readonly` 虚线只读子代理样式和 `.desk-badge[data-tone]` 语义属性。

---

## 十、V5 增量迭代：入口 Bot 汇总 Worker 请求、聊天定向回答、权限审批与左栏防重叠精修（2026-12-17）

> 作者：Antigravity | 日期：2026-12-17  
> 依据：用户反馈左栏项目设置按钮与橙色待处理数字气泡重叠问题，以及对「入口 Bot 汇总 Worker 提问与审批」的视觉与交互精修要求；结合 [UI_DESIGN_SPEC.md](./UI_DESIGN_SPEC.md)、[docs/team-awareness.md](../docs/team-awareness.md)（`提问和审批回到原委托对话`）、[prototype/README.md](../prototype/README.md)（`在入口对话处理 Worker 请求`），并对全部三个路由示例（`经 Bob 交给 Alice` / `直接委托 Bob` / `直接管理 Worker`）在 `320 / 390 / 768 / 1440` 四宽度与三主题浅/深模式下完成实机体验与像素验收。  
> 原型校验和（SHA-256 前缀）：`47e9ed8301f4`（仅修改 [prototype/BotMeld.html](../prototype/BotMeld.html) 与本文档，**未触碰任何 `server/` 源码**）。

### 10.1 本轮核心改动清单（完整保留路由逻辑、去重规则、`data-do` 契约与直接访问 Worker 能力）

#### 1. 左栏项目设置按钮防重叠与待处理数字徽标体系（`L5871–L5894`、`L8365–L8412`、`L9815–L9822`）
- **彻底修复桌面悬停项目设置按钮遮挡待处理气泡**：
  - 原 `nav .project-hub-btn` 固定在 `right: 28px`，正好与 `46px` 宽的 `.project-tail` 内 `.request-count` 重叠。现调整至 `right: 54px` 并为悬停态项目名预留 `padding-right: 28px`，实测桌面端 `hubRight = 195px`、`badgeLeft = 199px`（净间距 `+4px`，零遮挡且待处理数字与下方 `Alice / Bob` 数字严格同列零抖动）；移动端抽屉保持流式排布（`chevRight = 328px`、`hubLeft = 341px`，零重叠）。
- **待处理（`.request-count`）与普通未读（`.contact-meta .count`）直观区分**：
  - 待处理徽标采用暖琥珀半透明描边圆胶囊（`--bm-warn-soft` + `1px` 琥珀细环 + 等宽加粗数字）；同步优化温润主题下普通未读胶囊为沉稳中性色，确保三套色系明/暗双模式下均一眼区分「需你决定」与「普通未读」。
  - `pendingBadge(n, key)` 通过纯内存 `prevBadgeCounts` 仅在数字新出现或递减时触发一次轻弹反馈（`bm-badge-pop`，`280ms`；`prefers-reduced-motion: reduce` 下关闭），不引发布局跳动。

#### 2. 对话中的 Worker 请求汇总（`requestRow()` `L10171–L10185` · CSS `L8414–L8595`）
- **贴近真实助手转交的对话化呈现**：
  - `.request-list` 采用呼应 Bot 气泡左锚廓形的圆角纸面轻卡（`border-radius: 20px 20px 20px 8px` + 微暖琥珀细边），去除厚重后台列表分割感；每条 `.request-row` 左侧顶部对齐 `26px` 可点击 Worker 黏黏球（展开详情时头像绝不悬空错位）。
  - 信息元行清晰分层：**Worker 名** + **转达徽标**（`经 Bob`，仅多级转达时出现）+ **语义类型标**（`提问` 柔蓝 / `申请写入` 暖琥珀）+ **等宽时间戳**；下方主标题突出「需要你决定的具体事项」。
- **审批操作层次与防误触设计**：
  - 审批详情 `<details class="request-scope">` 替换丑陋原生 `▶` 为平滑自定义细箭头，展开后以微下沉等宽终端区（`--bm-work-well`）清晰呈现命令、写入目标与安全边界。
  - `批准本次` 保持清晰主操作，`退回` 改为柔和描边次级键并在移动端加大间距（`9px–10px`），降低触控误触风险。

#### 3. 提问卡片与「在聊天中回答」联动体验（`questionCard()` / `answerHint()` `L10198–L10276` · CSS `L8597–L8755`）
- **提问卡（`#ask-card`）温暖对话化**：
  - 卡片顶部引入 `26px` Worker 黏黏球（置于 `<span class="ask-ava">`，严格保留 `稍后回答` 为 `.ask-head` 内唯一按钮以兼容 `verify-questions.cjs`），搭配平滑入场动效、清晰选中光环选项卡、`建议` 语义胶囊、轻底色补充输入框与带气泡图标的 `在聊天中回答` 胶囊。
- **「在聊天中回答」上下视觉闭环**：
  - 点击气泡按钮（`askChat`）进入定向聊天回答时：对话流内对应 `.request-row` 自动高亮（`.is-answering` 同心内圆角柔光 + `下方回复中` 胶囊 + 亮起气泡图标）；底部 `#send.compose.answering` 亮起轻柔焦点光环，顶部平滑展开 IM 引用式回复条 `.answer-hint`（含 `20px` Worker 黏黏球、`在聊天中回复 · 样本核查` 与原题标题及轻取消按钮），输入框占位文案动态切换为 `写下给 样本核查 的回答，按 Enter 发送…`。

#### 4. 处理完成后的轻回执反馈（`submittedAnswers()` `L10278` · `timeline()` `L9882` · CSS `L8757–L8852`）
- 将已回答记录 `details.ask-record` 与已批准/已退回记录 `details.log.switch-record` 统一为轻量折叠回执胶囊：去除原生 `▶` 改用平滑自定义箭头，前缀语义状态圆点（已回答/已批准柔绿、已退回暖琥珀），展开区留白清晰并保留时间戳与经手链路；新增记录时带自然淡入动效，与左栏、总览、收件箱及移动端快捷成员栏同步更新。

#### 5. 移动端（`320 / 390`）与三主题浅/深适配（CSS `L8854–L8902`）
- 收紧窄屏下 `.request-list`、`#ask-card`、`.answer-hint` 与 `.mobile-roster .request-count` 的垂直密度，在 `≤ 440px` 容器内将操作按钮整行右对齐并自动换行，确保审批与提问卡同时可见时依然留有对话空间，且 `320 / 390 / 768 / 1440` 四宽度严格零横向溢出。

### 10.2 本轮实测验证结果（Antigravity 2026-12-17 实跑全绿）

1. **全部 15 套 Playwright 回归测试（含 `audit-playwright.cjs` 审计预加载）— `15 / 15` 全绿，0 报错，0 外部网络请求**：
   - `[1] prototype/verify-questions.cjs`（`pages: 4, errors: 0, external: 0`，`390 / 1440 / 320 / 768` 四宽度全通过：多级转达、直接委派、原地问答与审批、旧申请失效、暂存、草稿隔离等）
   - `[2] prototype/verify-workers.cjs`（`pages: 4, errors: 0, external: 0`，`1440 / 390 / 768 / 320` 全通过）
   - `[3] prototype/verify-team.cjs`（`pages: 1, errors: 0, external: 0`）
   - `[4] prototype/verify-conversations.cjs`（`pages: 4, errors: 0, external: 0`，`1440 / 390 / 320 / 768` 全通过）
   - `[5] prototype/verify-polish.cjs`（`pages: 1, errors: 0, external: 0`，V2 7 大项全通过）
   - `[6] prototype/verify.cjs --all`（`pages: 2, errors: 0, external: 0`，390 & 1440 全部 104 项通过）
   - `[7–15]` 其余全部 9 套 `verify-{workbench,messages,roles,access,browser,input,integration,services,speech}.cjs` 均零错误通过。
2. **几何防重叠与静态卫生校验**：
   - 桌面 `1440×900` 悬停 `睡眠与记忆`：`hubRight = 195 < badgeLeft = 199`（`+4px` 净间距，`overlapsBadge = false`、`overlapsChev = false`）；
   - 手机 `390×844` 左抽屉：`chevRight = 328 < hubLeft = 341`（`overlaps = false`）；
   - 裸 `.dark` 选择器：`0`；`<style>` 内外部 HTTP(S) URL：`0`；`server/` 源码零改动。

### 10.3 后续交付 Codex 建议

1. **自动化视觉守卫**：建议在 `verify-polish.cjs` 的 `projectHub()` 中加入桌面悬停 `.project-hub-btn` 与 `.project-tail .request-count` 的非重叠边界断言（`hub.right < badge.left`），防止后续调整左栏列宽时再现重叠。
2. **正式跨端组件映射**：共享客户端可将 `.request-list` / `.request-row`（含 `is-answering` 联动态）、`#ask-card`、`.answer-hint` 与 `.ask-record` / `.switch-record` 拆为独立展示组件，沿用本轮确定的语义徽章、虚线/实线层次与防误触间距规范。
