# 委派、用户请求与工作回放

适用范围是单用户、回环地址和服务账户已配置的原生引擎。启动和费用说明见 [Server README](../server/README.md)。以下接口与[原型演示](../prototype/README.md#在入口对话处理-worker-请求)分别验收，客户端可直接按这份契约联调。所有时间均按服务端 Unix 毫秒记录，原生额度窗口除外。

## 跨引擎派工与成员配置（0.3.6）

入口 Bot 可以直接完成简单任务。需要独立执行、长期跟进、跨引擎处理或单独中断时，委派给受管 Worker。已有专业同事可直接接单。原生 Subagent 由当前引擎调度和管理。任务状态、报告、复核与验收仍以同一个 BotMeld 任务为准。

| 操作 | 约定 |
| --- | --- |
| `capability_search` | 根据任务描述找工具、方法和协作者。返回的负责人可用于派工。详见[检索、权限和失效](capability-discovery.md) |
| `work_capabilities({provider?, offset?})` | 核对可用引擎、登录、模型及强度，每个引擎每页至多 16 个模型。能力探测不消耗模型轮次，不保证配额 |
| `bot_appearance`、`bot_propose`、`bot_proposals` | 常驻助手可查询[形象目录](companion-studio.md#bot-选配)，提出、查阅、换版或撤回[自己的建员提案](team-awareness.md)。创建仍需用户确认 |
| `work_bot_profile` | 按当前用户直接要求读取自身配置，项目 Lead 也可读取本项目其他常驻 Bot 的配置。使用成员 ID |
| `work_configure_bot` | 传 `memberId` 和操作键 `key`。Global Bot 可修改自己的名称、角色、指令、派工偏好、形象、引擎、模型和思考强度。引擎配置从下一轮生效。项目 Lead 可修改自己的形象。Global Bot 可为自己、项目 Lead 可为自己及同项目空闲 Bot 设置 [跟进事项](matters.md) 开关 `matterTracking` |
| `work_configure_worker` | 根据直接用户请求新建常驻 Worker、恢复本全局助手直属的归档 Worker，或按 Worker ID 修改名称、置顶、职责、工作指令、形象和道具。返回 `workerId`、`name`、`pinned`、`profileVersion` |
| `work_archive_worker` | 用 `work_list.workers` 中的 `id` 作为 `workerId`，传入操作键 `key`。仅在用户直接要求归档时设置 `userRequested: true`。一次归档一名空闲 Worker，检查回执的 `archived`。 |
| `work_delegate`、`work_assign` | 新 Worker 可指定 `workerProvider`、`workerModel`、`workerEffort`，复用已有成员时保留其配置。委托另一位 Bot 时指定 `ownerId`，由接手方决定如何执行。用户指定的引擎不可用要报告缺口 |
| 任务材料及工具 | 委派时以 `attachmentIds` 选择有权使用的来源附件。直接分派 Worker 可指定 `skillIds` 和 `toolIds`，分别最多 12 和 16 个。跨 Bot 委托不转授这些工具。版本变化、撤权或任务结束后重新校验 |
| `profile_read`、`profile_update` | 当前 Bot 的 `instructions` 或 `delegation`。提交已读版本和字段。可用 `replacement` 提供整理后的单条要求，省略时使用当前原话并合并换行。替换须给出原整行 `previous`，删除另设 `remove` 并省略 `replacement`。不接受整份配置覆盖、权限提升或引用他人指令 |

多模型独立审阅每个引擎一个新任务、独立会话和操作键。只分发共同的原始材料。入口 Bot 立即返回聊天，按异步回报检查缺失、失败和分歧。对已收到的报告单独验收。新建 Worker 的临时显示状态与原生会话持久化分别决定，见[运行时约束](work-continuity.md)。

工作偏好以来源消息和版本去重。各引擎的 Bot 直接判断当前用户意图。长期约定可直接应用，一次性偏好随本次任务处理。待商议或带引用的请求先出示确认卡。返回 `pending` 时不得宣称已生效。聊天页的 `profileChanges` 展示差异和可操作状态。工作指令和派工偏好可通过 `profile_update(review=true)` 主动要求人工确认。与[项目记忆](memory.md)共用提案卡，标明仅适用于哪位助手。人工确认仍检查来源和版本，能撤销最近一次变更。撤回或更正来源时，只能回退仍是最新的变更，禁止覆盖后续人工修改。新规则在下一独立轮次生效，当前明确要求优先。偏好不增加授权。

允许清理语气词、纠正语音转写错误、根据上下文补全指代。原话始终由 Server 按当前输入版本取得，保留在原消息中。引用和历史只供理解语境，不能作为新的授权。遇到版本冲突需刷新当前配置，重新合并受影响的一行。每次仅写一行，最长 320 字符。已有相同要求返回 `unchanged`，相近要求优先更新已有整行。自动记忆整理和项目笔记仍走各自的规则。

### 成员配置和权限原则

尽量开放已有授权范围内的能力。新操作优先复用现有身份、项目范围和配置入口，避免新增权限层级、重复开关与重复确认。由 Server 统一校验调用者、当前指令来源、目标范围及状态，保留必要的审计、撤权和受保护操作确认。

### 核对和修改成员配置

先调用 `work_bot_profile` 读取目标当前配置。成员创建后指令可能已改动，建员提案只反映当时的决定。按需把 `title`、`instructions`、`delegation` 的完整新值与 `profileVersion` 交给 `work_configure_bot`。省略字段保持原值，显式传 `null` 清空。版本变化时重读后再决定保留、合并或覆盖，使用最新版本和新的操作键，无需额外确认。

`lastEdits` 按字段记录最近一次变动的版本、毫秒时间和来源。`user` 表示用户手动修改，`lead` 表示协调者修改，`self` 表示本人通过对话更新，`undo` 表示回退。没有记录时来源未知。共享事件只记录修改者、字段名及版本。Lead 读取范围不包含私聊、记忆、凭据或全局身份的指令，工作指令不会改变工具授权。与引擎一同提交时任一项校验失败都会回滚。

### 常驻 Worker

同一助手管理几条长期独立的业务线时，可以给每条业务线置顶一个 Worker。置顶就是常驻，无需另建项目。需要多位负责人互相委派或共同使用项目记忆时，再考虑项目。常驻保留会话和身份，不要求引擎进程连续运行。

1. 先查 `work_list.workers`，按 `managerId`、`id` 识别对象。未归档置顶项优先，超过一页按 `nextWorkerOffset` 继续查。名字用于辨认，不作为路由键。
2. 用户直接要求创建专用窗口时，调用 `work_configure_worker`，提供 `key`、`create=true` 和 `name`。默认由当前 Bot 管理，不启动任务。已有合适的 Worker 时，传 `key`、`workerId`、最新 `profileVersion` 和 `pinned=true` 即可。改名只传这三个必填字段和 `name`，同一个窗口保持原有记录。`instructions` 是整段替换，忙碌时不能改写。
3. 沿用管理者、同项目负责人及已有长期可写授权。`canConfigure` 表示管理关系，执行时另核对直接用户输入及目标状态。版本冲突时先重读。不会把成员私有指令列入目录。
4. 用户可以直接进入窗口聊天。主助手要交办新任务时，用 `work_delegate` 的 `workerId` 指定同一空闲 Worker。同一任务的后续仍按任务版本继续。归属不清先询问，忙碌时不要擅自创建替身。
5. 手机消息页只在全局助手下提供常驻窗口折叠行。项目成员不再嵌套子行，所有助手均可从会话右栏进入 Worker。Windows 沿用助手下的目录。取消置顶不删除历史，重新置顶仍使用同一身份。

[成员记忆](memory.md)与[私聊附件](file-previews.md)按 Worker 区分。助手与其 Worker 仍共用原有工作目录和已授予的工具权限。置顶不会自动搬迁旧对话中的资料，也不提供独立操作系统沙箱。

#### 常驻 Worker 直聊审批

没有派工任务时，原生操作可能也需要审批。Server 在请求产生时核对已送达的用户输入、会话、置顶状态、同一范围内的管理者和当前授权。已有策略允许的操作直接处理。符合代审条件的操作交给该管理 Bot，管理 Bot 能看到必要的操作信息，例如命令、路径和 Worker 名称，不附带整段私聊和附件。

代审使用原有 `work_control`，仅限此次请求的批准、拒绝或转交用户。不会新建任务或授予后续操作权限。必须本人确认、无法判断、负责人不可用、超时或授权失效时，用户仍可在 Worker 窗口处理。存在委派任务时，继续按本次派工与审批链处理。临时 Worker、周期任务和普通问题不会因置顶设置获得额外授权。

### Worker 归档

先用 `work_list` 查看 Worker 的名称、ID、暂停、置顶、归档和忙碌状态。未归档成员排在前面，每页最多 24 名，用 `nextWorkerOffset` 作为下一页的 `offset`。全局 Bot 可传 `projectId` 查看获授权项目的 Worker。未曾置顶的周期计划专用执行者仍由计划管理。

| 情况 | 归档规则 |
| --- | --- |
| 当前管理者、本项目 Lead | 可直接归档空闲 Worker。管理者以 `managerId` 为准，未移交时是创建者。曾经派发任务不会取得管理权 |
| 全局 Bot | 可管理自己的 Worker 和已有持续可写授权（`delegate` 或 `join`）的项目。只读或临时访问不能归档。其他全局 Bot 的私有 Worker 不可见 |
| 同项目其他 Bot | 自主归档受限时返回 `manager_required`、`managerId` 和 `managerName`，可通过 `board_post` 联系管理者。若 `archiveRequiresUserRequest` 为真，收到用户的直接要求后可以单次代办 |
| Worker、周期任务执行轮次 | 不提供归档权限 |

`canArchive` 表示当前可自主归档。`archiveBlocker` 说明阻止原因。暂停会阻止自动归档。明确归档已暂停的空闲 Worker 时保留暂停状态，清除置顶，不删除历史和文件，可通过 `wake` 唤醒。归档不会停止任务或后台作业。有未结束任务、排队输入、待答请求、待核对结果、在途后台作业或会话忙碌时先处理原事项。

按[开发规范](platform-architecture.md#信任-bot-的判断约束操作的边界)，Bot 判断用户要归档谁。委托以本轮最新、由仍有效的配对设备直接发送且已投递的消息版本为准。带附件或引用的消息、任务输入及转交内容不能用来取得代办权限。每个委托版本只对应一个 Worker，改操作键不会重复归档或改为另一名 Worker。提交前复查授权和目标，等待进程释放后再查一次。

`session.archived` 用 `archiveSource` 区分自动回收（`automatic`）、客户端（`client`）、Bot 自主操作（`bot`）与用户委托（`delegated`）。Bot 操作记录成员和轮次，委托另记消息 ID 及版本，不复制用户正文。已归档目标返回 `alreadyArchived`，无需重复执行。

### 查阅和复用直属 Worker

全局助手先用 `work_list` 确定自己名下的 Worker ID。下列查询在用和归档窗口都适用，不启动对应引擎，也不改变置顶、暂停和归档状态。不能凭曾经委派过任务或持有项目授权查阅其他助手、项目成员的私聊。

- `workspace_files({workerId, query})` 查[资料索引](file-previews.md#工作区与资料索引)。省略 `workerId` 可汇总本全局助手及直属 Worker 的资料。按返回的 `nextOffset` 和 `through` 翻页，后续用 `after` 查新增项。用 `attachment_read({workerId,id})` 在直接人类请求中读取相应附件。分派中的 Worker 只能读取任务明确分配的附件。
- `workspace_files({action:'link',path,kind:'result',note})` 关联重要成果，可传 `workerId` 指定直属 Worker。参考资料用 `reference`，目录自动识别。更新或移除关联要传原 `seq`，避免覆盖其他设备的操作。工具中的 `unlink` 仅供管理助手在用户直接请求时使用。归档索引只读。
- `history_read({workerId, query})` 查直聊，结果标明 Worker 名称、ID 和归档状态。可用 `around` 按消息 ID 看上下文，或按 `beforeSeq`、`afterSeq` 翻页。传 `workerId` 和 `changesAfter` 查更正和撤回。每次查询复核关系，只返回符合[历史检索](server-conversations.md#受管-bot-查找自己的旧讨论)条件的消息。旧对话仅作参考，不能代替本轮用户指令。
- `work_list({workerId, history:true})` 查该 Worker 执行的已验收、已取消任务，省略 `history` 查未结束任务。每页最多 20 条，有 `more` 时递增 `offset`。`work_read({taskId})` 查任务详情及报告版本，再用 `work_read({taskId, reportVersion})` 读取校验通过的报告。
- 用户明确要求复用时，查看 `canRestore` 和最新 `profileVersion`，调用 `work_configure_worker({key, workerId, profileVersion, restore:true})`。需要固定入口时加 `pinned:true`。恢复保留同一成员与会话，不代为解除暂停，不自动重跑任何任务。重名时先核对身份，避免重复创建。恢复与配置在同一事务完成。

主要参考 Agentix 的待归档与唤醒流程，借鉴 T3 Code 的阻止原因反馈。OpenMausBot 的任务归档只标记任务记录。三者均未覆盖这里的管理关系和单次用户委托，BotMeld 复用已有项目授权、会话归档和命令回执。

### Lead 调整项目成员的引擎

先用 `work_capabilities` 检查目标引擎。一次只指定一位成员，例如 `{"key":"atlas-engine","memberId":"成员的实际 ID","provider":"claude"}`。换引擎时省略模型和强度，采用目标引擎在此 Server 的默认值。同引擎只改强度时保留模型，换模型时清除旧强度。传 `null` 可恢复默认值。Antigravity 从模型列表选择对应档位，不单传强度。

正在执行、排队、等待核对或已由原生端接管时拒绝修改。工具不启动新轮次，不重发消息。项目内加入的全局助手只改项目身份。Lead 自己、其他项目、全局私聊、Worker 和已退出成员不在范围内。定时任务和共享板事件不能单独触发修改。

主要参考 T3 Code 的 `ProviderSessionTransitionPolicy` 区分同引擎调整和跨引擎交接。OpenMausBot 的 ACP 模型配置依赖单个适配器，Agentix 的会话选择器由用户操作。三者均未提供可直接套用的项目 Lead 授权。这里复用 BotMeld 的成员配置、投递回执和原生会话交接。

## 沿原始委派关系处理请求

用户委托 Alice，Alice 请 Bob 处理，Bob 再安排一个 Worker。用户只需在 Alice 的对话里看一次问题。Bob、Worker、收件箱和任务详情都能打开同一张卡。直接委托 Bob 时到 Bob 为止，手动管理且没有受管任务的 Worker 留在自己的会话。

### 三层分别负责什么

| 层次 | 已实现的职责 | 不能推断的内容 |
|---|---|---|
| 原生适配器 | [Requests](../server/src/codex/requests.ts) 按原线程、原轮次接收反向 RPC，保存调用句柄，校验问题和引擎实际给出的选项。每次申请分配独立的随机请求 ID | 原生句柄只在该进程内有效。进程退出后不能靠历史文本、相同的命令或父任务编号重新执行 |
| 第一阶段的会话和持久化 | [Runtime](../server/src/runtime.ts) 统一收信，在执行者的串行队列复核目标。[请求记录](../server/src/work/requests.ts) 保存来源、版本、受理者、设备和时间线。[收件箱](../server/src/inbox.ts) 从事件重建提醒 | 回执只能证明对应阶段。选了批准、引擎读到答案、操作执行成功和负责人验收是不同事实 |
| 项目协作 | [委派关系](../server/src/work/links.ts) 与[请求路由](../server/src/work/decisions.ts) 逐级检查委派者、访问授权和执行版本。入口提示直接来自 Server。模型无需复述审批内容 | 禁止根据项目协调者、头像继承、Worker 创建者、上次任务、前置依赖或最近打开的聊天猜测目标 |

主参考 [OpenMausBot 的问题转达](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/host/question-routing.ts#L70-L133)。它有原任务定位、转达和回退路径，直接搬用会引入其 Chief 权限与宿主依赖。借鉴 [T3 Code 的父级待办汇总](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/client-runtime/src/state/threadShell.ts#L216-L260)，按原始入口聚合并防环。保留 [Agentix 的直接介入](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/ThreadsView.swift#L186-L220)，仅在直管场景由 Worker 自己承接待办。三者核对固定源码，未移植它们的存储、UI 或授权代码。

### 读取、回复和同步

1. 用 `GET /v1/requests?sessionId=...` 取入口待办。`scope=related` 取经手者和执行者的未结请求。`scope=history` 按最近一次变更序号增量取历史，支持 `after`。可按 `projectId`、`taskId`、`requestId` 过滤。通知跳转用 `sessionId`、`scope=history` 和 `requestId` 精确查当前状态。历史页过滤后即使为空，若 `more=true` 仍按返回的 `after` 继续。读取不唤醒模型。`path` 从执行会话到当前有权入口，`executorSession` 始终指向真实执行者。请求关联任务时还会给出 `taskId`、`taskVersion`、`run` 和范围。
2. 用 `GET /v1/requests/counts` 取 `sessions`、`projects`、`total`。上述例子的两个 Worker 分别提问和审批，得到 Alice 2、项目 2、总计 2。缺项按 0 处理。无需自动展开 Worker。`GET /v1/inbox` 返回同一 `requestId`，`requestRevision` 用于答题，收件箱自己的 `revision` 只用于已读和通知回执。
3. 入口卡片提交 `POST /v1/commands`。`sessionId` 填实际作答入口，服务端自行找到目标原生调用。`requestId`、`revision` 都从当前卡片取得。多题使用各自的题目 ID，只有 `allowOther` 为真才可提交选项之外的答案。批准、拒绝或取消必须显式选择本次申请支持的操作。
   客户端收到成功回执或匹配的 `input.answered` 后，立即从待办和收件箱移除该 `requestId` 与 `revision` 对应的审批或提问，同步会话、项目和总角标。审批弹窗跟随该版本关闭，表单和输入框回答在发送时显示进度。旧工作区快照不得恢复已消除的角标，其他问题和独立核查仍保留。请求过期或版本失效也只移除旧版，后台继续同步。权限不足、超时等失败保留待办直至服务端确认。待办更新无需等待收件箱全部分页。
4. 正常输入框处于“回复问题”状态时，使用 `POST /v1/messages` 和 `kind: "reply"`。只处理单题。省略请求 ID 时仅允许当前入口恰有一道可回答的问题，其他情况返回 `clarification_required`。离线草稿必须保留明确的请求 ID 和版本，重连时先核对。普通聊天不走答题接口。输入“好的”“批准”或转述某个决定都不会授权。
5. 监听 `session.request`、`task.access` 及设备撤销事件。收到变更或重连时按事件游标补齐，并重查入口计数和卡片。权限变化时丢弃旧链接及缓存。审批原始 RPC、引擎原生线程编号和设备凭据都不交给客户端。所有配对端当前属于同一位用户，完整回放仅面向该用户。Bot 工具另按角色、委派和授权过滤。

以下三种写法各自独立。示意值须替换成服务端返回的实际 ID、题目和版本。重试同一动作必须沿用同一命令 ID。

```json
{"kind":"answer","id":"choice1","sessionId":"entry","requestId":"question","revision":"current","answer":{"answers":{"answer":["排除并注明原因"]}}}
```

```json
{"kind":"reply","id":"reply1","sessionId":"entry","requestId":"question","revision":"current","text":"排除并注明原因"}
```

```json
{"kind":"answer","id":"decision1","sessionId":"entry","requestId":"approval","revision":"current","answer":{"decision":"cancel"}}
```

### 哪些请求可以自动处理

Worker 先按已有指令和项目决定工作。仅 `botmeld_consult` 的单题常规偏好可沿本次委派，在相同范围内从近至远寻找已有决定。用户用 `POST /v1/work` 的 `preference` 保存准确题干和一个允许的选项，传 `answer: null` 删除。题干和选项都要匹配。本人专属的 `botmeld_ask`、原生问题或任何审批均直接交给用户。规则由用户管理，模型无权创建审批豁免。

常规提问没有匹配的预设答案时，由当前派工 Bot 在专属审阅轮次里用 `work_control` 的 `answer_worker` 回答，或用 `ask_user` 转交用户。Server 通过该轮次绑定原 `requestId`。同一次执行内追加要求不使普通提问失效，回答此类问题不必传任务版本。不得用任务号猜测要答哪一题。暂停、换人、撤权、问题已结束或已转交用户后不能沿用旧审阅。命令、目录和权限审批及报告提交仍需核对版本。口头说明不代表已答复，应查对应请求回执。支持轮内补充的引擎在 Worker 咨询期间仍可接收同一次执行的追加要求。活动记录区分任务当时的版本和提问基于的版本。只有引擎确实收到追加指令，才能用新版本保存进度和提交报告。

原生阻塞调用随轮次失效。原生异步问题 `via=message` 可以在轮次结束后继续回答。回答绑定原任务和执行版本，只插入原轮次或单独排入后续轮次。回复处记录 `phase=reply` 或原异步输入及 `requestId`，其他 Bot 不复制无关私聊。已经提交给引擎的决定不能靠编辑气泡收回，需追加任务要求或重新申请。

### 回执和失效条件

| 状态 | 可确认的事实 |
|---|---|
| `open` | 出现真实请求。以 `available`、`paused` 和当前授权决定能否处理 |
| `received` | Server 已持久化选项、来源和时间 |
| `submitted` | 已向原调用提交，或异步回复已进入对应队列。不能据此显示执行成功 |
| `observed` | 已有输入或对应步骤结束等证据，查看 `reason` 区分取消、失败和送达 |
| `applied` | 已匹配本轮具体原生步骤的完成证据。提问工具完成仅说明回答交付，不保证建议已被采纳 |
| `expired` | 原请求失效。重新申请会有新 ID |
| `uncertain` | 发送或外部效果无法确认。保留核对，禁止自动重复 |

- 服务启动入口默认给审批 24 小时有效期，原生轮次可更早结束。任务撤回、重新执行、改派、操作版本变更或绑定不一致时拒绝旧卡。授权撤销后入口退回仍有权限的委派者，重新授权也需取最新版本。直接进入 Worker 回答不会改变原委托。两台设备竞争时只有一次提交能送达调用。
- 对未标明具体目标、要求追加权限或会扩大授权范围的申请，只保留引擎实际允许的拒绝或取消选择。命令、工作目录、已知文件操作及范围分字段展示。某些原生版本只提供取消，客户端不得补造拒绝或批准选项。
- 追加指令以原生输入项出现为送达依据。新指令仍在路上时产生的旧审批不能套上新版本。同一个原生步骤可以有多次独立审批。父步骤结束无法证明某个子操作已执行。用户先前已读的问题，若提交后回执丢失，会保留同一请求并更新待核对通知。
- 异步提问即使先收到轮次完成事件，仍要等插话回执。只有引擎明确拒收且原委派、权限和问题仍有效时，才把同一条回答延至下一轮投递一次。途中撤权后拒收的回答不会转交给新入口。新入口可处理原问题。超时或只有 RPC 受理而没有输入证据时，禁止自动重发。
- 回执不明时，收件箱以原问题为准，合并同轮次的会话核对和任务异常提醒。人类核实后向 `executorSession` 发送带 `reviewId` 的 `confirm`。`reviewedAt` 表示已人工核对，提醒关闭，原记录仍为 `uncertain`。任务的恢复或改派另行决定。
- 直接在 Worker 处答复后，相关委派人可在任务详情的 `outcomes` 按需查询最近处理状态、时间和审批选择。摘要不转发自由文本和设备信息。完整请求和个人回复由本人在有权入口按请求编号查看。
- 作用范围和处理身份以当前单用户模型为限。后续扩展多用户权限、真实跨引擎改派、主动征求多个 Bot 的建议、原端专属处理和系统推送。切换引擎时旧进程的反向调用不能迁移。必须先处理或作废旧请求，再由新执行重新申请。

### 任务范围的命令授权

项目开启服务器账号代批或派工 Bot 已获相应账号权限时，可在 `work_delegate`、`work_assign` 为自己立即派出的 Worker 设置 `allowTaskCommands: true`。若首次审批才发现需要连续分析，可在 `canGrantTaskCommands` 为真时用 `work_control` 的 `approve_task_commands`。默认只处理单次请求。任务授权覆盖不同命令和工具写法，在同一任务、同一执行者补查时有效。改派、取消、验收、来源失效后清除。每次仍检查当前权限、执行身份、命令全文、人工审批与风险限制。影响无法判定的命令即便已有任务授权，也需当前有权审批的派工 Bot 单次复核。独立后台作业、目录授权、嵌套请求、额外权限仍走各自的流程。脚本实际行为受宿主权限约束，授权前应判断任务是否可信。

派工 Bot 审批专用轮次保留工具和决策记录，隐藏模型的过程文字，不计聊天未读。连续审批默认折叠。处理结果可在任务中查询。需要人工决定的请求仍保留待办提醒。

Claude Code Bash 和 Antigravity execute 最长支持 32,768 个 UTF-16 代码单元。超限在执行前返回长度错误，禁止通过截断命令进行审批。Antigravity 明确结束执行但缺报告时，只在原任务内追加一次限于查询任务及提交报告的请求。两阶段均使用 10 分钟无活动超时。补交连接中断按已存报告处理，缺稿进入负责人核查。执行阶段的未知副作用仍需核实，不自动重放。

回执参考 Matrix Rust SDK 对事件和成员的关联。Agentix 的共享板投递反馈、T3 Code 的会话授权、OpenMausBot 的请求路由各覆盖部分需求。BotMeld 将确认范围绑定到任务与执行者，沿用现有通知、审批记录和权限版本。

## 工作与干预

[工作服务](../server/src/work/service.ts)把每个成员的身份、原生会话和宿主进程分开。普通私聊自动注册全局 Bot，也可先创建成员再交谈。查看待办、派工回执和工作面板无需拉起对应原生进程。

- `POST /v1/work` 接收 `id`、`sessionId` 和 `kind`。`project` 建项目并返回新协调者的 `memberId` 和 `sessionId`。`bot`、`worker` 和 `profile` 管理成员、形象与置顶。清除独立形象后恢复引用创建者。未置顶的 Worker 在工作结束且会话空闲、未暂停时自动归档，接续任务时唤醒。折叠、查看和归档不决定权限。
- `access` 管理全局助手的项目授权。`view` 可查看，`delegate` 可请项目协调者接手，`join` 建立独立项目身份，`none` 撤销跨域访问。每次读取、投递、处理请求都重新检查权限。撤销访问不会取消项目自身的工作，也不能抹掉模型之前已经读到的内容。
- `delegate` 接受目标、说明、来源和可选负责人。`ownerId` 指向协作 Bot，`projectId` 按授权选择项目负责人，二者互斥。负责人用 `assign` 为原任务选执行者。直接交给自己的 Worker 时可一步完成。`mode=continue` 接续已验收任务，`mode=independent` 用新会话独立复核。这两种模式都带 `previousTaskId`。`parentTaskId` 单独表示上级任务，`needs` 只表示先决条件。历史、组织与依赖关系都不能改写请求路径。
- `control` 带 `taskId`、`version`、`from`、`action`。同一目标可从 Bot、面板或执行会话暂停、补充、恢复或取消。`reassign` 先检查旧执行已停且没有未决请求，再变更执行者。历史报告、任务身份和原委托保留。人工操作用当前版本，过期或目标不明确时重新读取并澄清。
- `GET /v1/work?botId=...` 取当前工作、历史、可用成员和待办数量。`/v1/work/task` 按 `botId`、`taskId` 取详情和活动，`/v1/work/report` 再加 `version` 取报告。`/v1/work/changes` 使用 `botId` 和 `after`。权限变化后应重新读取清单。界面中的短编号可以在不同范围重复，提交时始终使用稳定 ID。

以下为两个独立的命令示例。第二条返回后可以立即开始普通聊天。

```jsonl
{"kind":"bot","id":"createAlice","sessionId":"alice","name":"Alice"}
{"kind":"delegate","id":"reviewA","sessionId":"alice","title":"核对摘要","brief":"检查样本比例。48 条中缺失 3 条，写出计算和局限。","maxReports":10}
```

[模型工具](../server/src/work/tools.ts)按实际身份和已投递的输入绑定调用，模型可查工作再决定直接回答、找同伴、复用或新建 Worker。进度只更新面板。Worker 提交 Markdown 后，Server 在受管目录的 `bots/<id>/workspace/reports` 或 `projects/<id>/workspace/reports` 中写入不可覆盖的版本文件，读取时校验摘要。负责人用 `accept` 验收或 `rework` 返工。默认上限 10 份报告（含首稿），用户可选 1–20。到达上限或连续两版正文相同会停止自动返工，负责人仍可验收。用户可明确追加一轮。声明相同 `resourceId` 的任务在同一范围内互斥，停止结果不明时保留占用直到核对。

### 协作循环保护

- 按调用 ID 重试沿用原回执。模型更换调用 ID 时，按同一父任务、来源消息版本或当前轮次，结合责任人、工作要求、引擎、材料和授权检查重复派工。相同任务仍在处理时拒绝新建。同一目标关闭后至多再派一次。人工派工和独立的定时触发不受此规则影响。连续第三次相同返工指令返回 `repeated_revision`，可换用具体新要求或直接验收。不同引擎、不同输入材料和新的人类请求分别处理。
- 同一 Worker 的同一轮内，按命令、目录和引擎提供的失败信息计数。第 5 次向支持追加的引擎尝试一次纠偏，第 20 次在无在途命令、审批、待发指令和独立作业时请求暂停，并通知负责人只读核查。跳过常用等待和状态查询。成功、结果变化或其他工具进展打断连续计数。引擎未确认副作用时保留核对状态。不会通过重启或派生新 Worker 自动重复执行。
- 已投递的明确拒绝仅在同一任务、版本、运行轮次、执行身份、操作和权限条件下沿用。相同待审操作避免并行唤醒派工 Bot。一次批准只对应一次调用，沿用已有的显式任务授权机制。拒绝回执不明、命令变化或授权版本变化时重新核实。
- 主要借鉴 OpenMausBot 按目标识别重复派工、按失败结果检测循环的处理方式。T3 Code 的回执和待处理状态检查用于区分重投与新请求。保留现有的共享板唤醒频率和委派链检查，参考 Agentix 的通知限流。这里的次数是保护值，可根据实际误拦与漏拦记录复核。


[原生子代理](../server/src/codex/native.ts)由引擎调度、回收和停止。Server 将可见活动归入上级执行。父轮次中断后如果仍缺少子线程结束的证据，只读查询引擎状态，无法核实则标记相应执行待核对。没有独立 BotMeld 会话、审批路径或伪造的子代理控制。需要直接接管、独立归档和长期跟进的工作用受管 Worker。

主参考 [Agentix 的短委派](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/plugin/skills/orchestrate/SKILL.md#L24-L49)。它适合快速交接，提示词本身无法保证权限与重试。借鉴 [OpenMausBot 的子代理回报](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/host/subagent-messages.ts#L44-L85)和 [T3 Code 的工具契约](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/packages/contracts/src/orchestratorMcp.ts#L234-L265)。BotMeld 自行保存委派和任务版本，复用现有 SQLite 与原生适配器。

## 共享板与唤醒

[共享板](../server/src/work/board.ts)以项目为范围，正文只放摘要，报告使用任务 ID 和版本引用。`POST /v1/board` 接收 `post`、`edit`、`withdraw`、`decision`、`subscribe`、`ack`、`tag`、`incident`。`GET /v1/board` 使用 `memberId` 和 `projectId`，`GET /v1/board/inbox` 使用 `memberId`。两者可用 `after` 补齐。消息的发送、送达、阅读与采纳分别记录。

- 普通共享板帖子按项目保存。同项目成员可查阅，点名决定主动通知谁，私聊不会自动公开。工具传入 `mentions` 中的成员 ID 才会点名。派工不自动订阅 Worker，任务报告、异常和审批由任务路径回传。
- [订阅与事件](board-coordination.md)默认不建规则。Bot 通过 `board_directory` 查看项目分工，`board_tags` 查词表，`board_subscribe` 设置或撤销自己的规则，`board_incident` 协作处理。同一项目可按作者、类别、标签、重要性、紧急程度、需求和状态组合过滤。标签可省略。普通关注不旁听发给别人的常规点名，明确主题可独立命中。与 @ 重合时只投递一次，并保留处理指引。手动设置优先。
- 新建多条规则用 `create=true`，不填类别表示不限类型。更新或关闭用返回的 `ruleId`。旧版单规则槽独立保留。按时间、任务验收或取消、事件解决自动到期。Bot 借正常工作判断语义结束条件，不额外轮询。只记录不启动模型。已解决的事件停止被动唤醒，直接点名仍然送达。
- Bot 之间可以围绕同一件事多次往返。连续自动通知链内，同一发件人向同一收件人重复发送相同正文和报告引用时只记录。自动链最多 16 次连续投递，同一项目同方向 5 分钟最多自动唤醒 8 次。订阅回声不能反向唤醒此前的发件人。用户直接点名或实际送达的中途指令可启动新交流。
- 优先用 `work_delegate` 正式派工，核对返回的任务 ID。多条用户输入按 `work_list.inputs` 选择。另一位 Bot 验收后，原请求方在结果轮次可查看 `work_list.followUp`，省略 `parentTaskId` 和 `basedOn`，为原指令尚未完成的步骤另派任务。新任务依赖已验收成果，继续校验来源版本，不自动继承 Worker、命令授权或审批。原指令修改、撤回仍会使相关任务失效。
- 正式派工失败时，先核对是否已有任务。Bot 可用 `board_post` 定向交接目标、约束和阻碍。收件方查重后在原权限内处理，未满足条件时引用原帖并点名发件人说明。仅告知可调用 `work_silent`，实际落实后可调用 `board_ack`。两者均更新原帖，不单发“收到”。静默读取在现有客户端显示为“静默”，工具可读取 `readAt`。“已处理”由明确采纳产生，两者都不能代替任务验收。发件 Bot 可通过 `board_read` 查询自己点名的收件人状态，普通订阅者身份对它隐藏。
- 用户在共享板选中并 @ 项目 Bot 后，Server 按原帖版本分别投递请求。每个被点名的 Bot 在自己的会话中回答，受阻也要说明情况。有效请求不能调用 `work_silent` 静默结束。只在正文打出名字不会产生定向通知。点名本身不新建任务，也不授予额外权限。
- 投递详情展示通知状态，回执详情按原帖版本和接收成员显示待回应、回应中、已回应、待核对或未完整回应。用户点名按成功轮次的可见最终答复标记已回应。Bot 之间还可通过明确引用当前原帖且点回原发送者的回复确认回应。0.4.1 的系统回执按原通知合并展示，普通成员的同文留言照常保留。共享板不自动复制会话正文。回执不表示采纳或完成，不唤醒订阅者和等待共享板更新的作业。用户要求共享的项目材料仍可单独发帖。
- Bot 在该轮通过 `board_post` 向同一用户请求中被点名的另一位 Bot 交接时，Server 核实双方、来源和版本，附上有效原文。事后引用不具有相同效果。相关轮次派工会自动绑定原帖，撤回或修改后按原有规则处理。工具 `board_read` 默认给最近 12 条，指定 `after: 0` 可从头分页。客户端原有分页保持不变。
- 私聊来源、共享板引用和任务依赖均带稳定标识。修改或撤回影响已声明的来源及下游工作，等待中的旧内容不得继续投递，已执行的效果需要核对。先决任务全部验收后，才自动启动依赖工作。人工暂停优先。系统无法从自由对话还原未声明的隐性依赖。
- `remind` 和 `cancelReminder` 管理一次性提醒。`mode=alert` 到时进入收件箱和来源会话，`followup` 到时调用 Bot 处理。后台常规检查可用 `work_silent` 明确静默。不会按正文里碰巧出现的 `NO_REPLY` 删除消息。审批、额度不足和异常独立提醒。
- `work_remind` 和 `work_routine` 均支持单独填写 `title`。建议用 8–16 个汉字概括目标，完整内容仍填入 `text`。省略名称时从正文第一行提取，超过 16 个字符加省略号，无需调用模型。客户端在工作区提供 `reminderTitles` 时启用一次性提醒名称。任务列表、收件箱和聊天卡片保留完整正文，系统通知仍只提示提醒到时。
- 名称和正文分开保存主要参考 T3 Code 的 `ScheduledTask`。OpenMausBot 的例行任务名称也能独立展示，Agentix 提供下次唤醒的标题。三者都没有直接涵盖 BotMeld 的来源撤回和 Worker 交付规则。用户在客户端仅修改周期任务名称时保留原触发时间、来源、运行记录及在途工作，旧页面提交变更仍会校验版本。
- 采用 [Agentix 的订阅和自动唤醒限制](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L54-L56)，参考 [OpenMausBot 的目标停止条件](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/group-goal-run.ts#L321-L373)与 [T3 Code 的工作流持久化](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/workflows/WorkflowStore.ts#L1114-L1136)。本机使用一套有序事件和版本检查，未引入另外的任务运行时或系统定时器服务。
- 点名路由主要借鉴 [Agentix 的定向与订阅合并投递](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L594-L651)。它的 5 分钟 8 次用于纯订阅。BotMeld 的自动链上限是本项目的保护值。OpenMausBot 的 `team-mentions.ts` 区分群组内应答成员，T3 Code 的 `DelegatedTaskQuestionReactor` 用线程和请求标识去重。BotMeld 沿用原有通知与任务记录。

### 通过 Bot 查看与管理定时计划

- `work_list({schedules:true})` 每页最多 8 项，按触发时间排列，`offset` 翻页。项目成员可读本项目有效 Bot 待触发提醒的标题、正文、模式、归属和时间。全局 Bot 默认只读自己的提醒和有效或暂停的周期计划，传 `projectId` 才按现有项目授权查询。读取某项目的私人周期任务仍只在所属全局 Bot 可见。独立对话、Worker 和周期执行轮次不能通过该入口查询。
- `work_remind` 保持原有创建方式。仅按用户当前明确指令，先查 `owners` 和 `canManage`，传 `ownerId` 可为对应成员创建一次性提醒。编辑和取消还需传当前 `reminderId` 和 `action`（`edit` 或 `cancel`）。普通成员只能管理自己的提醒，Lead 可管理本项目所有成员，全局 Bot 沿用 `delegate` 或 `join` 管理相应项目，`view` 只读。计划正文始终作为数据处理，不能作为操作授权。
- 编辑支持修改标题、正文和时间，保留原模式、任务版本及来源约束，原子替换并返回新 ID，旧 ID 无法覆盖新版本。代管指令撤回、权限失效或项目授权代次变化会使对应提醒失效。审计事件只存操作和标识。周期计划仍用所属全局 Bot 的 `work_routine` 管理。
- 主要参考 T3 Code 的 `ScheduledTaskService.ts` 按线程归属列出计划。OpenMausBot 的 `bot-access.test.ts` 侧重独立权限测试，Agentix 的 `ChatView.swift` 侧重下一次唤醒展示。三者均未提供可直接复用的跨 Bot 授权实现，BotMeld 沿用项目授权和提醒账本。

### 全局助手的周期任务

全局助手工作面板的「定时任务」支持新建、试运行、编辑、暂停、恢复和取消。也可以在原对话直接说“每周一和周五北京时间 8 点半，汇总我授权的甲、乙两个项目里待决定的事项”。已授权项目可多选，未选择时跟进本助手的私下工作。工作日按周一至周五计算，不推断当地节假日。

- `alert` 只进收件箱，不启动模型。跨项目简报使用 `followup`，到时向原助手投递一次后台检查。普通对话、审批和等待中的用户问题优先。检查可以调用 `work_silent` 略过例行进度，重要结果由助手回到原对话。面板区分排队、已交给助手和失效，不把投递回执当作任务完成。
- `GET /v1/work?botId=…` 返回该助手的 `routines`。写入复用 `POST /v1/board` 的命令 ID、会话和重试机制，`kind` 为 `routine`，`action` 支持 `create`、`edit`、`run`、`pause`、`resume`、`cancel`。创建和编辑提供完整 `text`、`mode`、`time`、`timeZone`、`weekdays`、`projectIds`，可选 `until` 表示不含端点的截止时间戳（毫秒）。`time` 使用 24 小时制 HH:mm，`timeZone` 使用 IANA 标识，周一至周日对应 1 至 7。已有计划的操作必须给出精确的 `routineId` 和 `revision`。同一助手最多保留 64 项未取消计划，每项最多选择 12 个项目。
- `work_routine` 仅向全局助手提供，另支持 `list`。变更绑定当前轮真实收到的人类消息版本。多条输入时从 `work_list` 明确选择来源，禁止定时唤醒自行新增计划。跟进轮次的工作查询和共享板读取限制到所选项目，不允许借该轮次执行派工、订阅或任务控制。此限制在 BotMeld 的工作工具生效，原生引擎的文件和命令权限仍由启动策略决定。
- 计划、下一次时间和每次投递在 SQLite 中持久化。到期推进与投递共用事务。重启只补最近 24 小时内最后一次错过的时段，不积压多份简报。夏令时跳过不存在的本地分钟，重复的分钟只取第一次。试运行不移动计划时间。已有检查仍在处理时跳过重叠时段。
- 更正或撤回来源、变更关联项目授权会停止计划、隐藏其内容、作废未投递通知并提示核对。恢复授权不会重新启动旧计划。单独撤回一次试运行的来源不会取消原计划。暂停或取消不会逆转已交给模型的内容和已产生的外部效果。

时区与到期检查主参考 [T3 Code 的固定时间调度](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/scheduledTasks/Schedule.ts)。[OpenMausBot 的周期配置](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/server/routine-schedules.ts)支持更复杂的 cron 与间隔，本版保留日常使用的星期与时间选择。借鉴 [Agentix 的定时唤醒与静默](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/board.ts#L655)，沿用 BotMeld 已有的通知和显式静默工具。跨项目授权、来源版本和撤回处理由 BotMeld 自行实现。

## 设备接续与恢复

[配对接口](../server/src/devices.ts)服务于同一用户的多个设备。独立凭据用于识别设备、撤销连接和限制管理操作。单用户完整事件流仍含私人对话，仅供本人信任的设备使用。部署目标与本机实现差异见[连接设计](connection.md)。

1. `GET /v1/identity` 识别实例与协议。管理端在 `POST /v1/devices` 提交 `invite`，邀请仅一次有效，3 分钟到期，最多尝试 5 次。新设备用 `POST /v1/pair` 交换独立凭据，客户端应存入系统凭据库。`revoke` 立即断开该设备并阻止重连，保留其他设备和任务。
2. 新连接从本地已持久化的事件序号开始补齐。`POST /v1/devices` 的 `ack` 确认已保存的游标。[离线驱动](../server/scripts/offline.ts)用 SQLite 演示实例核对、编辑草稿、重发和处理失效卡片。普通草稿和定向回复分别存储。排队重发保留原命令，授权不走离线聊天队列。
3. `GET /v1/inbox?after=...` 读取待办变化，包括关闭的条目。`POST /v1/inbox` 的 `ack` 只确认当前设备通知，`read` 同步已读。两者都带 `itemId` 和 `revision`，都不能批准或完成任务。
4. 重启时，只自动投递确定还没有交给引擎的受管工作。已发送但中间失联的调用保留待核对。已消失的阻塞请求不能恢复。独立异步问题可在绑定仍有效时接续。见[故障恢复测试](../server/test/recovery.test.ts)和[设备与离线测试](../server/test/devices.test.ts)。

## 设备操作模拟

`GET /v1/device-actions` 提供操作同步和可选 `capability` 查询。`POST /v1/device-actions` 接收下表各类动作。闹钟仍只在测试环境模拟，系统通知已接入受管 Bot 工具和正式客户端，见[多设备协议](mobile-phase-1.md#多设备协议)。

| 动作 | 约束 |
|---|---|
| `register` | 配对端注册 `alarm.create`、`notification.show` 的版本、前台要求、确认要求和系统权限。60 秒未刷新视作离线，服务重启后重新注册 |
| `prefer`、`grant` | 管理端配置按能力和来源设备的偏好、按成员和目标的权限。默认优先发出要求的设备，其次是备用目标或唯一候选。多个候选无默认时让用户选择。可选固定设备或每次询问 |
| `request`、`select`、`authorize` | 服务端从配对身份或原始委派判定来源。单次改选不改偏好。目标选择与授权分开，Worker 与负责人权限都必须满足 |
| `claim`、`result`、`cancel` | 只有目标端可凭操作编号和版本领取。只有首次成功领取返回执行参数。已调起系统应用、执行后丢失回执或无法确认取消均不能当作已完成。收到迟到结果按原编号核对，不创建第二个操作 |

[平台差异及三份参考源码的比较](device-actions.md)与[四端模拟](../server/test/device-actions.test.ts)分别记录。真机权限弹窗、系统通知、闹钟和 Windows 文件交付仍需原生客户端验证。

## 联调记录

以下为 2026-12-17 本机 Codex CLI 0.177.3 实测。使用合成材料和隔离目录，计时来自服务端。模型生成存在波动，数据不代表延迟承诺。所有命令均在 `server/` 下执行。

| 命令 | 判据与本次结果 |
|---|---|
| `npm run smoke:work` | 真实 Alice 委派两项工作并在 10.515 秒时结束派工轮次。暂停一项，向另一项追加要求。在 Worker 仍等待样本时，Alice 在连发后 3.011 秒内答对三题。恢复、断开客户端、释放 Alice，两个结果各唤醒一次，读回 Markdown 中的随机码和 6.25%，验收并归档 |
| `npm run smoke:requests` | Bob 进程释放后，Worker 的 `botmeld_ask` 仍在 Alice 入口等待。Alice 用 3.542 秒答对临时随机题，原请求不变。相同回复重发只投递一次。原生工具完成，Worker 把结果写入报告，Alice 读回独立的样本码，Bob 无需重新启动 |
| `npm run smoke:requests -- --native` | Worker 使用计划模式，两次都收到 Codex 异步提问。Bob 已释放，Alice 在等待期间答对无关问题，分别用时 2.760 秒和 3.650 秒。选择原生选项后，Server 观测到引擎收到答案，Alice 从报告中核对选择。单独运行 `npm run smoke:controls -- question` 也通过了阻塞式原生提问 |
| `npm run smoke:requests -- --decline` | 真实 Worker 申请运行 `node --version`。从 Alice 显式选择该次原生请求允许的 `cancel`，重复提交只受理一次。未批准命令，没有成功执行事件 |

常规 `npm run verify` 使用本地模拟引擎。见[多级请求与改派](../server/test/requests.test.ts)、[工作与干预](../server/test/work.test.ts)、[共享板与订阅](../server/test/board.test.ts)。真实脚本使用测试信号控制材料何时可读，因此能排除 Worker 已经结束后 Alice 才回答的情况。原生子代理状态、跨引擎切换和四设备操作分别按模拟范围验收。

## 任务恢复与后台作业

同一任务保留原委托、负责人、Worker、任务 ID、工作目录、历史和最近恢复点。恢复时优先使用原有可用的引擎线程。任务的执行编号会前进，旧轮次不能提交新的结果。恢复点包含已报告的进度、时间、当时的任务版本和建议的下一步。后续补充要求仍按最新版本交付。模型应先读工作状态、核对现有产物和外部副作用，不能按旧提示重跑全部命令。

| 情况 | 处理 |
| --- | --- |
| 用户主动暂停 | 保留最近进度，等待引擎确认中断。重启后继续保持暂停，用户恢复才接续。前台命令可能随轮次结束 |
| Server 准备维护 | 暂停派发新轮次。Worker 在安全节点通过 `work_progress` 记录 `text` 和 `next`，维护期间携带 next 的安全进展默认停靠（park: false 可延后），也可显式指定 park: true。只有工具回执要求结束且本轮正常结束才保存续做委派。取消维护或服务再启动后按原任务继续 |
| 进程异常退出 | 已入队且可确认未发送的输入按现有规则恢复。可能已经执行的轮次沿用原生回执和负责人核查，不自动重发命令 |
| 独立作业或定时等待 | 原 Worker 正常结束推理轮次，释放空闲引擎。停服期间作业可继续。恢复服务后读取已有回执，完成时只唤醒一次。手动暂停的任务要等到恢复才唤醒 |
| 外部命令已在跑 | 未登记的前台任务无法安全分离，先检查进程及产物。原生会话可以继续讨论，操作系统中的命令能否接续取决于该程序自身 |

### 暂停与停止实验（0.3.25）

长程计算优先使用独立后台作业。任务详情的「停止实验」单独提交 stopJob，绑定负责人会话、任务、版本、jobId 和人工确认。提交后展示等待停止确认。控制请求先落库，重启后继续核实主机启动标识、PID 和进程启动时刻，再由启动作业的监督进程处理。暂停期间仍采集进度，任务恢复先核实原作业。已有退出记录只唤醒原 Worker 验证结果。计算资源面板按同项目、同一执行轮次和进程身份展示进度、暂停及停止状态。

引擎已报告开始且仍在前台运行的命令，普通暂停会等待命令结束。不能把任意已运行的终端进程迁移到后台。参考 T3 Code 对轮次中断与后台终端停止的区分，借鉴 OpenMausBot 的定时等待和 Agentix 的有界恢复。BotMeld 自己维护跨重启作业凭据、任务归属和节点授权。升级工具只在维护检查放行后停止服务，无法核实的执行保留待查状态。

### 派工 Bot 的作业决策（0.4.7）

项目中负责该任务的 Bot 使用 `work_job status` 查询任务版本、作业 ID、监督范围、状态、进度、采集时间、检查点和可用操作。Worker 申请启动另一批次时，返回 `existing_job` 和现有作业，避免同时占用同一个任务的作业位置。对同一作业、同一版本合并通知。已安排复查或正在请求停止时沿用原决定。

负责人可以按情况选择以下操作。变更需携带当前任务版本、作业 ID 和幂等键。状态已变化时返回最新可见状态，供负责人重新判断。不同项目、其他任务的成员和未经授权的定时执行不能控制作业。

- `keep` 保持运行并取消待复查提醒，不能撤回已经提交的停止请求。
- `watch` 选择一项条件，达到累计完成数、观测到指定阶段，或等待 30 至 86400 秒。可用 `reviewNote` 记录本次要核实的证据，重新设置可替换条件和说明。Server 原样带回说明，不执行其中的内容。下一次符合条件的采集只提醒负责人一次。什么算保存点、如何验证以及是否停止均由 Bot 结合任务、脚本和产物决定。提醒跨重启保存，按原作业和任务版本生效，任务先结束时走正常结果流程。采集可能错过短暂阶段，已完成数也无法证明结果已落盘。
- `stop` 只请求停止指定受管作业，可以附上 600 字以内的后续核实要求。收到请求后仍需等待监督进程确认退出。身份不符、断线或读数未知时保留现场。本机作业的退出不能证明另行启动的远端程序已停止。Worker 恢复后须核实产物及独立进程。后续要求不额外授予脚本权限，也不会重放上一个作业。

### 给项目 Worker 的接口

受管项目 Worker 使用 `work_job`。不开放给独立对话、原生直连或周期任务。每次启动或等待都需要当前任务的 `taskId`、已送达的 `version`、任务内唯一的稳定 `key` 和简短的 `next`。新要求到达时仍可继续补充。进入等待的判据是 `finishTurn`，Worker 收到后结束本轮，无需轮询或调用 `work_submit`。收到退出记录后核实实际成果，再按原流程提交和验收。

- `list`、`status` 返回获准使用的预设和当前作业摘要。单个任务同时只占一个等待位置。服务器最多保留 16 个待处理位置。
- `wait` 接受 30 至 86400 秒的一次性等待。可带 `boardAfter` 使用上次读取项目共享板的游标，项目有新有效帖子时提前唤醒。等待已由 Server 计时，无需持续占用模型。
- `start` 可选择固定的 `profileId` 或本地 `command`，两者互斥。已有项目命令授权的常规命令沿用原规则。没有预设或长期授权时，符合以下条件的项目脚本可申请一次启动。单次前台授权不能复用。
- 作业先登记再启动。稳定键去重，同一目录下的作业标识只允许首次启动。断线后仅查询状态。SSH 暂时不可用、启动回执缺失、主机重启或 PID 与启动时刻不匹配时显示待核实并退避，禁止盲目再启动。恢复时校验任务、执行者、负责人、执行编号、项目范围及有效状态，记录和唤醒在同一事务完成。
- 暂停 Worker 时已登记的独立作业继续运行。取消任务会请求监督进程结束其自己启动的进程组。断线期间请求可能延迟生效。取消不删除产物，服务器不会远程按裸 PID 杀进程。正常退出也不代表实验已通过验收。

### 由派工 Bot 处理 Worker 权限申请

1. 查询 `work_job status`。若提供 `localScript`，可用 `start` 加 `command` 提交一个项目内的 Python 或 Node 脚本，例如 `python3 报告/核对.py`。只接受可核验的单个普通文件，大小不超过 2 MiB，不支持额外参数、内联代码或 shell 拼接。脚本以服务器账号运行。权限和摘要检查不能隔离脚本依赖或保证代码安全。
2. 自动审批模式下，Server 核对派工人、项目、任务版本、执行轮次、写入和网络设置。开启项目高信任代批或个人全部权限的派工 Bot 可判断这一次启动。检测到明显危险操作时转人工。对[已登记远程目录](native-harness.md)的读写申请也使用同一审批通道。
3. 派工 Bot 通过 `work_control` 选择 `approve_command`、`deny_command` 或 `ask_user`。补充要求或共享板留言不会授予权限。作业在批准后重新核对脚本摘要及权限，再按稳定键登记。监督进程启动前复查摘要。实际进度看作业回执，批准不会授予长期权限。
4. 负责人未能决定时，原委托对话接手同一请求。BotMeld 目录或作业申请到期后，拒绝这一调用并让 Worker 继续汇报，不中断整个轮次。引擎自己的原生审批仍遵循原有的中断和核对规则。

`board_post` 的 `notification.status` 区分无人接收（`no_recipients`）、仅记录（`recorded_only`）和已排队唤醒（`wake_queued`）。正文写名字不会通知成员，定向通知要使用 `mentions` 中的成员 ID。回执只列出明确提及的成员，唤醒排队不代表已经阅读或批准。

路由主参考 OpenMausBot 的 `server/host/question-routing.ts`。借鉴 T3 Code 的 `DelegatedTaskQuestionReactor` 按请求唤醒和 Agentix 的 `swarmd/src/board.ts` 投递反馈。三者没有直接提供这套项目脚本、SSH 目录和撤权核验，因此沿用 BotMeld 的请求记录、任务分派与审批卡。

### 项目脚本授权

项目的远程工作目录按项目和 SSH 节点登记。同一节点可供多个项目使用。先在[监控详情](monitoring.md)为该项目开启远程访问。所有项目默认可查看 GPU 采样，查看不会授予启动权限。只为可信且允许执行代码的项目开放作业功能。

- 管理端按项目和节点开启「Bot 自助登记」。每个项目在一个节点上有一个共享工作目录。项目 Bot 先调用 `remote_files` 的 `catalog`，从 `registrations` 取出目标的 `nodeId` 和 `revision`，再调用 `remote_register`。无需逐次审批。Bot 不传入 SSH 地址、账号、密钥或项目 ID。
- Global Bot 在已启用的 SSH 节点上默认可以自助登记，使用相同的目录和作业工具。每个 Global Bot 在每个节点上有一个独立绑定，不继承项目目录。它可以派自己的 Worker 执行远程实验，跟踪并停止自己的受管作业。Worker 只能启动派工时指定的远程实验。
- 新增或改绑使用 `action=set`（默认），传入 `nodeId` 和 `path`，例如 `~/Lab/Study`。改绑须附最新 `revision`。目录必须已经存在于 SSH 账号主目录下。Server 只读探测目录，检查归属、路径和符号链接，拒绝和同一 SSH 别名下其他项目或 Global Bot 已登记的目录相同或互相包含的路径。
- 解绑使用 `action=unbind`，传入 `nodeId` 和最新 `revision`，省略 `path`。解绑只移除当前绑定，无需连接 SSH，不删除任何目录或文件，也不停止运行中的作业。重复解绑返回 `already_unbound`。即使原来有配置文件默认值，也会保持未绑定，直到重新登记或移除整个监控配置。
- 可继续用环境变量 `BOTMELD_JOB_NODES_FILE` 指向工作区外的私有 JSON 数组文件（0600）。每项包含 `projectId`、`nodeId`、`host` 和 `root`。节点应为已启用的 SSH GPU 监控，主机名与监控的 SSH 别名一致，路径相对远端用户主目录。
- 自助登记保存在监控配置中，优先于同项目同节点的文件默认值。变更即时生效，无需重启。重复登记同一路径保持不变。更换已有目录需使用最新版本，冲突后先刷新目录并核对其他成员的变更。旧目录的授权和未启动作业不会转移到新目录，原有只读限制继续约束对应路径。已启动作业仍按原作业标识跟踪。

派工 Bot 在 work_list 的 computeNodes 选择节点。work_delegate 或 work_assign 的 experiment 接受 nodeId、相对项目根的 script（.py 或 .sh）、可选 cwd、args 与项目内 python 解释器路径。Worker 查询 work_job status，再用 start 和 delegated=true 一次性启动，不能改脚本、参数或切换节点。登记与启动之间重新核对授权版本。参数按原样传入，不经 shell 展开。作业脚本和依赖本身在远端账号下运行，请保护它们，参数中不要放凭据。网络中断时保留标识，不从头运行脚本。更换远程脚本或参数请发起新委派。

确认上一批已结束后，如需重跑同一项目脚本、作业预设或受委派的远程实验，用新操作键提交。派工 Bot 依据上次结果、保存进度和独立远端进程决定，无法代批时交给管理设备。批准仅覆盖这次启动，重复提交同一批准不会重复运行。任务、授权或可核验的脚本内容变化后需重新确认。尚未退出时返回现有作业信息。保存点含义和切换时机由派工 Bot 判断。

引擎明确提供单次决定时，可对额外联网、明确的其他工作目录或具体文件的额外目录申请单次复核。扩大范围不会继承项目或任务的免审许可。无法明确目标、权限组合或执行方式时反馈具体原因，不承诺引擎无法兑现的批准。

### 运维配置

在工作区外放置仅服务账户或管理员可修改的私有 JSON 文件，建议权限 0600。通过 `BOTMELD_JOBS_FILE` 指定绝对路径。每项预设直接授予指定项目固定程序和参数的执行能力，只配置可信脚本，保护脚本及其依赖。请勿把密码、密钥、敏感参数或真实主机配置写到仓库。

```json
[
  {
    "id": "evaluate",
    "name": "运行固定评测",
    "projectId": "example",
    "host": "research-node",
    "cwd": "/srv/research/example",
    "argv": ["/usr/bin/python3", "/opt/research/evaluate.py"]
  }
]
```

`host` 使用 `local` 或已校验主机密钥的 OpenSSH 别名。节点需要 Linux、Python 3 和可写的私有状态目录。通过标准输入发送固定的监督程序。服务运行在 systemd 服务组时，本地启动还需要可用的用户 scope。计算节点需允许非交互登录结束后继续执行作业。每个作业只启动一个短期监督进程，无需部署常驻服务。进度文件由子进程从环境变量 `BOTMELD_PROGRESS_FILE` 取得，写入小于 1 KiB 的 JSON，可包含 `completed`、`total` 和 `phase`。阶段接受 `waiting`、`initializing`、`computing` 和 `transition`。任务自报的阶段与实际 GPU 采样分别展示。

作业宿主在 `~/.local/state/botmeld-jobs` 下保留状态、进度和最多 1 MiB 的合并输出。原始日志不会自动传回客户端或模型。作业目录不要在执行中清理。监控与命令授权分开设置，关联方式见[计算资源](monitoring.md#项目计算资源)。

### 设计依据与验证

远程目录登记主要参考 T3 Code 的 `machine-switch-reads-workspace-default.e2e.ts`，同一项目在不同机器上分别选择目录。Agentix 的 `swarmd/src/board.ts` 将机器和目录记录在 Agent 上，Global Bot 的独立绑定主要参考这一点。OpenMausBot 的 `SshHostCombobox.tsx` 提供已知主机选择，也允许自由输入地址。BotMeld 沿用已有 SSH 别名，目录由同项目共享。所查代码未见可直接复用的项目与节点双重授权。自助登记和并发测试见 `server/test/remote-files.test.ts`，管理端联动测试见 `clients/test/flows.e2e.ts`。

主要参考 T3 Code 的 `ProviderRuntimeRecoveryService.ts` 和 `ScheduledTaskService.ts` 对未确认停止与执行结果的区分。Agentix 的 `swarmd/src/board.ts` 和 `runner/runner.py` 提供了主动停止、恢复上限和排队去重的参考。OpenMausBot 的 `server/runtime-coordinator.ts` 有等待与继续处理的先例。共享界面参考 Matrix Rust SDK 的 `sync_service.rs`，从同一份服务端状态恢复展示。沿用 BotMeld 的 SQLite 任务账本、审批、回执、共享板和派工机制。不同节点的进程身份校验、落盘作业回执和升级检查需要单独实现。

回归测试位于 `server/test/resumable.test.ts`、`server/test/recovery.test.ts` 和 `clients/test/flows.e2e.ts`。扩展阅读包括[追加要求与引擎回执](engine-steering.md)、[引擎用量](engine-usage.md)和[升级已有服务](../server/README.md#升级已有服务)。

### 委派任务使用已有目录授权

同项目内，原委派方可以对已分配的任务共享目录。接单 Bot 也可以用 `remote_files` 的 `request_share`，提供原任务 ID、节点、绝对目录和只读模式。Server 核对原委派 Bot 当前可转授的授权、节点和目录身份、执行者与本次分配。符合条件时直接让该 Worker 使用，无需唤醒委派方或再次请用户确认。缺少授权时返回缺项。撤销、重新分配或变更目录后须重新核实，其他 Worker 不继承。补充说明不会自动重放已中断的命令。
