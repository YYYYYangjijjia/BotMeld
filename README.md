<p align="center"><img src="clients/public/mark.svg" width="56" height="56" alt=""></p>
<h1 align="center">BotMeld</h1>
<p align="center"><strong>Give your AI team a task. Keep talking while they work.</strong></p>
<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>
<p align="center"><a href="https://yyyyyangjijjia.github.io/BotMeld/"><strong>Try the demo</strong></a>　·　<a href="#get-started">Install with an agent</a>　·　<a href="https://github.com/YYYYYangjijjia/BotMeld/releases/latest">Get the PC app</a>　·　<a href="docs/ios-install.md">Get the mobile app</a></p>

[![The same conversation on PC and mobile. Alice discusses a presentation while a Worker asks how to handle missing data.](docs/images/hero-en.png)](https://yyyyyangjijjia.github.io/BotMeld/)

<p align="center"><sub>Shared client UI with sample data. Click the image to open the interactive prototype in Chinese.</sub></p>

BotMeld is a self-hosted workspace for your personal AI team. Run **Codex, Claude Code, or Antigravity** on a Linux machine you control. Give each teammate an engine and a job, then pick up the same conversation on your phone when you leave your desk.

## A lab meeting and three missing records

> **You**　Are the sleep study results ready for tomorrow?<br>
> **Alice**　3 of 48 records are missing sleep duration. A Worker is checking the originals.<br>
> **You**　What should I put on the first slide?

Keep planning your presentation with Alice. The **Worker** checks the data in a separate session. When it needs a decision, the question appears **in your chat with Alice**. Tap **Answer** on your phone to decide how to handle those records. Open **Work** if you want to see the details or step in.

[Explore the sample project](https://yyyyyangjijjia.github.io/BotMeld/#chat=a) · Tap Alice’s portrait to see her work, then the project name to see the whole team. The demo simulates interactions and saves some input in your browser. Use sample data only.

## Choose where to start

| What you have in mind | Where it fits |
| --- | --- |
| Ask a one-off question you might revisit | **New chat** keeps a separate history. Hide it, archive it, or pass a promising idea to a regular assistant |
| Get a Monday market briefing and follow new papers | Give **Global Bots** different responsibilities, preferences, and schedules. Each reports back in its own conversation |
| Pick up an existing project | Connect a folder to a **Project** and link selected native sessions for read access. Teammates share progress on a board and keep reports with the project |

Switch the engine behind a Bot and continue with a handoff summary and searchable history. Or ask different engines to review the same material independently and have your Bot explain where they disagree. [Continuity](docs/work-continuity.md) · [Native session support](docs/desktop-native-sessions.md)

## Get started

### 1. Send this to an agent on your Linux host

```text
Install and verify BotMeld Server on this machine using the guide below.
Choose a connection method based on my devices and network. Ask before making changes that need my approval.
Tell me which option to select in the client, what address to enter and where to get a pairing code privately.
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/main/docs/install-agent.md
```

[Read the agent guide](docs/install-agent.md) · Use a trusted Linux host with at least one working engine account. Tell the agent whether you use a PC, a phone, or both, and whether you need access away from home. Handle sign-in and device authorization yourself.

### 2. Install a client

| Platform | Available now | Connection |
| --- | --- | --- |
| **PC** | [Windows x64 preview](https://github.com/YYYYYangjijjia/BotMeld/releases/latest) · Choose Setup for updates or extract the portable ZIP | Use an existing SSH connection without a domain, connect over HTTPS, or select Local for a port already forwarded to this PC |
| **Mobile** | [iOS developer build](docs/ios-install.md) · Subscribe to the app source, sign on your phone and renew periodically | The phone needs a reachable, trusted HTTPS address with WSS support. An existing site or private network can work without buying a new domain |

Windows packages currently lack code signing. Check the release source and [verify the SHA-256 digest](clients/README.md#第一次在-windows-上使用). Background push delivery is not guaranteed on iOS. There is no macOS build yet. Android has a project scaffold only.

### 3. Pair and try a task

Use the connection details from your agent. Pair the first management device with a single-use code from the server’s private terminal. It expires in three minutes. Invite each additional device separately from the paired device’s server settings. **Keep pairing codes out of chat.**

Create a Global Bot and try “Ask a Worker to calculate the missing rate for 30 out of 240 samples. Have it ask me for the batch ID using a question card, then put the ID and result in a report.” Keep chatting while it works. Answer with a test ID and check that the report shows **12.5%**.

## Documentation and license

Most technical guides are in Chinese. Both clients offer English and Simplified Chinese.

- **Using BotMeld** · [Clients and updates](clients/README.md) · [Existing projects](docs/project-integration.md) · [Skills and MCP](docs/capability-discovery.md) · [Demo walkthrough](prototype/README.md)
- **Maintaining BotMeld** · [Server and backups](server/README.md) · [Security and privacy](SECURITY.md) · [Design references](docs/design-background.md) · [Contributing](CONTRIBUTING.md) · [CLA](CLA.md)

Conversations and tasks live on your server. Model providers may receive messages, attachments and tool output. Check what you share with each engine.

BotMeld is source-available under the [Sustainable Use License 1.0](LICENSE). Personal, noncommercial and internal business use and modification are free. Redistribution must be free and noncommercial, retain the license and notices, and clearly mark changes. Paid hosting, rebranding for sale and commercial redistribution require a [commercial license](COMMERCIAL.md). [Third-party notices](docs/third-party.md)
