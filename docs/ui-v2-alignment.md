# BotMeld UI V2 对齐报告

2026-12-17 · [交接依据](../antigravity/HANDOFF_CODEX_UI_V2.md) · [功能核对表](../prototype/requirements.md) · [客户端计划](v0.1-plan.md)

> 本文记录 HTML 交接时的测试结果。当前实现为 [React 共享 UI 与 Electron 预览版](../clients/README.md)，实接功能、验证范围和后续移动端适配见该文档。`clients/windows/` 保留作 WinUI 早期对照。

**结论**　交接稿第五节指定的 12 组原有回归和 1 组新增回归均已通过。另有一处跨项目滚动行为与第二节不一致，建议保留为待修项。测试基线可以用于接下来的逻辑开发。本次对齐只改动项目文档与测试。回归期间工作区的 HTML 另有更新，以下记录区分两次版本。

## 请 Antigravity 核对的差异

| 项目 | 当前证据 | 建议 |
|---|---|---|
| 跨项目滚动 | 在 1280 × 430 下打开 Alice 的「成员」页，展开左栏「BotMeld 开发」，将右栏向下滚动 120 像素，再切到开发项目的协调者 Lin。页签保留，滚动值仍为 120，新页可滚动 291 像素。交接稿 §2.5 预期为 0。见 [go](../prototype/BotMeld.html#L7079)，重绘后只比较页签就写回旧值。 | 同项目保留当前位置，跨项目保留兼容页签、清除旧位置。修复后给 tabs 补上这个断言。目前用例覆盖同项目保页和不兼容页签回退。 |
| 星砚雅青浅色背景 | [普通选择器](../prototype/BotMeld.html#L4352)与交接表为 `#f5f6fb`，[后面的 body 规则](../prototype/BotMeld.html#L4426)覆盖为 `#f8f9fd`。实测计算值为后者。 | 迁移时先以实际画面为准，统一色值后再锁定该背景的断言。 |
| 注意力标记 | [工位](../prototype/BotMeld.html#L8413)用 `.attn-fan .fan-w path`，形象工坊的 [SVG](../prototype/BotMeld.html#L15598) 用 `.pet-crown-fan`。 | 以提示含义和数量验收。工位实测两名待处理成员各有三道扇形标记。旧稿中的倒三角已被替换。 |
| 外观记忆 | 选星砚雅青后刷新，原型恢复柔雾纸面浅色。当前 [currentThemeState](../prototype/BotMeld.html#L7162) 从 body 类名读取。 | 正式端落实本地偏好。演示数据刷新重置不能作为跨端持久化验收。 |

## 客户端复用与实施顺序

沿用 React + TypeScript 共享 UI、Electron Windows 和 Capacitor 移动端。[早期 WinUI 3 工程](../clients/windows/)只做源码比对。以下排期对应第一版计划的四个步骤，第 1 步仍优先验证引擎通信。

| 顺序 | 早期 Windows 工程 | 共享客户端交付与验证 |
|---|---|---|
| 2 · 项目数据 | [Workspace.cs](../clients/windows/Workspace.cs#L24) 有名称、路径、成员和字符串记忆，缺图标、色调及单条记忆的共享范围。 | 项目设置按项目 ID 读写。改名不改工作目录。用稳定记忆 ID 处理同文条目，由 Server 校验共享、检索与撤销。 |
| 2 · 外观与导航 | [Workbench.cs](../clients/windows/Workbench.cs#L24) 有两套色系和明暗，切成员时重置 pane。[Dialogs.cs](../clients/windows/Dialogs.cs#L16) 使用 ContentDialog，未见 V2 返回栈。 | 复用色值、图标、动画曲线和双行排版。抽出三套色系及明暗开关、兼容页签选择、单返回键和滚动恢复。子页只保存上级路由参数和滚动值，关闭整窗时清空。 |
| 3 · 成员与协作 | [Conversation.cs](../clients/windows/Conversation.cs#L203) 有侧栏、成员列表和预览，未见组织图和物理星图。 | 从成员归属生成组织图，从有时间与来源的事件生成协作图。复用 SVG、坐标、阻尼与光点算法。选择节点只更新详情，点工位才切换对话。不可见时停止动画循环。 |
| 4 · 恢复与真机 | 现有浏览器回归未验证安装包、系统手势或硬件性能。 | 验证两台设备上的项目更新与本地布局互不覆盖。实测 Windows 缩放与键鼠、移动端手势和返回操作、系统减弱动态效果、后台恢复与帧率。 |

**平台边界**　共享组件可继续使用 CSS、DOM、SVG 与 requestAnimationFrame，需将单文件里的全局变量、字符串动作和事件绑定拆成组件状态与有类型的操作。设备外壳提供系统返回、窗口生命周期、安全区、系统偏好等适配。若以后仍维护 WinUI，可用 WebView2 承载同一图层，或用 Win2D CanvasControl 重做绘制、命中测试和动画，原生控件另接主题资源及滚动恢复。本轮没有新增第二套客户端实现。

### 数据归属建议

| 数据 | 建议保存范围 | 约束 |
|---|---|---|
| 项目 name、icon、iconColor，记忆与 share | Server 按项目同步 | 默认 folder 和空色调。10 个图标键、默认色加 6 个指定色。共享后仍受项目授权约束。 |
| palette、mode | 本机按用户保存 | mist、warm、astral 与 light、dark 独立选择。主题限定在应用根节点。 |
| 页签、滚动位置、modalStack、modalCurrent | 当前窗口 | 同页按项目和成员范围恢复，窄屏切换对话收起抽屉。弹窗不跨重启。 |
| _orgZoom、_netZoom、_netPan、_orbPos | 默认只保留当前会话，按项目隔离 | 组织图 45%–185%，星图 22%–225%。平移为屏幕像素，归一化节点坐标允许超出 0–1。动画目标 _orgZoomTarget、速度和帧句柄不落库。 |

仍待决定的是外观是否跟随账号跨设备同步，以及手动摆放的节点是否要在下次打开项目时恢复。建议先保留设备独立外观，确认有复用需求后再按用户、设备和项目保存布局。折叠项目显示提问者头像、超宽屏并排第三内容栏继续留作可选增强。

## 自动化验收

新增 [verify-polish.cjs](../prototype/verify-polish.cjs)，七类断言对应交接稿 §5.1。

| 检查 | 实际覆盖 |
|---|---|
| themes | 六组色值和按钮选中态，宿主 html 加 dark 前后主要区域计算样式一致，手机顶栏明暗切换。 |
| projectHub | 悬停入口、右键、改名、图标与色调、记忆添加与共享开关及删除，编辑期间原对话不变。 |
| navigation | 两条真实钻入路径，唯一顶栏返回、上级短标题、恢复原页与滚动误差 ≤ 2 像素，Esc 清栈。 |
| tabs | 四种页签互切 Bot，跨到不支持该页的全局助手及返回项目时回退。 |
| organization | 5 个节点、2 个 Worker 置顶、当前工位和待处理标记，检查右栏与组织图内层位置偏差 ≤ 2 像素。 |
| constellation | 组织图平滑缩放，星图真实滚轮缩至 23% 以下确认光点与热区，拖出原宽度并检查所有节点位移，双击空白恢复 100% 且保留手动摆放，单独重置布局，减弱动态时无持续帧循环。 |
| layout | 1440、768、390 宽度分别测导航、3 个右栏页、4 个弹窗。测量滚动宽度与副标题所在行。 |

[verify-team.cjs](../prototype/verify-team.cjs) 把沙箱 HTML 预览移到安装模拟时钟之前，避免时钟脚本注入受限 iframe，同时增加控制台错误断言。[verify-workbench.cjs](../prototype/verify-workbench.cjs) 首轮在 1080 宽度取到缩放前的 520，重排后实际为 408。补上布局就绪等待，保留拖拽后的严格宽度检查，连续三轮通过。

### 已知差异的手动复核

在 1280 × 430 的浏览器视口打开原型，进入 Alice 的「成员」页。展开「BotMeld 开发」后在开发者工具控制台运行下列命令。随后点击 Lin，再运行第二行，比较两次输出。切换到星砚雅青浅色后可用最后一行读取生效的背景色。

```js
document.querySelector('#pane').scrollTop = 120
document.querySelector('#pane').scrollTop
getComputedStyle(document.body).getPropertyValue('--bm-ground')
```

### 验证记录与复跑

本轮另检查了四份文档的 72 个本地链接与下方 Bash 示例语法，均通过。静态检查未发现外部 CSS 地址或独立的 `.dark` 选择器。

Linux · Node.js 24.20.0 · Playwright 1.61.1 · Chromium headless shell 153.0.8010.12。以下为仓库根目录 Bash 命令。Node 可解析 Playwright，使用预装浏览器时设置 CHROME_PATH。

```bash
set -e -o pipefail
for suite in prototype/verify.cjs prototype/verify-*.cjs; do
  args=()
  if [ "$suite" = prototype/verify.cjs ]; then args=(--all); fi
  node --require ./prototype/audit-playwright.cjs "$suite" "${args[@]}"
done
```

[审计预加载脚本](../prototype/audit-playwright.cjs)统计各套件页面的控制台 error、未捕获异常和外部请求。初次检查分别运行原有 12 组与新增 polish，更新后将同一组命令分两批复验。各套件最终均通过，错误和外部请求均为 0。浏览器套件使用 127.0.0.1 本地网页样例。未连接真实后端。以下命令用于文档更新、测试修正后单独复验。

```bash
node --require ./prototype/audit-playwright.cjs prototype/verify.cjs
for script in prototype/{audit-playwright,verify-polish,verify-team,verify-workbench}.cjs; do node --check "$script"; done
for attempt in 1 2 3; do node --require ./prototype/audit-playwright.cjs prototype/verify-workbench.cjs; done
node --require ./prototype/audit-playwright.cjs prototype/verify-polish.cjs
sha256sum prototype/BotMeld.html antigravity/HANDOFF_CODEX_UI_V2.md
```

[verify.cjs](../prototype/verify.cjs#L199) 逐字比对内嵌 shared/team-plan.cjs，并比较 104 项的编号、标题、入口、提示和顺序。`--all` 在 390 和 1440 两种宽度分别打开全部 104 项。禁用脚本时只读预览可见，启用脚本后进入工作台。交接稿 SHA-256 前缀保持 `45690b6718c3`。HTML 从 `a2fe31308a90` 更新为 `87433cfd7d1e` 后，原倒三角选择器检查失败。对照新的 SVG 调整工位检查，重新运行完整 13 组。这些检查不证明真机 60 fps、系统 WebView 的表现或三端数据同步。
