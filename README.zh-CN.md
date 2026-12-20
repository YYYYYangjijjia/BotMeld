<p align="center"><img src="clients/public/mark.svg" width="56" height="56" alt=""></p>
<h1 align="center">BotMeld</h1>
<p align="center"><strong>把任务交给你的 AI 团队，和熟悉的助手接着聊。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文</p>
<p align="center"><a href="https://yyyyyangjijjia.github.io/BotMeld/"><strong>在线体验</strong></a>　·　<a href="#开始使用">让 Agent 安装</a>　·　<a href="https://github.com/YYYYYangjijjia/BotMeld/releases/latest">下载 PC 端</a>　·　<a href="docs/ios-install.zh-CN.md">安装移动端</a></p>

[![PC 和手机上的同一段对话。Alice 正在讨论组会，核对数据的 Worker 同时向你提问。](docs/images/hero-zh.png)](https://yyyyyangjijjia.github.io/BotMeld/)

<p align="center"><sub>共享客户端界面，使用虚构项目数据。点击图片打开中文交互原型。</sub></p>

BotMeld 是一个个人自托管的 AI 协作工作台。你在自己的 Linux 机器上运行服务，让 **Codex、Claude Code、Antigravity** 中的一种或多种引擎为不同成员工作。在电脑上开始的对话，出门后可以在手机上继续。

## 一场组会，三份缺失记录

> **你**　明天组会，睡眠实验的数据核对好了吗？<br>
> **Alice**　48 份记录里有 3 份缺少睡眠时长。我已经让 Worker 核对原始记录了。<br>
> **你**　那我在组会上怎么讲？

你可以继续和 Alice 讨论结论。负责核对的 **Worker** 在独立会话里工作，需要你决定时，问题会回到 **Alice 的对话**。手机上点「回答」就能交代那三份记录怎么处理。想看核对过程，再从「工作」进入 Worker。

[试试这个场景](https://yyyyyangjijjia.github.io/BotMeld/#chat=a) · 点 Alice 的头像查看她的工作，再点项目名查看整个团队。原型只模拟交互，部分输入会保存在当前浏览器，请使用示例内容。

## 选一个适合这件事的入口

| 你想做什么 | 从这里开始 |
| --- | --- |
| 偶尔问个问题，过两天可能还想接着聊 | **独立对话**单独保留记录，可隐藏或归档。需要时再把讨论交给常驻助手 |
| 每周一收到财经简报，同时跟进几篇论文 | 给不同的**全局助手**分配长期职责、偏好和定时任务，各自汇报 |
| 接着推进一个已经做了一半的项目 | **项目**可以接入已有目录，关联获准读取的原生会话。协调者和成员通过共享板交换进展，报告留在项目里 |

同一个 Bot 可以切换引擎，带着交接摘要和可查的历史继续工作。你也可以指定不同引擎独立复核同一份材料，再让 Bot 汇总分歧。[工作如何接续](docs/work-continuity.md) · [原生会话的能力边界](docs/desktop-native-sessions.md)

## 开始使用

### 1. 把这段话发给运行在目标机器上的 Agent

```text
请按下面的安装指南，在这台机器上安装并验证 BotMeld Server。
根据我要使用的设备和现有网络选择连接方式，先确认需要我决定的事项。
完成后告诉我客户端选哪一项、填什么地址、在哪里安全取得配对码。
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/main/docs/install-agent.md
```

[查看 Agent 安装指南](docs/install-agent.md) · 准备一台你信任的 Linux 机器和至少一个可用的引擎账号。告诉 Agent 你用电脑、手机还是两者都用，是否需要在外出时连接。登录和设备授权由你亲自完成。

### 2. 在自己的设备上安装客户端

| 平台 | 当前可用 | 怎么连接 |
| --- | --- | --- |
| **PC 端** | [Windows x64 预览版](https://github.com/YYYYYangjijjia/BotMeld/releases/latest) · 推荐 Setup 安装版，也可完整解压便携 ZIP | 已有 SSH 可直接建隧道，无需域名。也支持 HTTPS，或通过「本机」连接已转发到本机的端口 |
| **移动端** | [iOS 开发版安装指南](docs/ios-install.zh-CN.md) · 订阅应用源，在设备上签名安装并定期续签 | 手机需要能访问且信任的 HTTPS 地址和可用的 WSS 连接。可复用现有站点或私网入口，无需另购域名 |

Windows 安装包暂未做代码签名，请核对[下载来源和 SHA-256](clients/README.md#第一次在-windows-上使用)。iOS 开发版不保证后台推送。macOS 暂无安装包，Android 仅有工程骨架。

### 3. 配对，再试一次派工

按 Agent 给出的方式连接。首台管理设备使用服务器私有终端中的一次性配对码，三分钟内有效。其他设备可在已配对的管理端「设置 → 服务器与设备」中单独邀请。**不要把配对码发到聊天里。**

新建一个全局助手，试着说「请派一个 Worker 核算 240 份样本中 30 份缺失的比例。先用提问卡向我要批次编号，再把编号和结果写进报告。」你可以边等边继续聊。收到提问后填入测试编号，打开报告核对缺失率是否为 **12.5%**。

## 资料与许可

- **使用**　[客户端与更新](clients/README.md) · [接入已有项目](docs/project-integration.md) · [Skill 与 MCP](docs/capability-discovery.md) · [原型操作手册](prototype/README.md)
- **维护**　[服务端与备份](server/README.md) · [安全与隐私](SECURITY.md) · [设计与参考项目](docs/design-background.md) · [贡献指南](CONTRIBUTING.md) · [CLA](CLA.md)

对话和任务保存在你的服务器上。所选模型服务可能收到消息、附件和工具输出，请只接入适合交给相应引擎的材料。

BotMeld 采用[源码可用许可 SUL 1.0](LICENSE)。个人自用、非商业用途和企业内部业务可免费使用及修改。再分发须免费且非商业，保留许可和声明并标明修改。收费托管、换牌销售和商业再分发需[另行授权](COMMERCIAL.md)。[第三方声明](docs/third-party.md)
