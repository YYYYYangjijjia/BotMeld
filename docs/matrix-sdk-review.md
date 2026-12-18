# Matrix Rust SDK · 三端共享代码审查

2026-12-16 · [返回产品速览](../README.md) · [部署与配对](connection.md)

**结论。值得借鉴的是三端共用一套同步规则。** Matrix 的 Swift 和 Kotlin 用同一份 Rust 实现处理列表、消息和断线恢复。BotMeld 可以沿用这种分层。上游没有现成的 WinUI 客户端绑定，且核心同步代码依赖 Matrix 服务端语义。建议先独立验证 Rust + UniFFI，在 BotMeld 里保留自己的协议和业务模型。

## 从源码看，什么能留下

| 模块与源码 | 上游做法 | BotMeld 取舍 |
|---|---|---|
| [分层](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/ARCHITECTURE.md)与 [FFI 依赖](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/bindings/matrix-sdk-ffi/Cargo.toml) | FFI 暴露高级接口，UI 层维护可观察数据，下层处理网络、房间及存储 | **参考架构**。三端只需订阅会话、发送命令和观察结果。首版一个 Rust 库即可，按模块区分职责 |
| [分块读取](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/bindings/matrix-sdk-ffi/src/chunk_iterator.rs#L15-L80) | `ChunkIterator<T>` 只用标准库，把已加载的数据分批移出 | **可单文件抽取**。适合小型结果集跨语言交付。每次切分会移动剩余元素，批量为零也不会前进。长历史应按游标向服务端分页 |
| [定长队列](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk-common/src/ring_buffer.rs#L15-L100) | `RingBuffer<T>` 用标准库和 Serde，附容量和序列化测试 | **可单文件抽取**。仅当需要序列化最近事件时考虑。简单窗口用标准库即可，不能用会淘汰旧项的队列充当永久去重记录 |
| [Kotlin 构建](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/xtask/src/kotlin.rs#L74)、[Swift 构建](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/xtask/src/swift.rs#L89) | 构建工具生成语言绑定，分别打包 | **直接采用独立工具 UniFFI，改写构建流程**。上游脚本绑定了自身的包名、特性和产物布局 |
| [Timeline.add_listener](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/bindings/matrix-sdk-ffi/src/timeline/mod.rs#L339-L361) | 一次订阅拿到初始列表和更新流，先发 Reset 再批量发增量，避免增量抢在初始数据前到达 | **优先移植行为**。进入 B 会话先看到当前记录，再收到输出增量。按消息 ID 更新同一条，避免每个字都跨语言刷新整个列表 |
| [TaskHandle](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/bindings/matrix-sdk-ffi/src/task_handle.rs#L15-L53) | 取消或释放句柄时中止本地异步任务。依赖上游执行器和导出宏 | **适配**。离开会话只取消该界面的监听。停止远端 Worker 是另一条显式命令 |
| [发送队列](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk/src/send_queue/mod.rs#L609-L654)、[重建任务](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk/src/send_queue/mod.rs#L224-L249) | 事件带事务 ID 入队，通知后台发送，启动时可恢复仍有待发请求的房间 | **自写**。普通消息可持久化重发。审批、停止和派工先按命令 ID 查回执和任务版本，避免重试触发过期动作 |
| [同步状态](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk-ui/src/sync_service.rs#L65-L96)、[Sliding Sync](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk/src/sliding_sync/mod.rs#L602-L623) | 可选离线模式会探测服务器再恢复。底层使用 Matrix 同步请求 | **自写**。BotMeld 采用 HTTPS 请求与 WSS 事件流的方案待验证。断网重试、凭据撤销和版本不兼容分别处理 |
| [SQLite 状态](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk-sqlite/src/state_store.rs#L1348-L1380) | 同步令牌和这一批状态变更在同一个事务保存 | **保留事务边界**。每台设备独立保存本地数据及游标。服务端管已读与审批结果，设备之间不共用同步进度 |
| [通知取回](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk-ui/src/notification_client.rs#L255-L269) | 先按事件定位，找不到时再请求附近上下文 | **借鉴交互**。点提醒后查询最新任务，哪怕手机很久没打开，也能看到已由电脑处理的审批结果 |

**不建议直接引入 `matrix-sdk-ffi` 整包。** 它依赖 Matrix 的客户端、房间、事件、加密和 Ruma 类型。仅替换网络地址无法让它理解 BotMeld 的任务、审批、Agent 输出和项目决定。登录方式见[连接方案](connection.md)。第一版暂不复制上述两个工具文件，等出现具体用途再选。

## Rust 是否值得用，先验证一个场景

[Matrix 的依赖锁](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/Cargo.lock#L7281-L7282)使用 UniFFI 0.32.2。[Mozilla UniFFI](https://github.com/mozilla/uniffi-rs) 内置 Kotlin 和 Swift 支持。C# 使用第三方生成器，[此次核对的 Cargo.toml](https://github.com/NordSecurity/uniffi-bindgen-cs/blob/b9c7a749336545753068aff0e454cefe392ae22d/Cargo.toml)也声明 0.32.2。版本有交集，异步回调、释放和打包仍需实测。

1. 先给 Windows C# 接入同一个最小 Rust 库，用固定事件回放测试订阅、取消、异常与重新订阅。再在 Android 和 iOS 回放同一组数据，对比最终消息、顺序和未读状态。
2. 在载入历史时插入一条实时消息，随后模拟网络重复投递、断线和应用重启。要求只显示一次，游标不能越过漏收的消息。对照[离线测试](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk-ui/tests/integration/sync_service.rs#L260)和[队列测试](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/crates/matrix-sdk/tests/integration/send_queue.rs#L950)。
3. 验收关窗口后服务端仍执行，重新打开后无旧订阅回调。若 C# 绑定成本偏高，先保留统一协议、测试事件和各端原生通信层，再决定 Rust 的范围。

## 本地证据与限制

- [main 固定提交](https://github.com/matrix-org/matrix-rust-sdk/commit/6345082309c7a2aba176c7d1c04e8a95a1ec6748)。主分支快照，不代表最新稳定版。
- Git 直连超时后，通过 GitHub Git API 取得提交和树，按提交从原始文件服务取回对象，逐项核对后由临时镜像进行深度 1 的 Git 克隆。已核对提交 ID、266 个树对象、1,138 个不同文件对象和 1,164 个检出条目，严格 fsck 通过。独立只读、分离 HEAD。清单校验值已登记。
- [许可](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/LICENSE#L90-L119)为 Apache-2.0。引入时核对文件和依赖，保留适用的版权、许可及声明，标注修改。本次只做源码和测试用例静态审查。当前环境没有 Rust 工具链，未编译 SDK、运行上游测试或验证三端绑定。
