# 参考项目与第三方许可

BotMeld 自有代码采用 [Sustainable Use License 1.0](../LICENSE) 和[独立商业授权](../COMMERCIAL.md)。[贡献者许可协议](../CLA.md)约定项目权利人如何使用贡献。第三方组件仍受其原有许可约束。

## 许可文本与贡献流程

根目录 LICENSE 的 SUL 1.0 正文取自 [n8n 固定版本的 Sustainable Use License 章节](https://github.com/n8n-io/n8n/blob/d6331bea059aaaa9955d6e70512cf191c3e5b876/LICENSE.md#sustainable-use-license)。[n8n 许可说明](https://docs.n8n.io/n8n-community-license)允许其他项目采用这套条款。BotMeld 使用自己的适用范围说明，未引入 n8n 的分支、企业目录或商标。贡献流程借鉴 [n8n 的再许可授权](https://github.com/n8n-io/n8n/blob/d6331bea059aaaa9955d6e70512cf191c3e5b876/CONTRIBUTOR_LICENSE_AGREEMENT.md)和 [OpenMausBot 的逐人确认流程](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/CLA.md)，覆盖本仓库接受的贡献。

## 参考项目

下表记录开发时查阅的固定版本。各项目的授权范围以相应版本的许可和具体文件声明为准。

| 参考项目 | 版本与许可 | 参考内容 |
| --- | --- | --- |
| Agentix | [6397058 · MIT](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/LICENSE) | 共享板、成员唤醒、任务干预和 Apple 平台交互 |
| T3 Code | [3694fff9 · MIT](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/LICENSE) | 执行事件、桌面进程边界、连接配置和更新体验 |
| OpenMausBot | [d072227 · 核心 Apache-2.0](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/LICENSE) · [NOTICE](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/NOTICE) · [企业目录单独许可](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/enterprise/LICENSE) | 常驻助手、原委托对话中的请求路由、SSH 隧道与设备配对 |
| Matrix Rust SDK | [6345082 · Apache-2.0](https://github.com/matrix-org/matrix-rust-sdk/blob/6345082309c7a2aba176c7d1c04e8a95a1ec6748/LICENSE) | 会话恢复、跨端同步和平台绑定的设计参考 |

## 复用说明

当前 Server 和桌面应用使用自己的任务协议、设备配对与事件存储。上述应用没有作为运行依赖打包。开发计划中的移植候选见[模块对照](v0.1-plan.md)。引用设计时保留出处，复制或改写具体实现时在对应文件和分发物内落实原许可要求。

- 对适用 [MIT](https://opensource.org/license/mit) 的代码，分发副本或实质部分时保留原版权和许可声明。
- 对适用 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) 的代码，分发时附许可证，标出修改过的文件，保留适用的声明。上游有 NOTICE 时，核对并随衍生作品提供相关归属信息。OpenMausBot 的 NOTICE 还列出了部分源自 T3 Code 的代码。
- 新增第三方源码、素材、字体或生成文件时，记录来源链接、固定版本、原文件、修改范围和分发位置。单独核对商标及各自声明的许可。

## 软件包

服务端与客户端的依赖版本分别见 [Server 锁文件](../server/package-lock.json)和[客户端锁文件](../clients/package-lock.json)。Windows 构建通过 [Vite](../clients/vite.config.ts) 和[打包脚本](../clients/scripts/bundle.mjs)收集渲染进程和主进程的依赖声明，在安装包及 ZIP 中附带 `NOTICES.txt`。分发前还需核对 Electron、Chromium 的许可文件及新增依赖是否完整。
