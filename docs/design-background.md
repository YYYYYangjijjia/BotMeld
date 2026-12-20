# BotMeld 设计背景与参考项目

这里保留早期的产品构想、工作流示例与参考源码。下文包含尚未交付的设计目标。当前可用功能见[客户端](../clients/README.md)与[服务端](../server/README.md)。

[开发计划](v0.1-plan.md) · [连接方式](connection.md) · [跨设备操作](device-actions.md) · [原型功能核对](../prototype/requirements.md)

## 谁负责什么

新项目可从单人统筹或[团队模板](team-awareness.md)起步。常驻 Bot 可以只填名字加入，之后再分配职责。协作前按需查询项目名册，优先复用合适成员。未发言的新人也能查到，日常会话无需携带全员名单。

```mermaid
flowchart TB
    U["PC 端 · 移动端"] <-->|"同一份会话与事件"| S["BotMeld 自托管服务"]
    S --- Q["独立对话 · 单独保留历史"]
    S --- G["Global Bot · 长期职责"]
    S --- P["Project · 持续目标"]
    G -.->|"按需加入多个项目"| M
    subgraph TEAM["一个项目内"]
      C["Coordinator · 默认主对话"]
      M["其他常驻 Bot · 审阅、实验等"]
      B["共享板 · 任务、决定、成果引用"]
      W["可复用 Worker · 独立会话"]
      F["工作目录 · 报告、代码、数据"]
      C <--> B
      M <--> B
      B <--> W
      W --> F
    end
    P -->|"自动创建"| C
    P --- M
    P --- B
```

## 每个模块主要参考谁

[Windows 工作台布局对比](windows-ui-comparison.md) 记录了左栏的设计方向和三款参考应用的取舍。[Windows 视觉设计简报](windows-design-brief.md) 提供同一场景的界面内容，供 Antigravity 设计主窗口。

点击参考名称可查看对应文档或固定版本源码。每行最后一列是 BotMeld 要实现的体验。

| 模块 | 主参考 | 采用的做法 |
|---|---|---|
| 项目主界面 | [Claude Code Projects][projects] | 自动建立协调会话，旁边看工作中、等你处理、已完成和成果。支持多位常驻成员 |
| 日常 Chat 与全局助手 | [Agentix][chat]、[OpenMausBot][bot] | 快速开聊。全局助手独立于项目，按职责区分历史与提醒，可参与多个项目 |
| 派工与 Worker 生命周期 | [Agentix][lead] | 重活异步委派，主会话保持可交流。完成后可归档、唤醒、再派工 |
| 共享板与自动联动 | [Agentix][board]、[OpenMausBot][dispatch] | 支持群聊回复策略、自主订阅、定向唤醒和明确依赖完成后自动派发，避免重复执行 |
| 人类介入 | [Agentix][steer]、[T3 Code][control] | Bot 私聊随发随收，忙时由系统处理投递。成员菜单提供暂停和停止。Worker 与独立对话保留显式插话、排队与中断，按引擎能力显示 |
| 长期记忆 | [Claude Code][memory]、[OpenMausBot][dream] | 核心摘要与索引自动加载，详情按需读。明确事实及时记录，Dreaming 定期整理，保留原生记忆与压缩 |
| 工作区与 Git | [T3 Code][git] | 默认共享目录。Coordinator 在授权范围内决定何时隔离、拉取、提交、合并、推送和清理。大型数据单独共享 |
| 引擎、模型与交接 | [T3 Code][switch]、[Agentix][handoff] | 优先原生切换和恢复。跨引擎时保留旧历史，用整理后的记录和成果交接，避免中断写入 |
| 额度与恢复 | [OpenMausBot][limits]、[T3 Code][reset] | Bot 能查询可用模型及额度。服务端独立通知和恢复，即使协调者也耗尽额度。无法核实的余量显示未知 |
| 定时任务与多轮推进 | [OpenMausBot][routines]、[Claude Projects][projects]、[Agentix][monitor] | 定时任务分开执行。结果回报后协调者决定下一轮，发现停滞再跟进。是否常设 Monitor 仍可评估 |
| 跨端接续与审批 | [T3 Code][events] | 服务端记录命令回执和事件，设备重新连接后补齐历史。同一请求、同一审批只执行一次 |
| 用户决定与知识边界 | **BotMeld 自行定义** | 区分谁能看到、谁要执行、谁能批准。跨项目和跨 Bot 只按授权与相关性读取 |

## 一次研究任务如何推进

1. **电脑发起。** 在 World Model 项目中要求比较两个方案，明早汇报。Coordinator 派两名 Worker 并行试验，另请审阅 Bot 检查评价方法。
2. **后台执行。** 完整报告放进项目工作目录。共享板记录任务、负责人、依赖、结论、文件路径和版本。审阅者按需打开原始依据，完成后唤醒协调者。
3. **手机改方向。** 在任意 Worker 中说「后续所有实验统一改用指标 B」。服务端记录用户来源、全队范围和被替代的旧决定。相关成员在下一安全点应用，界面显示已采用、待处理或受阻。已完成的实验保留原指标记录。
4. **继续或收尾。** Coordinator 根据结果决定是否追加实验或合并成果。达到目标、触及预算、持续无进展或需要你决定时停止推进并汇报。

**消息可见性与执行范围分开。** 项目内的直接交流默认可在相关频道获知。「你先暂停」只影响当前成员。全队变更需可靠送达。日常操作在授权范围内自主完成，Bot 建议不能代替用户决定或正式审批。

**记忆分为用户、Bot 和项目三类。** 全局助手默认只加载用户核心偏好和自身相关记忆，其他助手的对话和项目资料按权限与需要检索，提醒各自投递。项目会话额外加载项目摘要，保留来源、文件索引和可见性设置。

## 参考范围

项目体验依据 Anthropic 公开文档。Agentix、T3 Code、OpenMausBot 和 [Matrix Rust SDK](matrix-sdk-review.md) 已分别保存固定快照。审查以源码和测试用例为主，部分独立规则做过局部检查，未运行完整上游产品。Agentix 的私人 Wiki 服务未公开。复制源码前需核对相应许可。

[projects]: https://code.claude.com/docs/en/claude-projects
[memory]: https://code.claude.com/docs/en/memory
[chat]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/HomeView.swift
[lead]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/plugin/skills/orchestrate/SKILL.md
[board]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L317-L341
[steer]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/runner/runner.py#L7453-L7548
[handoff]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L720-L759
[monitor]: https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/plugin/skills/monitor/SKILL.md
[bot]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/packages/phone-protocol/src/wire.ts#L267-L310
[dispatch]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/board/dispatcher.ts
[dream]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/memory-dream.ts
[limits]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/host/limit-takeover.ts
[routines]: https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/routines.ts
[control]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/client-runtime/src/state/threadWorkflows.ts#L111-L149
[git]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/contracts/src/orchestratorMcp.ts#L193-L207
[switch]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts
[reset]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/usageLimitRecovery.ts
[events]: https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/orchestration-v2/Orchestrator.ts#L19110
