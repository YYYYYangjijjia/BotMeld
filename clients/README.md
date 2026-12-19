# BotMeld 共享客户端

## 0.3.10 · 服务可用性

Windows 和 iPhone 在「设置 → 服务与状态」查看服务的认证、额度及最近调用异常，可将常用卡片置顶。调用记录区分参数错误、权限拒绝、限流、空结果和待核对的操作。需要支持[服务监控](../docs/monitoring.md)的 Server 并启用相应目标。

## 0.3.8 · Mobile Phase 1

Windows 和 iPhone 共用 React、TypeScript 与 Server 协议。支持管理设备改名、生成一次性配对二维码、分 Bot 配置本机通知及处理设备请求。见[开发和测试](../docs/mobile-phase-1.md)与[真机 IPA 安装指南](../docs/ios-distribution.md)。

[共享 React 工作台](src/index.tsx)连接你自己的 [BotMeld Server](../server/README.md)。安装包和便携包都支持带路径的 HTTPS 地址、本机服务或 SSH 转发。首次连接时没有预设主机和示例数据。

## 0.3.6 新增的工作方式

配套新版 Server 后，管理设备在「设置 → Skill 库」维护通用方法，在「设置 → 服务与状态 → 服务连接 → MCP 服务」核对来源、测试连接、选择工具和启停。成员和项目设置可查看对应范围。连接与授权存于 Server，监控置顶保留在本设备。见[首次配置、复用 TikHub 和授权边界](../docs/capability-discovery.md)。

在私聊中直接说明以后的工作偏好，点开消息下方的变更记录核对差异、确认或撤销。单次要求可直接覆盖默认偏好。需要独立判断时可在派工时选择 Worker 的引擎、模型和思考强度。临时执行者可从工作面板查看，需要持续跟进时可保留。入口对话继续接收新消息。

从 0.3.5 升级时请先更新 Server，再到「设置 → 关于与更新」检查客户端更新。

## 第一次在 Windows 上使用

桌面端适用 [SUL 1.0](../LICENSE)。个人自用和企业内部使用免费，收费托管或商业再分发需[另行授权](../COMMERCIAL.md)。在安装目录或解压后的 BotMeld 目录中可查看 `BotMeld-LICENSE.txt` 和[第三方声明](../docs/third-party.md)。

1. 使用自己的 [Linux Server](../server/README.md#连接桌面客户端)，在交互式终端启动它。已有服务时跳过启动步骤。跨设备访问推荐[配置 HTTPS](../server/README.md#https-接入)，同一地址可供不同设备分别配对。
2. 从 [GitHub Releases](https://github.com/YYYYYangjijjia/BotMeld/releases/latest) 下载 x64 安装包及对应的 `.sha256`，核对来源和摘要后运行。选择当前用户可写的专用目录。当前安装包没有 Windows 代码签名。便携版请完整解压。
3. 打开「BotMeld」，选择「HTTPS 服务器」。输入自己部署的完整基地址，例如 `https://server.example.com/botmeld`，保留路径前缀，无需追加 `/v1`。这个地址是 API 入口，需在客户端使用。
4. 将服务器终端显示的整段 `BM1.` 配对码粘贴到「一次性配对码」，给设备起名，选择「连接工作台」。终端签发的管理设备邀请三分钟内一次有效，过期按回车换新。也可以让已配对管理设备在「设置 → 服务器与设备」生成另一个邀请。不要把配对码发到聊天里。
5. 建议先选「新建全局助手」，取名 Alice。打开设置里的「Codex 与用量」检查登录和可用模型。也可以「新建项目 → 轻量启动」，直接和项目协调者交流。

如需在 PowerShell 校验下载，将安装包与对应的摘要文件放在同一个目录，将下方文件名改为实际版本。摘要只能核对文件内容，请另行确认来源。

```powershell
$package = "BotMeld-Setup-0.3.8-x64.exe"
$expected = ((Get-Content -LiteralPath "$package.sha256" -Raw -ErrorAction Stop) -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $package -ErrorAction Stop).Hash -ne $expected) {
    throw "SHA-256 校验不符，请重新获取两个文件。"
}
Start-Process -FilePath ".\$package"
```

### 通过 SSH 自动配对

从 v0.3.1 开始支持这条路径。服务器须先[启用自动配对](../server/README.md#通过-ssh-自动配对)。

1. 在「HTTPS 服务器」下点「通过 SSH 自动配对」。用运行 Server 的系统账户及已验证过的 OpenSSH 别名登录。确认密钥可以免交互使用。
2. 输入主机和设备名，点「自动配对并连接」。默认由服务器提供 HTTPS 基地址。如果填写地址，客户端会核对它与服务器设置是否一致，包括路径前缀。
3. 成功后，这台设备可管理其他设备。配对码由桌面主进程接收和兑换，页面不会显示。日常启动、实时消息和断线重连都通过 HTTPS 或 WSS，不再使用 SSH。

旧服务或只需要普通权限时，选「手动输入配对码」。没有 HTTPS 入口时，选择「SSH」保持隧道连接。

### 个人 SSH 配置

没有 HTTPS 入口时，打开同一个 BotMeld，在配对页选择「SSH」。填写系统 OpenSSH 别名或 `用户名@主机名`、设备名和一次性配对码，点「连接工作台」。客户端在后台建立隧道，断线和重启后会重新连接，退出时关闭自己的隧道。Server 独立运行。自定义 BotMeld 端口可展开主机下方的端口设置，默认 47380。

- 首次连接请在系统 OpenSSH 中核对主机指纹。使用能免交互登录的密钥，需要口令的密钥可先载入 [ssh-agent](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement)。SSH 端口、身份文件和跳板机通过 `%USERPROFILE%\.ssh\config` 的主机别名设置。建议使用只配置登录参数的别名。应用不会自动接受新指纹或保存 SSH 密码。
- 「本机」用于本机服务或手动转发。旧版已配对的回环地址会保留，继续使用原转发即可。客户端不会猜测它属于哪台 SSH 主机。改为内置 SSH 前，先保存未发送的草稿，再清除本机连接并用新配对码连接。
- 若要临时在远端启动 Server，可另用程序目录里的 `Connect.cmd` 并选择「本机」。输入主机及远端目录，保持启动服务的终端打开。日常连接已有服务时直接用配对页即可。

可选的 `%APPDATA%\BotMeld\ssh.json` 使用 UTF-8。配对页仅在选择「SSH」后读取其中的主机名，其他字段供临时启动脚本使用。配置不随应用分发。

```json
{
  "host": "my-server",
  "serverDir": "/srv/botmeld/server"
}
```

- 运行 `Connect.cmd` 后直接回车使用该配置。手动输入主机名会重新询问目录，不向其他主机传递旧目录或 PATH。
- 如果远端找不到 npm 或 Codex，可加可选字段 `"path": "/usr/local/bin:/usr/bin:/bin"` 设置本次远端进程的 PATH。只填自己信任的绝对路径。目录仅支持英文字母、数字及 `/._+-`，复杂路径请改用[手动启动](../server/README.md#连接桌面客户端)。
- SSH 端口、身份文件和跳板机沿用 OpenSSH 配置。此文件只存主机和路径，勿填密码、密钥或配对码。清除设备配对不会删除此文件，转交电脑前请另行删除。

### 选择语言和助手

- 在配对页或「设置 → 界面语言」选择简体中文或 English，立即切换并保存在本机。不会翻译消息、重写既有指令或改变另一台设备的语言。To switch to English, use the language menu on the connection screen or go to Settings → Language.
- 首次进入空白工作台，点「创建全局助手」即可预填日常助理，可直接创建或自行修改。侧栏加号保留空白创建。另有研究助理、软件开发和独立审阅。项目可从协调者、科研探索、软件开发、评议等模板或自由组合起步。
- 在成员、团队或形象编辑页展开预设，命名并保存到自己的 Server。角色、团队、形象库及相关配置在同一用户实例的配对设备间共用。首次接入新 Server 版本时会尝试迁移同一设备原有的库。冲突的同名内容会加序号，旧版不会覆盖较新修改。更新和删除不改变已经创建的成员。旧 Server 仍可能仅在本机保存，请留意入口标注。
- 键盘、麦克风授权、自动发送、监控置顶和显示偏好按设备记录。服务密钥、项目热词和周期计划存在服务器。详见[听写说明](../docs/speech-server.md)。

### 关于与更新

配对页和「设置 → 关于与更新」都可以查看版本。绑定正式发布源的安装版默认自动检查、下载，左下角提示进度。确认「重启并安装」才会应用更新，退出窗口不会自动安装。可关闭自动下载或选择 Beta。服务器中的任务会继续运行。内置 SSH 会自动重连。手动转发时请保持终端打开。

使用 0.2.1 等未绑定更新源的本地包时，请先手动安装一次 [GitHub Release 的 Setup 版](https://github.com/YYYYYangjijjia/BotMeld/releases/latest)。从 0.2.3 起，正式安装版默认在启动约 12 秒后和每 6 小时检查更新。也可手动点「检查更新」。便携版一直采用手动升级。卸载默认保留本机数据，转交电脑前请在「服务器与设备」清除连接。

### 建议先试一次真实派工

发给 Alice 一条消息，比如「请委派一个 Worker 独立核对这组样本，512 条记录有 64 条缺失。让它写一份带小表格的 Markdown 核查报告，等它交回后你再核对并告诉我缺失率。」可以接着问其他问题。模型自主决定怎么工作。要明确指定执行者，点输入框旁的「派工」。

在右侧「工作」里查看具体任务，进入 Worker 干预或回到 Alice 处理问题。授权需要点独立的批准按钮。Worker 交回的版本可从「文件」打开、复制和另存为 Markdown。默认文件名含任务名和版本，同名文件不会被覆盖。收到报告、入口 Bot 核对、任务验收是各自独立的状态。

也可以请 Alice「委派新 Worker 复核 240 份样本中 30 份缺失的比例。让它先用问题卡向我索取本次编号，再把编号和结果写入报告，交给你核对后告诉我」。问题卡出现在 Alice 的输入框上方时，可以继续聊别的话题。点「回答」或卡片上的回复图标，填入自己的测试编号，提交后在报告和原会话里核对它。

### 继续个人原生会话

管理设备可从「项目总览 → 外部会话」按目录查阅，先关联只读，再单独授权发送。需要由项目 Bot 代发时，授权该 Bot 后在原消息上点击「转达」。详见[原生直连、交接与异常核对](../docs/desktop-native-sessions.md)。

### 连接已在 tmux 里运行的服务

已有服务直接在配对页选择「SSH」。如果还需要进入远端专用 tmux 终端，可使用 `Connect.cmd`，输入 SSH 主机，在目录提示处输入 `@running`。也可在本机配置中将 `serverDir` 设为 `@running`。助手会转发原端口并进入现有终端。按回车取得新的短期配对码。已配对的设备通常直接重连。保持终端打开，结束时按 Ctrl+B 再按 D 分离。Ctrl+C 会停止该服务。

这个选项只连接名为 `botmeld` 的 tmux 服务中的 `server` 会话。要在 Linux 端创建这样的会话，可在已经安装依赖的 `server/` 目录中运行 `tmux -L botmeld new-session -d -s server npm run desktop`。此命令不会设置开机自启。未启动过服务时也可以直接按前面的常规目录方式连接。

### 后续连接

使用 HTTPS 或内置 SSH 时直接打开工作台。客户端会核对实例并恢复已配对设备，不需要日常登录 SSH。下面的转发操作仅适用于旧脚本或手动转发。

- **终端还在运行**时，关闭工作台后可直接打开 `BotMeld.exe`。只关闭窗口不会停止服务器上的任务。关闭启动服务的终端、SSH 断开或按 Ctrl+C 可能中断任务，下次打开后先检查待核对项。
- **终端已关闭**时，再运行 `Connect.cmd`。已配对设备通常能自动恢复。密钥存储不可用时只在内存保留当前连接和草稿，应用内会提示。
- **Server 已在其他终端运行**时，只在当前电脑建立端口转发，再打开 `BotMeld.exe`。新设备通过原管理设备「设置 → 服务器与设备」生成邀请。一个状态目录同一时间只能运行一份 Server。
- 已配对时，在「设置 → 服务器与设备 → 切换连接」检查并切换 SSH 或原直连地址。保留配对和草稿。详见[连接方式](../docs/connection.md)。
- **自行部署**时，在 Linux 安装 Node.js 24.15 或更新的 24.x 版本和 Codex，确认相应账户已登录。进入仓库 `server/`，首次执行 `npm ci`，此后在交互式终端执行 `npm run desktop`。端口、数据目录和手动模式见 [Server 说明](../server/README.md#连接桌面客户端)。已有受信任的 HTTPS 反代也可以填写其基地址，应能转发 `/v1` 和 WebSocket，保留授权头。不要将本机 HTTP 端口直接暴露到公网。

手动转发可在 Windows 终端运行以下命令，将 `my-server` 换成已有的 SSH 别名。

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:47380:127.0.0.1:47380 my-server
```

### Windows 通知

在「设置 → 此设备」开启桌面通知。按照 [Electron 的 Windows 通知要求](https://www.electronjs.org/docs/latest/tutorial/notifications#notifications-on-windows)，便携版会检查开始菜单中的应用标识与通知激活标识。如有需要，先弹窗征得同意，再为当前账户创建或更新 BotMeld 快捷方式。取消时不启用。点击「测试通知」可重试。程序会等待系统回执，系统的专注模式和通知权限仍会影响实际可见性。移动了应用目录后请重新测试。停用通知不会删除快捷方式，移除便携版时可同时删除它。

### 消息已保存但没有回复

「服务器已接收」表示消息已持久保存。「已送达引擎」表示引擎接收了该条输入。恢复会话、等待另一端或自动重试时都可以继续发消息，无需复制重发。暂时无法恢复时点「重试」。若显示「需核对」，有「重新检查」时先让 Server 读取原生记录，必要时再核对工具结果。展开「恢复详情」可查看阶段和错误码。详见[会话恢复](../docs/engine-recovery.md)。

### 排查连接

内置 SSH 自动选择空闲的本地端口。手动转发时如果本机 47380 被占用，可把 `-L` 中第一个端口换成空闲端口并同步修改客户端地址。连接错误时先检查登录账户、Server 终端、SSH 转发、实例和配对是否仍然有效。清除本机连接会清空本机草稿和未发送的消息。丢失的设备请通过管理设备撤销访问。

## 已接入的功能

[0.3.5 操作说明](../docs/desktop-v0.3.5.md)涵盖跨引擎交接、原生上下文、核心记忆、周期派工与授权访问。

Windows v0.3.1 的[功能核对与引擎支持表](../docs/desktop-parity-v0.3.1.md)列出相对 0.2.5 的变化。最上方的窗口标题栏接入三套色系。拖动空白处可移动窗口，最小化、最大化和关闭按钮由系统提供。切换配色或明暗时同步更新底色和按钮颜色。

**从聊天进入工作面板**　点头像或名字查看这位助手的工作，点头像下的项目名看全队。右键或长按项目名选成员，协调者排在前面。切换面板时当前对话、输入内容、引用、待发附件和阅读位置保持不变。选中另一位成员才切换聊天。模型、思考强度和剩余额度在输入框下方。Worker 顶部保留任务、委派人及执行控制。

**试一次独立对话**　新建后聊一个容易记住的话题，比如“睡眠分期”。归档后，回到常驻助手说“帮我找之前独立对话里的睡眠分期讨论”。点来源可查看原文。回到独立对话直接说“把这件事交给论文助手跟进”，也可以在菜单里指定收件人、目标和摘要。接手后去论文助手的会话继续聊。详见[正式端验收](../docs/conversation-navigation.md#正式端验收)。

| 场景 | 这版可以操作 | 限制 |
|---|---|---|
| 开始工作 | 独立对话、多个全局助手、项目协调者和多成员模板。自定义职责、指令与角色预设。形象工坊可选外形、配饰、颜色和状态预览。Worker 可跟随创建者并选随身工具 | 可新建项目或从允许的目录逐个确认接入。文件入口需另行确认。个人预设与创建出的成员分别保存在 Server |
| 独立对话 | 发言后进入最近列表。眼睛按钮只改变本机显示。重命名、置顶、单条隐藏、批量归档、恢复和确认删除跨端同步。设置中可调整闲置天数，默认 7 天，0 关闭 | 置顶、未完成、服务已知有草稿或待发附件时跳过自动归档。离线未同步的草稿不能保护其他设备上的删除操作。删除后原文入口失效，已交付的摘要、原生引擎记录与上传缓存各自保留 |
| 检索与交接 | 常驻 Bot 可按本人当轮明确要求查找隐藏或归档的话题，独立对话可按要求交给一位常驻 Bot | 自动判断需要额外一次模型调用。正文按原文词组查找，多个话题或同名助手需要澄清。升级前的原生线程可能没有新工具，可用搜索和手动交接 |
| 工作面板 | 助手的任务、Worker、历史、成果、定时任务和跨项目协作。项目的待办、成员、关系图、共享板和文件。两处使用相同的任务和审批记录 | [记忆](../docs/memory.md)可指定检索范围和整理模式。项目文件按授权读取，另有[网页侧栏](../docs/desktop-browser.md) |
| 日常交流 | 流式回复、连续输入、自动插话或等待、引用、更正、撤回、回执、长文本折叠、消息搜索、历史翻页、可展开的工具命令和文件记录 | 普通私聊可在断线时暂存并按稳定 ID 重试。授权、回答和工作指令需要在线。撤回不逆转已有操作 |
| 工作和干预 | 自动或手动派工、独立执行、续作与复核、暂停和补充、成果版本、验收和返工。Worker 归档与唤醒。收件箱按请求去重，入口对话及执行者可处理同一提问 | 只呈现服务与引擎实际提供的能力。后台工作需保持 Server 运行 |
| 项目 | 共享板、提及、决定与更正、订阅、提醒，项目授权与全局助手加入，成员工位、组织图及协作图 | 协作图基于能读取的任务关系和板上提及，不能还原不可见的引擎内部活动 |
| 外部会话 | [发现、关联、原文直发、转达、跟进、接管与中断](../docs/desktop-native-sessions.md) | Claude Code 可续聊，Antigravity 只读。原生端已开始的轮次仅在专用 Codex 宿主可接管 |
| 引擎 | 查看 Codex 登录、实际模型、思考强度和可用额度窗口。选择从下一轮生效 | [受管 Bot 和 Worker](../docs/desktop-v0.3.4.md) 可选择 Codex、Claude Code 或 Antigravity，默认允许写入托管工作区。外部目录需要逐个确认读写，详见[原生工作能力](../docs/native-harness.md)。不自动提交 Git |
| 附件 | Bot 私聊和独立对话可选择、粘贴截图、拖入文件，发前看缩略图。对话内及右栏查看，筛选、保留和批量清理。可把原件与报告保存到本机 | [独立上传缓存及按需读取](../server/README.md#上传缓存及按需读取)默认每份 128 MiB、每条 16 份、总计 512 MiB，受服务器配置和磁盘预留限制。旧服务回退到 32 MiB、8 份。超过 32 MiB 的原件可交给受管引擎或转存至获准项目，暂不支持客户端整件预览和本地保存。未发文件随页面关闭丢失。已发的历史文件名在清理后保留。原件不自动广播给团队。支持[图片、PDF、文本、表格等预览](../docs/file-previews.md)，其他格式可保存。能上传不代表模型可解析 |
| 桌面 | 收件箱、设备配对与撤销、可选通知、三套色系、明暗切换、拖动与吸附、侧栏展开、弹窗返回、窄屏抽屉 | 通知依赖系统支持及应用仍在运行。已支持配置豆包听写、状态概览与监控置顶。网盘归档和移动端系统操作需另行接入 |

`Ctrl+N` 新建对话，`Ctrl+K` 搜索，`Ctrl+I` 收件箱，`Ctrl+B` 导航，`Shift+Enter` 换行。触控设备用发送键，回车用于换行。

在 Windows 桌面布局中，点击常驻 Bot 对话右上角的调色盘，或打开「设置 → 此设备 → 聊天背景」。默认的静态环境光跟随 Bot 配色，也可以选择纯色或动态环境光。偏好只保存在本机。动态环境光在失焦或隐藏时暂停，系统要求减少动画时显示静态效果。Worker、独立对话、原生直连与手机布局保留各自的顶部和背景。

## 代码与移动端边界

- [导航](src/useNavigation.ts)单独维护消息、项目、我的、当前会话、通知目标与返回栈。[面板作用域](src/PanelScope.tsx)根据最新工作台数据解析成员和项目，在桌面右栏或窄屏面板显示。返回时重新检查目标。阅读锚点与导航历史只保留在本次应用运行中。设备偏好和本机文字草稿与 Server 的消息历史分开保存。
- [src/](src/) 只依赖 React、Web 标准和受限的 [Platform 接口](src/platform.ts)。[Api](src/api.ts) 通过类型导入核对 Server 返回值，打包时不引入 SQLite、Node 或引擎实现。[Client](src/client.ts) 处理实时同步、重连、草稿和发送队列，[timeline](src/timeline.ts) 合并实时增量和历史。消息、任务和审批各自按稳定 ID 更新。
- [electron/](electron/) 负责主进程网络、协议白名单、窗口、系统通知、安全保存、剪贴板文本写入和经保存对话框确认的副本。授权令牌仅在主进程使用。界面从本地应用协议加载，启用沙箱和上下文隔离，禁止脚本跳转或嵌入远程页面，外部网页需经用户确认后在系统浏览器打开。对应 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security) 和 [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)。该存储只保护本机静态数据，不能抵御控制同一系统账户的程序。
- [layout](src/layout.tsx) 结合响应式 CSS 和 visualViewport 处理软键盘、抽屉与手势。iOS 通过 [Capacitor 适配器](src/mobile.ts) 连接原生 HTTPS、WSS、Keychain、生命周期和本地通知。Android 同样使用 build/ui，目前只初始化工程。
- 只在单用户信任域使用。工作区、上传、会话内容和工具日志都属于私人数据。Server 的 SQLite、附件和原生 Codex 记录各有保存位置。不要把不适合模型处理的资料发给 Agent。

### 界面语言与设置同步

语言切换主参考固定版 T3 Code 的 `apps/web/src/i18n/runtime.ts`，把界面语言与本地时间格式保留在设备。参考 OpenMausBot 的 `src/lib/i18n.ts` 和 `locale-memo.ts` 处理常量标签重读。Agentix 的 `app/Swarm/Web/app.js` 有固定英文日期格式，未核实全站双语。Matrix Rust SDK 的 `crates/matrix-sdk/src/account.rs` 提供账户数据读写，适合对照共享边界。BotMeld 使用现有设备凭据、服务端修订号和两套内置词条，无需新增协议栈或在线翻译服务。

### 参考实现与取舍

窗口标题栏主要参考 T3 Code 的 `DesktopWindow.ts`，用 [Electron 窗口控件叠层](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar)保留系统按钮，按实际可拖动区域为页面留出空间。OpenMausBot 的 `window-chrome.mjs` 在 Windows 自绘按钮，需要额外维护交互。Agentix 的 `SwarmApp.swift` 处理 macOS 窗口，无法直接验证 Windows 的原生行为。

| 固定参考 | 采用的体验与边界 |
|---|---|
| T3 Code | 主要参考 `apps/desktop/src/preload.ts` 和 `ElectronSafeStorage.ts` 的窄桥接、原生保管凭据，`threadShell.ts` 的父级待办思路、`threadNotifications.ts` 的按会话识别提醒，以及上传后才提交消息。其连接对象和会话事件与 BotMeld 不同，本项目自建协议桥和消息投影 |
| OpenMausBot | `packages/phone-protocol/src/pairing-link.ts` 和 `electron/home-pairing.mjs` 分离邀请与连接恢复。参考 `server/attachments.ts` 的容量上限和附件引用保护。采用 `electron/desktop-notifications.mjs` 的通知成功或失败反馈。凭据、附件表和通知回执沿用 BotMeld 自有协议 |
| Agentix | `ThreadsView.swift` 和 `ChatView.swift` 里的成员直达、收起执行会话、按会话暂存附件。`Notifications.swift` 的系统内答复留给移动端逐项验证。Swift 视图和运行器不适合直接装进共享 React 客户端 |
| Matrix Rust SDK | 参考绑定层的会话恢复与增量同步分工。BotMeld 使用自己的事件游标和 WebSocket，无需 Matrix 服务器或 Rust 运行时 |

以上是固定快照的源码比对。视觉令牌、头像和布局依据本项目的 [Antigravity 交接稿](../antigravity/HANDOFF_CODEX_UI_V2.md) 和 HTML 原型。未引入参考项目的账号、客户端或通信服务。

## 本地开发和验证

在仓库根目录依次执行。Windows 用户使用预览包无需执行这些命令。开发机需要与 Server 匹配的 Node.js 24.x 版本。

```sh
cd server
npm ci
npm run verify
cd ../clients
npm ci
npm run verify
npm start
```

- `npm run test:desktop` 编译前端和 Electron，在有图形会话的主机启动隔离应用，连接真实本机服务和测试引擎。用例覆盖派工审批、面板切换、独立对话整理与交接、附件和窄屏导航。主服务进程测试依赖 Linux。`BM_TEST_ASAR` 可指定从 ZIP 中提取的 `app.asar` 做跨环境联调。
- 构建后可单独运行 `node --test test/ambient.e2e.ts` 检查背景偏好、缩放和流式阅读位置。设置 `BM_SCREENSHOTS` 为输出目录可保存示例对话截图。测试记录 1 秒内的动画帧回调、布局次数和渲染器任务耗时，便于对比前后台表现。显卡负载需在目标设备测量。
- 在仓库根目录可用 `npm run smoke:independent --prefix server` 验证真实模型检索和交接，用 `npm run smoke:work --prefix server` 验证两个 Worker 执行期间的正常交流。均使用临时工作区并消耗 Codex 额度。
- 客户端另有真实模型检查，使用当前账户、合成材料和临时目录，会消耗额度。结束时仅清理经核实的本次测试线程。`npm run smoke:codex` 验证 Worker 后台运行时的连续交流、读取报告和图片识别。`npm run smoke:desktop` 用 Linux 的 `script` 启动真实交互终端，验证配对、读取合成 CSV、服务停止时发消息和重启后补交。`BM_SMOKE_HANDOFF=1 npm run smoke:desktop` 则从首次启动开始验证真实派工、提问、无关对话、定向回答和打开报告，使用默认服务配置与普通聊天输入。运行 `npm run build` 后，用 `BOTMELD_NATIVE_DESKTOP_LIVE=1 node --test test/native-live.e2e.ts` 验证两轮个人原生会话续聊。
- `npm run dist:win` 构建 Windows x64 NSIS 安装包、差分文件、更新清单、便携 ZIP 和 SHA-256。默认输出 `clients/out/`，可以指定 `BOTMELD_OUTPUT`。`ELECTRON_ZIP_DIR` 可以指向已有 Electron 原始 ZIP 的目录，会先按依赖自带的摘要核对。构建检查 PE 架构、图标、ASAR 摘要、应用文件范围和运行时开关。Linux 交叉打包需要带 32 位支持的 Wine 和图形会话。见[签名与发布流程](../docs/windows-release.md)。
- Linux 的 Electron 实测和 Windows 包结构检查不能取代 Windows 真机操作。发布前还需在 Windows 上核对首次启动、中文输入法、系统缩放、多屏、通知、安全存储、保存对话框、SSH 断开后重连及卸载行为。手机尺寸截图只验证共享页面的布局。
