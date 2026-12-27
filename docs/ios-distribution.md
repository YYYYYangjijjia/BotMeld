# iPhone 真机构建、安装与更新

本地 WebKit 验证用 `node scripts/build-run.mjs check ios -- bash -ec 'cd clients && npm run build:ui && node --test test/ios-sheets.e2e.ts'`。托管 Mac 作业按运行号隔离。本地下载的 IPA、校验文件放在独立的 build ios 目录，草稿与公开下载副本在本轮 tmp 中核对。验证应用源后按[受管目录流程](versioning.md#本地构建与验收留存)执行 verify。

按[产品版本规范](versioning.md)独立构建。0.4.0 起 CI 检查双端清单，默认取三段数字营销版本。历史已公开版本只能沿用原下载。

首次安装建议按[手机安装指南](ios-install.zh-CN.md)（[English](ios-install.md)）从应用源获取开发版。下文另供手动试装构建、排查签名问题和维护发布流程使用。

在 siboot 的 **Tools → Sources → Add a source** 或 SideInstaller 的应用源页面添加下列地址，刷新后选择 BotMeld。公开下载无需 GitHub 登录。

```text
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/ios-catalog/source.json
```

已有 0.3.7 Build 1 的用户请在安装器中刷新一次，沿用原签名账号和原有应用身份覆盖安装，保留旧应用。0.3.8 起，客户端启动或回前台时按 6 小时间隔检查，网络失败后至少等 30 分钟。客户端从应用包读取已安装版本，通过独立的匿名 HTTPS 请求读取固定源。检查不会附上配对凭据，也不会下载 IPA。看到更新提示后可查看版本说明、复制应用源、打开对应预发布页或跳过这一版。安装和续签仍由安装器与快捷指令完成。

## 手动试装 Actions 构建

先在「设置 → 通用 → 关于本机」查看系统版本。BotMeld 最低部署目标为 iOS 15，安装工具另有要求。[siboot 2.4.0 的说明](https://github.com/FrizzleM/siboot/blob/8ca90ee/README.md#requirements)列出的无电脑配对路径要求 **iOS 27 或更高版本**。iOS 17 到 26 需先用电脑为本机[生成并导入配对文件](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/README.md#below-ios-27-a-pairing-file-from-a-computer)。更早版本未验证这条路径。siboot 和可选的 [SideInstaller](https://github.com/FrizzleM/SideInstaller/tree/v2.5.0) 属于第三方工具，使用前请核对发布方、版本与权限。BotMeld 无需安装 SideInstaller。

1. 在 Safari 登录 GitHub，打开对应仓库的 **Actions → iOS device IPA → 成功的运行 → Artifacts**，核对提交和版本。下载 `BotMeld-iPhoneOS-unsigned-构建号`，在「文件」中只解开外层 ZIP。保留 IPA、同名 `.sha256` 和 `source.json`。工作流设定 14 天留存，下载需要[登录并具备仓库读取权限](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)。可在快捷指令中用「生成哈希」选择 SHA-256，将 IPA 的哈希与校验文件比对。校验值只能验证文件一致，还需确认下载来自可信运行。
2. 从 App Store 安装 [a-Shell mini](https://apps.apple.com/app/id1543537943) 与 WireGuard。按 [Apple 开发者模式说明](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)和 [siboot 首次安装流程](https://github.com/FrizzleM/siboot/blob/8ca90ee/README.md#how-to-use-it)操作。在「设置 → 隐私与安全性 → 开发者模式」开启并按提示重启确认。如果暂时找不到该开关，按上游配对流程使其出现。
3. 连接 Wi-Fi，按上游说明在 WireGuard 配置并启用 [Loopback](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/README.md#loopback-wireguard)。它用于本机配对和安装，可能切走手机正在使用的 VPN。先下载所需文件，操作完成后恢复原网络。无需改动服务器 VPN。只从核实过的官方说明获取安装命令，在 a-Shell mini 内执行，允许本地网络访问。以后输入 `siboot` 即可打开安装器。
4. 选 **Install → 自定义 IPA → Choose an IPA**，从「文件」选择上一步的 IPA，核对 BotMeld 和原始标识 `app.botmeld.mobile`，点 **Install**。首次本机配对时点 **Start pairing**，保持画中画，在「设置 → 隐私与安全性 → 开发者模式 → Pair with siboot」输入锁屏密码和所示六位码，返回 a-Shell 并保持前台。
5. 在安装器内用独立免费 Apple 副账号认证，按提示完成双重认证和签名。保留 iCloud 与 App Store 原账号。若 iOS 要求信任，在「设置 → 通用 → VPN 与设备管理」核对本人签名账号后确认。Apple 密码、二次验证码、安装配对文件和签名私钥均不提交给 BotMeld、CI 或 GitHub。
6. 打开 BotMeld，连接自己的 HTTPS 服务器并使用新配对码完成 **BotMeld 设备配对**。这一步授予该客户端服务器访问权。第 4 步的配对只服务于安装。两台手机分别配对，分别验证消息同步、断线补齐、设备名称与单机撤权。

## 续签、更新与故障恢复

- **续签现有版本**。先在 siboot 的 **My apps** 中手动刷新一次，核对新过期时间。[快捷指令说明](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/README.md#refreshing-from-shortcuts)建议依次添加「设置 VPN → 连接 Loopback」「等待 3 秒」「a-Shell 执行命令」，命令为 `siboot refresh`，展开更多并选择在前台打开应用执行。该命令更新安装器管理的全部应用，单独续签时用 `siboot refresh <My apps 所列标识>`。可配置每日或接通充电器时立即运行。在解锁、有 Wi-Fi 的情况下试跑，核对返回结果。系统中止、重新登录或选择团队可能要求人工处理。
- **升级 BotMeld**。开发验证时从新 Artifact 选取 IPA，保持同一签名账号、团队、有效 Bundle ID 及容器，直接覆盖安装。在 siboot 的 **Tools → Sources → Add a source** 添加下文固定地址，点 **Add → Refresh sources**，检查更新并确认安装。`siboot update` 升级的是安装器本身。安装器会在手机上重新签名，不能保证静默升级。
- **过期或失败**。先不要卸载。核对 Wi-Fi、本地网络权限、Loopback、配对及认证状态，保持 a-Shell 前台，在 My apps 手工续签。必要时以相同身份重新安装原包。若改签导致容器或 Keychain 访问变化，可能需要重新配对并撤销失效设备。覆盖前后应核对设备 ID、登录、偏好、草稿和服务端历史。已过期、手机离线和后台挂起期间都不能保证及时接收消息。
- **多设备**。[Apple 对免费 Personal Team 的规则](https://developer.apple.com/help/account/basics/about-your-developer-account)列出最多 10 个 App ID、3 台注册设备及每台最多 3 个应用，App ID、设备注册和描述文件均有 7 天期限。第三方安装器能否成功取决于 Apple 与设备的实际响应。第二台手机可尝试同一副账号，但若提示需要撤销另一张证书，选择 **Don't revoke anything** 或取消，改用另一个独立副账号。撤销证书可能使前一台设备失效。见 [siboot 的证书冲突处理](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/siboot/install.py#L92-L116)。
- **通知**。签名工具可能重写 Bundle ID 和 entitlements。免费重签包不承诺远程推送。APNs 还需要签名里的 `aps-environment`、设备注册与服务端推送链路，见 [Apple 能力表](https://developer.apple.com/help/account/reference/supported-capabilities-ios/)和 [APNs 注册](https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns)。[本地通知](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications)需要用户许可，无法替代挂起期间的远程送达。回到前台后应检查事件补齐。

## 构建与验收

[独立工作流](../.github/workflows/ios-device.yml)只有仓库读取权限，无 Apple 账户或发布密钥。普通提交不运行 macOS 构建。首次在 `codex/mobile-phase-1` 上验证时仅最新提交消息包含 `[build-ios]` 才运行。待工作流进入默认分支后，可用 [Run workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) 手动构建。`ref` 选可信分支、标签或 SHA，默认构建所选工作流提交。`version` 默认读 `clients/package.json`，须为三段数字，`notes` 是更新说明。构建号取 `github.run_number`。默认使用 macOS 26 arm64 构建机。遇到托管队列容量不足时，可添加 `-f intel=true` 使用 macOS 26 Intel 构建机，保持相同 Xcode 版本与 arm64 iPhoneOS 产物校验。

```sh
gh workflow run ios-device.yml --ref main -f ref="$(git rev-parse HEAD)" -f notes='本轮面向 iPhone 用户的更新说明'
```

[构建脚本](../clients/scripts/ios-build.sh)使用 [macos-26 镜像](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-Readme.md)、Xcode 26.5、Node 24.20.0 和锁文件指定的 [Capacitor 8](https://capacitorjs.com/docs/v8/ios)。先 `npm ci`、类型检查、共享 UI 构建与 `cap sync ios`，再用 Swift Package Manager 工程 App scheme、Release、`iphoneos` 和 `generic/platform=iOS` 构建，关闭签名，打包 `Payload/App.app`。[产物检查](../clients/scripts/ios-source.py)核对主程序执行位、Mach-O arm64、`LC_BUILD_VERSION` 真机平台、签名状态、平台和版本字段、资源、UI 入口和本地配置。arm64 模拟器构建无法通过。正式签名分发包另需有效签名和分发授权。

可在 Linux 或 macOS 运行 `cd clients && node --test test/ios-source.test.ts` 检查工作流边界、脚本和正反例。合成样例无法代替 macOS 编译或 iPhone 实测。验收顺序为构建、下载并核验 SHA-256、SE 3 安装和配对、断网重连、续签、上一个版本覆盖到新版本、第二台设备同时在线、单机撤权。记录实际机型和系统版本，不记录账号或凭据。

## 正式应用源发布流程

1. 使用公开仓库构建，保留 `history=true`。CI 从 `ios-catalog` 分支的确定提交读取 `source.json`，仅分支不存在时从零开始。旧版本必须属于同一应用、同一仓库的固定下载路径且严格递减。旧源异常或网络失败会停止构建。仅重验旧标签或私有开发包时可关闭历史合并，产物限独立试装，不能替换正式源。
2. 检查生成的 `source.json`。每版包含版本、构建号、UTC 日期、更新说明、最低系统、下载地址、字节数及 IPA 的 SHA-256。新增版本排第一，保留旧条目。该文件在发布前只是候选，图标与 IPA 链接待标签和资产公开后生效。
3. 获得发布授权后，为实际构建提交创建独立 `ios-vX.Y.Z` 标签并使用专属 GitHub 预发布，禁止设为 Latest，避免影响 Windows 的 `v*` 标签及更新通道。原名上传 IPA 和校验文件，保留旧资产且不覆盖。无登录下载验证图标、IPA、大小与 SHA-256。私有仓库可继续用登录后的 Artifact 本机安装，或另行授权使用只有分发资产的公共仓库并调整生成器对应地址。应用源不能携带 GitHub 长期令牌。
4. 从 GitHub 界面或 GitHub CLI 发布预发布版，正文首段写给手机用户的版本说明。[iOS catalog](../.github/workflows/ios-catalog.yml) 收到发布事件后在 main 执行 [ios-catalog.py](../clients/scripts/ios-catalog.py)。脚本优先使用发布事件中的 GitHub 资产信息，手动运行或事件信息不全时查询公开 API。匿名下载 IPA 和校验文件，核对大小、摘要与实际包内容，再调用同一生成器合并旧源。专用分支只更新 `source.json`，并发冲突时停止。若发布事件未触发或网络异常，在 main 手动运行 iOS catalog，填写已发布标签。相同包可重试，已发布版本禁止换包。首次历史版本为 0.3.7。
5. 核对固定源的首项、历史、匿名下载和 Windows Latest。GitHub 的固定地址可能短时缓存旧文件。发现损坏时先恢复上一个可用源，修复包需使用更高版本号。真机验收需核对配对、草稿、通知、签名和覆盖安装。

[siboot 2.4.0](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/siboot/sources.py#L125-L171)优先读取 `versions` 的首项，其[下载校验](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/siboot/app.py#L942-L959)支持该条目的 `sha256`，旧式平铺字段会丢失这个校验值。[SideInstaller 2.5.0](https://github.com/FrizzleM/SideInstaller/blob/v2.5.0/ios-app/SourcesView.swift#L43-L158)也读取首项，未据此确认其自动校验 SHA-256。两者的更新检测侧重[原始标识与数字版本](https://github.com/FrizzleM/siboot/blob/8ca90ee/ashell/siboot/app.py#L214-L226)，[单独提高构建号或改变版本后缀](https://github.com/FrizzleM/SideInstaller/blob/v2.5.0/ios-app/UpdateChecker.swift#L60-L74)不能可靠触发更新。每次发布都提高三段数字版本和构建号。

### 消息页前后台回归

真机分别长按头像、姓名、时间和预览，确认没有选字手柄、误入会话或松手误操作。分别在长按未完成和置顶菜单已弹出时切到后台，再返回应用，检查可见窗口、滚动、点按与草稿。正常返回不重新加载页面。若页面长时间无响应，检查约 6 秒后原生的「重新载入 BotMeld」按钮能否手动恢复。手动重载前留意尚未保存的表单。模拟视口测试不覆盖系统选字手柄及 WebKit 进程挂起。

用真机短暂锁屏和连续切换应用，分别检查无新消息、有多条新消息、切换网络和撤销授权。健康连接应保留，消息按序且不重复，短暂恢复不显示横幅。持续断网应提示重试，恢复后提示消失。撤销设备授权必须停止同步。模拟事件和 WebKit 测试无法证明系统挂起后连接是否仍然存活。

在会话底部和展开「查看更早的消息」后的旧页分别重复上述操作。记录同一条可见消息的位置，检查重连提示出现和消失的全过程。没有新消息时正文应保持原位，有新消息时仅原本停在底部的阅读者跟随最新消息。恢复期间可以继续滚动，核验完成后应保留当前阅读位置。另测离线撤回和恢复中切换 Bot，确认核验后不再显示撤回的正文，迟到的旧页不会替换新会话。

### 参考取舍

前台恢复主要参考 T3 Code 的 `HybridTunnelWebView.swift`，恢复时检查通道。OpenMausBot 的可见性刷新和 Agentix 的场景生命周期只覆盖部分行为。结合 Matrix Rust SDK 对恢复同步和迟到响应的测试思路，BotMeld 沿用已有事件序号和分页接口，单独检测实时连接。上述实现均不能保证 iOS 挂起时持续联网。

主要借鉴 T3 Code `3694fff9` 的 `.github/actions/eas-local-build/action.yml` 显式选择 Xcode，BotMeld 直接使用 Capacitor 工程，省去 EAS 账户和签名步骤。Agentix `6397058` 的 `app/project.yml` 适合核对 Web 资源与 iOS 配置，其目标版本和应用能力不同。OpenMausBot `d072227` 的 `scripts/regenerate-mac-feed.mjs` 提供按实际文件生成大小与摘要的思路，桌面更新源不能直接用于手机。Matrix Rust SDK `6345082` 的 `bindings/apple/build_crypto_xcframework.sh` 区分真机和模拟器目标，可复用这项验收标准。以上项目均未直接提供本项目的手机安装与应用源流程。
