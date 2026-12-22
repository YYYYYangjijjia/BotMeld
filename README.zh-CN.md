<p align="center">
  <a href="https://yyyyyangjijjia.github.io/BotMeld/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-night.webp">
      <img src="docs/images/banner-day.webp" width="100%" alt="BotMeld — Keep talking. They'll keep working.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/YYYYYangjijjia/BotMeld/releases/latest"><img src="https://img.shields.io/github/v/release/YYYYYangjijjia/BotMeld?style=flat-square&amp;color=3465C9" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-SUL_1.0-19836C?style=flat-square" alt="License SUL 1.0"></a>
  <a href="clients/README.md"><img src="https://img.shields.io/badge/status-preview-B35D2A?style=flat-square" alt="Preview"></a>
  <a href="docs/install-agent.md"><img src="https://img.shields.io/badge/server-Linux-555BA9?style=flat-square" alt="Server on Linux"></a>
  <a href="https://github.com/YYYYYangjijjia/BotMeld/releases/latest"><img src="https://img.shields.io/badge/PC-Windows-2567AE?style=flat-square" alt="PC Windows"></a>
  <a href="docs/ios-install.zh-CN.md"><img src="https://img.shields.io/badge/mobile-iOS-407C85?style=flat-square" alt="Mobile iOS"></a>
</p>

<p align="center">
  <a href="https://yyyyyangjijjia.github.io/BotMeld/"><strong>在线体验</strong></a> &nbsp;·&nbsp;
  <a href="#开始使用">开始使用</a> &nbsp;·&nbsp;
  <a href="README.md">English</a>
</p>

BotMeld 把 **Codex、Claude Code 和 Antigravity** 变成你自己的 AI 团队。选一个或多个引擎，在自己的 Linux 机器上运行。你在电脑上交代任务，出门后打开手机，就能接着聊。

<p align="center">
  <a href="https://yyyyyangjijjia.github.io/BotMeld/#chat=a">
    <picture>
      <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/hero-zh-phone-dark.png">
      <source media="(max-width: 600px)" srcset="docs/images/hero-zh-phone.png">
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-zh-dark.png">
      <img src="docs/images/hero-zh.png" width="100%" alt="Alice 和你讨论明天的组会，核对数据的 Worker 同时发来一张提问卡。">
    </picture>
  </a>
  <br>
  <sub>客户端示例数据 · <a href="https://yyyyyangjijjia.github.io/BotMeld/#chat=a">打开 Alice 的对话</a></sub>
</p>

[BotMeld v0.4.0 更新说明](docs/release-0.4.0.md) · [下载 Linux 服务端与 Windows 客户端](https://github.com/YYYYYangjijjia/BotMeld/releases/tag/v0.4.0) · [版本规范](docs/versioning.md)

## 你继续聊，团队接着做

> 明天组会，48 份记录里有 3 份缺少睡眠时长。帮我核对一下，也想想第一页该怎么讲。

<p><img align="left" width="48" height="48" src="docs/images/alice.svg" alt="">
<strong>Alice · 项目协调者</strong><br>
「我让 Worker 去查原始数据了。第一页先讲相关性，暂时不下因果结论。」</p>

<p><img align="left" width="48" height="48" src="docs/images/worker.svg" alt="">
<strong>Worker · 数据核对</strong><br>
「找到那 3 份原始记录了。要在报告里单独列出来吗？」</p>

<p><img align="left" width="48" height="48" src="docs/images/bob.svg" alt="">
<strong>Bob · 数据分析</strong><br>
「我会分别算一下保留和剔除这 3 份记录的结果，把对比发到共享板。」</p>

你可以继续和 Alice 讨论幻灯片。Worker 的提问卡会回到这段对话里，在手机上点「回答」就能决定，想看核对过程再打开「工作」。Alice 会带回结论，完整报告留在项目目录里。

[在原型里试试](https://yyyyyangjijjia.github.io/BotMeld/#chat=a) · 点 Alice 的头像看个人工作，点项目名看整个团队。原型模拟交互，部分输入会留在浏览器中，请只用示例内容。

## 从一句话到一个项目

- **独立对话**　随手问个问题，单独保留历史。可以隐藏、归档，也可以把值得跟进的讨论交给常驻助手。
- **全局助手**　让财经助手每周一发简报，让论文助手跟进新文献。各自保留偏好、定时任务和对话记录。
- **项目团队**　[接入已有目录](docs/project-integration.md)，关联获准读取的[原生会话](docs/desktop-native-sessions.md)。给成员分配职责，随时查看任务、文件和待审批事项。

同一个 Bot 可以[切换引擎](docs/work-continuity.md)，通过交接摘要和历史检索继续工作。需要第二意见时，也可以让不同引擎各自审阅同一份材料，再请 Bot 汇总分歧。

## 开始使用

### 01　让 Agent 安装服务端

**BotMeld 服务端目前仅支持 Linux。** 请在可信的主机上配置好至少一个引擎账号，再把下面这段话发给**运行在该主机上的 Agent**。

```text
请按这份指南在当前机器上安装并验证 BotMeld Server。
根据我的设备和网络选择连接方式，需要我授权的改动请先确认。
完成后告诉我客户端选哪一项、填写什么地址、在哪里安全取得配对码。
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/main/docs/install-agent.md
```

[查看安装指南](docs/install-agent.md) · 告诉 Agent 你用电脑、手机还是两者都用，是否需要外出时连接。登录和设备授权由你亲自完成。

### 02　安装客户端

**[PC 端 · 下载 Windows x64](https://github.com/YYYYYangjijjia/BotMeld/releases/latest)**

推荐 Setup 安装版，也可完整解压便携 ZIP。已有 SSH 就能连接，无需域名。也可使用 HTTPS，或选「本机」连接已转发到电脑的端口。预览版暂未做 Windows 代码签名，请[核对来源和 SHA-256](clients/README.md#第一次在-windows-上使用)。

**[移动端 · 安装 iOS 开发版](docs/ios-install.zh-CN.md)**

通过应用源安装，在手机上签名并定期续签。手机需要可访问且受信任的 HTTPS 地址和 WSS 连接，可复用现有站点或私网入口。开发版不保证后台推送。

<sub>macOS 暂无安装包，Android 目前只有工程骨架。</sub>

### 03　配对并试一次派工

首台管理设备使用服务器私有终端中的一次性配对码，三分钟内有效。其他设备从「设置 → 服务器与设备」逐台邀请。**不要把配对码发到聊天里。**

新建一个全局助手，发出你的第一条委托。

> 请派一个 Worker 核算 240 份样本中 30 份缺失的比例。让它先用提问卡向我要批次编号，再把编号和结果写进报告。

继续聊点别的，等提问卡出现后填入测试编号。打开报告，核对编号和 **12.5%** 的缺失率。

## 文档与许可

**使用**　[客户端与更新](clients/README.md) · [目录权限](docs/file-previews.md) · [Skill 与 MCP](docs/capability-discovery.md) · [原型操作手册](prototype/README.md)<br>
**维护**　[服务端与备份](server/README.md) · [安全与隐私](SECURITY.md) · [设计与参考项目](docs/design-background.md) · [贡献指南](CONTRIBUTING.md) · [CLA](CLA.md)

对话和任务保存在你的服务器上。模型服务可能收到消息、附件与工具输出，请只接入适合交给对应引擎的材料。

<details>
<summary>源码可用许可 · Sustainable Use License 1.0</summary>

[许可全文](LICENSE) · 个人自用、非商业用途和企业内部业务可免费使用及修改。再分发须免费且非商业，保留许可和声明并标明修改。收费托管、换牌销售和商业再分发需[另行授权](COMMERCIAL.md)。[第三方声明](docs/third-party.md)

</details>

---

<p align="center">
  <img src="docs/images/worker.svg" width="32" height="32" alt=""><br>
  <strong>设计参考与致谢</strong><br>
  <sub>感谢这些项目的作者与贡献者为 BotMeld 带来的启发。</sub>
</p>
<p align="center">
  <samp>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://github.com/wbopan/antigravity-swarm-app">Agentix</a></samp> · <samp>共享看板与派工&nbsp;</samp><br>
  <samp>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://github.com/pingdotgg/t3code">T3 Code</a></samp> · <samp>进度与引擎切换&nbsp;</samp><br>
  <samp>&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://github.com/milind-soni/OpenMausBot">OpenMausBot</a></samp> · <samp>助手与设备配对&nbsp;</samp><br>
  <samp><a href="https://github.com/matrix-org/matrix-rust-sdk">Matrix Rust SDK</a></samp> · <samp>同步与断线恢复&nbsp;</samp>
</p>
