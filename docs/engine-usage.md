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

本轮在隔离的空白会话验证了 Antigravity 1.6.1。一个含工具调用的提示分三次报告 2,850、6,050 和 9,344 个累计 Token，最终结果也是 9,344。末次非缓存输入 7,339、缓存读 1,436、输出 569，合计 9,344，与该测试会话的三次生成记录总和相符。此时上下文占用仅 3,294。连续发送两个新提示也验证了按提示重置计数。该测试未使用生产会话。本轮另对 Codex 和 Claude Code 验证了隔离会话的窗口与压缩接口，未对生产任务重放或对账。

## 原生上下文与累计用量

成员设置的「近期原生会话」只在同一次上报中同时取得有效占用与总容量时显示比例。缓存命中和实际订阅扣减不能从这个比例推算。

- Codex 记录 `last.totalTokens`，缺失时使用本次输入加输出。总容量来自同一条通知的 `modelContextWindow`。累计水位只用于去重。缺窗口时不能沿用上一条通知的容量。
- Claude Code 在根级助手消息的三个输入分项均可用时，另存最近一次推理的输入估计。单次 90.5K、连续三次推理，账本可累计 271.5K，最近输入仍为 90.5K。这个估计不参与窗口占比或自动压缩。常规完成后通过控制请求 `get_context_usage` 的摘要读取 `totalTokens`、`rawMaxTokens`（缺失时用 `maxTokens`），只有明确启用自动压缩时显示有效的 `autoCompactThreshold`。只收到结果汇总或当前窗口查询失败时保留未知。
- Antigravity 使用 ACP 同时给出的 `used` 和 `size`。工具消耗、累计生成量与账户额度独立统计。

### 隔离实验与原生压缩

| 本地版本 | 触发与确认 | 实测短对话 |
| --- | --- | --- |
| Codex 0.177.3 | [App Server](https://developers.openai.com/codex/app-server/) 的 `thread/compact/start` 只确认受理。相同线程和同一维护轮次需同时有 `contextCompaction` 完成及轮次成功 | 13,457 → 15,545 / 258,400，原生自动压缩线未报告 |
| Claude Code 2.1.328 | 仅在注册了 [会话压缩命令](https://code.claude.com/docs/en/commands) 时调用 `/compact`。要求本会话的 `compact_boundary` 和该请求的成功结果 | 4,989 → 5,313 / 1,000,000，自动压缩线 967,000 |
| Antigravity 1.6.1 | 仅在 ACP 发布 [压缩命令](https://antigravity.google/docs/commands/compact/) 后发送。独立探针只观察到 `end_turn` 和新读数，未公布 `/context`。保留结果未确认，不增加压缩次数 | 13,089 → 14,667 / 1,048,576，该 ACP 事件没有报告自动压缩线 |

短样本表明小窗口占用下可能负收益，不能外推长期节省比例。Codex、Claude Code 通过本地适配器隔离调用，Antigravity 通过原生 ACP 探针及适配器协议测试。Claude 闲置策略参照[缓存说明](https://code.claude.com/docs/en/prompt-caching)，具体参数见[工作连续性](work-continuity.md#参考项目与评估参数)。

开始新轮次或确认压缩完成时清除前一次的占用读数。Codex 在完成前先报告的压缩后快照会保留，不能将零输入零输出算作一笔新的模型开销。按原生代次、轮次及操作标识去重，迟到的上一轮用量不能覆盖新一轮。已有旧版累计次数保留，不推测历史压缩来源。压缩期间在聊天状态区显示「正在压缩上下文」，需要引擎明确上报开始事件。只有结束事件时只记录结果。

## 存储和接口

`GET /v1/usage?provider=claude&days=7` 要求当前设备有管理权限。`provider` 取 `codex`、`claude` 或 `antigravity`，`days` 取 1、7 或 30，默认 7。老 Server 不提供 `workspace.usageStats` 时不显示入口。响应含 `total`、`resumed`、`wakes`、`rows` 和 `truncated`。内部 `observations` 是已观察的分步计数，只有末包时可以为 0，不能当作真实推理次数。

SQLite `engine_usage` 按 BotMeld 会话和逻辑轮次记录本地关联键、时间、引擎及计数。响应中的成员名、项目名和任务标题从现有工作记录读取。统计表不保存原生 ID、文本、工具参数、文件、凭据或思考内容。Server 启动和后续有轮次活动时按天清除超过 30 天的计量行。计量本身不发起推理或唤醒闲置会话。

### 闲置后第一份用量

受管 Antigravity 和 Codex 使用 Server 本地 `engine_idle` 表，沿用 30 天清理规则。可按 `(session,turn)` 与 `engine_usage` 关联，区分进程恢复、原地继续及自动唤醒。保留数字和分类，不另存原生 ID、正文、工具名、地址或密钥。新记录不进入客户端事件流，没有回填旧历史。

- `idle_ms` 从同一原生绑定上一次已确认投递且成功完成，到下一轮开始或更早的原生收件回执。进程回收、重启和短暂切换引擎不重置计时。首轮、新绑定、缺失完成时间、时钟倒退、独立会话和外部直连均不配对。追加消息、工具调用和补交报告不另算一次恢复。
- `model_changed` 记录能否确认模型变化，未知留空。`compacted` 表示上一轮有原生压缩记录或 BotMeld 维护尝试，包含未确认的尝试。按 `outcome` 区分正常完成、失败、中断、补查或尚未结束的轮次。
- `acp_update` 是第一份有效的 ACP 实时累计读数，可能已覆盖多次推理。`acp_total` 表示只取得提示段汇总，不能用它推断首个请求命中。只补交报告的提示段不会覆盖或补填首段。`codex_last` 取首次有效用量更新的末次推理。后续请求不会改写第一份读数。
- `cache` 按该份读数区分有缓存读（hit）、明确零读且有输入（miss）和不可判断（unknown）。命中包含部分命中。缺字段或没有上报时保留未知。不可从单次零读推断固定到期时间或实际额度扣减。

只读复核时可按下例分组。先看每段有多少个不同会话，再核对零读和缺失情况。定时唤醒单独统计，避免少数高频任务主导结论。

```sql
SELECT u.engine, i.idle_ms / 300000 AS five_minute_bucket, u.resumed, u.wake,
       i.source, i.cache, count(*) AS samples, count(DISTINCT i.session) AS chats
FROM engine_idle i JOIN engine_usage u USING(session, turn)
WHERE i.outcome='completed' AND i.model_changed=0 AND i.compacted=0
GROUP BY 1,2,3,4,5,6 ORDER BY 1,2,3,4,5,6;
```

Codex 默认优先保留原生会话。BotMeld 不因闲置主动压缩或单凭闲置时长更换 Worker 会话，仍记录实际命中、零读和未知状态。这个偏好不代表永久命中或特定的计费承诺。管理设备可在[上下文压缩策略](work-continuity.md)中调整。

受管 Codex 首次启动时注册动态工具。恢复时先比较绑定保存的工具名和当前所需工具，有缺项时尝试只读核对原生会话头。能重新加载配置时，BotMeld 经临时 MCP 补齐缺项及已知旧版的委派、历史读取、附件等参数定义。临时补齐的工具不写回原生注册清单。仅更改同名工具的参数并不保证能检测到旧版本。桌面端已加载的共享会话不能热加工具，客户端提示部分工具要等原会话重新加载。

补齐服务的公开名称由原生会话 ID 与需要补齐的工具定义计算。内容和顺序相同时重连可复用名称，减少无意义的工具变更提示。每次连接重新生成私有套接字、一次性连接码和握手校验值。连接码只用于确认本机桥接进程，不替换引擎账号凭据，也不授予额外工具权限。名称稳定不能保证服务端提示缓存命中。

## 参考和验证

以 T3 Code 的 `ClaudeTurnTokenUsage.ts` 为主参考，采用分段结果与分块去重思路。其 `antigravityUsageReader.ts` 区分分步缓存读、写和普通输入。该项目的离线读取路径需要适配内部存储，BotMeld 直接消费 ACP 事件。OpenMausBot 的 Codex 驱动区分累计和末次用量，Agentix 的 `runner.py` 区分缓存字段和上下文显示。Matrix Rust SDK 的 UI 同步服务用于核对客户端订阅边界。BotMeld 复用既有配对、轮次和工作台请求，未引入额外同步服务或其他项目依赖。

- `node --test --test-concurrency=1 server/test/engine-usage.test.ts server/test/chat-engines.test.ts clients/test/mobile.test.ts`
- 正式客户端测试位于 `clients/test/flows.e2e.ts` 中的 `usage breakdown follows the chosen engine on desktop and phone`。

### Antigravity 的两条压缩线

交互式 CLI 使用 [`/context`](https://antigravity.google/docs/cli/commands/context/) 查看占用、类别、压缩检查点和当前自动压缩线。在 `/config → Usage Indicators → Context window` 中打开常驻百分比。CLI 百分比按自动压缩上限计算，[状态行](https://antigravity.google/docs/cli/statusline/)的原始窗口容量与此上限可以不同。`/compact` 对本会话做上下文压缩，[`agy conversations compact`](https://antigravity.google/docs/cli/conversations/) 只整理磁盘数据库。

- 本机 CLI 1.6.1 独立空会话，Gemini Neon (High) 在 `/context` 显示服务默认 512.0K，单进程指定 `AGY_CLI_AUTO_COMPACT_OVERRIDE=400000` 后显示 400.0K。另在受管会话观测到 ACP 容量 1,048,576。不要把某个模型的默认值硬编码给所有会话，或将设置值当成实测回执。按 `agy changelog`，[1.5.15](https://antigravity.google/docs/changelog/?tab=cli&version=1.5.15) 增加可用模型的阈值设置，1.5.32 修复 ACP 忽略该参数的问题。BotMeld 的可选值为自动、300K、400K、512K，默认不覆盖。运行中的原生压缩仍由引擎决定。
- 本机 76 个有数据的会话共 1,237 条有效用量记录。只比较同一会话、同一模型的相邻请求，要求两次输入都至少 200K，后一次为前一次的 80% 至 140%。以先前完成至下一次开始的间隔分组。排除间隔不足 5 分钟的连续调用，避免工具往返主导统计。5 至未满 40 分钟有 18 对，均有缓存读。40 至未满 120 分钟有 5 对，其中 4 对为零。满 120 分钟有 14 对，其中 13 对为零。40 分钟以上样本集中于 4 个会话，其中仅 1 对来自 BotMeld。缓存读为零也可能来自前缀变化或服务端策略，无法推导精确到期点或节省的套餐额度。
- 另查同模型相邻输入从至少 200K 降至一半以下的情况，3 个会话中共 9 次，下降前中位数为 516,951，下降后为 25,681。这与 CLI 实测的 512K 附近出现大幅回落相符，未取得逐次压缩回执，不能算作已确认压缩。
- 受管样本中有 3 个会话曾达到 200K，观察到的最大占用为 280,869。默认将闲置评估线封顶在 200K，连续对话仍使用引擎的原生压缩线。受管 Bot 和 Worker 默认关闭 BotMeld 的 Antigravity 闲置自动压缩，保留手动入口和引擎原生容量保护。全局、项目或成员可显式开启。若手动选择 45 分钟，满 40 分钟进入评估，满 44 分钟不再尝试。仅在引擎支持压缩、预计收益充分且本次闲置尚未处理时执行。没有可靠的压缩确认事件时保持未确认，不重试。

### Claude 的原生窗口

独立 Claude Code 2.1.328 会话以进程级 `autoCompactWindow` 验证 300K、400K、500K、1M 四个设置，`get_context_usage` 分别返回 267K、367K、467K、967K 的有效线。不同版本以实测为准。默认沿用引擎选择。客户端只显示引擎实际返回的已用类别、缓冲和剩余空间，不叠加延迟加载的工具。缓存时间另见 [Claude Code 提示缓存说明](https://code.claude.com/docs/en/prompt-caching)。

### 轮换的 90% 判据

上次压缩后的基线除以当前占用，衡量此后新增内容所占的比例。它与压缩前后用量之比不同。仅在近五个有效请求内至少两次压缩、当前用量和交接预算满足条件、且能核实安全恢复点时，才考虑频繁压缩分支。不能由该值推断模型质量。

本机一次去分叉回测用已结束的原生轮次近似请求。47 个 Codex 会话中 399 次可比压缩，压缩后与压缩前之比中位数 26.32%，最高 53.88%。基线与后续用量之比达到 90% 的有 16/714，进一步筛到至少 100K 且近五轮两次压缩的子集为 0/151。Claude 可分析压缩仅 6 次，Antigravity 缺少可靠配对事件。样本不能代表所有 Worker 或用于估算实际账单。
