# Desktop 0.3.3 与受管引擎

先[升级 Server](../server/README.md#升级已有服务)，再更新 Windows 客户端。已有 Bot、原生绑定和个人设置继续使用。这里只说明受管对话，[原生会话直连](desktop-native-sessions.md)保留原生语义。

## 用一个 Bot 跟进多种工作

在成员设置中选择引擎和模型。新建团队、Bot 和 Worker 也可以直接选择。三个引擎都可接收任务、提出问题、提交成果、查看协作状态。派工和提交以服务器回执为准。Worker 执行时入口 Bot 可继续聊天，报告返回委派者验收。

「派工偏好」保存在 Server，最多 320 字，留空由 Bot 判断。可以写「简单修改自己做，代码实现优先交给 Codex，论文复核优先交给 Claude Code」。当次明确要求优先。先比较直接完成和交代、等待、验收的成本，能更快完成并保持可交流时自己做。适合后台推进的工作交给 Worker。是否委派由模型结合任务判断，偏好不授予权限，也不修改项目规则。

新 Worker 默认沿用负责人的引擎。模型可以在 work_delegate 或 work_assign 选用 workerProvider，跨引擎创建使用目标引擎自己的默认模型。继续复用已有 Worker 时保留其绑定。需要第二意见时创建独立 Worker。切换引擎后各自保留原生会话，登录、安装或权限不足时显示异常，不自动改用别的引擎。

## 能力边界

| 引擎 | 受管通道 | 能力与限制 |
| --- | --- | --- |
| Codex | App Server | 沿用原生工具、审批及会话恢复。已在另一客户端加载的线程可能只有原先注册的工具，不能保证新工具和参数立即生效。 |
| Claude Code | CLI 流式 JSON、SDK MCP | 限定文件工具，按策略开放搜索、命令和原生子代理。通过 stdio 处理权限请求。 |
| Antigravity | ACP、进程独立的 MCP 桥 | 受管配置声明读文件、按权限写入和命令能力。只暴露实际可用工具。 |

后两个引擎的受管模式不自动继承全套个人插件。命令只在允许请求审批时提供，授权针对单次操作。审批和路径检查不能替代操作系统隔离，请先审查命令。独立对话中的 Claude Code 和 Antigravity 仍为文字模式。附件、扩展、思考强度和原生子代理控制按引擎能力提供。

## 工作栏和连接

- 全局助手可以列出监控、根据你的消息拟定调整，管理设备确认后生效。可用目标由服务器登记，详见[服务与监控](monitoring.md)。
- Windows 在设置的「服务器与设备」手动切换直连和 SSH。先核对同一服务实例、设备及实时连接，失败保留原连接。详见[连接](connection.md)。
- [网页](desktop-browser.md)支持多个标签，打开网页后上方集中显示标签和地址栏。返回工作面板保留网页。
- [文件](file-previews.md)默认查看服务器工作区，管理设备可额外浏览已配置的服务器目录。添加本机文件仍从消息输入框进入。

## 参考与验证

受管接入主参考 OpenMausBot 的引擎驱动、按轮工具和后台任务。Agentix 的 ACP 进程隔离适合独立中断，统一跳过审批不符合本项目的授权方式。T3 Code 的 ACP 会话状态和工具激活方式便于隔离能力，但不能直接替代现有任务和请求账本。复用 BotMeld 的任务、消息、工具和审批契约。具体开关参考 [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) 和 [Antigravity Agent 配置](https://antigravity.google/docs/subagents/?app=cli)。

在隔离环境中用 Claude Code 和 Antigravity 分别执行写文件、提交和回报，并验证 Claude Code 根据偏好委派 Antigravity 完成工作后验收。自动化用例见 server/test/chat-engines.test.ts、server/test/monitors.test.ts、server/test/project-files.test.ts 和 clients/test/flows.e2e.ts。自动化使用协议测试进程，不会操作已有真实会话。
