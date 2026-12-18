# 恢复已有 Codex 线程时补齐协作工具

BotMeld 保留原线程及其上下文。已有受管线程在升级后可能缺少新增工具。用户明确把个人原生线程转成受管会话时，原线程可能没有任何 BotMeld 工具。只有这两种受管恢复需要考虑补齐。原生会话的查阅、跟进和直接控制仍走原生适配器。

## 触发条件

- 新建线程沿用 App Server 的 `thread/start.dynamicTools`。调用方随绑定保存 `CodexSession.dynamicToolNames`，只记录原生线程已持久注册、当前仍需要的名字。
- 受管恢复通过 `SessionOptions.nativeId` 和 `resumeTools` 传入绑定的原生 ID 和注册清单。显式从个人原生线程转入时清单可以为空。调用方没有选择兼容处理时省略 `resumeTools`。清单完整时不增加 RPC、监听或进程。
- 缺项时，先用同一已核验登录的 Host 调用 `thread/read`，关闭历史返回。仅在本机 Codex 的 sessions 根目录下，校验路径、属主、常规文件、硬链接数、打开后的实际路径和线程 ID。只解析首行 `session_meta.dynamic_tools`，上限 1 MiB。元数据缺失或早期格式不支持时沿用调用方的已知清单。若旧清单不完整且元数据不可核实，无法保证原生目录完全去重。
- 只将差集中缺少的工具作为私有 MCP 注册写入这次 `thread/resume.config`。这些名字不会被记为永久注册。没有改写用户的 Codex 设置、原生对话记录或登录信息，也没有克隆或替换旧线程。

## 调用边界

Linux 上只在需要补齐的 Host 生存期间额外运行一个 Node stdio 中继。使用 Server 自身的 Node 可执行文件。中继和 Host 一起回收。无 TCP 监听，无新增服务、第三方运行时或持久凭据。

1. Server 创建 0700 私有目录和 Unix socket。一次性握手值随本线程配置传给中继的子进程环境。它不出现在命令行。核对 Host 进程树和进程创建时间后关闭监听并移除路径。还要通过同一线程的 `mcpServerStatus/list` 复核初始化挑战值、连接状态和工具目录。
2. Account、工作区、沙箱和原生线程检查沿用受管会话规则。工具调用需要同时来自当前活跃线程和轮次。Server 匹配原生 `item/started` 与 MCP 元数据的线程、轮次、调用 ID、工具名及参数。两个管道先后顺序可能不同，先到的 MCP 调用最多等 2 秒。子线程、过期轮次、不符的参数和重复调用会被拒绝。
3. 继续使用同一套 Requests、LocalTool、权限校验、任务版本和来源检查。提问和咨询保留原来的待办及回答路径。中继只负责传递请求，不决定是否允许工作区写入、操作原生会话或批准引擎请求。
4. 中断、轮次完成、MCP 取消和连接断开会清理对应调用与待答请求。启动校验失败或已验证通道意外断开时报告 `resume_tools_unavailable`，不替用户切换线程或重发工作。所需协议元数据缺失时拒绝相应调用。操作系统账号及其管理员仍属于本机信任边界。

## 依据与复核

- 主参考 [T3 Code 的线程级 MCP 配置](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L1905-L1945)。保留其他注册，独立挂载需要的服务器。无需引入其多线程 HTTP 服务和授权体系。
- [OpenMausBot](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/drivers/codex.ts#L460-L548)按工作范围筛选 MCP 注册，覆盖了更多集成和启动策略。BotMeld 只补本地协作工具，继续复用受管 Host 的生命周期。
- [Agentix](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/runner.py#L6931-L6941)通过 ACP 加载会话时传入引擎的 MCP 列表。该分支没有证据表明能给 Codex App Server 的已有线程更新动态注册。
- 本地核验 Codex CLI 0.177.3。其生成协议里只有 `ThreadStartParams` 接收 `dynamicTools`。[冷恢复读取初始清单](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/session/session.rs#L1798-L1805)，[MCP 请求携带调用和轮次信息](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/mcp_tool_call.rs#L1553-L1584)及[线程 ID](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/mcp_tool_call.rs#L1723-L1755)。本地隔离验证使用原版 App Server、临时空目录、测试账号应答和回环 Responses 夹具，验证新建旧清单线程、冷恢复、真实 MCP 工具调用与提问。不依赖真实用户对话或付费模型。

在 server 目录执行 `node --test --test-concurrency=1 test/resume-tools.test.ts test/codex.test.ts test/requests.test.ts`。回归夹具启动实际中继，检查握手、补齐、重复请求、双管道乱序、取消、提问、断线和线程隔离。
