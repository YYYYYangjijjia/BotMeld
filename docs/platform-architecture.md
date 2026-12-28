# Server 业务与宿主平台的职责边界

## 支持范围

BotMeld Server 目前仅正式支持 Linux，与[中文安装说明](https://github.com/YYYYYangjijjia/BotMeld/blob/main/README.zh-CN.md)和[英文安装说明](https://github.com/YYYYYangjijjia/BotMeld/blob/main/README.md)一致。WSL 2 是未来优先验证的 Linux 部署环境。Windows 和 macOS 原生 Server 仅为潜在方向，尚无支持承诺。

一次请求可能同时涉及三个平台。Windows、Android 或 iOS 客户端负责本机交互，Linux Server 负责授权和持久化，远程计算节点负责执行脚本。分别判断各端能力。客户端不能用本机路径规则解释服务器路径，Server 也不能根据自己的操作系统推断远端的文件、进程或 GPU 能力。某个引擎能在某平台启动，不能证明整套 Server 可以在该平台安全运行。

## 新功能的职责划分

| 层次 | 负责 | 边界示例 |
| --- | --- | --- |
| 业务逻辑 | Bot、Worker、项目、消息、共享板、协作派工、记忆与 Dreaming、交接、定时任务、审批、权限、设备、持久化与协议 | 决定谁能停止哪个作业，保存任务状态，处理失败和重试 |
| 引擎适配 | Codex、Claude Code、Antigravity 及未来引擎的原生能力、发现、会话身份、恢复、接管语义和事件转换 | 判断引擎是否提供只读历史、追加、压缩和中断，返回可核实的结果 |
| 宿主平台适配 | 进程与资源回收、文件安全、系统监控、后台运行与恢复、本机通信、服务管理、命令和环境发现 | 证明进程归属后发信号，按实际执行节点的规则安全打开文件 |

这是增量开发的分工，当前没有统一的 Host Adapter。业务层提出授权范围和所需保障，平台模块提供事实和执行结果。原生会话的格式、引擎控制权与宿主进程的身份核验要分别处理。不要把某家引擎和某种操作系统固定配对。

### 信任 Bot 的判断，约束操作的边界

由 Bot 理解用户意图、选择目标，决定是否需要澄清或联系其他成员。对[归档 Worker](server-work.md#worker-归档)这类可逆操作，避免用关键词、第二次模型调用或重复确认重新判断用户的意思。

Server 核实调用者身份、作用域、当前授权和目标状态。需要用户委托时，Server 从当前轮次取得已投递且仍有效的用户输入，绑定消息版本与操作目标，不接受 Bot 自报的用户身份，也不把单次委托变成长期授权。跨异步等待后重新检查，保证重试幂等并保存操作回执。受保护或破坏性操作仍执行原有审批。

## 现有实现和整理顺序

优先沿用 [Runtime 的依赖注入](../server/src/runtime.ts)中的启动器、资源压力检测、原生提供方和作业选项。[NativeProvider](../server/src/native/provider.ts) 已区分扫描、只读历史和可选接管。[作业 Runner](../server/src/work/job-runner.ts) 已区分启动、状态与取消。维护相关代码时先找这些入口。

| 优先级 | 目前的具体依赖 | 后续维护时的处理方向 |
| --- | --- | --- |
| P1 进程 | [Codex Host](../server/src/codex/host.ts) 读取进程树，[回收工具](../server/src/codex/owned.py) 用 pidfd 和信号复核身份 | 集中管理启动、子树归属、中断、超时和回收，防止 PID 复用导致误杀 |
| P1 文件 | [项目文件](../server/src/project-files.ts) 使用 /proc/self/fd、UID 和 POSIX 权限，[远端文件辅助程序](../server/src/work/file-host.py) 另行验证文件句柄 | 分离目录授权与实际打开，统一处理路径边界、链接和检查后替换 |
| P1 资源 | [启动入口](../server/src/main.ts) 检查 Linux 和内存压力，[监控探针](../server/src/monitors/probes.ts) 读取 /proc/stat、/proc/meminfo 和磁盘数据 | 将 CPU、内存、磁盘读数与不可用原因交给采集模块，业务层只选择阈值 |
| P2 后台作业 | [Runner](../server/src/work/job-runner.ts) 使用 cgroup 和 systemd-run，[节点执行程序](../server/src/work/job-host.py) 使用启动标识和进程起始时间 | 保留作业身份、幂等启动与恢复前核验，区分暂停会话和停止作业 |
| P2 本机通信与接管 | [配对](../server/src/ssh-pairing.ts) 使用 Unix Socket，[Codex 连接](../server/src/native/codex-socket.ts) 核实本地端点 | 把端点发现、连接者身份与文件归属放在宿主侧。未来 Named Pipe 须独立验证安全边界 |
| P3 部署和环境 | [启动入口](../server/src/main.ts)、[仓库命令](../server/src/repositories/git.ts)及[材料提取](../server/src/materials.ts)依赖 Linux 环境或指定程序路径 | 按需集中服务部署、自启动、Shell、可执行文件发现和环境变量处理，保留可信路径与最小环境 |

## 修改与验证

1. 优先使用 Node.js 标准 API。语义不够时把平台实现放进职责明确的模块。避免在业务代码中散布 `process.platform`、`/proc`、`/sys`、`/usr/bin`、UID/GID、POSIX 权限、pidfd、systemd 或 Unix Signal 分支。
2. 遇到真实平台差异、重复逻辑或具体维护问题再提取最小接口。保留现有 Linux 行为，不预建空适配器、兼容框架或平台占位代码。
3. 独立声明并检测所需能力。非核心采集能力缺失时明确显示不可用，不能把未知值当成零。无法证明路径安全、进程归属、控制权或权限隔离时拒绝对应操作。不能靠删除平台检查扩大支持范围。
4. 用注入的替身覆盖不可用、拒绝和重试，再在 Linux 验证实际安全边界。新增支持前需要在目标环境实测启动、配对、权限、引擎生命周期、中断回收、作业恢复、备份升级及异常路径。WSL 2 还要验证挂载目录权限、服务生命周期及宿主休眠后恢复。记录系统版本、验证范围和已知限制后才可修改支持声明。

## 参考取舍

主参考 OpenMausBot 的 `server/procs.ts`，将不同系统的进程身份判断收在少数入口。T3 Code 的 `packages/provider-acp/src/server/AcpSessionRuntime.ts` 可用于检查进程组归属和终止宽限期。Agentix 的 `runner/services.py`、`runner/runner.py` 展示 Linux 与 macOS 读取进程信息的差异。以上为固定快照的源码对照，未验证其在其他平台的完整表现。沿用 BotMeld 的既有接口，按许可独立实现，避免为这些差异引入大框架。

客户端外观与业务的边界另见[视觉资源扩展规范](visual-resources.md)。
