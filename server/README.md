# BotMeld Server

**协议 1 · 仅正式支持 Linux**　[当前 Server 版本](package.json) · [版本记录、归档包与升级验证](../docs/versioning.md) · [宿主平台边界](../docs/platform-architecture.md)。使用独立压缩包时进入解压目录下的 server 操作，保留同级 shared 文件夹。

## 第一次部署

**交给 Agent**　把下面这段话发给目标 Linux 主机上的 Agent。若下载了独立包，也可直接让它阅读同级 [Agent 安装指南](../docs/install-agent.md)。

```text
请在这台 Linux 主机上按下方指南检查并配置 BotMeld Server。先检查已有实例、账户、数据和访问入口。保留原有服务及任务。根据我使用的设备配置连接，逐项验证并告诉我如何私下配对。登录由我自己完成。
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/main/docs/install-agent.md
```

**自己安装**　从 [Releases](https://github.com/YYYYYangjijjia/BotMeld/releases) 选择实际附有 `BotMeld-Server-X.Y.Z.tar.gz` 和同名 `.sha256` 的版本。[下载、校验与解压](../docs/install-agent.md#3-install-a-fresh-instance)后，在包含 `server/` 和 `shared/` 的根目录执行以下命令。已有实例请直接看[升级流程](#升级已有服务)，不要启动第二份。

```bash
umask 077
npm ci --ignore-scripts --prefix server && npm run check --prefix server
```

| 要完成的事 | 准备与核对 |
| --- | --- |
| 运行 Server | 普通 Linux 账户、`/proc`、Node.js 24.15 或更高的 24.x、npm、带 pidfd 支持的 `/usr/bin/python3`。只需安装 Server 依赖 |
| 让 Bot 工作 | 在同一服务账户下配置至少一个已登录的引擎。Codex 需要支持 `app-server` 和可识别的 ChatGPT 登录，Claude Code 用 `claude`，Antigravity 用支持 ACP 的 `agy`。能配对不代表能执行任务 |
| 仅 Windows | 可选内置 SSH 隧道或本机已有端口转发，无需域名。Windows 也支持 HTTPS |
| Android 或 iOS | 准备手机可达、证书受信的 [HTTPS 与 WSS 入口](#https-接入)。允许手机独立连接，电脑无需在线 |
| 启动与配对 | 上述命令成功后，在私有交互终端执行 `npm run desktop --prefix server`。默认仅监听回环端口 47380。若已指定 `BOTMELD_PORT`，代理与 SSH 转发都要使用该端口。初次用完整 `BM1.` 邀请，三分钟内一次有效。长期运行、开机启动与[非交互设置](#手动启动)另行安排 |

先检查本机和所选入口的实例是否一致，再配对、验证实时消息和断线补收。最后按需启用[语音输入](../docs/speech-server.md)、项目目录和监控。无需为文字对话配置豆包、IAM 或远程计算节点。独立包没有客户端源码，安装入口见 [Windows](https://github.com/YYYYYangjijjia/BotMeld/releases/latest)、[Android](../docs/android-install.md) 和 [iOS](../docs/ios-install.zh-CN.md)。

## Server 职责

这是 BotMeld 的单用户本机服务。用户可以连续给常驻 Bot 发消息。Worker 共用引擎适配和消息存储，各有独立执行会话。Server 管理通用派工、项目共享板、原委托对话中的提问与审批、设备配对及重连。先读[协作协议与联调边界](../docs/server-work.md)和[开发计划](../docs/v0.1-plan.md#第一阶段开发与验收)。受管成员可通过 [Codex、Claude Code 或 Antigravity 执行任务](../docs/desktop-v0.3.4.md)。独立对话中的 Claude Code 与 Antigravity 仍仅支持文字。另有[原生会话直连](../docs/desktop-native-sessions.md)，支持 Codex、Claude Code 和只读的 Antigravity。

0.3.17 起管理设备可在客户端[管理服务器目录](../docs/file-previews.md)，设置全局默认与单个 Bot 的目录权限，无需编辑启动参数。可用 `BOTMELD_FILE_ROOTS` 和 `BOTMELD_FILE_WRITE_ROOTS` 预置目录和写入范围。未设置时初始列表为空。升级保留已有规则，管理设备可以明确确认后开放写入。

## 受管能力与备份

安装并配对后，可让 Bot 按[部署指引](../docs/install-agent.md)查找 Linux 宿主上的重要常驻服务，在管理设备批准后启用[服务保护](../docs/protected-services.md)。[公开示例](examples/protected-services.example.json)只说明格式。实际清单、历史版本和审批记录保存在私有状态数据库中，随完整状态一起备份。服务保护与[监控](../docs/monitoring.md)分别配置。

在项目 Bot 私聊中可[按指令保存项目记忆](../docs/memory.md#让项目-bot-写入记忆)。

支持[共享 Skill、服务连接和能力发现](../docs/capability-discovery.md)。需使用配套管理客户端。只使用受管技能和远程 HTTPS MCP 时，可从客户端直接配置，无需增加环境变量。已有原生连接只读发现。逐项确认匹配的认证来源，测试、选择工具后再启用。不要把个人配置写入仓库、日志或公开构建。

以下可选配置仅由部署者提供，均为 JSON 对象。未配置时不开放对应能力。

| 变量 | 键和值 |
| --- | --- |
| `BOTMELD_MCP_STDIO` | 别名对应 `{command, cwd, args?}`。可执行文件与工作目录均为绝对路径，参数是可选字符串数组。管理端只引用 `stdio://别名`。仅注册可信程序，它以服务账户权限执行 |
| `BOTMELD_MCP_TRUSTED` | 规范化服务地址对应允许 Bot 按明确要求自动启用的工具名数组。只给已核对的具体服务和工具预授权，公共模板不会自动获得权限 |
| `BOTMELD_MCP_OAUTH` | 资源地址对应公共客户端的 `{device, token, verification, clientId, scope}`。前三项为 HTTPS 地址，设备码和令牌端点须同源，验证地址须与返回值匹配。仅适用于支持设备授权的服务 |

升级和回退均需先等任务空闲并停服，完整备份私有状态目录，包括 SQLite、`skills/` 和保存令牌时生成的 `connection.key`。密钥与数据库配套，按服务账户独占权限保存，恢复时密钥权限为 0600。只备份数据库会丢失技能正文或令牌解密能力。引用外部认证来源时，迁移后还需在新环境重新核实原生注册项。PDF 文本提取需要系统的 `pdftotext` 和 `prlimit`，缺少依赖时保持不可用。

## 本地验收

Server 采用 [SUL 1.0](../LICENSE)。企业可免费自托管供内部使用，面向客户提供收费托管服务或商业再分发需取得[独立商业授权](https://github.com/YYYYYangjijjia/BotMeld/blob/main/COMMERCIAL.md)。

Linux、Node.js 24.15 及以上的 24.x、npm。SQLite 来自 Node，TypeScript 源码直接运行。Linux 进程核对使用 `/proc`，有残留子进程时调用 `/usr/bin/python3` 的标准库 pidfd 接口。没有安装额外的 Python 包。

在仓库根目录执行以下命令。安装后常规测试不联网、不读个人登录、不调用模型，只启动临时本机服务、模拟引擎和短时测试进程。

```bash
cd server
npm ci --ignore-scripts
npm run verify
```

以下新增脚本从 `server/` 单独运行，会消耗相应模型额度。使用独立测试数据。模型行为、登录、可选模型与工具支持随原生版本及账户变化。

| 命令 | 验收目标 |
| --- | --- |
| `node scripts/extensions.ts --live` | 真实三引擎接力，创建并使用 Skill、接入并停用本机测试 MCP。加 `--natural` 验证只描述目标时的发现和协作。两者均不调用 TikHub |
| `node scripts/review.ts --live` | 三引擎独立审阅及入口对话并发响应。加 `--profile` 单测工作偏好，可再选 `--claude` 或 `--antigravity` |
| `node scripts/standalone.ts --live` | 仅用 Claude Code 建队、派工、验收和重启恢复 |
| `node scripts/temporary-smoke.ts --live` | 临时 Codex 执行者的回收，加 `--claude` 改测 Claude Code |

以下 Codex 检查需要服务运行账户已在主机登录 Codex CLI。当前受管会话核对 ChatGPT 账户的邮箱和工作区名摘要。仅有 API Key 或无法识别身份时不启动受管 Codex 会话。诊断只返回登录状态、模型能力与额度信息。

| 命令 | 核对内容 | 成本与清理 |
|---|---|---|
| `npm run smoke:codex` | 握手、登录、模型分页和额度窗口 | 连接本机 CLI，可能查询服务商，不启动模型轮次 |
| `npm run smoke:live` | 动态提问工具、流式正文、释放后恢复、核对两次随机答案 | 真实调用。新建一个原生线程，结束时清理 |
| `npm run smoke:native` | 专用 Codex 双会话、授权、流式正文与工具、独立中断、迟到中断、重连去重、原生配置核对和双向交还 | 真实调用。通过临时 HTTP 服务验证，仅使用本次新建的线程 |
| `npm run smoke:recovery` | [受管会话恢复](../docs/engine-recovery.md)、空闲回收、重启、两个客户端先后打开、断开后按原生轮次核对 | Linux 真实调用。创建独立测试宿主和会话，结束后核验归属并清理 |
| `npm run smoke:socket` | [专用 Codex 宿主](../docs/native-codex-control.md)上的进行中轮次接管、交还、按轮中断和工具退出 | 真实调用。脚本独立创建和回收宿主，不使用现有客户端进程 |
| `npm run smoke:controls` | 原生提问、拒绝或取消审批、运行中插话 | 真实调用。临时线程，测试命令限于 `node --version` 和 `sleep 4`。模型可能选择其他提问形式，脚本会报告未覆盖的行为 |
| `npm run smoke:dual` | 本机 HTTP 和 WebSocket、双会话并发、排队、断线重连、定向中断、数据库重开、记忆核对 | 真实调用。仅对测试自己的 `sleep 43` 核对实际退出。新建两个原生线程，结束时清理 |
| `npm run smoke:conversation` | Alice 委派 Bob，等待期间连续接收并回答三条私聊。释放 Alice 的进程并断开客户端，提交报告后自动回原对话 | 真实调用。两个新建线程、固定委派工具、合成样本和临时报告。核对随机题答案、报告码、引用及重复回报。结束时清理线程并移除临时文件 |
| `npm run smoke:conversation -- --intervene` | 在上一场景中直接要求 Bob 把一个新评审码写进报告，返回 Alice 后继续私聊 | 额外检查 Worker 插话的原生凭据、任务关联及最终报告中是否采纳该要求 |
| `npm run smoke:independent` | 真实 Codex 生成随机八位代号，再由另一位助手从已归档问题的直接答复中读回代号，再恢复原生会话并交接到另一位助手。会消耗额度 | 仅使用本次创建的临时工作区，结束后清理测试线程 |
| `npm run smoke:work` | 通用工具同时委派两个 Worker，暂停其一，插话另一位，Alice 连续答题。恢复、离线回报、核验、验收和归档 | 真实模型用受控的数据工具等候两份合成样本。校验答案码只出现在报告正文 |
| `npm run smoke:requests` | Alice 委托 Bob，Bob 派给 Worker。释放 Bob 后先给 Alice 发一道无关算术题，再从 Alice 的输入框回答原问题。检查一次投递及报告回读 | 真实 Codex 动态提问，随机题和样本码，三个受管会话 |
| `npm run smoke:requests -- --native` | 同一委派链上让 Worker 在计划模式提出原生问题，从 Alice 选择实际返回的选项。核对问题编号、投递次数及报告中的选择 | 真实模型，可能返回阻塞调用或异步消息。单独验证原生问答可运行 `npm run smoke:controls -- question` |
| `npm run smoke:requests -- --decline` | 从 Alice 拒绝或取消 Worker 的原生命令申请，检查重复提交和命令事件 | 真实模型，测试限定为 `node --version`，使用 `untrusted`，脚本从不批准 |

真实测试在新建的临时目录中运行。无需恢复会话的测试优先使用临时线程。其余 Codex 测试用例结束时，[清理脚本](scripts/probe.ts)仅接收该次创建的线程号，逐条核对目录、时间、当前写入者和本地索引。使用官方 `thread/delete` 并检查结果，仅在接口明确不支持时尝试归档。不能证明归属、有子会话、被置顶或索引不兼容时保留记录并报告。脚本不会按标题批量删除，也不修改索引文件。强制终止测试可能留下记录。脚本不打印账户标识、原生线程号、模型原文或访问令牌。`smoke:dual` 在核对命令已停后以测试用户身份解除待核对状态。运行结果见[引擎验证记录](../docs/engine-process-study.md#botmeld-server-第一阶段验证)和[多级委派联调记录](../docs/server-work.md#联调记录)。

## 升级已有服务

先分别核对运行中的 Server 版本、客户端版本和实际加载的代理配置。0.6.39 与 0.6.42 沿用协议 1，基础配对、聊天和已配置的语音转发可以跨版本使用。新功能按能力协商。首次加载旧语音配置会加密 API Key，备份整个状态目录，尤其保留配套的 `speech.json` 和 `speech.key`（如有），另行保全外部凭据。回退到旧版前要恢复其能读取的配置。升级 Server 不会替你更新代理文件。

离线检查可用原数据库的完整副本，或使用已停止的服务目录。以服务账户在 Server 包目录执行 `npm run upgrade:check`，传入原服务的 `BOTMELD_STATE_DIR`。运行中的 Server 对数据库持有独占锁，检查器返回 `database_in_use` 时应使用在线维护状态或客户端核对当前任务。检查器只读打开现有数据库，不运行迁移，只输出数量和任务编号、状态。退出码 2 表示存在前台执行、未处理回执或队列等，1 表示无法核对。退出码 0 仅说明该次快照没有命中这些条件。对仍接受工作的进程，快照随时可能过期。

支持维护准备的版本，在交互控制台单独输入 `prepare-upgrade`，用 `upgrade-status` 复查。放弃本次维护可输入 `cancel-upgrade`。非交互部署可用本机操作员令牌调用 `GET /v1/maintenance`，或 POST 单个 `action` 字段为 `prepare`、`cancel`。配对设备没有这项控制权限。新消息仍入队，未完成的前台执行、原生直连轮次和正在发出的作业会影响 `ready`。已独立运行的后台作业可跨 Server 重启。先确认正在等待的授权、外部副作用和当前作业状态，再决定停服。准备操作不会自行下载、重启或替用户暂停工作。

旧版本首次升级时仍需按原流程等待空闲。不能通过更新客户端将已运行的前台 SSH 命令移入新作业系统。详见[任务恢复与后台作业](../docs/server-work.md#任务恢复与后台作业)。

1. 在更新源码前检查工作台的运行与待办状态，等到没有正在执行、待确认或待投递的工作。记录当前版本、启动参数、服务用户、工作目录和状态目录。停止 BotMeld 进程并核实退出。
2. 备份私有状态目录、工作区、服务配置及原版本代码。保持原有权限，数据和凭据放在仓库外。自定义的外部项目另行备份。
3. 用新源码和锁文件安装 Server 依赖，保持服务账户、登录、工作目录、启动选项和状态目录一致，启动一份新服务。首次打开会核对旧库身份并更新结构。若提示绑定不匹配，先核对原启动环境与原生注册配置，勿删除数据库或改成空库。
4. 验证实例身份、已配对设备、既有成员、对话、文件和实时连接，再开放可选的项目根目录和集成。需要回退时先停新服务，保存升级后的状态，用备份恢复旧代码、依赖、配置及对应数据。回退前单独保存升级后的新工作，旧库没有这部分内容。

5. 新备份和升级后的服务都验证成功，再按[回滚点保留流程](#升级备份保留)登记、预演和清理。升级失败或尚在排查时保留现场。

### 升级备份保留

Linux 部署账户可在 `server` 目录使用 `scripts/upgrade_retention.py`。脚本只管理该账户 `~/Codex_Results/BotMeld/runs` 直属的 `upgrade-版本-YYYYMMDD-随机串` 私有目录，使用 Python 3.11+。压缩备份还需 `zstd`。脚本不连接在线服务，不执行归档内的代码，不定时运行。

- 同时保留最近三次验证成功且仍可恢复的升级、本次升级的备份、每个备份月份最后一次验证成功的可用备份、所有升入或可回到 `X.Y.0` 的里程碑。多个规则可以指向同一份备份。按验证成功时间排序，月份取目录名中的备份日期。目录名中的版本表示升级目标，回退使用备份中保存的旧版。
- 在备份根目录创建空文件 `.milestone` 或 `.keep` 手动保护。恢复期间先标记 `.in-use`，当前升级准备中可标记 `.current`，失败或待排查标记 `.failed` 或 `.investigate`。保留以上所有目录及在用、挂载、不同实例、未知格式、无成功记录、损坏或有变动的目录，不挤占三个可用名额。升级、恢复、清理串行操作。
- 在新目录中保存 `verification.md`，记录升级前后版本、备份检查、服务身份、配对、数据和功能验证结果。检查通过并结束维护后，移除本次准备标记，最后执行以下命令。只对已实际验证成功的升级登记一次。升级失败、仍在恢复或服务验证未完成时，停止流程。旧目录需逐份核对历史记录，不能仅凭目录名补登记。

```bash
# 示例，snapshot 使用目录名，不带路径
snapshot=upgrade-v053-20261223-example
python3 -IB scripts/upgrade_retention.py --current "$snapshot" --record-success 0.5.1 0.5.3
python3 -IB scripts/upgrade_retention.py --current "$snapshot"
# 核对保留项、拟删除项和 ready 后，填入本次 preview 校验值
python3 -IB scripts/upgrade_retention.py --current "$snapshot" --apply "$preview"
```

成功记录独立保存在 `runs/.upgrade-receipts`。若宿主限制读取同账户进程的文件描述符，可在预演和执行时都加 `--sudo-lsof`，仅使用 `sudo -n /usr/bin/lsof` 查询打开的文件。清理本身始终使用部署账户。保留运行记录和成功凭据，存放在仓库外，不要上传。

预演只读。核验源码与锁文件、当前格式的服务配置、冷备数据库完整性和实例身份。压缩备份按 `SHA256SUMS` 验证源码、最终停服前快照及 `state-workspace.tar.zst`，同名重试以校验清单为准。未压缩备份读取独立的 `state/server.sqlite` 和 `workspace`。输出中 `keep` 为空的项才拟删除。本次未确认、有更新的未完成升级或可用回滚点不足三份时禁止清理。执行会重新预演，校验值不一致或检测到在用等变动时停止。已移除的目录不会自动恢复，核对执行日志后重新预演。

回退仍按上节顺序操作。先在新的私有空目录中复核所选备份。压缩冷备将 `state` 和 `workspace` 一同恢复，停服前数据库只供单独对账。依赖按备份锁文件重建，勿把 `node_modules` 链接当作独立副本。离线检查无法证明外部依赖、运行环境和当前凭据仍匹配。

### 后续待办 · Server 更新

当前 Server 由部署者手动升级，Windows、Android 或 iOS 客户端更新不会触发 Server 升级。以下能力尚未上线。

- [ ] 按需升级。支持在服务器检查稳定版本、查看变更、校验来源和兼容性，选择目标版本并升级。
- [ ] 客户端控制。由 Owner 针对指定实例发起升级或延期，多端共享进度，断线重连可查看结果。客户端仅能选择可信版本，不能提交任意命令、下载地址或启动参数。
- [ ] 可选自动升级。由 Owner 开启并设置维护时段。运行中、等待审批或有待投递工作时推迟，升级前再次确认空闲。预检磁盘、备份状态和配置，验证新服务的实例身份、数据和连接，失败时安全回退。手动和自动升级共用流程。

主参考 T3 Code 的 `serviceLauncher.ts`，由独立启动器负责版本切换和恢复。OpenMausBot 的 `deploy/update-runner.sh` 可参考其受限请求与结果回传，部署脚本依赖其容器环境。Agentix 的中断续跑有助于理解重启后的任务恢复，在所审查的 swarmd 源码中未确认同等升级流程。BotMeld 需要自行对接设备权限、任务状态和本机备份。

## 连接桌面客户端

在 Linux 主机私有交互式终端中进入 `server/` 后执行 `npm run desktop`。服务已经运行时，直接在 Windows 配对页选 HTTPS 或 [SSH](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/README.md#个人-ssh-配置)，客户端会自行管理 SSH 隧道。若要从 Windows 临时启动服务，也可以用 [Windows 包里的 Connect.cmd](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/scripts/Connect.cmd) 通过已有 SSH 登录自己的 Linux 服务器，指定仓库中 server 目录的绝对路径并转发端口。两种启动方式都以前台运行，**只启动一份**。详见[桌面操作说明](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/README.md)。

- 桌面模式默认仅监听 `127.0.0.1:47380`。未设置工作目录时创建 `~/.local/share/botmeld/workspace`，状态目录仍为 `~/.local/state/botmeld`。已配置的环境变量优先。切换目录前核实状态库对应的工作区。
- 未提供 `BOTMELD_TOKEN` 时在进程内生成本次管理令牌。仅在交互式终端显示短期一次性**管理设备**配对码。不要截屏、转发或重定向。回车可另发一份，每份各自三分钟内一次有效。终端邀请在 Windows 上授予最高权限，在手机上授予管理权限。其他设备可经管理设备取得普通或管理邀请。设备令牌保存在客户端安全存储，服务端仅存摘要。
- 关闭客户端不取消工作。关闭启动服务的终端会停止服务，可能中断工作，恢复时查看待核对状态。重开后仍用原状态目录，已有设备能重连。前台模式不修改启动项、SSH、系统服务或网络配置。

## HTTPS 接入

多设备长期使用时，让各设备连接同一个可信的 HTTPS 基地址。可以使用外部域名或仅在私网可达的地址。客户端根据基地址建立 WSS 实时连接。手机在蜂窝网络上需要能访问这个地址。Server 仍只监听回环端口，不需要把 47380 暴露给外网。SSH 转发适合临时试用。

在含有[配置生成脚本](scripts/prepare-https.ts)的仓库或安装包根目录执行下方命令。把两个参数分别改为对外路径和 Server 实际监听端口。命令只生成两份私有临时文件并打印目录，不会修改站点、申请证书或启用服务。对外地址示例为 `https://server.example.com/botmeld`，手机不要填 Linux 主机的回环地址。

```bash
node server/scripts/prepare-https.ts /botmeld 47380
```

**使用已发布的 0.6.42 包或标签时**，包内没有这个脚本。可以直接使用两份模板，按下文补齐请求头，或对照[当前仓库示例](https://github.com/YYYYYangjijjia/BotMeld/tree/main/server/deploy)。已有站点只合并差异，保留原域名、证书、前缀与后端端口。

以已经有有效 TLS 证书、与 Server 同机的 Nginx 为例。为 BotMeld 预留独立的 `/botmeld` 前缀，确认与现有站点无冲突。先备份现有配置，由管理员审阅后将两个示例分别复制到 Nginx 的受控配置目录，避免从可写的开发目录直接加载配置。

1. 在 `http` 块中加载一次 [nginx-http.conf](deploy/nginx-http.conf)，定义连接升级、请求限速和连接数限制。客户端 IP 须由可信入口提供。
2. 在对应域名的 HTTPS `server` 块中加载 [nginx-location.conf](deploy/nginx-location.conf)。检查上游端口。如更改前缀，请同步调整两个文件。代理仅向服务转交必要的请求头，覆盖 `X-Forwarded-Proto`，保留 `Origin` 和设备授权，并按 [Nginx WebSocket 指南](https://nginx.org/en/docs/http/websocket.html)处理连接升级。请勿记录请求体、授权头和配对码。
3. 用 `nginx -t` 检查，通过后平滑重载。检查原站点和 `/botmeld/v1/identity` 正常，未登录访问 `/botmeld/v1/workspace` 应返回 401。用测试设备配对，确认实时更新、断线重连和撤权，再撤销测试设备。如需下线，移除新增的两个引用并校验后重载。
4. 在客户端输入类似 `https://server.example.com/botmeld` 的实际地址，不要附加 `/v1`。每台设备单独配对。识别与配对接口可从入口访问，其他请求需有效的设备凭据。本机启动令牌不可通过该代理使用。此入口只提供 API，不提供网页工作台。

**语音和实时消息**　保留 API 路径前缀，去掉站点前缀后，代理需支持 `/v1/events` 与 `/v1/speech` 两条 WebSocket 连接。语音配置走 `POST /v1/speech`，密钥同步走 `GET /v1/speech-key`。若使用请求头白名单，请在现有 API location 中与 Authorization 一起转发以下两项，值来自客户端。更新后重新检查配置并平滑重载。

```nginx
proxy_set_header X-BotMeld-Speech-Key $http_x_botmeld_speech_key;
proxy_set_header X-BotMeld-Speech-Public $http_x_botmeld_speech_public;
```

不要把同步标记写成固定值，也不要在代理里填写豆包密钥。缺少第一项时，新版 Server 同样会返回 404。仅检查身份接口无法验证同步，请分开验收[语音同步和转发](../docs/speech-server.md#语音连接排查)。

### 通过 SSH 自动配对

**可选，默认关闭。** 仅适合受信任的单用户主机。先完成 HTTPS 接入，再在启动 Server 时指定客户端可访问的完整 HTTPS 基地址。使用当前服务的原工作目录和状态目录，避免同时启动第二个进程。

```bash
BOTMELD_SSH_PAIRING_URL=https://server.example.com/botmeld npm run desktop
```

- 运行 Server 的账户必须可以用 SSH 执行命令，远端需要支持 [Unix socket 的 curl](https://curl.se/docs/manpage.html#--unix-socket)。桌面端使用系统 OpenSSH 核验主机和密钥。使用默认状态目录时无需配置仓库路径。若自定义 `BOTMELD_STATE_DIR`，请确保 SSH 非交互会话也能读取同一个环境变量。
- 设置后，Server 在私有状态目录下监听 [Unix 域套接字](https://nodejs.org/api/net.html#ipc-support) `pair.sock`。能以该账户运行命令的程序可以申请**设备管理权限**，包括未隔离的本机进程。不要把此套接字转发、共享或接入 Nginx。该功能不会添加公网签发路由，也不会更改 SSH 服务或端口。
- 清除该变量并重新启动可关闭签发入口。已签发的三分钟一次性邀请会自然到期。已配对的设备继续通过 HTTPS 使用各自的设备凭据，如需撤销请在「服务器与设备」操作。

## 手动启动

使用单独、可信的空目录做联调。受管理成员沿用主机的 Codex 登录。默认可在各自的托管工作目录写文件，允许原生搜索和子代理。已有仓库须由管理员逐个确认，默认只读。管理设备可在全局设置、项目设置或成员设置里打开「工作能力与 Skills」。原生沙箱不保证读取隔离，具有读权限的工具可能看到其他目录或个人配置。请使用专门的系统账户并只接入可信项目及设备。详见[原生执行与边界](../docs/native-harness.md)。

```bash
export BOTMELD_WORKDIR="$(mktemp -d)"
export BOTMELD_STATE_DIR="$(mktemp -d)"
export BOTMELD_TOKEN="$(openssl rand -hex 32)"
npm start
```

仅监听 `127.0.0.1`，启动时打印实际端口。使用 Ctrl+C 结束。重新启动时沿用原工作目录和状态目录。上例的临时目录由系统管理，长期保存时应改为由运行账户独占的目录。

| 环境变量 | 行为 |
|---|---|
| `BOTMELD_WORKDIR` | `npm start` 必填，现有目录的绝对路径，启动时解析真实路径。客户端不能切换目录或指定可执行文件 |
| `BOTMELD_TOKEN` | `npm start` 必填，32–128 个字母、数字、下划线或连字符。每次启动可以更换，使用随机值。不要写进仓库、链接或日志 |
| `BOTMELD_STATE_DIR` | 默认 `~/.local/state/botmeld`，应在工作目录之外，目录权限 0700，数据库 `server.sqlite` 权限 0600。每个目录只允许一个 Server 写入 |
| `BOTMELD_FILE_EXCLUDES` | 额外保护的绝对路径，以冒号分隔。用于排除普通名称的服务备份等私有目录。启用前核对项目路径，详见 [Owner 添加整个主目录](../docs/file-previews.md#owner-添加整个主目录) |
| `BOTMELD_PORT` | `npm start` 默认 0，由系统选择空闲端口。桌面模式默认 47380。可选 1024–65535，保留 8443 |
| `BOTMELD_PROJECT_ROOTS`、`BOTMELD_PROJECT_WRITE` | [已有项目](../docs/project-integration.md#当前可用的项目接入)的候选父目录，以冒号分隔。未配置时可在最高权限电脑上浏览并开放项目位置。开放写入须设 `1` 且用户逐个确认。0.3.14 起[主目录和附加目录分别授权](../docs/project-integration.md#0314-管理已创建项目)，移除项目保留目录绑定 |
| `BOTMELD_MANAGED_CODEX_SOCKET`、`BOTMELD_MANAGED_CODEX_MEMBER` | 默认关闭。私有 Unix socket 绝对路径和一个受管 Bot 的成员 ID 同时设置，才可尝试[共用空闲会话](../docs/engine-recovery.md)。仅 Linux，同账户、同目录、原绑定 |
| `BOTMELD_MANAGED_CODEX_WRITE` | 默认关闭。经确认设为 `1`，允许以上全局 Bot 把共享只读会话改为仅其私有目录可写。后续原生窗口也会沿用，项目目录仍须单独接入 |
| `BOTMELD_CODEX_CONTROL_SOCKET` | 默认关闭。指定[专用私有宿主](../docs/native-codex-control.md)才可尝试接管已在原生客户端运行的轮次 |
| `BOTMELD_MONITORS_FILE` | 可选的[外部监控目标文件](../docs/monitoring.md)，默认只显示本机 |
| `BOTMELD_DOUBAO_API_KEY` | 可选的[听写凭据](../docs/speech-server.md)，优先于管理设备保存的设置。仅放在受保护的环境 |
| `BOTMELD_MAX_HOSTS` | 默认 4。管理设备可[调整会话并行上限](../docs/monitoring.md#会话并行上限)，保存后优先于环境变量，重启保留。上限至少为 2 时给 Bot 留 1 个名额，默认最多 3 个 Worker 同时占用进程。设为 1 时只能串行。机器可用内存不足 256 MiB 时暂停启动新进程 |
| `BOTMELD_DEFAULT_CODEX_MODEL`、`BOTMELD_DEFAULT_CLAUDE_MODEL`、`BOTMELD_DEFAULT_ANTIGRAVITY_MODEL` | 可选，填写对应引擎目录中的模型 ID。服务重启后，未指定模型的受管 Bot、Worker 和独立对话按各自引擎使用该值。保留手选配置和原生直连会话。留空沿用引擎默认值 |
| `BOTMELD_DEFAULT_CODEX_EFFORT`、`BOTMELD_DEFAULT_CLAUDE_EFFORT` | 可选，仅为上述对应模型补齐未设置的推理强度。请使用该模型支持的值。Antigravity 直接选择含强度的模型 ID。个人偏好保存在部署环境中 |
| `BOTMELD_ANTIGRAVITY_WORKSPACE_RESUME` | 默认关闭。设为 `1` 后，Antigravity 登录标记变化时，受管成员可在同一工作目录继续使用原生引擎确认可见、可加载的会话。实际换账号时，当前账号可能看到原会话内容。仅在同一信任范围内启用。外部会话及独立对话保持隔离。启用后，若 ACP 未公布压缩命令，受管会话可使用[交互终端手动压缩](../docs/engine-usage.md)，需要 /usr/bin/python3、标准库 sqlite3 和 PTY。 |
| `BOTMELD_APPROVAL_POLICY` | 未设置时，普通可写 Codex 会话默认使用自动审批，可在管理设备修改。显式指定 `never`、`untrusted` 或 `on-request` 时锁定策略。只读及共用原生进程的受管会话强制 `never` |
| `BOTMELD_WORKSPACE_WRITE`、`BOTMELD_WEB_SEARCH`、`BOTMELD_NATIVE_MEMORY`、`BOTMELD_NATIVE_SUBAGENTS` | 默认允许，设为 `0` 全局禁用相应能力 |
| `BOTMELD_COMMAND_NETWORK` | 受管 Codex 的命令联网。设为 `1` 时常驻 Bot 和受管 Worker 默认开启，`0` 锁定关闭。未设置时沿用原默认值，管理设备可在全局开启。联网涵盖服务器可达的内网，共用线程可能保留最近一轮的设置。详见[工作能力](../docs/native-harness.md) |
| `BOTMELD_NATIVE_APPS`、`BOTMELD_NATIVE_EXTENSIONS` | 应用、MCP、插件默认未授权，管理设备在全局设置逐项启用。设为 `0` 禁止启用 |

远程文件和作业共用工作目录。Global Bot 默认可在已启用的 SSH 节点上自行登记独立目录。项目使用共享目录。可使用 `BOTMELD_JOB_NODES_FILE` 配置默认值，或在[监控详情](../docs/monitoring.md)按项目和 SSH 节点开启「Bot 自助登记」。配置、聊天申请、按任务委派及一次性清理见[在对话中管理远程项目目录](../docs/native-harness.md#在对话中管理远程项目目录)。

SQLite 包含对话、工具输出、待办、设备和原生线程绑定，按私人数据保护。请自行备份并限制访问。首次启动新版须沿用旧工作目录、账户目录及启动配置，通过原有绑定校验后，能力开关调整不会再使整个库失效。切换引擎账号时仍核对原生会话身份。回退旧版前还原升级前的数据库备份。


## 本地接口

实例识别和一次性配对之外，请求与 WebSocket 握手统一使用 `Authorization: Bearer <token>`。管理端使用本机启动令牌，各设备使用独立令牌。不接受浏览器 Origin 和 URL 令牌。远程访问请使用下述 HTTPS 代理或 SSH 隧道。测试驱动见 [client.ts](scripts/client.ts) 和 [dual.ts](scripts/dual.ts)。

| 方法与路径 | 说明 |
|---|---|
| `POST /v1/messages` | Bot 私聊的日常发送、更正与撤回。接收成功立即返回稳定回执 |
| `GET /v1/messages?sessionId=alice&after=0&limit=50` | 当前可见消息，每页最多 100 条，按原消息首次出现的顺序翻页。返回的 `after` 用于下一页，`cursor` 用于后续事件同步。编辑与撤回更新原位置 |
| `POST /v1/native` | [外部会话](src/native/contracts.ts)的查询、授权、跟进、发送、接管和[按轮控制](../docs/desktop-native-sessions.md)。管理设备使用，按项目、绑定、控制权和来源版本核对。重连先查回执 |
| `POST /v1/repositories` | 受限目录列表、单项核对、确认接入、状态和文件入口。不得传入任意路径 |
| `GET/POST /v1/harness`、`GET /v1/skills` | 管理设备核对工作能力、原生注册项及继承关系 |
| `GET/POST /v1/presets` | 角色、团队和形象库，按版本写入。修改库不覆盖已创建的成员 |
| `GET/POST /v1/monitors` | 读取服务器指标，管理目标、告警和建议 |
| `GET/POST /v1/protected-services` | 已认证设备可读取[服务保护](../docs/protected-services.md)清单。管理设备可查看和处理申请、按版本批量保存开关 |
| `POST /v1/speech`、`WebSocket /v1/speech` | [语音状态、凭据、热词和流式转写](../docs/speech-server.md)。音频不进入消息日志 |
| `GET /v1/engine` | 可选 `provider=codex`、`claude` 或 `antigravity`，省略时查询 Codex。启动探测进程，返回可用模型和可选的套餐、余额及用量窗口。`remainingPercent` 为剩余百分比，`resetsAt` 为 Unix 秒，`measuredAt` 为 Unix 毫秒。详情见[用量说明](../docs/mobile-phase-1.md#ios-039-模型和额度) |
| `POST /v1/engine/reset` | 仅管理设备手动使用 Codex 重置卡。传入本次确认的 `id`（32 位小写十六进制）和上一接口 `resetCards` 中所选项的 `selection`。卡片时间使用 Unix 毫秒，`expiresAt: null` 表示无到期日。可能仅返回次数或部分明细。提交前复查所选卡，仅 `outcome: reset` 表示成功，结果不明确时先刷新用量。 |
| `GET /v1/usage?provider=claude&days=7` | 管理设备查看[受管 Bot 与 Worker 的用量明细](../docs/engine-usage.md)，含任务、缓存、恢复与唤醒统计。读取不调用模型 |
| `GET /v1/snapshot` | 返回全局事件游标与各对话的成员类型、绑定状态、当前轮次、排队 ID、提问、待核对和等待原因。读取快照不唤醒引擎 |
| `GET /v1/workspace` | 已配对用户的工作台，含尚未启动的项目、成员、配置、最近消息、待办计数、提醒及上述快照。模型工具仍使用成员作用域 |
| `GET /v1/timeline?sessionId=alice&before=0&limit=50` | 从最新一页向前读，下一页的 `before` 用返回的 `after`。携带折叠工具记录和派工节点。工具历史有上限，`limited` 标记截断 |
| `POST /v1/search` | 按 `text` 搜索当前可见的对话正文，最多 60 条。排除已撤回、旧版本和内部调度输入 |
| `GET /v1/attachments`、`POST /v1/attachments` | 按 `sessionId` 或 `id` 查上传缓存，分段上传、取回、保留、删除。协议见下文 |
| `GET /v1/events?after=0&limit=100` | 从指定序号之后补齐。用返回的 `cursor` 读取下一页，直到追上 `latest`。每页最多 256 条，大条目可能提前分页 |
| `WebSocket /v1/events?after=0&watch=alice` | 先补齐再实时推送，每帧一条事件。`watch` 可省略，只影响该对话的空闲时限。客户端断开不停止生成 |
| `POST /v1/commands` | `application/json`，最大 512 KiB。收到回执说明命令已受理。等待 `turn.completed` 和停止核对结果判断执行状态 |
| `GET /v1/requests` 和 `/v1/requests/counts` | 同一请求在原委托入口、执行者和任务详情共享状态。按[提问协议](../docs/server-work.md#读取回复和同步)定向回复或显式授权 |
| `GET /v1/work` 及 `/task`、`/report`、`/changes`，`POST /v1/work` | 按成员读取面板、详情、报告和增量，管理项目、授权、成员、派工与干预 |
| `GET /v1/board`、`/v1/board/inbox`，`POST /v1/board` | 项目消息、决定、订阅和定时跟进 |
| `GET /v1/identity`、`POST /v1/pair`，`GET/POST /v1/devices`、`/v1/inbox` | 识别实例、一次性配对、撤权、游标、通知确认和共享已读 |
| `GET/POST /v1/device-actions` | [多设备通知和授权](../docs/mobile-phase-1.md#多设备协议)、目标选择、领取操作及回报结果。系统闹钟仍为模拟 |

首次读历史从 0 开始。已有本地副本时按最后已处理的 `seq` 接续。事件包为 `{seq, at, sessionId, source, event}`，`at` 为 Server 收到事件的 Unix 毫秒。正文按 `turnId + itemId` 追加 `message.delta`，收到 `message.completed` 用最终文本校正。工具日志同理，快照截断会有 `truncated` 标记。迟到输出只更新原轮次。未来游标会被拒绝，客户端应重新核对快照。

### 桌面写入

`POST /v1/work` 的 `chat` 创建独立简短对话。`project` 可同时提交 `coordinator` 和 `team`，按同一事务保存成员，失败不留半个团队。成员资料、角色指令和形象由 `profile` 管理。选模型前先读 `GET /v1/engine`，`model` 命令只接受该服务本次取得的型号与思考强度，传 `null` 恢复引擎默认值。变更从下一轮起生效。

### 独立对话和工作面板

`POST /v1/work` 以 `kind=chat`、全新的 `id` 和 `sessionId` 创建。默认名用「独立对话」时从首条真人消息自动命名。创建空记录不会生成最近联系人。读取和续聊沿用时间线、消息和事件接口。工作台返回 `quickArchiveDays`、`sourceLinks` 和会话的 `quickVersion`、`archivePending`、`hidden`、`deviceDraft`、`draftBlocked`。工作台属于已配对的人类客户端，模型没有这一读取入口。

| 接口 | 约定 |
| --- | --- |
| `POST /v1/quick` | `commandId`、`kind`、`targets: [{sessionId,version}]`。使用当前 quickVersion。一次 1–100 条，批量先整体校验。支持 pin、unpin、hide、show、archive、restore、delete。删除必须显式 `confirmed=true`。rename 只接受一条并传 name |
| 同上，settings 或 draft | settings 传整数 days，默认 7，0 关闭，上限 3650。draft 传 sessionId 和 present，设备身份来自连接，只同步未发送内容是否存在。离线期间尚未上送的草稿无法阻止另一台设备先行操作 |
| `POST /v1/handoff` | 人工交接发送 commandId、sessionId、version、botId、goal 和 summary。目标最多 600 字符，摘要最多 2400 字符。回执的 sessionId 和 messageId 指向接手方。超时重试保持原 commandId 及参数 |
| `GET /v1/memory`、`POST /v1/memory` | botId 和 projectId 二选一。保存用 id 和 text，更新另带 memoryId 和 version，删除用 remove。旧版本写入会被拒绝。支持按[检索范围与整理策略](../docs/memory.md)使用 |
| `GET /v1/project-files` | projectId 必填，path 为相对于受管项目工作区的路径。只在 Linux 上按已打开的目录逐级解析。跳过隐藏名、依赖、内部报告、链接及不满足所有权或写权限限制的条目。单层最多扫描 1024 项，展示 200 项，文本预览上限 256 KiB。另可携带 revision 和 offset [按段读取](../docs/file-previews.md)，总上限 32 MiB |
| `GET /v1/work` | 继续使用 botId。任务投影的 related 表示该成员在原始委托、负责人、委派链或回报路径上。客户端按 Bot 和项目分别展示同一任务和同一请求 |

归档只回收进程并保留绑定。删除要求空闲，删除应用内的消息、成员、请求和绑定，相关历史事件替换为占位以保持连续游标。保留已删除 ID 和命令摘要防止离线重建。原生引擎日志、备份和上传缓存各自独立管理，不承诺物理擦除。自动检索及交接的限权规则见[对话协议](../docs/server-conversations.md#正式服务的权限与一致性)。

### 上传缓存及按需读取

1. `GET /v1/workspace` 提供 `attachmentLimits`，含单文件上限 `fileLimit`（字节）和单次个数 `countLimit`。`GET /v1/attachments` 也返回这两个字段。Server 启动参数 `BOTMELD_ATTACHMENT_MIB` 默认 128，范围 1–512 MiB。`BOTMELD_ATTACHMENT_COUNT` 默认 16，范围 1–64。两者均需整数。老客户端可以沿用原有 32 MiB 和 8 份限制，旧 Server 缺少个数字段时按 8 份处理。
2. Bot 普通私聊及 Codex 独立对话使用 `POST /v1/attachments`。操作 `begin` 接受客户端生成的 32 位十六进制 `id`、`name`、`bytes`、`sessionId` 与 SHA-256 `hash`。响应含 `offset` 和 `chunk`，按字节偏移提交 `append` 和 Base64 `content`。每段最多 256 KiB。同一设备用原始元数据重发 `begin` 即可续传。校验通过才返回 `ready`。普通 `message` 的 `attachments` 提交 ID 数组。消息、认领和回执同一事务提交。编辑保留附件并使依赖旧版本的工作失效，撤回移除引用。附带文件的消息排到下一轮。
3. 三种受管引擎只收到 ID、原名、扩展名提示、字节数和读取方法。上传和预览不决定解析能力。模型按任务用 `attachment_read({id,mode:"native"})` 获取本轮只读副本路径，用原生文件或图片工具处理。Server 在受管工作区创建随机隐藏文件，不向引擎开放上传目录，也不在外接仓库放临时副本。每轮每份原件独立授权，来源变更、撤权、任务结束和轮次结束时清除。SQLite 新增副本清理记录，异常退出后启动时复核目录及文件身份再清理。旧消息和原件无需搬迁。
4. 文本回退 `mode:"text"` 按 UTF-8 字节 `offset` 分段，每次最多 16 KiB。已安装 `pdftotext`、`prlimit` 时支持按 `page` 读取 PDF 文本，从 1 开始。图片回退 `mode:"image"` 通过工具响应传 PNG、JPEG、WebP。受 RPC 帧和内存限制，每次最多内联 8 MiB，更大的图片及其他格式退回原件副本路径。Office、压缩包、音视频等保留原始字节，实际解析依赖原生工具、权限、Skill 或 MCP。不能解析时要求引擎说明，受管 Claude 和 Antigravity 面向用户的空白答复标记为 `empty_response`。
5. Bot 可在用户发起的后续轮次用 `attachment_search` 按原名或 ID 找回会话内已送达且仍有效的资料。引擎切换和线程轮换后重新解析同一 ID。派工的 `attachmentIds` 只传选中的文件，允许同一项目内明确指定的接手方派给自己的 Worker。`parentTaskId` 分支只可转交父任务的子集。子任务继承原始消息依赖，已验收任务的 `continue` 默认保留材料。Worker 只可在有效任务内读取这些 ID。独立对话不提供历史附件检索。授权限制在 BotMeld 的工具及权限入口，同一 Linux 账户的原生进程仍受信任，不能提供多租户文件隔离，撤权无法收回已读内容。
6. 同一用户已配对设备以 `reader` 和 `offset` 分段 `read`，下载完成后客户端复核 SHA-256。`accessedAt` 记录完成下载、读取或提供副本时间，不证明模型已理解原件。`pin` 和 `remove` 校验 `version`。保留项、活动下载、读取中的文件、相关会话有待处理工作或未结任务时禁止删除。管理设备在 `attachmentSave` 可用时，通过 `{kind:"save",id,version}` 转存到来源项目的可写工作目录，返回 `{id,path}`。文件名由 Server 生成，不覆盖既有文件，清理缓存后项目副本仍保留。
7. 原件保存在工作根目录的 `.botmeld-uploads/`。暂存和已发送共用默认 512 MiB 容量及 1024 项上限，管理设备可调到 1–32768 MiB，不能低于当前用量和预留。新上传按声明大小检查缓存配额并预留，缩略图计入同一配额。上传、追加分片、保存缩略图和创建副本分别检查实际写入卷，预计写入后须为数据库、日志和日常工作留出 256 MiB，与定时任务的运行余量一致。缓存配额用尽返回 `attachment_quota`，目标卷空间不足返回 `storage_low`，均为 HTTP 507。启动新上传和运行时定期清理超过 24 小时未继续的未提交暂存。已提交的原件仅按明确请求删除。
8. 工作台声明 `attachmentThumbnails` 时，仅发送设备可在原件就绪后用 `{kind:"putThumbnail",id,content}` 附加完整比例的小图。仅接受单帧 PNG、JPEG 或 WebP 的 Base64 数据，解码后最多 160 KiB、长边 4096 像素、420 万像素。只校验头部和尺寸，不转码。相同内容可以重试，不接受替换。SQLite 的 `upload_previews` 表按原件 ID 存储小图，计入共享容量，随原件清理。配对设备用 `{kind:"thumbnail",sessionId,messageId,id}` 读取仍可见消息的预览，无预览时仅返回 ID。预览读取不更新原件取回时间，不改变模型输入。

主参考 T3 Code 固定版本的 `apps/server/src/attachmentStore.ts` 与文件路径解析，借鉴其分离待提交上传和按 ID 解析的做法。Agentix 的 `runner/runner.py` 默认可直接带图片块，便利但增加上下文。OpenMausBot 的 `server/attachment-contents.ts` 有界提取便于工具受限时回退。三者都没有直接复用到此处的跨引擎任务授权证明，因此 BotMeld 自行核对消息版本、成员关系和轮次。以上比较基于固定快照的代码审查。

### 普通私聊

下列四条 JSON 分别提交到 `POST /v1/messages`。第一条可直接创建 Bot 对话。命令 ID 全局唯一，普通消息用首次命令 ID 作为稳定消息 ID。修改必须使用新的命令 ID，并指定当前版本。正文上限 128000 个 UTF-16 代码单元，单次最多引用同一对话内 12 条可见消息。文件上传和语音转写分别走专用接口。

```jsonl
{"id":"m1","sessionId":"alice","text":"请看论文 A 的实验设计。"}
{"id":"m2","sessionId":"alice","text":"特别关注样本数。","references":[{"messageId":"m1","version":1}]}
{"id":"c1","sessionId":"alice","kind":"edit","messageId":"m2","version":1,"text":"特别关注缺失样本。"}
{"id":"c2","sessionId":"alice","kind":"withdraw","messageId":"m2","version":2}
```

- 首次接收把 `messageId`、`version`、`seq`、`at` 和 `received` 与输入一同提交。使用同一命令 ID 重试，内容一致就返回原回执，内容不同会拒绝。断网期间未取得回执的草稿由客户端保留。恢复连接时用原命令 ID 核对。
- `received` 表示 Server 已持久保存，`sending` 表示正在投递，`submitted` 表示引擎已受理，`delivered` 表示收到原生用户消息项。原生项可能先于 RPC 回包到达。以上均不声称用户要求已被理解或采纳。`uncertain` 要核对，不能当成失败自动重发。
- Bot 能接收最多 128 条暂存消息。队列满时明确拒绝。暂停、待核对、容量不足或引擎不能安全插话时保留顺序。普通输入不会隐式停止当前轮次，也不会停止其他会话。协议不支持插话或引擎明确拒绝时，保留同一输入至下一轮。
- 未送出的旧版由新版替换，撤回的输入从待投递队列移除。已送出的旧内容无法从模型上下文中抹掉，传递更正或撤回说明。最新历史只显示有效版本和撤回标记。原始版本与历史事件仍在私人数据库内。
- 正文按 `messageId` 合并增量。多条消息可以同属一轮，一条回复可以关联多条输入。`message.completed`、`turn.completed`、`task.completed`、`task.accepted` 分别表示消息完成、轮次结束、提交报告和通过验收。没有正文的后台轮次无需创建空消息。

### 显式控制

`POST /v1/commands` 用于明确要求开新轮次、排队、插话及其他控制。不同内容占用同一 ID 会返回 `command_id_conflict`。标识符使用 1–100 个字母、数字、下划线或连字符。只有真正开新轮次的输入才提供公开轮次 ID，原生线程 ID 与原始 item ID 留在本机。

```json
{"id":"first","sessionId":"alice","kind":"send","text":"我需要比较两种实验设计。"}
```

| `kind` | 附加字段和效果 |
|---|---|
| `send` / `queue` | `text`。首条可指定 `role` 为 `bot` 或 `worker`。忙时 `send` 返回冲突，`queue` 明确排到下一轮，每个对话最多排队 16 条 |
| `cancel` | `targetId`，只撤掉仍在排队的输入 |
| `steer` | `turnId` 和 `text`，插入指定的当前轮次。过期目标返回 `stale_turn` |
| `answer` | 用原卡的 `requestId`、`revision` 和 `answer`。仅接受引擎实际提供的单次决定。问题按 ID 提交 `{"answers":{"0":["我的选择"]}}`，审批例如 `{"decision":"cancel"}` |
| `pause` | 不带 `turnId` 时仅阻止后续开工，带目标时同时停止该轮。保留排队内容 |
| `stop` | 必须带 `turnId`，只停止当前轮次。回执分别列出 `model`、`localProcesses`、`effects` 和可选的原生子代理状态 `native`。不撤销已经发生的操作 |
| `retry` | 带快照中的 `recoveryId`（`recovery.id`）。仅对尚未投递的原队列重新尝试。暂停时请先恢复 |
| `recheck` | 带 `reviewId`。仅在 `review.canRecheck` 时只读核对原生历史，不发起新轮次 |
| `confirm` / `resume` | 先人工核实不确定的结果并用快照里的 `reviewId`（`review.id`）确认，再 `resume` 放行尚未开始的队列。不会重跑已中断的工作 |
| `release` | 手动释放空闲宿主，保留绑定、历史和成员身份 |
| `archive` / `wake` | 归档或唤醒空闲 Worker。成员唤醒后等新工作到达再启动进程 |

`native`、`botmeld_ask`、`botmeld_consult` 和异步 `message` 共用 `request.opened`。只有最后一种可以在正常结束后通过 `followups` 保留到下一轮。阻塞请求与真实调用绑定。详见[请求状态与生效证据](../docs/server-work.md#回执和失效条件)。

### 一致性与边界

- 先保留命令 ID，落盘最终状态、事件和回执。进程意外退出时，无法确认的回执标为 `receipt_uncertain`，新投递按[原生证据和投递阶段](../docs/engine-recovery.md)恢复。确认尚未发出的队列可继续，已尝试的输入先核对，不能确认时才请求人工处理。缺少投递证据的旧版队列保留暂停。
- 默认空闲时限为查看中 10 分钟、普通 Bot 2 分钟、Worker 1 分钟。生成中、待审批、排队中和存在未核实后台终端的进程受保护。断线只撤销查看状态。Bot 收到消息却缺少进程时，优先释放无人查看且空闲最久的宿主，必要时释放正在查看的空闲宿主，保留对话和绑定。
- [受管交接](src/continuity.ts)复用 [Handoffs](src/handoff.ts) 的目标游标和接收回执。切换引擎或更换原生线程时按权限带入近期工作与对话。环境变量 `BOTMELD_HISTORY_CHARS` 控制对话数组序列化后的字符预算，默认 3600，整数范围 1000–12000。工作事实和交接说明另计。共享宿主已经加载旧工具时，新工具可能需要等下次冷启动。
- [history_read](src/history.ts) 仅供受管 Bot 读取本对话的有效历史。个人原生直连和独立对话不安装这个工具。详见[工作连续性与验证边界](../docs/work-continuity.md)。
- 从 `server/` 运行 `node scripts/history.ts --live` 或 `node scripts/history.ts --live --claude`。会使用已登录账号和少量推理额度。测试使用内存库、随机代号与临时线程，只输出完成状态、工具调用次数和是否答对。用 `node scripts/history.ts --live --switch` 可串联两个临时线程，验证关闭 Claude 后 Codex 能否综合刚收到的回答和较早的记录。常规 `npm run verify` 不调用真实模型。
- 以下执行控制说明针对本机 Codex 会话。[原生子代理](src/codex/native.ts)由引擎管理，Server 只向父轮次发中断，并按需向引擎核对仍有活动的子线程。不能保证发现已脱离进程树的后代、远程任务或外部副作用。无法确认时只标记相应执行待核对。`resourceId` 可排斥同一作用域内显式声明的冲突任务，无法自动识别任意文件或外部资源冲突。真实远端执行、平台权限与客户端展示仍需联调。

## 0.3.5 连续工作验收

先运行 `npm run verify`。常规回归使用临时数据库和协议测试引擎。以下命令额外使用当前账号的真实推理额度，仅在明确选择时运行。使用独立测试成员，原生工具可能保留新建的测试会话记录。不要指向生产数据目录。

```sh
node scripts/history.ts --live --switch
node scripts/history.ts --live --antigravity
node scripts/rotation.ts --live
node scripts/periodic.ts --live
node scripts/periodic.ts --live --claude
node scripts/periodic.ts --live --antigravity
```

[运行机制与边界](../docs/work-continuity.md) · [Windows 使用说明](../docs/desktop-v0.3.5.md)

## Linux 配对控制台的异常恢复

若已通过独立的 tmux 控制台运行 `node src/main.ts --desktop`，可选用 [desktop-session.py](deploy/desktop-session.py) 监护。要求 Linux pidfd、Python 3、Node、tmux、systemd 用户会话。先核实工作队列与独立作业，备份并正常退出旧服务。专用 tmux 套接字 `botmeld` 不得与其他会话共用。以原服务账号在 server 目录使用原有受保护的环境和工作目录，确保 PATH 可找到相同的 Node 与 tmux。不要将密钥写入命令行。

```sh
systemd-run --user --unit=botmeld-desktop.service --description="BotMeld Desktop" \
  --working-directory="$PWD" --property=Type=exec \
  --property=Restart=on-failure --property=RestartSec=5s \
  --property=StartLimitIntervalSec=300s --property=StartLimitBurst=5 \
  -- /usr/bin/python3 -IB deploy/desktop-session.py
```

上述示例使用用户管理器环境。原安装如需单独环境文件，请在同一服务上保留私有 EnvironmentFile 配置。控制台使用 `tmux -L botmeld attach -t server`。监护脚本在前台监测 tmux 和实际 Node 进程，保留独立后台作业的用户总线。异常退出等待 5 秒，300 秒内最多启动 5 次（含首次），达到限制后停止。控制台正常退出或人工停服不触发重启。临时服务不会自行启用开机启动。故障时先检查用户服务的状态、依赖和目录权限，排除原因后再清除失败状态并启动。恢复服务不代表可以重放结果未知的命令。

验证时使用独立状态目录、工作目录、临时 tmux 目录、测试单元名和本地随机端口。分别验证测试 Node 意外退出后只补一个实例、正常退出不重启、错误目录权限连续启动受限。不要在生产任务上模拟故障。
