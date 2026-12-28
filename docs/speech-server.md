# 实时听写服务

听写默认关闭。客户端或服务端使用火山引擎的[新版实时语音识别接口](https://docs.volcengine.com/docs/doubao-voice/real-time-speech-recognition?lang=zh)。启用前请核对自己的服务授权、收费和数据处理约定。配置成功仅表示凭据已保存。测试认证和开始听写都会联系服务商，可能产生费用。

请按[新版控制台说明](https://docs.volcengine.com/docs/doubao-voice/quick-start-new-console?lang=zh)在豆包语音的「开通管理」检查实时识别，从「概览 → API 接入」获取 API Key。启用并保存后，重新打开「豆包流式语音识别」，点击「测试已保存的密钥」。客户端通过配对连接等到服务商确认创建会话就取消，不开启麦克风，也不发送热词。认证通过后，实际听写仍需设备授权和可用额度。若收到 401，核对填入的完整密钥及产品来源，勿填写 Key ID，勿将密钥发给其他人。

## 每台设备选择转写方式

0.6.42 起，Windows、Android 和 iOS 在「语音输入」中分别保存选择。三种方式都使用豆包云端识别，音频由当前设备采集。开启本机听写后，进入会话时预取配置，麦克风仍需用户主动触发。

| 方式 | 默认与范围 | 数据路径 |
|---|---|---|
| 配置 / 同步 Server 密钥（直连） | 连接支持同步的 Server 时，管理设备、最高权限设备默认选中 | 原生进程按版本同步有效的豆包语音 API Key，音频和热词直接发往豆包 |
| 使用本机密钥（直连） | 所有设备均可选 | 密钥与本机配对凭据一起加密保管，解绑时移除，音频和热词直接发往豆包 |
| 使用 Server 密钥（转发） | 普通设备及连接旧版 Server 时默认选中 | Server 接收录音流并调用豆包，客户端无需取得密钥 |

首次同步与打开工作区仍需连接 Server。在已经打开的会话，Server 断线时只要豆包仍可达，已就绪的直连通道可继续听写或开始新的一段。断线期间的结果只写入原会话草稿，重连不会自动发送。直连失败保留已识别的文字，不重发录音。切换为转发或同步时可选择删除本机密钥。Server 的认证测试、账单和并发上限只覆盖 Server 侧对应能力，不能据此判断本机密钥的可用性。

仅配对的管理或最高权限设备可用原生请求头 `X-BotMeld-Speech-Key: sync` 访问 `GET /v1/speech-key`。Server 校验当前设备权限和听写启用状态。首次授权同步绑定此配对的原生设备公钥（请求头 `X-BotMeld-Speech-Public`），后续拒绝替换。私钥由系统安全存储保护，丢失后需重新配对。首次绑定依赖现有认证和 HTTPS 或 SSH 传输。响应仅含配置版本 `revision` 和设备专属密文 `box`，禁止 HTTP 缓存。每次使用随机 AES-256-GCM 密钥，以 RSA-OAEP-SHA256 包装，绑定设备 ID 和配置版本。有效密钥可能来自管理员运行环境。同步不提供 IAM 凭据。普通状态查询、通用页面桥和事件流均不返回密钥。客户端在系统保护的配对记录中原样保存同步密文，与本机手填密钥分开。仅在直连鉴权时解密。普通断线保留副本，重连确认管理权限和配置版本后复用。获知降权、撤销、停用或切换其他方式后清除同步副本，已被提取的长期密钥仍需在服务商侧撤销或轮换。只为信任的设备授予管理权限。

## 语音连接排查

| 现象 | 如何判断和处理 |
| --- | --- |
| 聊天正常，同步密钥时提示“服务器没有这个接口” | 核对配对实例实际运行的 Server 版本。0.6.39 不支持密钥同步，0.6.42 支持。后者先检查[反向代理](../server/README.md#https-接入)是否透传两个原生请求头。缺少同步标记也会返回 404。不要因此清除配对 |
| 只能转发或使用本机密钥 | 核对本机身份、Server 是否已启用听写及配置密钥。普通设备不接收 Server 密钥。旧 Server 默认使用转发 |
| 同步成功但转发失败 | 检查带前缀的 `/v1/speech` WebSocket 升级、超时和 Server 到豆包的网络。消息事件使用另一条连接 |
| 转发可用但直连失败 | 检查本机到豆包的网络、麦克风权限和所选密钥。Server 端测试只能验证 Server 自己的访问 |

可先选「使用 Server 密钥（转发）」继续听写。代理修复后切回同步直连再试。首次同步需在线。真实转写可能产生费用，排查时不要收集密钥、配对码或录音。

## Windows 上开始听写

1. 使用 Server 密钥时，在「设置 → 语音输入 → 豆包流式语音识别」配置并启用服务。使用本机密钥时在「语音输入」选择本机直连并填入 API Key。没有密钥时可以先用键盘聊天，首次设置不用提供任何付费凭据。
2. 在「语音输入」允许此设备听写。默认在 BotMeld 前台按住 Ctrl+Shift+M 说话，松开结束。点快捷键可重新录入，例如 F8，退格可清除。也可改成按一次开始、再按一次结束。麦克风按钮可直接开关，右键进设置。
3. 识别中的文字会在当前选区实时更新。可以暂停或继续。Esc 取消并恢复，Enter 结束后留在草稿。断线或定稿失败时保留已显示的文字供核对。
4. 「定稿后自动发送」默认关闭。手动开启后，只有在空白私聊明确结束且收到完整定稿时生效。已有草稿、引用、附件、任务干预和共享板内容均留待确认。切换对话、失焦或失去连接不会自动发信。麦克风许可、按键和结束行为只作用于当前设备。

## 凭据和范围

- 只有已配对的管理设备能保存设置。服务器管理员也可在受保护的运行环境提供 `BOTMELD_DOUBAO_API_KEY`。环境值优先，客户端不能替换或清除它。移除环境配置前请检查此前保存在本机的凭据。
- 管理设备输入的密钥及服务器听写偏好写在私有状态目录下的 `speech.json`。文件为 0600，目录为 0700，保存时在同一目录原子替换。0.6.42 加载经验证的旧配置时会自动加密语音密钥，使用单独的 speech.key，与 IAM 凭据库相互独立。升级前先备份整个状态目录，恢复时须保留配套密钥。不能将密钥与配置一起暴露；转发与设备同步仍要求 Server 能解密。请将该目录排除在代码仓库、项目接入目录、公开文件服务和非受控备份之外。文件权限不能隔离同一系统账户下的进程。
- 在同一设置页的「火山引擎 · 语音包与余额」中可选配 [IAM 只读查询](monitoring.md#豆包语音时长包)。可以复用 Server 凭据或填写专用 Access Key ID 和 Secret Access Key。仅修改监控凭据不会中断听写。
- 常规凭据状态只返回是否配置、同步能力和凭据来源。音频、识别片段、密钥、热词不进入 BotMeld 事件日志。项目词与文件名开关由服务端按项目 ID 单独保存在 SQLite，只有设备显式查询该项目时才返回。服务商的数据留存政策需要另行核对。
- 使用前应向用户说明本轮音频与启用的热词会交给火山引擎。听写服务不读取聊天、历史消息、项目文件或长期记忆。接口不会自动发送消息。

## 协议

工作区返回 `speech: true` 表示此版服务器支持听写。服务状态和参数走 `POST /v1/speech`。状态字段为 `configured`、`enabled`、`source`（none、env、file）、`revision`、`manage`、`hotwords`、`delay`、`useHotwords`。带项目 ID 的查询另有 `projectWords` 和 `includeFilenames`。变更时带上最新修订号，多端冲突后先刷新。

| kind | 参数 |
| --- | --- |
| status | 可选 projectId |
| settings | revision、enabled、hotwords，可选 delay（medium 或 high）、useHotwords、projectId。设置密钥用 apiKey，清除用 clearKey 且关闭 enabled |
| project | revision、projectId、projectWords、includeFilenames |

转发模式下，音频单独使用 `/v1/speech` WebSocket。连接须在 Authorization 头携带配对设备的 Bearer 凭据。查询串、浏览器来源以及本地启动令牌均不可用。公网部署通过已认证的 TLS 反向代理转发 HTTP 和 WebSocket，并为音频会话留出足够的空闲超时时间。

1. 客户端发送 JSON 控制帧 `{"kind":"start"}`，可附 `projectHotwords`、`hotwords` 或 `useHotwords:false`。当全局开关启用时，以项目词、全局词、本轮额外词的优先级去重。每词最多 32 个字符，取前 32 个词，忽略大小写、全半角和多余空白。添加项目名、成员名和经用户允许的文件主名由客户端控制，不能传路径。遵循[热词与上下文指南](https://docs.volcengine.com/docs/doubao-voice/hotwords-and-context?lang=zh)，只用 keywords，不发送对话上下文。
2. 收到 `{"kind":"ready"}` 后按实时节奏上传 16 kHz、单声道、16 位小端有符号 PCM 二进制帧。推荐每帧 100 毫秒即 3200 字节。尾帧可短，单帧非空、偶数字节且不超过 6400 字节。服务端等上游 session.created 后才允许上传。
3. 上游使用 seed-asr-realtime-2.0，自动分句阈值 800 毫秒。按 item_id 更新临时句子并去重定稿。发给客户端的 `{"kind":"partial","text":"…"}` 是本轮完整暂存文字，每次整体替换。原生定稿直接使用，无二次模型改写。
4. 完成时发 `{"kind":"finish"}`，Server 发送 session.close，收齐尾句并等 session.closed 后返回 `{"kind":"final","text":"…"}`。取消发 `{"kind":"cancel"}`。暂停和继续使用 `pause`、`resume` 控制帧，暂停时客户端停采，服务端暂缓检查音频空闲时间，整轮时限仍然有效。服务中断、撤权、轮换密钥、关闭服务会停止上游会话。一般热词或精度调整从下次开始生效。
5. 错误帧只带 kind 为 error 和稳定的 error 代码。speech_auth 表示凭据或授权异常，speech_busy 表示并发占用，speech_device_limit 表示本机短时间重复建连，speech_audio_rate 表示音频发送过快，speech_provider_limited 和 speech_provider_busy 分别表示上游限流和繁忙。旧版 Server 返回的 speech_rate_limited 不足以区分这些原因。speech_incomplete 和 speech_timeout 表示本次没有完整定稿。保留已显示的草稿供用户校对，不得把未确认的片段当作最终结果自动发送。

每设备一路，全服务最多三路。正常听写不设每分钟连接次数上限。单设备滚动五秒内已有十次启动时，拒绝新的异常重连，不排队、不延迟已经接通的听写。开场控制帧限时五秒，上游建连限时十秒。连续十五秒无音频或结束后十五秒没有定稿时终止。每轮最多五分钟，另限制帧率、音频速率及积压量。移动端按正常录音节奏直接发送。若建连期间已录入一批音频，按每帧实际时长控制补发节奏，允许约 300 毫秒的提前量，结束请求排在剩余音频后。取消时舍弃未发出的帧。音频不经过聊天重放和离线队列。

## 选择与验证

参考 [T3 Code](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/speech/SpeechService.ts#L894-L928) 的词表合并与独立处理阶段。其本机模型加载器不适用本服务。参考 [Agentix](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/app/Swarm/Web/composer.js#L2854) 的完成与取消，以及 [OpenMausBot](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/lib/use-composer-dictation.ts) 的草稿会话隔离。三个固定版本均未确认有可直接复用的此版豆包适配器。

在 server 目录运行 `node --test test/speech.test.ts`。测试以真实设备协议和回环 WebSocket 模拟上游，覆盖权限、撤权、私有文件、词表、流式更新、尾句、异常与并发。测试不调用付费服务，不能证明真实账号可用、收音质量、延迟或口语整理效果。

在 clients 目录先执行 `npm run build`，再执行 `node --test test/voice.test.ts test/voice.e2e.ts`。桌面回归需要图形环境。使用 Chromium 虚拟麦克风和隔离的模拟上游验证快捷键、流式选区、暂停、取消、自动发送和失败保留草稿。
