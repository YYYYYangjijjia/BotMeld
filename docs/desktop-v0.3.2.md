# Windows 与 Server 0.3.2

请先按 [Server 升级步骤](../server/README.md#升级已有服务)备份并重启服务，再更新 Windows。保持现有数据库、工作目录、设备配对和启动配置。个人密钥、模板和偏好都不进入安装包。

## 三种对话引擎

在输入框下方选择引擎、模型和可用的思考强度，也可以在创建助手或独立对话时选择。服务器进程需要能找到相应的已登录 CLI。切换需要等当前对话空闲。每个成员分别绑定各引擎的原生会话，切回时恢复对应上下文。需要带入其他引擎的原文时可明确引用。

| 能力 | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| 常驻助手、独立对话 | 原生 app-server | stream-json | ACP |
| 文字私聊、流式回复、按轮停止、重启续聊 | 支持 | 支持 | 支持 |
| 工作区工具、附件、Worker、后台派工 | 支持 | 暂未开放 | 暂未开放 |
| 查询用量 | 套餐、限额窗口、Credits、重置次数按回包显示 | 套餐和最近一次有效用量事件，重启后等新回执 | 按模型组显示 CLI 返回的用量窗口 |

[Claude Code 命令行](https://code.claude.com/docs/en/cli-reference)使用受限模式并禁用工具。[Antigravity 自定义 Agent](https://antigravity.google/docs/subagents/?app=cli)使用独立目录、空工具集和沙箱。两者只处理文字私聊。现有后台任务仍在 Codex 上执行。注册或恢复失败时保留错误状态，无回执时不自动交给另一引擎重放。[外部原生会话](desktop-native-sessions.md)沿用原有规则，Antigravity 外部历史仍只读。

「设置 → 引擎与用量」可单独查看各引擎，不切换当前对话。模型列表和额度由 Server 查询。未返回的额度、重置时间和套餐不推算。余额为零时显示零。重置时间按当前设备时区呈现。[Antigravity 用量命令](https://antigravity.google/docs/cli/commands/usage/)的账户窗口与上下文剩余空间分别处理。

## 权限和附件

- 管理设备在「设置 → 全局默认权限与 Skills」选择 Codex 审批方式。默认「帮我批准」由 Codex 自动评估，可能拒绝，也可以切换为人工审批或禁止提权。服务器显式配置优先。只读和共用原生进程的受管会话保留原有边界。
- 应用和插件默认关闭。成员页标示禁用原因，可直接打开限制来源，在对应层级允许后返回。全局启用后，下级默认继承，已明确禁用的下级保留选择。外部工具可能访问其他服务，请逐项核实。
- 管理设备在「附件缓存 → 修改缓存上限」设置全设备共用的总量。默认 512 MiB，可设置 1 至 32768 MiB。单件 32 MiB、总项数和磁盘预留仍有效。低于已占用和上传预留总量时拒绝修改，不删除已有文件。
- 在「语音输入 → 豆包流式语音识别」可[测试已保存的密钥](speech-server.md)，不录音。检测只验证鉴权和会话创建。

## 协议和验收

- GET /v1/engine 支持 provider 参数。工作区的 chatEngines 标志控制选择器，工作命令 bot、chat、model 接受 codex、claude、antigravity。Server 根据实际取得的模型列表校验。没有可用的模型时先检查服务器上的登录及 CLI 版本。
- POST /v1/harness 的全局 review 支持 auto、manual、sandbox，写入时核对 version。POST /v1/attachments 的 configure 携带 limitMiB 和 revision。两者均要求管理设备，旧版本写入被拒绝。
- 主参考 T3 Code 的 provider-acp 策略边界和可选用量窗口。Agentix 的 ACP 进程管理适合接入现有登录，默认跳过审批和私有额度查询方式不适合这里。OpenMausBot 将聊天偏好与上传限制分开，参考其 Claude 窗口展示。Matrix Rust SDK 的媒体存储测试有助于区分单件和总量限制。以上参考均未提供可直接套用的跨引擎权限、原生绑定或服务端容量协议，BotMeld 自行实现。
- 回归见 server/test/chat-engines.test.ts、harness.test.ts、uploads.test.ts、speech.test.ts 与 clients/test/flows.e2e.ts、ui.e2e.ts、voice.e2e.ts。真实引擎另用独立测试会话核对并发、连续对话与重启续聊。模拟麦克风测试不能证明任一用户的密钥或设备可用。
