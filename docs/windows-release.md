# Windows 客户端更新与发布

先核对[版本与组件兼容规范](versioning.md)。0.4.0 起草稿同时附上该标签对应的 Server tar.gz 和 SHA-256，发布前在独立目录解压验证。安装器和更新程序继续只读取 Windows 清单。

[Windows x64 最新发布](https://github.com/YYYYYangjijjia/BotMeld/releases/latest) · [版本记录](https://github.com/YYYYYangjijjia/BotMeld/releases)

## 用户体验

开始菜单仅保留「BotMeld」。配对页可选 HTTPS、[SSH](../clients/README.md#个人-ssh-配置) 或本机。升级时清理旧版 SSH 快捷方式，保留用户资料。从 0.2.5 起，手动运行 Setup 时可以选择当前用户可写的专用目录，默认在 `%LOCALAPPDATA%\Programs\BotMeld`。已有安装会预填原目录，应用内更新直接沿用原位置。想更换位置时退出客户端，再运行新版 Setup 并选择新目录。不要在程序目录保存个人文件，卸载会移除程序目录。首次从便携版迁移时先退出旧工作台，如有外部转发请保持终端运行，安装后打开 BotMeld。两种包沿用同一个应用名和设备资料目录。卸载保留本机资料。转交电脑前请先清除连接和撤销设备权限。

| 客户端 | 更新方式 |
| --- | --- |
| 已绑定公开 GitHub 发布源的 Windows 安装版 | 启动约 12 秒后检查，此后每 6 小时一次。默认后台下载，仅在确认「重启并安装」后应用 |
| 本地预览安装包 | 仍可覆盖安装。首次接入正式发布源时需手动安装一次已绑定公钥的安装包 |
| ZIP 便携版、开发环境 | 不发起更新请求。便携版可手动换包，开发环境按源码构建 |

从 0.6.6 起，下载完成后仍按原计划检查，可随时手动「检查更新」。同版不重复下载，检查失败保留已校验的待装包。发现更高的兼容版本后，依照设置自动下载或显示「下载更新」。开始替换后，NSIS 可能已清空原缓存，下载失败时请重新检查。安装前核对确认框中的版本，始终由用户确认。旧客户端可退出后重开触发启动检查，也可下载最新稳定版安装包直接升级。

配对页可展开「关于与更新」。进入工作台后在「设置 → 关于与更新」查看版本、进度、上次检查、版本记录和错误。新版本提示出现在左侧栏底部。自动检查、自动下载和通道偏好保存在本机。Beta 可跟进稳定版，切回稳定版不会降级。切换通道后旧的待安装版本失效。

重启前再次保存草稿和待发消息。待发附件、正在上传、无法保存的草稿会阻止重启。未提交的表单需要先处理。关闭应用不会触发安装。升级不向 Server 下发暂停、重启或安装指令，不重放审批。内置 SSH 在应用重启后自动恢复，外部手动转发需保持终端打开。跨协议版本的更新会被拦下，需按发布说明协调升级。

## 生成安装包

**0.3.1 配套服务**　原生直连、项目接入、个人预设同步、主机监控和实时听写需要本次源码里的 [Server](../server/README.md#连接桌面客户端)。客户端安装程序只更新桌面应用。已运行旧版服务时，先等活动任务结束，按[备份与升级说明](../server/README.md#升级已有服务)重启服务。首次连接见[Windows 使用说明](../clients/README.md#第一次在-windows-上使用)。

在 Node.js 24.15 或更新的 24.x 下，从仓库根目录执行以下命令。首选 Windows x64 构建机。Linux 交叉构建需带 32 位支持的 Wine 和图形会话，可在隔离环境用 `xvfb-run -a` 启动打包命令。

```sh
npm ci --prefix server
npm ci --prefix clients
node scripts/build-run.mjs check windows -- npm run verify --prefix clients
run=$(node scripts/build-run.mjs build windows -- npm run dist:win --prefix clients)
```

本地候选在 `$run/work/clients/out`。公布并核对安装升级后按[受管目录验收](versioning.md#本地构建与验收留存)清理。本机示例使用 Linux 构建机，Windows 托管任务沿用每次独立的 runner。

| 产物 | 用途 |
| --- | --- |
| `BotMeld-Setup-<version>-x64.exe` | 首次安装、覆盖安装和自动升级 |
| 同名 `.exe.blockmap` | 差分下载所需。保留旧版本的对应文件，差分失败时更新器可下载完整安装包 |
| `latest.yml` 或 `beta.yml` | 渠道清单，含版本、安装包名、大小、SHA-512、Server 协议版本。发布构建还包含 Ed25519 签名 |
| `BotMeld-<version>-windows-x64.zip` | 便携版本 |
| 三个二进制文件各自的 `.sha256` | 手动核对下载。摘要文件与安装包需从可信渠道获得 |

[打包脚本](../clients/scripts/windows.mjs)先生成并验证 x64 可执行文件、九种尺寸的图标、六个 Electron 安全开关及 ASAR 完整性。ZIP 和安装版共用这些字节。仅安装版增加 `resources/app-update.yml` 并由 electron-builder 生成 NSIS 安装程序。应用 ID 始终为 `app.botmeld.desktop`。更改应用名、ID、签名主体或发布源前需验证旧版本能迁移。

### Linux 联调与成品复测

在已安装两端依赖的 Linux 环境中执行。桌面用例使用隔离数据、回环服务和可控引擎端点。无显示器时需要 Xvfb。使用实际 ZIP 的绝对路径，再运行同一套测试，确认打包后的应用也能连接服务。

```sh
node scripts/build-run.mjs check server -- npm run verify --prefix server
node scripts/build-run.mjs check windows -- xvfb-run -a --server-args="-screen 0 1640x1100x24" npm run test:desktop --prefix clients
export ZIP_PATH="$run/work/clients/out/BotMeld-$(node scripts/version.mjs)-windows-x64.zip"
node scripts/build-run.mjs check windows -- bash -ec '
  unzip -p "$ZIP_PATH" BotMeld/resources/app.asar > "$TMPDIR/app.asar"
  BM_TEST_ASAR="$TMPDIR/app.asar" xvfb-run -a --server-args="-screen 0 1640x1100x24" npm run test:desktop --prefix clients'
```

完整检查包括 PowerShell 连接助手用例，需要可执行的 `pwsh`。另见[真实 Codex 验收](../server/README.md#本地验收)。以上复测使用 Linux Electron，不能验证 NSIS 安装、Windows 通知、凭据保管及输入法。仍需在 Windows 机器上测试。

## 随包许可

构建从仓库根目录的 [LICENSE](../LICENSE) 读取 BotMeld 社区许可。安装版与便携版均在应用目录提供 `BotMeld-LICENSE.txt`，同时保留 Electron 的 `LICENSE`、Chromium 的 `LICENSES.chromium.html` 和依赖声明 `NOTICES.txt`。详见[第三方许可说明](third-party.md)。

构建脚本核对 ASAR 中的许可证。Windows 验收脚本检查 ZIP、首次安装和覆盖安装，核对 BotMeld 许可文件与当前源码的 SHA-256。重新分发前还需确认分发目的符合社区许可或已取得[商业授权](../COMMERCIAL.md)。

## GitHub 发布

[工作流](../.github/workflows/windows-release.yml)区分检查、手动打包和标签发布。

- **分支推送和拉取请求**仅运行源码敏感信息扫描、类型检查、自动化测试和桌面联调，不打包或发布。扫描在安装依赖前用固定版本和校验值的 Gitleaks 检查当前文件。
- **手动运行**仅上传未绑定发布源的测试包到 Actions，保留 14 天。即便手动选择了标签也不会创建 Release，流程不读取签名材料。上传范围只包括本版本安装包、差分文件、ZIP、对应的三个摘要和一个更新清单。公开仓库的 Actions 产物也应视作公开资料。
- **推送匹配版本的标签**才进入发布准备。稳定版用 `vX.Y.Z`，测试版用 `vX.Y.Z-beta.N`。版本必须与 `clients/package.json` 完全一致，记得同步锁文件。当前方案使用公开仓库的 Releases。私有仓库只支持手动测试构建，不在客户端内置 GitHub 令牌。
- Linux 先运行 Server、客户端和桌面端到端测试。Windows 生成安装包，在干净的托管 runner 上验证从 0.2.3 原位升级、官方仓库从 0.2.5 在自选目录原位升级、带空格和中文的自选目录、非空目录保护、静默更新和卸载，检查版本、快捷方式、可选 Windows 签名和卸载结果。随后重新计算产物摘要，签署清单并用内置公钥验签。只有最后的草稿任务获授仓库写权限。它检出同一标签，使用 [Server 打包脚本](../scripts/package-server.mjs) 生成运行包和 SHA-256，再核对包括 Windows 产物在内的所有校验文件，最后通过 [GitHub CLI](https://cli.github.com/manual/gh_release_create) 创建草稿。Beta 草稿标记为预发布。
- 在 GitHub 审阅变更、产物和签名，确认 Windows 真机升级正常后手动发布。不要改名、替换已签名的安装包或复用旧版本号。草稿对普通客户端不可见。

### 签名材料

在可信机器上为更新源生成一对 Ed25519 密钥，仅需生成一次。以下示例在仓库外的用户配置目录中以独占创建方式写入两个文件，不输出密钥。请在受保护的账户下运行，限制目录访问并安全备份私钥。未经授权无需执行。

```sh
node --input-type=module <<'NODE'
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const dir = join(homedir(), '.config', 'botmeld', 'release');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
for (const [name, key, type] of [['private.key', privateKey, 'pkcs8'], ['public.key', publicKey, 'spki']]) {
  writeFileSync(join(dir, name), key.export({ format: 'der', type }).toString('base64'),
    { flag: 'wx', mode: 0o600 });
}
NODE
```

在 GitHub Actions 的仓库配置中设置以下值。应限制发布标签的创建权限，并保护主分支和工作流文件。首次启用前先确认仓库可以公开，检查历史、附件和本机配置。

| 名称 | 类型 | 作用 |
| --- | --- | --- |
| `BOTMELD_UPDATE_PUBLIC_KEY` | Variable | `public.key` 的内容，SPKI DER 的 Base64 |
| `BOTMELD_UPDATE_PRIVATE_KEY` | Secret | `private.key` 的内容，PKCS#8 DER 的 Base64，仅清单签名步骤读取 |
| `BOTMELD_WINDOWS_PUBLISHER` | 可选 Variable | Windows 代码签名证书的发布者名称 |
| `WINDOWS_CERTIFICATE_BASE64`、`WINDOWS_CERTIFICATE_PASSWORD` | 可选 Secrets | 受密码保护的 PFX 和密码。与发布者一起设置，缺项会导致构建失败 |

工作流从当前仓库标识设置 `BOTMELD_RELEASE_REPOSITORY`。公钥与仓库名写入完整性校验覆盖的应用包。只有更新清单签名是发布流程的必需项。Windows Authenticode 单独配置，覆盖应用、安装包和卸载程序。未配置时，Windows 仍可能显示未知发布者。首次安装必须独立核对来源。

[清单脚本](../clients/scripts/manifest.mjs)对产品、平台、仓库、版本、协议、文件名、大小和 SHA-512 组成的固定字段序列签名。发布说明不参与安装决策。[更新器](../clients/electron/updates.ts)在下载前验证签名与目标，下载后和安装前分别核对完整包摘要。渲染进程只能发出有限的操作和偏好，不接收任意源、安装文件路径或命令。更新直接访问 GitHub，工作台无需已配对，Server 凭据不会传给更新源。

## 验收与故障处理

稳定版已公开并设为最新后，可在官方仓库的 **Actions → Windows client → Run workflow** 勾选 `verify_published`。选择与最新版客户端版本号一致且含验收脚本的分支。这个手动选项只运行[公开更新验收](../clients/scripts/verify-published.ps1)，不打包、不读取签名私钥，也不会修改 Release。

一次性 Windows 环境先核对并安装验收脚本指定的旧版（本轮为 0.3.26），启动客户端，由它自行发现并下载公开的新版。脚本核对缓存回执、SHA-512、GitHub 文件大小与 SHA-256，正常关闭应用并核实旧版本仍在。之后才调用已下载的安装包验证自选目录原位升级和卸载。用户点击重启确认、取消以及有草稿时的操作仍需另测。请勿在日常设备上运行安装验收脚本。

1. 使用隔离 Windows 测试账户，从旧版升级。测试未发送的文本、离线消息和待发附件，保持后台 Worker 运行。确认取消重启、普通退出均不会安装。检查再次启动后的配对、草稿、时间线、SSH 和通知快捷方式。
2. 网络不可达时可继续聊天并重新检查。签名、渠道、安装包摘要或协议不符时不要绕过验证。核对公开 Release 的标签、渠道文件、签名密钥及文件名。
3. 错误发布后先停止分发，修正后发布更高版本。当前没有自动回滚或在线换钥。已下载的包可能仍在用户设备，撤掉 Release 不保证撤销本地副本。丢失私钥、仓库迁移或需要换钥时，通过独立可信途径重新安装绑定新源的版本。

## 参考与边界

以 T3 Code 的 `apps/desktop/src/updates/DesktopUpdates.ts` 为主参考，沿用主进程协调检查、下载、手动安装和 NSIS 产物的思路。OpenMausBot 的 `electron/update-when-quiet.mjs` 提醒我们在重启前处理本机未保存状态。Agentix 的 Apple 客户端没有可直接复用的 Windows 安装器。Matrix Rust SDK 的发送队列可作重连语义参考，本功能不引入 Rust 或移动端依赖。BotMeld 保留自己的草稿、待发消息和设备协议，更新逻辑仅接入 Electron 外壳。当前锁定 electron-builder 26 和 electron-updater 6，清单签名由 BotMeld 实现。

0.2.5 继续采用 T3 Code 的 NSIS 打包与自定义脚本方式。T3 Code 未显式开启目录选择，OpenMausBot 在 `electron-builder.yml` 中使用一键安装，Agentix 没有 Windows 目标。BotMeld 启用 NSIS 自带的目录页，保留当前用户安装与应用内静默更新，额外检查新目录能否安全使用。

## 0.3.8 跨端验证

以 0.3.7 安装版验证公开升级。GitHub 最新正式版使用 `v*` 标签，iOS 单独使用 `ios-v*` 预发布，不更新 Windows 清单。发布前需运行 Server 和客户端验证，检查两侧分隔条鼠标拖动、双击还原、吸附及键盘焦点，复测全部官方配色的明暗模式、三种环境光与附件预览。旧数据原地升级，先备份 Server 并确认没有活动任务。见[附件协议和限制](../server/README.md#上传缓存及按需读取)及[手机验收清单](mobile-phase-1.md)。

## 0.3.7 桌面对话界面

本版沿用 0.3.6 Server。检查常驻 Bot 的浮动顶部、历史渐隐、不同形象的环境光、重启后背景偏好和侧栏操作。公开更新验收从 0.3.6 安装版开始，验证自动下载、退出确认和自选目录原位升级。

## 0.3.6 配套验证

按 [Skill、MCP 和能力发现指南](capability-discovery.md)验证管理设备的技能库、服务连接、工具授权、配置回执和撤权。升级前按 [Server 备份说明](../server/README.md#受管能力与备份)保存完整状态。配套 Server 上线后检查原设备、历史、认证事件流和新增接口。安装测试继续覆盖较早版本。公开发布后的自动更新测试使用 0.3.5 原始安装包，核实升级到 0.3.6 后保留自选目录。

## 0.3.5 配套验证

按 [0.3.5 操作说明](desktop-v0.3.5.md)验收成员设置中的刷新与取消、核心记忆、周期任务试运行、权限撤销、跨项目访问以及表格滚轮。发布标签与 clients/package.json 一致。Server 先检查无执行中或未核对的轮次，再备份数据库、附件、工作目录、连接配置与旧源码。升级后确认实例身份、原设备、HTTPS、事件流和历史记录。确认 Windows 安装及更新清单验收通过后公开草稿。
