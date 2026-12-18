# 引擎进程、停止与会话接续实测

2026-12-17 · [首版计划](v0.1-plan.md) · [原生会话与项目交接](project-integration.md)

**首版已选 A+C。** Server 为每个正在使用的受管对话按需启动独立的引擎进程，空闲后释放，下次优先恢复原生会话。成员数、会话数、运行任务数和进程数分别统计。共享进程（B）作为后续优化候选，首版不维护第二套调度策略。[跨引擎交接方案 C](project-integration.md#同一个-bot-换引擎再切回来)另行规定如何补齐工作进度。

## 首版运行规则

### 启动与回收

以 OpenMausBot 的按对话复用为主，参考 Agentix 对后台工作和待答问题的保护。BotMeld Server 常驻。创建 Bot、查看历史、客户端断开连接都不要求为该成员启动或关闭引擎。一个 Bot 的不同对话、同一全局助手的不同项目分别管理。

1. **收到工作。** 按对话串行处理启动与回收。核对成员、项目范围、账号、工作目录、权限及运行配置。已有兼容进程只供原对话复用。多个唤醒同时到达时只启动一次，按命令 ID 去重。
2. **恢复。** 若进程已释放，先启动新进程，再用保存的原生会话 ID 恢复。恢复前核对上一轮和待执行命令。接续已有工作与重跑旧命令分开处理。引擎不支持恢复或权限发生不兼容变化时，按交接规则新建会话并记录原因。
3. **进入空闲。** 正在生成、执行工具、等待原生提问或审批、还有排队输入，或有依赖该进程的后台任务、子代理和定时器时，禁止空闲回收。由 Server 独立调度的未来提醒无需保持引擎常驻。从最后一项阻塞工作解除时开始计时。
4. **释放。** 到期后重新检查归属、当前进程实例、活动和待办。新消息先到则取消回收，已开始关闭则等退出确认后再唤醒。保存会话绑定、已确认进度和未决状态，关闭进程并确认退出。保留 Bot 身份、对话历史、任务和原生会话引用。

以下为可调整的初始参数。归档优先于普通计时，正在查看的 Worker 沿用查看中的时限。

| 符合回收条件时的状态 | 初始策略 |
|---|---|
| 任一客户端正在查看的空闲对话 | 10 分钟 |
| 无人查看的空闲 Bot | 2 分钟 |
| 无人查看、已完成工作的普通 Worker | 1 分钟 |
| 已归档 Worker | 确认没有遗留工作后立即释放 |
| Bot 收信后等待进程 | 先释放无人查看的空闲进程，必要时释放正在查看的空闲进程。保留原生绑定和历史 |
| 主机内存紧张 | 优先释放无人查看且空闲最久的进程。仍无容量时让新任务排队，显示等待原因 |

第一阶段默认上限 4 个进程。上限至少为 2 时，Worker 最多占用上限减 1 个名额，避免一批 Worker 同时等待审批时堵住 Bot。保留的名额由各 Bot 共用，不提前启动进程。设为 1 时按单进程容量排队。

Worker 是否归档由任务验收、置顶和后续工作决定。置顶可以保留成员入口，不能永久占用进程。回收空闲进程不会触发归档。原生会话一旦释放就无法恢复的情况，要先保存足够的交接信息，并明确标记下次需新建。

### 暂停与停止

**暂停任务**先阻止继续派工及自动唤醒，保留任务、进度和待办。当前轮次需要立即截断时走下列中断流程。继续时从已核实的进度接续。**停止当前回复**只针对指定轮次，保留对话，后续可以提交新要求。两者都不撤销已经产生的文件或外部操作。

| 阶段 | Server 行为 | 何时可以继续 |
|---|---|---|
| 收到中断 | 按对话、运行实例、原生线程和轮次定位。重复请求返回原回执，过期请求不能命中新一轮。先记录目标工具、终端、进程树和外部作业标识 | 显示「正在停止」，其他对话继续工作 |
| 中断模型 | Codex 用 threadId 和 turnId 调用 `turn/interrupt`。保留已流出的内容，标记该轮被截断，撤销该轮尚未处理的输入请求 | 收到轮次结束事件只能确认模型已停 |
| 核对执行 | 对目标终端按需调用 `thread/backgroundTerminals/terminate`。再检查实际子进程。超时后只清理能证明归属于本次执行的资源。SSH、设备或远程计算任务向执行端核对 | 工具和远端作业均已退出或已明确交由其他任务管理后，才确认执行已停 |
| 核对结果 | 记录文件版本、部分写入、外部回执及仍未知的结果。不能确认时标为「待核对」，保留相关证据 | 未知期间禁用自动重试和冲突写入。回执补齐或人工核实后再继续，不阻塞无关任务 |

独立进程有助于追踪归属。仅凭目录、进程名或旧 PID 不能清理进程，也不能直接终止同目录中用户自行启动的 Agent。进程崩溃、Server 重启和引擎切换同样需要核对遗留工作。客户端断线只影响事件投递。

## 三个固定快照

| 项目 | 实际分配和回收方式 | 借鉴点 |
|---|---|---|
| Agentix · 6397058 | [Antigravity 按账号和目录分组][agy]，同组共用宿主。通常空闲 30 分钟回收，worktree 10 分钟，默认目录和有计时任务的宿主等有例外。[Claude 按账号共用 ACP 宿主][claude]，内部仍可能每会话一个 CLI。[单会话空闲释放][release]约 15 分钟，排除未答问题、后台任务和活跃子代理。 | 宿主和会话分层回收。共享宿主无法保证所有底层进程都共享。 |
| T3 Code · 3694fff9 | [按引擎能力生成会话键][key]。[Codex][multi] 按 provider 实例共享，支持[单独卸载线程][unload]。[Claude][single] 和[通用 ACP][acp] 默认不共用多个原生线程。[可恢复运行时默认 2 分钟、不可恢复默认 30 分钟][idle]，Codex 正被查看时有 8 分钟策略，可被运行时配置覆盖。 | 共享能力按适配器声明，分别追踪原生线程、轮次和[终端][terminal]。 |
| OpenMausBot · d072227 | [Codex 按对话留进程][warm]，复用时重新核对启动配置。[Claude 也按线程保持][ombclaude]，部分 [ACP 驱动][share] 显式允许共享。[普通空闲默认 10 分钟][policy]，无人查看通常 30 秒，按机器资源动态缩短，还有容量上限。 | 优先参考。先[记录进程树，再发协议中断和清理进程][stop]。不要将空闲进程直接转给其他对话。 |

## 本机实测

Linux 测试环境，Codex CLI 0.177.3，gpt-6.3-astra，推理强度 low。同一登录、同一只读临时工作目录，直接用 stdio JSON-RPC，正式对照组关闭外部 MCP，未启动 UI。测试程序用 /proc 追踪本轮 App Server 和后代，包含运行时辅助进程，排除测试程序与既有服务。PSS 按比例计共享内存，USS 只计私有页，均为 MiB。CPU 为各进程累计 CPU 秒，未计算云端模型资源。

| 同时存在的线程 | 采样点 | A PSS | B PSS | A USS | B USS |
|---|---|---:|---:|---:|---:|
| 2 | 初始化后未发消息，三轮中位数 | 128.63 | 88.54 | 59.57 | 50.24 |
| 4 | 初始化后未发消息，两轮均值 | 198.07 | 91.44 | 116.31 | 53.15 |
| 2 | 两个真实模型请求都停在测试工具，三轮中位数 | 160.43 | 111.69 | 76.32 | 67.25 |
| 2 | 一线程中断后复用、另一线程正常完成，三轮中位数 | 158.52 | 109.93 | 73.42 | 64.84 |

两线程从启动到均返回 thread/start 的中位时间 A 249 ms、B 218 ms，初始化后短时采样累计 CPU 分别约 0.86 和 0.62 秒。四线程对应 352 和 251 ms、1.71 和 0.90 秒。此时无真实推理。每个采样点取 5 次间隔约 60 ms 的测量中位数，再跨轮汇总。PSS 会随同机其他进程的共享页变化，不能直接当作释放后增加的可用内存。未测试大量长上下文、完整插件集和长期稳态。

### 独立中断

1. 两个线程并发发 turn/start，模型各调用一个无副作用的等待工具。收到两个不同轮次的 item/tool/call 后才发 turn/interrupt，携带目标 threadId、turnId。另一线程的工具仍挂起，随后给它返回标记并核对流式正文。再向已中断线程发送新消息核对第二个标记。A、B 分别 3/3 通过，包括反向选择中断对象。协议层中断到 turn/completed 的三次时间 A 为 3.7、5.3、32.1 ms，B 为 6.6、3.9、3.7 ms。样本只证明两条任务可同时在途，不代表推理吞吐或延时排名。
2. 两线程分别执行 sleep 9 和 sleep 8。确认两个 Linux 进程都在，再仅中断前者。即使等到两边均报告命令开始后再中断，A、B 的 sleep 9 都继续睡满约 9 秒，另一条正常完成。追加 thread/backgroundTerminals/terminate，按原生 processId 定位，两个模式都收到 terminated=true，命令项显示失败，但实际 sleep 仍运行到自然结束。这里测试的是本机协议调用，未运行 T3 完整的停止流程。
3. A 额外验证一次。发中断前确认两个目标分别属于各自 App Server，按命令和父子关系核实目标，用 Linux pidfd 锁定这次测试自己的 sleep 9。等待 300 ms 后对其发送 SIGTERM，中断后约 350 ms 确认退出。另一线程 sleep 8 正常完成并返回预期标记。这是已知子进程的受控实验。通用回收、脱离进程树的任务、远端任务和写入结果仍需验证。

**停止语义**　分别记录模型是否停止、关联工具是否退出、写入是否完成。无法确认时显示待核对，暂停自动重试及冲突写入。共享时禁止通过结束整个宿主来停止一个线程。独立进程仍需跟踪执行资源，不能把独立进程当作文件或权限隔离。

### 释放后恢复与切换

同一进程开两个 Codex 线程，分别交给它们独立随机标记。第二线程未能读出第一标记。关闭宿主后用新进程 thread/resume 恢复第一线程，单次约 420 ms，原 ID 一致。它记得自己的标记，不知道另一线程的标记。显式补发一条更新后能同时正确返回两者。该持久测试线程已归档，其他正式测试用临时线程。未实测 Claude / Antigravity 跨引擎切换。

这些结果支持把运行进程和原生会话分开管理。跨引擎时怎样选择历史、生成交接和确认接收，见[项目接入与会话交接](project-integration.md#同一个-bot-换引擎再切回来)。

## BotMeld Server 第一阶段验证

2026-12-17 · Linux、Node.js 24.20.0、npm 11.19.0、Codex CLI 0.177.3。[运行方法](../server/README.md)和[私聊联调记录](server-conversations.md#第一阶段联调记录)分别说明可复测步骤和消息时序。

### 通信包取舍

T3 Code 固定快照 3694fff9 的 `effect-codex-app-server` 可脱离上层工程运行。检查了[生成脚本](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/effect-codex-app-server/scripts/generate.ts#L16)和现有生成文件。脚本引用 openai/codex 的 687a119f 版本，并对协议做了适配。本次直接测试快照内的生成文件，未重新生成或复制进 BotMeld。

- 用 Effect 4.2.0、@effect/platform-node 4.2.0、@effect/vitest 4.2.0 和 Vitest 5.1.2 独立运行原包，37 项测试通过。握手、已有登录、模型与额度查询、线程和流式输出可用。本机此次列出 9 个模型。
- [固定版本的线程参数](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/effect-codex-app-server/src/_generated/schema.gen.ts#L55869)没有 `dynamicTools`。离线编码后该字段消失。真实对照中，标准类型路径完成回复但没有调用工具。只把 `thread/start` 换成 `client.raw.request` 后，模型调用工具并准确返回运行时生成的随机码。保留原包并局部绕过编码在技术上可行。
- 首版选择[轻量 stdio 通信](../server/src/codex/wire.ts)，主参考 OpenMausBot 的按会话进程、双向请求和中断核对。T3 的[插话回执](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Adapters/CodexSteerReceipts.ts)用于区分 RPC 受理与原生用户消息记录。Agentix 提供待答问题、后台活动保护与静默唤醒思路。代价是 BotMeld 需要随 CLI 更新自己使用的那部分协议。没有引入三个上游的业务源码和生成文件。

可在独立临时目录复测。先按 Server 说明安装其依赖。在仓库根目录运行，`T3_ROOT` 指向上述固定版本的 T3 工作副本。临时副本只需源码、夹具和示例。

```bash
probe="$PWD/server/scripts/check-t3.mjs"
pkg="$T3_ROOT/packages/effect-codex-app-server"
stage="$(mktemp -d)"
cp -R "$pkg/src" "$pkg/test" "$stage/"
cd "$stage"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-audit --no-fund -E effect@4.2.0 @effect/platform-node@4.2.0 @effect/vitest@4.2.0 vitest@5.1.2
node_modules/.bin/vitest run --maxWorkers 1 --no-file-parallelism --reporter=dot
node "$probe"
```

仅需离线核对时执行到这里。继续运行 `node "$probe" --live` 和 `node "$probe" --live --raw` 会各发起一次真实模型请求。两种路径只打印能力和比对结果。

### 受管会话

| 场景 | 本次证据与限制 |
|---|---|
| 释放和接续 | 同一个持久线程在新进程里复述原标记，并再次调用动态工具取得新标记。原生传输仍由 Codex 持有。不同账号摘要、目录或运行策略禁止直接复用 |
| 原生提问与控制 | 本机出现了 `agentMessage.delivery=async` 形式的提问。选择后经 `turn/steer` 回传。在另一轮运行中插话，最终答案含指定随机码。原生命令审批给出批准与取消，选择取消后未见成功执行。后续[本机联调](server-work.md#联调记录)也覆盖了阻塞式 `item/tool/requestUserInput` 和多级委派的异步提问。文件审批由模拟协议核对 |
| 独立中断 | 三次真实测试中，Alice 在 Bob 的 `sleep 43` 仍存活时回答。只停止 Bob，从本地请求到确认该命令已退出分别约 104、110 和 112 毫秒。原生终端返回假成功且后代仍在的情况另用模拟引擎和真实子进程测试 |
| 副作用与恢复 | 使用命令后，确认本机进程已退出仍保留结果待核对。测试程序核实后放行。服务重开时 Alice、Bob 各自恢复标记和待办。突然退出、额度耗尽、内存压力和进程回收竞态使用离线测试验证 |
| 尚未覆盖 | 已脱离进程树且从未被观察的任务、远端作业、外部写入、真实多引擎交接、完整权限隔离。以上时延不能用作这些场景的保证 |

[agy]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/runner.py#L1258
[claude]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/runner.py#L9180
[release]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/runner.py#L6672
[key]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Orchestrator.ts#L2020
[multi]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L388
[unload]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L10049
[single]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L804
[acp]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/provider-acp/src/server/adapter.ts#L1095
[idle]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/ProviderSessionManager.ts#L100
[terminal]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L10351
[warm]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/drivers/codex-warm.ts#L264
[ombclaude]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/drivers/claude.ts#L607
[share]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/drivers/acp/core.ts#L930
[policy]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/drivers/session-idle.ts#L1
[stop]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/drivers/codex.ts#L641
