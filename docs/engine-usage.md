# 引擎用量明细

在 Windows 或 iOS 的「引擎与模型」中选定引擎，展开「Bot 与 Worker 用量明细」。管理设备可以查询最近 24 小时、7 天或 30 天的数据。展开成员与任务行查看缓存读写、工具启动和恢复次数。明细只在展开、切换引擎、切换周期或手动刷新时查询 Server 已保存的统计，不会启动模型或探测套餐。

## 如何定位消耗

- 先看「有用量记录」占总轮数的比例。缺少报告时显示 `—`，已报告 0 时显示 0。中断的轮次可能只有部分报告。只从安装支持计量的 Server 后开始积累，不补读私人历史。
- 输出和非缓存输入可以辅助定位长回复、多轮工具执行等消耗。缓存读取、缓存写入单列。工具启动次数来自受管会话的 `tool.started` 事件，一次调用可能触发后续模型推理，也可能没有。不能由次数推算额外费用。
- 对比「恢复原生会话后的首轮」和总量，注意缓存读和写的变化。这里统计实际恢复后首轮的全部用量，包含当前问题、工具和最终回答。即便观察到大量历史输入，也无法由此认定重新加载导致全部重新计费。无法得到服务商套餐的精确折算系数。不同引擎下相同 Token 数的消耗也可能不同。
- 「后台唤醒」单列回报、结果、异常、请求、共享板、提醒、订阅和更正触发的轮次。普通工具进度、未实际执行的通知、新委托及补充要求不算唤醒。唤醒和恢复可同时发生，二者均已包含在总计中。
- 成员和任务按引擎分别统计。一次委托中 Worker 执行和负责 Bot 跟进会分别计入各自名下。按已报告的 Token 总量列出前 50 组，汇总仍覆盖全部组。不会列出已移除的项目、已离开的成员、独立对话、原生直连，以及隐藏的临时分类线程。

## 数据口径

| 引擎 | 计量来源 | 去重和限制 |
| --- | --- | --- |
| Codex | `thread/tokenUsage/updated` 的 `last` | 在线程累计 `total.totalTokens` 水位前进时记录当前一次的数值。从输入中减缓存读。缺水位时只保留原有上下文显示，不继承线程初始用量。缺缓存信息时不推算非缓存输入。 |
| Claude Code | 同一会话根级 `assistant.message.usage` 和 `result.usage` | 助手消息按 ID 覆盖分块，完成后按当前提示段的结果覆盖。连续提示段累加，不再重复计入 CLI 的 `modelUsage`。缓存读写独立于 `input_tokens`。 |
| Antigravity | ACP 的 `usage_update._meta.antigravity.turnUsage` 和最终 `session/prompt` 的 `usage` | 同一提示内按累计快照替换，补报提示另算。上下文占用 `used` 不计入消耗，思考已含在输出中。仅有上下文事件的版本无法提供 Token 统计。 |

本轮在隔离的空白会话验证了 Antigravity 1.6.1。一个含工具调用的提示分三次报告 2,850、6,050 和 9,344 个累计 Token，最终结果也是 9,344。末次非缓存输入 7,339、缓存读 1,436、输出 569，合计 9,344，与该测试会话的三次生成记录总和相符。此时上下文占用仅 3,294。连续发送两个新提示也验证了按提示重置计数。该测试未使用生产会话。本轮 Codex 和 Claude Code 计量使用协议回归测试，未用该功能对生产任务重放或对账。

## 存储和接口

`GET /v1/usage?provider=claude&days=7` 要求当前设备有管理权限。`provider` 取 `codex`、`claude` 或 `antigravity`，`days` 取 1、7 或 30，默认 7。老 Server 不提供 `workspace.usageStats` 时不显示入口。响应含 `total`、`resumed`、`wakes`、`rows` 和 `truncated`。内部 `observations` 是已观察的分步计数，只有末包时可以为 0，不能当作真实推理次数。

SQLite `engine_usage` 按 BotMeld 会话和逻辑轮次记录本地关联键、时间、引擎及计数。响应中的成员名、项目名和任务标题从现有工作记录读取。统计表不保存原生 ID、文本、工具参数、文件、凭据或思考内容。Server 启动和后续有轮次活动时按天清除超过 30 天的计量行。升级不改变额度查询、会话回收、模型采样或自动执行策略。

## 参考和验证

以 T3 Code 的 `ClaudeTurnTokenUsage.ts` 为主参考，采用分段结果与分块去重思路。其 Antigravity 离线记录读取路径需要适配内部存储，本版直接消费 ACP 事件。OpenMausBot 的 Codex 驱动区分累计和末次用量，Agentix 的 `runner.py` 区分缓存字段和上下文显示。Matrix Rust SDK 的 UI 同步服务用于核对客户端订阅边界。BotMeld 复用既有配对、轮次和工作台请求，未引入额外同步服务或其他项目依赖。

- `node --test --test-concurrency=1 server/test/engine-usage.test.ts server/test/chat-engines.test.ts clients/test/mobile.test.ts`
- 正式客户端测试位于 `clients/test/flows.e2e.ts` 中的 `usage breakdown follows the chosen engine on desktop and phone`。
