# BotMeld 版本与发布

产品使用 vMAJOR.MINOR.PATCH。维护者和开发 Agent 按用户可感知的功能范围、工作流程和兼容性自主定级。提交数、代码行数与开发天数不影响定级。首次发布 1.0.0、重大不兼容调整或高风险数据迁移须先与负责人确认。

| 级别 | 选择条件 | 示例 |
|---|---|---|
| Patch | 修复、交互与性能优化、小功能、现有流程完善 | 0.4.0 → 0.4.1 |
| Minor | 独立模块、新平台、重要协作或记忆升级、核心流程变化、里程碑、1.0 前的重要不兼容升级。Patch 归零 | 0.4.8 → 0.5.0 |
| Major | 核心功能、长期运行、客户端、迁移与升级成熟后考虑 1.0。此后重大不兼容变化升 Major | 1.4.2 → 2.0.0 |
| Beta | 实验功能、架构大改或需真实环境验证的升级 | 0.5.0-beta.1 → 0.5.0-beta.2 |

## 统一版本，按需构建

- 产品版本以 `clients/package.json` 为准。同步修改 Server 和客户端各自的 package.json、package-lock.json 顶层和根包版本，以及 iOS 工程两处 MARKETING_VERSION。在根目录执行 `node scripts/version.mjs`，CI 同样检查。Server 在配对后的工作区报告实际运行版本。
- 按变更范围选择平台，源码统一定级不强制构建所有平台。发布说明应写明实际发行组件及最低兼容条件，未发的平台保留其上次可下载版本。Protocol 由配对与通信兼容性单独决定，SQLite 按现有迁移逻辑独立演进。
- [Windows](windows-release.md) 用 vX.Y.Z 正式标签、latest.yml 和 Latest。vX.Y.Z-beta.N 只发预发布和 beta.yml。保留 Stable/Beta 选择。常规联合发行时同一草稿附 Server 归档与校验文件。
- [iOS](ios-distribution.md) 单独使用 ios-vX.Y.Z，预发布且不设 Latest，保留 Actions 递增的 Build Number。仅接受三段数字营销版本。Beta 阶段可用数字版本试装，勿提前发布正式标签、占用正式应用源版本。发布后验证 ios-catalog 的 source.json 保留历史、下载、说明、文件大小与 SHA-256。
- 只有 Server 变动时，从已验证提交执行 `node scripts/package-server.mjs <空目录>`，使用 server-vX.Y.Z 标签并明确指定 `--latest=false`，无需 Windows 清单。预发布另加 `--prerelease`。不覆盖同版本的任何资产。
- 公开前核对远端标签和 Releases、提交、私密信息扫描、测试、构建、草稿资产、签名清单和校验值。公开后做匿名下载和旧客户端更新测试。本轮 Windows 验证脚本使用已校验的 0.3.26 安装版。已公开的版本与资产不可覆盖、复用或移动标签，修正另升版本。

开发和发布前同时检查[宿主平台职责与验证要求](platform-architecture.md)和[视觉资源兼容边界](visual-resources.md)。资源格式、资源版本和产品版本各自演进。

## Server 交付与回滚

Linux 安装包是含源码、锁文件、共享资源、测试和部署说明的 tar.gz，需 Linux、Node 24.15 或更高的 24.x、npm 与 Python 3。打包仅取已提交的文件。先在下载目录执行 `sha256sum -c BotMeld-Server-0.4.8.tar.gz.sha256`，解压到新目录，进入其中的 server 运行 `npm ci --ignore-scripts` 和 `npm run verify`。详见 [Server 指南](../server/README.md)。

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

[0.5.2](release-0.5.2.md) 同步发布 Server、Windows 和 iOS。协议仍为 1，无数据库结构变化。只读统计和待审批重新核对需要新版 Server，本机缓存入口与展示需要新版客户端。
