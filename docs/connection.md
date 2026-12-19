# 从零部署到三端接续

[iPhone 配对与三端验收](mobile-phase-1.md)使用带路径的 HTTPS/WSS 入口，支持一次性配对二维码和手动输入。

2026-12-18 · 连接设计与实现 · [架构速览](../README.md) · [Matrix 源码审查](matrix-sdk-review.md)

当前[本机 Server](../server/README.md)的 TCP 接口仅监听回环地址，已用多条独立连接验证一次性配对、撤销、断线补齐和审批去重。[Windows 预览版](../clients/README.md)支持在配对页选择 HTTPS、SSH 或本机。可在 Electron 中启用桌面通知。配对、恢复与撤销使用[同一协议](server-work.md#设备接续与恢复)。已提供 [Nginx 自托管示例](../server/README.md#https-接入)并验证 HTTPS、带前缀的 WSS 和撤权断连。自动托管隧道、移动推送与真机接入仍是目标。

**首版已选方案 B，服务端自托管，外部隧道可选。** 用户在一台常开的主机安装 BotMeld Server，选择设备可达的入口。已有 HTTPS 地址、局域网或私网可以直接使用。没有公网入口又需要远程访问时，可接入已有的外部隧道。Tailscale 只是私网的一种。

用户负责提供网络入口，BotMeld 负责引导配置、检查连接、签发一次性邀请和管理设备。三端分别连接服务器，无需 BotMeld 云账号。首版不运营自有中继，也不要求 Windows 客户端保持在线。

### 已配对后手动切换线路

Windows 在「设置 → 服务器与设备 → 切换连接」选择 SSH，填写已核对指纹的 OpenSSH 主机别名和远端 BotMeld 服务端口。断线横幅和离线启动页也有入口。切回时仅使用本机原先配对的直连地址，或原先只经 SSH 配对时通过已认证连接获知的服务端 HTTPS 地址（`BOTMELD_SSH_PAIRING_URL`）。后一种情况若服务端未声明地址，需先配置。不会把长期设备凭据转发至任意输入的网址。

切换前主进程先核实协议、实例 ID、当前设备和实时连接。新线路验证失败时保留原线路。通过后更新本机凭据库，以同一设备重新同步会话和离线队列。其他设备保持原连接。录音期间请先结束录音。HTTPS 经过反向代理，SSH 可绕过该入口，但两条线路仍依赖客户端网络和相同的 Server。当前不自动切换。

### 预览版的 SSH 配置

安装包不带个人地址。配对页默认 HTTPS，选择「本机」才显示回环地址。选择「SSH」或「通过 SSH 自动配对」时只读取[可选本机配置](../clients/README.md#个人-ssh-配置)中的主机提示。三种方式保留各自输入。共享 UI 按平台能力显示 SSH，移动端可以通过 HTTPS 独立连接。

主参考 [OpenMausBot](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/electron/ssh-client.mjs) 将远程启动与端口转发分离。[T3 Code](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/desktop/src/ssh/DesktopSshEnvironment.ts) 还提供主机发现、密码提示和远程部署，接入成本更高。[Agentix](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/API.swift) 的地址配置更轻，但未找到 Windows 客户端托管 SSH 的实现。

**常驻 SSH 隧道**复用系统 OpenSSH、自有配对协议与重连机制。桌面主进程只向远端回环端口转发，核对主机和服务实例后才提交邀请或凭据。HTTP 与 WebSocket 共用隧道。加密保存 SSH 目标和远端服务地址，临时本机端口不入库。断线后重新建隧道并复核实例，禁止回退到同端口的本机服务。退出和清除配对时关闭托管隧道。现有手动转发保持原行为。独立启动脚本只供临时启动服务或进入已有终端使用。

### 一次 SSH 验证，之后使用 HTTPS

0.3.1 的自动配对主参考 [T3 Code 的 SSH 配对命令](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/ssh/src/tunnel.ts#L1189-L1193)。它能在 SSH 登录后签发临时凭据。OpenMausBot 的配对更依赖持续的本地转发，Agentix 参考代码中未找到 SSH 换取设备邀请的机制。BotMeld 只借鉴流程，复用现有邀请、撤权和设备存储，不在客户端引入远程部署或新账号体系。

1. 用户在配对页明确发起。主进程通过固定的 SSH 命令访问[仅服务账户可用的签发入口](../server/README.md#通过-ssh-自动配对)，取得一次性管理邀请和已配置的 HTTPS 基地址。SSH 随命令退出。
2. 若用户指定了地址，先核对地址。再经 HTTPS 核对协议与邀请中的实例 ID，禁止重定向。校验通过才调用已有的 `/v1/pair`。地址、证书、实例或权限异常均停止，不静默切换到其他传输方式。
3. 本次 SSH 主机与一次性邀请不写入设备记录。保存 HTTPS 地址及设备凭据，之后只走 HTTPS 和 WSS。清除本机连接或撤销设备后不会自动重新申请管理权限。原有手动配对和常驻 SSH 隧道保持可选。

## 两种安装入口

目前支持服务器终端启动。后续计划支持 Windows 客户端通过 SSH 远程安装、更新和管理 BotMeld Server。Windows 用户选择「添加服务器 → 通过 SSH 安装」，核对目标主机和已安装版本，选择项目目录，安装后查看运行状态并配对。再次打开同一主机时可检查更新、查看状态和管理服务。升级前显示正在执行的任务，避免悄悄中断工作。

| 参考项目 | 源码里的做法 | 取舍 |
|---|---|---|
| [Agentix](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/README.md#L53-L70) | 在主机执行安装脚本并配置后台服务 | 保留终端安装入口，未在 Apple 客户端找到 SSH 代装流程 |
| [T3 Code](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/ssh/src/tunnel.ts#L508-L595) | 按版本准备远程运行环境，处理安装锁和安装完成标记 | 参考更新时避免并发安装和半成品启动的机制 |
| [OpenMausBot](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/electron/server-install.mjs#L149-L163) | 桌面端检查已有安装，安装或复用后启动并配对 | **主参考**。首次使用步骤最接近目标，Windows 原生界面和 SSH 调用需适配 |

SSH 可以用于桌面连接，远程管理能力后续单独开放。手机按下文的网络入口独立连接，Windows 退出后服务继续运行。

## 新用户会经历什么

1. **服务端安装。** 建议首版提供 Linux 安装包和交互向导。选择项目目录，检测已安装、已登录的引擎，至少一个可用即可试跑。没有引擎时仍可配对，界面提示尚不能执行。向导记录数据目录、服务状态与重启方式，提供后台运行选项。初始仅监听本机，不自动开放公网。
2. **选访问范围。** 向导问「只在家里用，还是出门也要用？」按下表提供路径。检查对外地址、证书和事件连接。远程设备不能用服务器的 localhost。若当前仅本机可达，明确提示配置入口，避免生成一张手机用不了的二维码。
3. **绑定首台设备。** Windows 远程安装完成后可直接进入配对，手动安装时在服务器终端选择「添加设备」。手机扫一次性二维码，Windows 打开应用链接或粘贴邀请。无摄像头时可以手填服务器地址和临时码。客户端先验证连接、协议版本和预期服务器身份，显示实例名和地址，确认后兑换独立设备凭据。短码限时、限次、一次有效，建议在终端核对新设备。二维码不携带长期凭据或引擎密钥。
4. **添加另外两台。** Windows 的「设置 → 已连接设备 → 添加设备」向服务器申请新邀请，分别给 iPhone 和 Android 扫码。每次只绑定一台。也可直接从服务器终端签发，无需先有 Windows。绑定后同步已有项目和会话，手机直接连服务器。
5. **日常使用。** 打开应用自动重连。Windows 派工后关机，手机查看 B 的进度，改一次全队要求。到另一台手机能看到同一条决定和各成员回执。手机丢失时，可用其他获授权设备或服务器终端单独撤销它，服务端断开活动连接并停止向它发推送。只剩服务器时也能重新配对。

## 从已配对到可以执行操作

Windows、Android 和 iOS 都能在已认证的连接上注册能力并接收请求。Windows 退出时其他端和 Server 继续工作，只有需要这台电脑本地执行的步骤会等待。日常设备操作沿用 HTTPS 和 WSS，SSH 仅用于服务器管理。

1. **连接时**，Server 用配对身份识别设备，客户端报告可用操作、版本、授权及前后台要求。重连重新核对清单，不能只凭设备名称恢复授权。
2. **请求时**，Server 从会话确认来源，按[设备选择规则](device-actions.md#设备选择)确定目标。普通提醒进入统一收件箱。设备操作只派给选定的一台，推送至多提示设备领取请求。
3. **恢复时**，先按操作 ID 核对回执。设备离线期间已过期、已撤销授权或来源已失效的请求不补做。若可能已执行，先查结果，避免同一闹钟或文件创建两次。
4. **解除配对时**，失效该设备的能力清单、授权和相关偏好，停止投递并核对在途操作。其他设备的配对保持有效。已创建的本地日程或闹钟仍由原设备管理。

## 入口怎么选

| 用户的环境 | 如何连接 | 离开家后 | 成本与边界 |
|---|---|---|---|
| 有公网 VPS 和域名 | 自有域名的 HTTPS 反向代理把请求交给本机 Server，并支持 WSS | 可用 | 推荐用于已有域名的 VPS。需要配置域名、证书和代理，公网入口需独立授权 |
| 家中电脑或 NAS，只在家里用 | 显式开启局域网访问，选定可达地址并建立可信加密连接 | 仅局域网通常不可用 | 局域网不等于可信设备。私有证书的信任和地址变化需真机验证 |
| 已有私网 | 输入设备可达的私网地址，可使用 Tailscale、其他 VPN 或已有内网 | 接通私网后可用 | 需先建立对应网络。所有设备仍独立配对 |
| 家中主机没有公网入口，想在外使用 | 主机主动连接用户配置的外部隧道，例如 [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/)，客户端仍连接稳定的 HTTPS 域名 | 隧道在线时可用 | 依赖隧道供应商、域名和访问策略，需核对 TLS 在哪里终止。普通隧道不应承诺端到端加密 |
| 没有域名，不想配网络或依赖 VPN | 可考虑提供托管中继。主机和设备各自向中继发起出站连接，后续通过账号发现或邀请绑定 | 取决于中继 | 需要运营服务、身份管理、带宽与隐私设计。列为候选，首版没有这一基础设施 |

**配对解决谁能访问，网络入口解决能否访问。** 在家扫局域网二维码后，手机切到蜂窝网不会自动获得远程通道。若新增远程地址，验证是同一实例后再复用已有设备授权。切换至未验证的主机时不转发凭据。没有公网入口、隧道、私网或中继时，远程连接不可用。

## 四个参考项目实际怎么做

| 项目 | 安装、连接与授权 | 复用建议 |
|---|---|---|
| **Agentix** | [单机 Runner](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/README.md#L44-L68) 可直接服务 Apple 端。[设置页](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/SettingsView.swift#L516-L563) 填地址和共享令牌。云端模式下 [Runner 主动连 Hub](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/link.py#L363-L391)，Hub 承担跨机器协作 | 手填配置简单。共享令牌不方便单台撤销。[重连逻辑](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/StreamSync.swift#L3-L34)按服务启动标识和序号选择回放或重取 |
| **T3 Code** | [后台服务与远程模式](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/docs/user/remote-access.md#L5-L48) 支持直接配对，也可用 T3 Connect 账号发现主机和托管隧道。[CLI](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/cli/pair.ts#L217-L232) 生成二维码与应用链接，[客户端](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/client-runtime/src/connection/onboarding.ts#L150-L176) 先核对环境再兑换 | 首版主参考。独立配对可绕开账号依赖。经 Connect 学到的局域网路径仍可能需要云认证。[后台推送](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/docs/user/mobile-notifications.md#L5-L10)另有条件 |
| **OpenMausBot** | [首次设置](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/README.md#L511-L555) 引导配置引擎和手机入口。[CLI](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/cli.ts#L726-L872) 支持局域网、私网、自有域名与托管隧道。[手机加密中继](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/phone-relay.ts#L174-L210)和[桌面 SSH 隧道](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/electron/ssh-tunnels.mjs#L1-L15)属于不同路径 | 参考引导、[邀请兑换](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/index.ts#L12564-L12588)、[按设备撤销](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/sessions.ts#L946-L962)和[补帧](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/index.ts#L14375-L14386)。托管服务需要额外运营 |
| **Matrix Rust SDK** | [地址发现](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk/src/client/builder/homeserver_config.rs#L63-L114)区分显式 URL 和通过域名查找服务。依赖另行部署的 Matrix homeserver。[二维码登录](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/bindings/matrix-sdk-ffi/src/qr_code.rs#L60-L96)要求相应 OAuth 能力，也提供[会话恢复](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/bindings/matrix-sdk-ffi/src/client.rs#L927-L949)与[删除设备](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk/src/client/mod.rs#L3646) | 参考服务器身份、设备会话与同步分离。首版直接使用邀请中的地址，暂不引入 Matrix 服务或发现协议 |

## 第一版要验证的行为

- **中心只有一份任务状态。** HTTPS 用于配对、查询、提交命令和获取快照，WSS 传实时事件。三端各自保存进度，短暂断网按序补齐，缺口过大或数据重建时先拉新快照。一次审批同时在两端点下，服务端只生效一次。
- **故障提示要能指导用户。** 分开显示地址不可达、证书不受信、服务器不匹配、邀请过期、设备被撤销和引擎未就绪。邀请失效可以重签，设备撤销不能无限重连。[短码设计参考](https://www.rfc-editor.org/rfc/rfc8628.html#section-5.1)与[长连接失效处理](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)。
- **推送和连接分别验收。** 在线由服务器直接同步，后台提醒另需平台推送渠道。测试手机收到提醒但私网尚未接通时的提示，以及恢复连接后能否找到原任务。收件箱始终保留记录。
- **使用同一套配对流程验证不同入口。** 关闭 Tailscale，分别通过自有 HTTPS 地址和外部隧道完成配对、断线补发和单台撤销。局域网和私网也要验证同样的操作。撤销一台手机后，另一台仍能接收更新，服务器任务继续运行。

自建托管中继和自动切换线路留待后续评估。以上为设计和源码审查，未部署或测试真实网络。
