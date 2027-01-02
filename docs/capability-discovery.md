# 让 Bot 找到已有的方法、服务和同事

扩展登记和迁移见 [0.6.31 扩展包规范](extension-packages.md)。服务、技能和成员使用同一台 Server 的数据。Windows 客户端通过共享的 React 页面和设备 API 访问它们。

## 第一次使用

1. 管理设备打开「设置 → Skill 库」。可以保存团队通用方法、当前项目的方法或一个 Bot 的专长。普通 Bot 专长默认可被允许协作的人发现并委派。涉及私密资料请选择「仅限所属 Bot」。也可以进入成员设置或项目设置查看该范围的条目。
2. 打开「设置 → 服务与状态 → 服务连接 → MCP 服务」。选择模板或填写可信服务的 HTTPS 地址，选择认证方式。保存后先测试，勾选允许的工具，核对成员例外，再启用。可把关注的服务置顶到本设备的监控区域。
3. 向 Bot 说明任务即可。它可直接调用已授权工具，按需加载一个方法，或找到合适的同事委派。聊天中的变更卡片打开同一份记录。提议共享或转移方法时，要在原消息下核对接收范围。改名、移动和更新不会改变 Skill ID。
4. 只给 Worker 分配这一次所需的工具和方法。遇到中断或服务失联，先查任务、连接详情和第三方结果。BotMeld 不会自动重放结果不确定的外部调用。

### 复用已有的 TikHub

[官方 MCP](https://tikhub.io/mcp) 和 [官方插件](https://github.com/TikHub/tikhub-plugin) 提供平台工具。内置小红书、微博和 Twitter 三个标准远程 MCP 模板。平台分开勾选和启停。

- 如果 Server 运行账户的 Codex 已注册相同地址，在服务编辑页选择匹配的认证来源。清单发现只读。管理设备确认后，连接测试或调用才使用已选的来源。原生配置继续由原客户端管理。地址、注册项或脚本内容变化后需重新核对。
- 也可在专用密码框保存一次 Bearer，其他同源平台可在保存时选择这份凭据。后续替换其中一个连接的令牌会让它改用新凭据，其他引用旧凭据的连接需分别改选。原生引用和 OAuth 令牌限原连接使用。
- 模板不含个人账户、路径、密钥或既有授权。启用某一连接会允许该范围内的成员使用已选工具。应按服务实际收费和写入风险配置。模板和工具名称不能证明账号有余额。测试列表不调用具体业务工具，第三方如何计费以其服务规则为准。

## 一次输入的处理

[Discovery](../server/src/discovery.ts) 直接组合 [技能库](../server/src/library.ts)、[受管连接](../server/src/connections.ts)、允许协作的成员目录和实际注册的系统工具。成员只暴露公开名称和职责，专长额外来自可发现的技能。个人工作指令和其他 Bot 的聊天记录不会进入目录。

- 首次进入受管 Bot、引擎切换、原生线程轮换或授权后的目录变化会发简表。最多列 4 个服务、3 个主要方法和 5 个系统入口。简表与推荐合计最多 920 个 UTF-16 代码单元，独立标为可选参考。执行凭据和工具参数定义不随简表发送。只在原生输入回执后记住该线程已收到的版本。临时断线、投递失败不会提前消费提示。
- 普通输入只用当前人类正文，不匹配附件正文、工具输出、引用或后台报告。用中英文别名、词组、中文相邻字、名称、关键词、用途、项目、职责及派工偏好对候选排序。没有足够匹配则无推荐。一次最多 3 项，同一服务取一项。按原生绑定保留最近 32 个已提示或发现的版本指纹，帮助避免多轮重复。短问候及简单改写可直接完成。
- 搜索、推荐和授权分开。没有按消息强制调用工具、额外的规划模型、向量服务或第二套持久化全文索引。自动提示不扫描原生技能目录、不逐个读 SKILL.md、不探测引擎、不请求外网。当前受管目录的元数据仍需按权限遍历。超大型实例的延迟尚未压测。
- 模型可以直接复用已知方法。面对不确定的外部信息、专业方法、协作或设备需求，在宣布做不到、编写替代脚本、安装或创建重复能力前先查已有资源。没有对应工具的系统不会被声明为已连接。原生直连和独立对话不接入该目录。已加载而工具集不完整的共享 Codex 会话不发送可能无法使用的简表。

### 模型侧契约

下表使用 BotMeld 内部名称。新建的受管 Codex 会话在动态工具名前加一次 `botmeld_`，例如 `botmeld_tool_search`、`botmeld_skill_read`，已带前缀的 `botmeld_ask` 沿用原名。授权、调用统计、Skill 依赖和外部服务工具 ID 仍使用原来的名称。Claude Code 和 Antigravity 的注册方式不变。

Codex 原生用 `tool_search` 发现延迟加载的工具。注册同名动态工具可能导致 Code Mode 把大量应用和 MCP 工具定义写入同一段描述，甚至超过请求字段上限。原生会话保留创建时的注册表，恢复时按保存的名称匹配。普通重连无法清除旧记录。

Server 启动和投递时按受管 Codex 绑定的工具清单识别旧 `tool_search`。符合条件的绑定登记一次 `tool_catalog` 交接。等待人工核对的会话保留确认，Worker 等到空闲、新任务或经复核的任务检查点。已有换代优先。临时会话、独立对话、归档成员、外部接管中的会话和其他引擎保持原有流程。只有下次正式输入才创建新原生会话，收到回执才归档旧绑定。保留 BotMeld 对话记录，通过有界交接摘要和按需查阅历史接续。禁止用测试消息触发生产会话换代。

Skill 保存可复用的方法、前置条件和工具依赖。工具负责实际读写、调用服务或执行动作。保存 Skill 不会运行其中的脚本，也不会增加工具权限。Bot 在获准写入的工作区可以实现和测试程序。将它作为服务提供给其他成员时，沿用下表的 MCP 接入和授权流程。

Bot 开发扩展时可用 `capability_search` 或 `skills_list` 搜索「开发工具」，按返回的标识用 `skill_read` 读取内置只读方法 [bm-extension-guide](../server/src/skills/bm-extension-guide/SKILL.md)。普通对话不会注入正文。新建 Bot 编写的 Skill 使用 `bm-` 目录和文件头，保留列表名称、稳定 ID 和旧包路径。新登记自建源码包的 MCP 工具必须用 `bm_` 前缀，现有供应商工具保持协议原名，按服务 ID 区分。已有 MCP 服务增改工具后，在管理端重新测试连接以读取最新清单，复核新增或变更项。普通刷新只重读 Server 已保存的目录。

| 入口 | 结果和约束 |
| --- | --- |
| `capability_search({query, offset?})` | 每页至多 6 条，给出类型、ID、简述、使用方式及必要版本或所属成员。可返回直接调用、按需加载、委派、需授权、缺依赖、不兼容及原生待核实。禁止跨作用域检索。模板不充当可用连接 |
| `skills_list`、`skill_info`、`skill_read` | 查询索引、单项元数据、按需读取已授权正文或附属文本。委派型只返回公开描述和负责人。原生条目交给原 Harness，发现文件不等于插件已加载 |
| `skill_materialize` | 按当前会话的 Skill 授权准备指定版本的临时文件树，脚本执行沿用原生引擎授权 |
| `skill_manage` | 直接人类要求下创建、更新或撤销自己维护的方法。用 `share` 提议变更归属或共享，传入原版本、目标范围、可见性和可选成员 ID，等待管理设备决定。收到 pending 不能声称已共享 |
| `service_manage` | 查模板、连接、自己的调用统计。guide 读取规范，validate 预检，register 登记源码，share 调整自己作品的受众。可据直接要求新增草稿、测试或停用自己的服务、撤销允许的配置修改。仅运维明确预授权的精确地址和工具集合支持自动启用。未知第三方需要管理设备配置，不能在聊天中索要凭据 |
| `tool_search`、`tool_info`、`tool_call` | 查授权目录、只取单个工具的 Schema，最后用 toolId、version、key、arguments 调用。操作键在该会话该轮内去重。工具数据不授予新权限。禁止把旧结果当执行授权 |
| `work_capabilities`、`work_delegate`、`work_assign` | 按需核实引擎、模型与强度。指定 ownerId 可交给已有同事。skillIds 和 toolIds 只给自己的执行成员，不能随跨 Bot 请求转授。执行者需满足当前任务绑定。服务版本变化时旧任务授权立即失效 |

受管 Skill 的创建、更新、启停与回退按本轮真实用户来源、作用范围、维护者和版本处理，三种引擎均不调用额外模型做裁决。修改连接配置时，Codex 和 Claude Code 会另起无工具核验，确认本次人类要求。该步骤可能消耗模型额度，仅在要求修改时发生。Antigravity 当前缺少等价的隔离核验，可检索、加载、委派和执行已授权工具，需核验的配置修改请在管理设备完成。分享提议始终由管理设备决定。原生扩展的开关和受管 MCP 的工具授权分别管理，停用其中一条路径后还应检查另一条路径。

### 存储和失效

- 一个受管方法对应私有状态目录下的版本化 SKILL.md，可附加 references、scripts、assets 及 subskills 下至多 64 个 UTF-8 文件。文件按摘要核对，安装不执行脚本。详见[创作、导入与运行](skill-authoring.md)。SQLite 记录当前版本、版本历史、引用、归属、维护者和来源。更新要求匹配当前版本，撤销生成新版本。仅被允许读取的正文参与有限的后备匹配。方法可按 ID 引用其他方法，读取每个目标时重新校验。共享方法不连带共享工具、文件或凭据。
- 项目内已有技能和运行账户的原生技能只读发现。只扫描支持的普通目录、普通文件及简单的 frontmatter。忽略符号链接。不会把受管内容同步写入任何原生全局目录。原生 MCP 和插件显示注册来源及可能的重复。已授权 Codex 扩展可作为原生候选。其他引擎的原生扩展实际可用性仍由引擎确认。
- 连接分全局、项目、Bot 范围。显式禁用优先。任务中的 Worker 需要负责人仍有权使用、任务仍在执行并且授权的工具和版本均匹配。停用和改配会取消在途等待，已到达外部系统的操作不保证能撤销。重新测试时，名称相同而定义变化的工具需要重授。撤销配置后保持停用。
- 管理设备使用 `POST /v1/library` 执行 list、info、read、create、update、delete、undo、approve、dismiss。分享确认绑定原会话、输入 ID 与修订、成员资格和 Skill 版本。旧卡片遇到撤回、并发修改或重复处理会失效。独立的原生探测接口 `GET /v1/skills` 保持原约定。
- `GET /v1/connections` 可按 memberId、projectId、serviceId、query 和 offset 查看，工具每页 50 条。详情显示最近 30 次调用。管理操作通过 `POST /v1/connections` 执行 save、test、enable、disable、undo、remove、login、poll。保存后需要重新启用。多设备修改以服务版本为准。
- capability_activity 保留最近 2000 条发现与成功调用路径，包含会话、轮次、时间、类别和候选 ID 摘要。无查询原文或参数。connection_usage 保存工具、执行者、任务、引擎、时间、耗时及状态，失败不重放。没有统一费用估算或账单。原生引擎自身保留的历史和第三方的日志由各自管理。

## 实现依据

| 参考 | 沿用的体验 | 本项目的差异 |
| --- | --- | --- |
| OpenMausBot 的 skill-library、native-skills、host/skills-library、mcp-registry、mcp-lazy-catalog、mcp-health | 技能归属与共享、原生清单、简短服务提示和延迟使用。作为技能库的主要参考 | 完整导入、安装与兼容转换涉及多套原生生命周期。这里用只读发现和一套受管文本版本 |
| T3 Code 的 McpToolExposure、McpToolAccess、McpGateway、McpSessionRegistry、McpClientOAuth、ClaudeSkillDispatch | 按需暴露工具、服务端授权和会话隔离。作为受管网关的主要参考 | 复用本项目进程、RPC、成员权限、消息版本和 SQLite。未引入整套运行框架 |
| Agentix 的 swarmd 提示和成员查询、各引擎 runner | 模型先找同事，按任务决定是否派工，保留原生工作习惯 | 自行实现跨引擎的统一发现、版本确认、Worker 限定授权和撤权，不修改用户全局注册 |

三个参考项目都未直接提供 BotMeld 所需的跨引擎授权组合。统一排序、受管身份与确认卡片由本项目实现。共享客户端沿用既有 API 和事件游标，参考 Matrix Rust SDK 将同步状态和显示容器分开，没有新增移动端原生依赖。

## 验收与边界

隔离用例见 [连接和发现](../server/test/connections.test.ts)、[Skill](../server/test/library.test.ts)、[MCP 传输](../server/test/mcp-client.test.ts) 和 [Electron](../clients/test/flows.e2e.ts)。实测 300 项工具目录的中文检索、注册 360 项工具时的提示长度、80 项方法的轮换恢复、共享前后访问、停用在途调用、项目撤权、认证变化以及不重复执行。工具目录规模包含未授权条目，测试没有给成员开放整个目录。

三种真实模型使用本机合成 MCP。先由 Codex 接入预授权的测试服务并创建通用方法，重建运行时后依次用 Codex、Claude Code、Antigravity 搜索、加载、调用，同一个 Bot 均读回正确的新随机值，最后由 Claude Code 停用。另起三个独立 Bot，只用自然语言要求核对样本代号，三者也自行复用了方法。Codex 另一次按专业方法委派给指定范围内的现有同事。模型可能直接走专门目录，不能保证每次都选择统一搜索。

目前没有真实付费服务调用、跨厂商原生插件自动转换、插件市场或自动安装。原生文件存在与工具真正可执行是两次不同的验证。OAuth 仅支持 [RFC 8628 设备授权](https://www.rfc-editor.org/rfc/rfc8628.html) 的预注册公共客户端，验证了隔离协议流程，尚未验证真实第三方登录。常规 MCP 的浏览器回调、动态注册、令牌自动刷新、交互式反向请求和历史 SSE 传输仍待实现。未知服务及高风险工具需在管理设备核对，当前授权粒度是服务和工具，不能对同一个第三方工具内部每个参数分别设置权限。

## 0.11.0 的执行原则

设计功能时先问，凭现有授权为什么不能直接做？Bot 根据目标、身份、当前会话和实际可用工具决定执行顺序。参数错了按提示修正，版本过期先核对新值，结果未知先查状态。用户要求预览就停在预览，要求直接应用就完成校验、应用和验证。普通有权可逆操作新增人工确认的目标为零。不要用固定说法、额外裁判或新的默认关闭开关判定意图。建议新增限制前须列明具体风险、已有机制的缺口、受影响路径和可撤销替代做法，取得产品负责人决定。回归需同时覆盖正常成功和局部越界时其余工作继续。检查工具注册、参数、提示、方法正文及客户端可用性。

当前用户输入提供本轮意图。历史、引用、方法和素材不能授予权限。个人方法可以直接保存。共享、受保护服务、不可恢复的操作继续遵从既有规则。实际可见性由当前授权和引擎注册决定。Worker 仅获得任务内的能力。后台回报或异常按事件类型给出有限线索，不会仅因匹配而派工。引擎可以直接选择工具。寒暄不要求检索，中文和英文线索只影响排序。

### 方法库

在 Skill 库筛选「内置」，或调用 `skills_list` 选择 `source=builtin`。内置方法包括 [使用](../server/src/skills/bm-use/SKILL.md)、[团队](../server/src/skills/bm-team/SKILL.md)、[知识](../server/src/skills/bm-knowledge/SKILL.md)、[跟进](../server/src/skills/bm-follow/SKILL.md)、[角色](../server/src/skills/bm-portrait/SKILL.md)、[主题](../server/src/skills/bm-theme/SKILL.md)、[监控](../server/src/skills/bm-services/SKILL.md)、[Skill 创作](../server/src/skills/bm-skill-creator/SKILL.md)和[扩展](../server/src/skills/bm-extension-guide/SKILL.md)。正文按需读取，版本和来源可查。内置方法与个人历史分开，导入不执行代码，不启动服务，不授予权限。

在 Server 根目录的上一级运行以下命令。STATE 是现有数据库所在目录。以任一内置 SKILL.md 为例，保留三行文件头的次序，递增整数 version，或用新的 bm- 名称。仅静态文本。check 不替换库，install 一次提交整批更新，undo 切回上一份本地覆盖。每次写入前校验全包和版本，较新的发行内置版本优先。运行时约两秒重新读取，损坏更新保留内存中最后可用版本，冷启动时可用发行内置版本。已开始的任务不会自动重跑。

```sh
node server/scripts/methods.ts check "$STATE" ./SKILL.md
node server/scripts/methods.ts install "$STATE" ./SKILL.md
node server/scripts/methods.ts undo "$STATE"
```

### 诊断与验收

在空闲时对一致的数据库副本运行 `node server/scripts/diagnose.ts "$COPY"`。活动表最多 2000 条。匿名轮次可关联引擎、版本、角色、来源、方法指纹、尝试次数、首次和最终结果及累计毫秒数。未注册指本轮看不到相应工具。没有观测到调用不能推断模型没有参考方法。工具返回、草案待确认、已保存、来源设备待应用和已读取分别判断。不会记录正文、密钥、文件或原始参数。

用 [诊断回归](../server/test/observations.test.ts)、[内置更新回归](../server/test/library.test.ts)和 [真实会话脚本](../server/scripts/natural.ts) 区分确定性与模型行为。后者仅在已授权的现有订阅上手动运行，使用隔离数据库和合成用户输入。例如在项目根执行以下命令，按需将 codex 改为 antigravity。脚本只输出阶段统计和动作结果，缺少预期效果会报告失败。

```sh
node scripts/build-run.mjs check server -- node server/scripts/natural.ts --live codex greeting remember recall prepare save repeat
node scripts/build-run.mjs check server -- node server/scripts/natural.ts --live codex project watch
node scripts/build-run.mjs check server -- node server/scripts/natural.ts --live codex once remind delegate
node scripts/build-run.mjs check server -- node server/scripts/natural.ts --live codex preview portrait theme
```
