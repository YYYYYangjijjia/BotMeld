# BotMeld 版本与发布

产品使用 vMAJOR.MINOR.PATCH。维护者和开发 Agent 按用户可感知的功能范围、工作流程和兼容性自主定级。提交数、代码行数与开发天数不影响定级。首次发布 1.0.0、重大不兼容调整或高风险数据迁移须先与负责人确认。

| 级别 | 选择条件 | 示例 |
|---|---|---|
| Patch | 修复、交互与性能优化、小功能、现有流程完善 | 0.4.0 → 0.4.1 |
| Minor | 独立模块、新平台、重要协作或记忆升级、核心流程变化、里程碑、1.0 前的重要不兼容升级。Patch 归零 | 0.4.8 → 0.5.0 |
| Major | 核心功能、长期运行、客户端、迁移与升级成熟后考虑 1.0。此后重大不兼容变化升 Major | 1.4.2 → 2.0.0 |
| Beta | 实验功能、架构大改或需真实环境验证的升级 | 0.5.0-beta.1 → 0.5.0-beta.2 |

[0.12.0](release-0.12.0.md) 四端同步更新自定义资源、Skill、监控卡片和交互性能，保留协议 1。

[0.11.6](release-0.11.6.md) 仅更新 Windows，修复窗口重叠时的图钉状态和单击前移。

[0.11.5](release-0.11.5.md) 仅更新 Windows，改善单击标题栏和聊天区域时的窗口激活。

[0.11.4](release-0.11.4.md) 支持大文件媒体流式播放、报告媒体链接、字幕及更多格式，四端沿用协议 1。

[0.11.3](release-0.11.3.md) 优化 Android 与 iOS 主页切换和小宠运动，改善 Android 双侧栏跟手表现。沿用协议 1。

[0.11.2](release-0.11.2.md) 完善会话提醒、待投递来源、公式排版、协作星图和英文布局，沿用协议 1。

[0.11.1](release-0.11.1.md) 完善模型切换续答、Worker 状态、会话并行设置、移动端动画和报告选片，沿用协议 1。

[0.11.0](release-0.11.0.md) 完善跨端响应、记忆与订阅、内置方法和素材工坊，沿用协议 1。

[0.10.0](release-0.10.0.md) 在三端文件预览中加入交互式 HTML 报告，沿用协议 1。

[0.9.2](release-0.9.2.md) 联合更新 Windows、iOS、Android 和 Linux Server，区分 Claude 账号验证与执行核对，补全操作回执和恢复反馈。沿用协议 1。

[0.9.1](release-0.9.1.md) 仅发布 iOS 和 Android，修复首页小宠在拖拽中断后保持拉伸的问题。Windows 和 Linux Server 保持 0.9.0，沿用协议 1。

[0.9.0](release-0.9.0.md) 联合更新三端客户端和 Linux Server，支持后台素材同步、配饰调色和 Android 选色器。沿用协议 1。

## 统一版本，按需构建

- 产品版本以 `clients/package.json` 为准。同步修改 Server 和客户端各自的 package.json、package-lock.json 顶层和根包版本，以及 iOS 工程两处 MARKETING_VERSION。在根目录执行 `node scripts/version.mjs`，CI 同样检查。Server 在配对后的工作区报告实际运行版本。
- 按变更范围选择平台，源码统一定级不强制构建所有平台。发布说明应写明实际发行组件及最低兼容条件，未发的平台保留其上次可下载版本。Protocol 由配对与通信兼容性单独决定，SQLite 按现有迁移逻辑独立演进。
- [Windows](windows-release.md) 用 vX.Y.Z 正式标签、latest.yml 和 Latest。vX.Y.Z-beta.N 只发预发布和 beta.yml。保留 Stable/Beta 选择。常规联合发行时同一草稿附 Server 归档与校验文件。
- [iOS](ios-distribution.md) 单独使用 ios-vX.Y.Z，预发布且不设 Latest，保留 Actions 递增的 Build Number。仅接受三段数字营销版本。Beta 阶段可用数字版本试装，勿提前发布正式标签、占用正式应用源版本。发布后验证 ios-catalog 的 source.json 保留历史、下载、说明、文件大小与 SHA-256。
- [Android](android-install.md) 使用 `android-vX.Y.Z` 公开发行 APK 和同名 `.sha256`，不设 Latest。核对签名连续性和 versionCode 递增，验证应用内检查更新、安装、覆盖升级与数据保留。
- 只有 Server 变动时，从已验证提交执行 `node scripts/package-server.mjs <空目录>`，使用 server-vX.Y.Z 标签并明确指定 `--latest=false`，无需 Windows 清单。预发布另加 `--prerelease`。不覆盖同版本的任何资产。
- 公开前核对远端标签和 Releases、提交、私密信息扫描、测试、构建、草稿资产、签名清单和校验值。公开后做匿名下载和旧客户端更新测试。本轮 Windows 验证脚本使用已校验的 0.3.26 安装版。已公开的版本与资产不可覆盖、复用或移动标签，修正另升版本。

开发和发布前同时检查[宿主平台职责与验证要求](platform-architecture.md)和[视觉资源兼容边界](visual-resources.md)。资源格式、资源版本和产品版本各自演进。

## 本地构建与验收留存

本地 Windows、iOS、Server 和 Android 构建、打包、UI 自动化和发布验证统一使用 [build-run.mjs](https://github.com/YYYYYangjijjia/BotMeld/blob/main/scripts/build-run.mjs)。托管 Actions 每个 job 独立检出，在 runner 临时空间工作，仅按清单上传交付件，上传失败尝试保留恢复副本。托管机器回收后无法保留整个现场，失败时查看 Actions 日志及可用的恢复包。

在 Linux 构建机仓库根目录运行。先按锁文件分别准备好 server 和 clients 依赖。每次命令创建独立目录，普通验证成功时立即清理，失败时保留目录及退出状态。进程占用检查默认用 Linux /proc。受限主机可显式用 BM_SUDO_LSOF=1 调用只读 sudo -n /usr/bin/lsof。无法确认空闲时保留。

```bash
node scripts/build-run.mjs check server -- npm run verify --prefix server
node scripts/build-run.mjs check windows -- npm run verify --prefix clients
node scripts/build-run.mjs check ios -- bash -ec 'cd clients && npm run build:ui && node --test test/ios-sheets.e2e.ts'
run=$(node scripts/build-run.mjs build windows -- npm run dist:win --prefix clients)
```

- 工作副本在本次目录的 work。开发检查复制当前 Git 跟踪输入及新增的源代码和测试文件。正式候选必须基于干净提交。依赖目录以链接复用，禁止在副本中对链接运行 npm ci。需另装依赖时使用独立目录。复用 npm、Playwright 浏览器、Android SDK 与 Gradle 下载缓存，项目构建输出留在本轮。
- BM_RUN 指向本轮目录。TMPDIR、TMP、TEMP、RUNNER_TEMP 指向本轮 tmp。下载、分片、草稿验证副本、解压、录屏、数据库、工作区和扫描副本放在此处。BM_ASSETS 指向 work/release。安装包和校验文件放这里或 work 下 clients/out、clients/out-ios、clients/out-android 顶层。iOS 的 source.json 单独通过 ios-catalog 核对。
- 正式发布后先运行 `node scripts/build-run.mjs verify "$run" "$tag" --dry-run`。再用 `node scripts/build-run.mjs verify "$run" "$tag" -- <平台验收命令及参数>` 执行匿名下载和升级验证。前后两次核对 GitHub Release 已公开、版本、标签提交、每个交付件名称、大小及 SHA-256。只有标签、草稿、缺失资产、下载失败、校验或验收失败都保留候选及诊断文件。正式件长期留在 GitHub Release。
- BM_CHECKS 仅存放必要的无敏感信息的 md、txt、json、sha256、png，合计至多 12 MiB。归档的 verified.json 包含版本、提交、结果、资产摘要和发布时间。runs/build-checks 与 runs/test-checks 分开按平台各留最近两轮。构建目录以名称、所有者、设备、inode、内容清单及占用检查限定，串行保护同轮清理及同平台轮换。
- 中断后先用 `node scripts/build-run.mjs clean "$run" --dry-run` 看占用字节和通过记录。只有通过记录及资产仍一致才能用 `clean "$run"` 重试。freedBytes 统计本轮移除的独占分配块，不含共享硬链接，重复执行返回零。未确认的目录保留，禁止通配清理。
- 源码、未提交修改、运行数据、升级回滚备份、签名材料、独立设计原稿均在此目录与轮换规则之外。测试使用 `node --test scripts/version.test.mjs scripts/build-run.test.mjs`，覆盖失败、并行、成功与重复清理。参考 T3 Code 的临时构建目录与 OpenMausBot 的失败证据留存，Agentix 未见等价的公开校验链。

## Server 交付与回滚

新备份和上线验证均通过后，按 [Server 升级备份保留流程](../server/README.md#升级备份保留)登记本次成功升级。预演后保留当前回滚点、最近三次成功升级的可用回滚点、里程碑及各月最后一份可用备份。跳过在用、失败待查、人工保护和状态不明的目录。GitHub 发布与客户端更新不触发历史备份清理。

Linux 安装包是含源码、锁文件、共享资源、测试和部署说明的 tar.gz，需 Linux、Node 24.15 或更高的 24.x、npm 与 Python 3。打包仅取已提交的文件。先在下载目录按[所选版本校验归档](install-agent.md#3-install-a-fresh-instance)，解压到新目录，进入其中的 server 运行 `npm ci --ignore-scripts` 和 `npm run verify`。详见 [Server 指南](../server/README.md)。

升级先备份并在副本中验证。核对任务、队列、审批及后台作业，进入维护并复查空闲后再停止旧服务。保存完整私有状态、配置、工作目录和旧代码。沿用原服务身份、目录与凭据启动，检查数据库、配对、权限、会话、任务和计划。故障时保全新数据并核对差异后恢复对应旧代码、依赖和备份。禁止用空库或重配设备替代迁移。

v0.4.0 继续使用协议 1。0.3.26 客户端可配对并继续基本会话，新设置需 0.4.0 Server 和对应客户端。0.4.0 客户端连接旧服务时按能力字段隐藏新操作。升级不要求重建原生会话。参阅 [0.4.0 发布说明](release-0.4.0.md)。

[Server 0.4.1](release-0.4.1.md) 单独发布，沿用协议 1 和现有数据库结构，Windows、iOS 保持 0.4.0。

[0.4.2](release-0.4.2.md) 同步更新 Server、Windows 和 iOS。协议 1 和现有数据库结构兼容。旧客户端可以继续连接，新版客户端配合新版 Server 可查看完整回执和折叠审批。

[0.4.3](release-0.4.3.md) 联合发布三个组件，协议与数据结构保持兼容。后续从已公开的最高产品版本递增。例如仅 Server 发布 0.4.8 时，两端仍使用 0.4.7。下一次联合补丁统一为 0.4.9，客户端可跳过未构建的版本，无需补包。

v0.4.4、v0.4.5、v0.4.6 未向客户端发布，原标签不再复用。0.4.5 在 Server 试运行中发现 Claude 重连计量差异，已于 0.4.6 修复。

[0.4.7](release-0.4.7.md) 同步更新 Server、Windows 和 iOS，沿用协议 1 和现有数据库结构。旧客户端仍可手动压缩，新客户端可显示本次未开始的原因。预览缓存和协作图只涉及客户端。

实现主要参考 T3 Code 对多个清单和移动版本的轻量检查。OpenMausBot 的专门版本 PR 流程和 Matrix Rust SDK 的共享版本工具适用于各自的构建体系。固定 Agentix 快照未发现可直接采用的联合发行流程。这里保留现有 GitHub Actions、独立标签和编译环境。

[0.4.8](release-0.4.8.md) 只发布 Linux Server。Windows 和 iOS 保留 0.4.7 与原有更新通道，协议仍为 1。

[0.5.0](release-0.5.0.md) 增加服务器级服务保护与管理模块，三端同步升级 Minor，协议仍为 1。0.4.7 客户端可继续基本会话，0.4.8 Server 无保护清单接口。管理新功能请使用 0.5.0 或支持对应能力的后续版本。私有清单及版本历史随实例备份，禁止打入发布包。

[Server 0.5.1](release-0.5.1.md) 调整复杂命令识别和审批分流。只发布 Linux Server，Windows、iOS 和应用源保持 0.5.0，协议仍为 1。

0.5.2 在发布前回归中发现工具说明与目录权限提示重叠，保留原标签，不发布该版本的安装包和应用源。

[Server 0.5.3](release-0.5.3.md) 支持只读统计、待审批重新核对，协议仍为 1，无数据库结构变化。客户端在回执刷新测试中发现问题，保留原标签，跳过客户端分发。

[0.5.4](release-0.5.4.md) 发布 Windows、iOS 客户端和同版本 Server 归档。新增本机会话缓存和统一管理，修复跨会话回执刷新。Server 运行代码与 0.5.3 一致，已部署 0.5.3 的实例无需重复升级。

[Server 0.5.5](release-0.5.5.md) 已部署。客户端在发布前发现滚动跟随与已读回执时序问题，保留两个原标签，不分发该版客户端。

[0.5.6](release-0.5.6.md) 保留候选标签，发布前追加网络切换修复。

[0.5.7](release-0.5.7.md) 保留候选标签，修正回声引擎的收发计数测试后重新验证。

[0.5.8](release-0.5.8.md) 发布 Windows、iOS 和 Server 归档。改善 VPN 分流和断线恢复。修复会话恢复、已读回执、收件箱和工作区授权入口。Server 运行代码与 0.5.5 一致，已部署的实例无需重复升级。继续使用协议 1，批量操作需要支持该能力的 Server。外部原生会话维持原有隔离。

[0.6.0](release-0.6.0.md) 合并未发布的 0.5.9 派工修复，新增项目共享职责、分类订阅与异常处理。Windows、iOS 和 Server 使用统一产品版本，协议 1。旧客户端保留原有基本会话和单规则入口，多规则与事件管理需要升级两侧。

[0.6.1](release-0.6.1.md) 更新 Windows 和 Linux Server，iOS 保持 0.6.0。托盘偏好在本机保存。Codex 选卡需要两端升级及原生引擎支持。协议 1 和数据库结构不变。

0.6.2 在发布检查中发现状态概览的键盘调整和辅助功能读数相差一帧。保留候选标签，未分发安装包。

[0.6.3](release-0.6.3.md) 已部署 Linux Server，保留原标签。客户端在公开前追加手机消息和缓存管理改进，合并到下一版分发。

0.6.4 生成候选标签后追加手机前后台恢复、项目内置顶和 Windows 更新修复。保留原标签，未分发安装包。

0.6.5 候选版本在 iOS 构建时发现 WebKit 调用参数错误，保留原标签，未分发安装包。

[0.6.6](release-0.6.6.md) 联合分发 Windows、iOS 和 Linux Server 归档，沿用协议 1 和现有数据库结构。Server 运行代码与 0.6.3 相同，已部署 0.6.3 的实例无需重复升级。

[0.6.7](release-0.6.7.md) 在公开前追加桌面输入栏、按钮提示和浏览器定位调整。保留候选标签，不分发安装包。

[0.6.8](release-0.6.8.md) 联合更新 Windows、iOS 和 Linux Server。新增远程工作目录自助登记、桌面顶栏、输入栏自适应和手机消息分享，沿用协议 1 和现有数据库结构。

[0.6.9](release-0.6.9.md) 在回归中发现手机监控栏宽度更新延迟，追加桌面细节调整。保留候选标签，不分发安装包。

[0.6.10](release-0.6.10.md) 联合发布 Windows、iOS 和 Linux Server 归档。iOS 使用独立标签，追加烟粉墨银日间底色调整。Server 运行代码与 0.6.8 相同，协议仍为 1，已部署 0.6.8 的实例无需重复升级。

[0.6.11](release-0.6.11.md) 仅发布 iOS。改进首页横滑的起手判定、方向保持和松手处理。Windows 与 Linux Server 的公开版本仍为 0.6.10，协议保持 1。

0.6.12 在正式服务上验证了 Antigravity 命令登记和重连，未公开分发。客户端调整合入下一个补丁版本。

0.6.13 已在正式服务验证手动压缩兜底。客户端窄屏回归发现滚动条占位异常，未公开分发。

[0.6.14](release-0.6.14.md) 已发布 iOS。Windows 的会话恢复测试在详情收起时同时匹配两段文字，未通过整轮验证，Windows 与 Linux Server 安装包顺延。

[0.6.15](release-0.6.15.md) 验证了 iOS 项目页、工作面板和触控修复。两端均保留为内部候选。

[0.6.16](release-0.6.16.md) 通过 Windows 和 Linux Server 构建验证，保留为内部候选。

[0.6.17](release-0.6.17.md) 保留为内部候选。

[0.6.18](release-0.6.18.md) 同步更新 Windows、iOS 和 Linux Server。定时提醒支持会话内查看、折叠定位与分会话批量已读，沿用协议 1 和现有数据库。

[0.6.19](release-0.6.19.md) 保留为内部候选。弹窗转场期间，两条回归用例可能点到旧页面上的同名按钮。

[0.6.20](release-0.6.20.md) 保留为内部候选。发布前补充手机项目工作台页签手势。

[0.6.21](release-0.6.21.md) 保留为内部候选。发布前补充通用页签手势和共享板键盘避让。

[0.6.22](release-0.6.22.md) 保留为内部候选。发布前修正 Windows 弹窗转场中调整窗口尺寸的问题。

[0.6.23](release-0.6.23.md) 更新 Windows 和 iOS，改善弹窗过渡、页签横滑与共享板提及输入。随附 Linux Server 归档，运行逻辑与 0.6.18 相同，已部署 0.6.18 的实例无需升级。

[0.6.24](release-0.6.24.md) 联合更新 Windows、iOS 和 Linux Server。支持多条引用、iOS 消息选段复制与引用，调整手机消息菜单与键盘交互。沿用协议 1 和现有数据库。

[0.8.0](release-0.8.0.md) 联合更新四端，支持会话事项、常驻 Worker 工作资料与主页小宠互动。延续协议 1。

[0.7.0](release-0.7.0.md) 联合更新 Server、Windows、iOS 和 Android，支持常驻 Worker 独立会话与成员记忆，优化 Android 键盘跟随。延续协议 1。

[0.6.51](release-0.6.51.md) 更新三端客户端，修正回复结束状态、历史提示和语音设置入口。Server 保持 0.6.50，协议 1。

0.6.48 和 0.6.49 为未公开候选，加入右栏连续开合优化和跟随系统选项后并入 0.6.50。

[0.6.50](release-0.6.50.md) 联合更新三端和 Linux Server。手机会话右栏支持分组展开和查看全部，定时任务支持单条定位、历史检索和批量管理。沿用协议 1。

[0.6.47](release-0.6.47.md) 仅更新 Windows 和 Linux Server。最高权限电脑可直接按 Server 运行账户的实际文件权限浏览和管理主机文件。iOS 和 Android 保持 0.6.46。

[0.6.46](release-0.6.46.md) 联合发行 Windows、Android、iOS 和 Linux Server。新增成员记忆索引、检索与主动读取统计，以及按设备权限管理服务器文件。沿用协议 1。

0.6.44 在旧版空列表兼容检查中发现多余的索引标记，未公开。0.6.45 的条件展开影响了类型推断，也未公开。0.6.46 仅在请求成员详情时返回此标记。

[0.6.43](release-0.6.43.md) 联合发行 Windows、Android、iOS 和 Linux Server。常驻助手可新增及修改自身成员记忆，客户端支持核对提案、查看和撤销。

[0.6.42](release-0.6.42.md) 联合发行 Windows、Android、iOS 和 Linux Server。Android 改进消息侧栏拖动、反向接管和刷新跟随。三端支持[豆包直连与转发](speech-server.md)。使用本机密钥直连和转发兼容 0.6.39 Server。同步密钥直连需要 0.6.42 Server 和管理权限，沿用协议 1。

0.6.40 的桌面测试在语音设置保存完成前尝试发送首条消息。保留原标签，未公开发行。0.6.41 等待弹窗关闭，并校验转写偏好和已发送的消息。

0.6.41 在验收期间收到 Android 侧栏滑动反馈，保留标签，未分发，相关改进合入 0.6.42。

[0.6.39](release-0.6.39.md) 通过三个独立标签发行客户端，协议 1。Android 使用非调试的 Release 构建，沿用已交付的安装签名。设置 BM_PREVIOUS_APK 指向已核验的上一版 APK，运行 `node scripts/build-run.mjs build android -- bash clients/scripts/android-build.sh --release`，核对签名、版本递增和 Android 检查任务的 payload.sha256。CI 沿用同一构建类型及一次性测试密钥。妥善保管原签名文件，禁止重新生成或上传。仅发布客户端时，从 Windows 草稿排除自动生成的 Server 归档及其摘要。

[0.6.38](release-0.6.38.md) 发行 Windows 和 iOS。Android 仅供试装，Linux Server 保持原版。后续 Android 独立发布使用 android-vX.Y.Z 和 BotMeld-X.Y.Z-android.apk，正式公开且不设 Latest，保留同一应用签名并提高 versionCode。

[0.6.37](release-0.6.37.md) 在桌面回归中发现点击回到最新消息仍停留在历史，保留原标签，不公开分发。

[0.6.36](release-0.6.36.md) 单独发布 iOS。修复前台重连时的会话跳动，保留已展开的历史和阅读位置。沿用协议 1，Windows 和 Server 仍为 0.6.35。

[0.6.35](release-0.6.35.md) 联合更新三端。完善记忆提案、成员指令与形象配置，支持只读预览 Codex 压缩历史，修复移动端审批和语音输入。协议 1，Server 新增记忆提案表。

[0.6.34](release-0.6.34.md) 联合更新三端。Bot 可查询 Worker 管理者和归档条件，支持自主归档及单次用户委托。暂停时跳过自动归档。沿用协议 1 和现有数据库。

[0.6.33](release-0.6.33.md) 联合更新三端，包含 [0.6.31](release-0.6.31.md) 和 [0.6.32](release-0.6.32.md) 两个内部候选。0.6.32 已修复 Worker 手动继续时的交接，0.6.33 同步版本并校正两项桌面测试的页面等待。修复 Codex 工具重名和旧会话交接，新增核对跳转、扩展登记与迁移，完善服务用量。协议 1，Server 新增扩展登记表。

[0.6.30](release-0.6.30.md) 联合更新三端。iOS 返回前台静默检查并补齐消息。项目 Lead 可按用户要求调整同项目另一位 Bot 的引擎、模型和思考强度。修复 iOS 右侧抽屉遮罩按压漏边，附件写入改按缓存配额和目标卷可用空间判断。沿用协议 1。

0.6.29 为未公开候选，全部修复并入 0.6.30。

[0.6.28](release-0.6.28.md) 联合更新三端。新增可选豆包搜索，完善 iOS 会话抽屉、定时任务、图片预览和构建清理。

[0.6.25](release-0.6.25.md) 联合更新 Windows、iOS 和 Linux Server。支持会话图片预览、多图浏览、跨设备手动未读和手机监控概览新布局。沿用协议 1，新增附件预览表。

[0.8.1](release-0.8.1.md) 联合更新四端，修复小宠拖拽、手机事项切换与历史问答关联。延续协议 1。

[Server 0.8.2](server-conversations.md) 单独更新 Linux Server。受管成员可在分享前核对路径，旧消息可安全补齐唯一缺失的上级目录。协议仍为 1，Windows、iOS 和 Android 保持 0.8.1。
