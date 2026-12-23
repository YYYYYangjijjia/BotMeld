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
  <a href="docs/ios-install.md"><img src="https://img.shields.io/badge/mobile-iOS-407C85?style=flat-square" alt="Mobile iOS"></a>
</p>

<p align="center">
  <a href="https://yyyyyangjijjia.github.io/BotMeld/"><strong>Live demo</strong></a> &nbsp;·&nbsp;
  <a href="#get-started">Get started</a> &nbsp;·&nbsp;
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center"><strong>Your Bots stay. Models, engines, and sessions can change.</strong></p>

Build a personal AI team with **Codex, Claude Code and Antigravity**. Run one or more engines on your Linux server. Start a task at your desk and pick it up on your phone.

<p align="center">
  <a href="https://yyyyyangjijjia.github.io/BotMeld/#chat=a">
    <picture>
      <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/hero-en-phone-dark.png">
      <source media="(max-width: 600px)" srcset="docs/images/hero-en-phone.png">
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-en-dark.png">
      <img src="docs/images/hero-en.png" width="100%" alt="Alice helps plan a presentation while a Worker asks how to handle three incomplete records.">
    </picture>
  </a>
  <br>
  <sub>Client with sample data · <a href="https://yyyyyangjijjia.github.io/BotMeld/#chat=a">Try Alice’s chat in the Chinese demo</a></sub>
</p>

[Linux server & Windows client](https://github.com/YYYYYangjijjia/BotMeld/releases/latest) · [Install on iOS](docs/ios-install.md) · [Release notes](https://github.com/YYYYYangjijjia/BotMeld/releases)

## One conversation, three teammates

> Tomorrow’s lab meeting is coming up. Three of our 48 records are missing sleep duration. Can you check them and help me plan the first slide?

<p><img align="left" width="48" height="48" src="docs/images/alice.svg" alt="">
<strong>Alice · Project coordinator</strong><br>
“A Worker is checking the records. For now, let's describe the link without claiming a cause.”</p>

<p><img align="left" width="48" height="48" src="docs/images/worker.svg" alt="">
<strong>Worker · Data check</strong><br>
“I found the three original entries. Should I list them separately in the report?”</p>

<p><img align="left" width="48" height="48" src="docs/images/bob.svg" alt="">
<strong>Bob · Data analyst</strong><br>
“I’ll run the analysis with and without those records and post the comparison on the board.”</p>

You can keep planning the slides with Alice. The Worker’s question comes back to that same conversation. Tap **Answer** on your phone, or open **Work** to step in. Alice brings you the findings. The full report stays in the project folder.

[Explore the demo](https://yyyyyangjijjia.github.io/BotMeld/#chat=a) · Tap Alice’s portrait to see her work, then the project name to see the team. The prototype simulates interactions and stores some input in your browser. Use sample data only.

## One Bot, multiple engines

Plan an experiment with Alice in Claude Code. Switch to Codex for the analysis script. When you switch back, BotMeld resumes the original session when available and shares what changed. Alice can [look up earlier decisions](docs/work-continuity.md).

> Alice, ask all three engines to review this paper independently. Where do they agree, and what’s still in dispute?

Alice can [assign one Worker per engine](docs/server-work.md), check the reports and ask for evidence. You can step into any Worker’s chat.

### What carries over?

- **Conversations.** Track [context usage and compactions](docs/engine-usage.md), or compact a session yourself. Your Bot can suggest a fresh session. You decide when.
- **Tasks.** At a safe checkpoint, a Worker can switch sessions automatically if the handoff is worthwhile. It keeps the next step and can look up authorized history.
- **Memory.** Make “Check the statistics first” a standing instruction. During idle time, [Dreaming](docs/memory.md) can save project decisions from the board or suggest them for review.

<details>
<summary>Models and session settings</summary>

[Set a default model per engine](server/README.md) and override it for a member or task. Codex and Claude Code support separate reasoning effort settings. For Antigravity, choose a model variant that includes the effort level.

- **Idle compaction.** BotMeld can compact idle sessions automatically when the expected savings justify it. This is on by default for Claude Code and off for Codex and Antigravity.
- **Fresh Worker sessions.** BotMeld considers a switch if context usage stays high after repeated compactions. For Claude Code and Antigravity, it also checks after 24 hours of inactivity.

Adjust [session policies](docs/work-continuity.md) globally, by project or by member. Each engine keeps its own context safeguards.

</details>

## Chats, Bots and teams

- **New chat** keeps its own history. Hide or archive the conversation, or pass a promising idea to a regular assistant.
- **Global Bots** can track markets or find new research papers. Each keeps its own preferences, schedules and conversation.
- **Project teams** can [pick up an existing folder](docs/project-integration.md) and read [native sessions](docs/desktop-native-sessions.md) you authorize. Mention several Bots on the [shared board](docs/server-work.md#共享板与唤醒). The original post shows who replied. Open each chat for the full answer. Use [project subscriptions](docs/board-coordination.md) to follow topics and coordinate incident response.

### Away from your desk

[Schedule a Monday reading list](docs/work-continuity.md). The schedule survives engine changes, fresh sessions and server restarts. Simple reminders run without calling a model.

An overnight experiment can run as an [independent background job](docs/server-work.md#任务恢复与后台作业). Pause the Worker while the experiment keeps running. Check [remote GPU activity and task progress](docs/monitoring.md#项目计算资源) on your phone before deciding whether to stop the job.

<details>
<summary>More features and guides</summary>

- [Skills and MCP](docs/capability-discovery.md) · Find a shared method, an authorized tool or a teammate with the right expertise.
- [Task permissions](docs/server-work.md) · Bots can approve actions within their authority. Task-specific command access expires on reassignment or acceptance.
- [Protected services](docs/protected-services.md) · Ask a Bot to identify critical services and their dependencies on your server. Review the changes on a management device. Read-only status checks stay available.
- [Usage](docs/engine-usage.md) · Inspect tokens, cache reads and writes, and session restores by engine, member or task.
- [Dictation](docs/speech-server.md) and [file previews](docs/file-previews.md) · Watch your words appear as you speak. Open reports, spreadsheets and images in the client.
- [Companion Studio](docs/companion-studio.md) · Pick a shape, color and accessories. Give Workers their own look or let them follow their creator.

</details>

## Get started

### 01　Let an agent install the server

**BotMeld Server currently supports Linux only.** Choose a trusted machine with at least one working engine account. Send this to **an agent on that machine**.

```text
Install and verify BotMeld Server on this machine using the guide below.
Choose a connection method for my devices and network. Ask before changes that need my approval.
Tell me which client option to select, what address to enter and where to get a pairing code privately.
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/main/docs/install-agent.md
```

[Read the agent guide](docs/install-agent.md) · Tell the agent whether you use a PC, a phone or both, and whether you need access away from home. Handle sign-in and device authorization yourself.

### 02　Install a client

**[PC · Download Windows x64](https://github.com/YYYYYangjijjia/BotMeld/releases/latest)**

Choose Setup for updates or extract the portable ZIP. Use SSH without a domain, connect over HTTPS, or select Local for a port already forwarded to this PC. Windows preview packages are unsigned. [Check the source and SHA-256 digest](clients/README.md#第一次在-windows-上使用).

**[Mobile · Install the iOS developer build](docs/ios-install.md)**

Subscribe to the app source, sign on your phone and renew periodically. The phone needs a trusted HTTPS address with WSS support. An existing site or private network can work. Background push delivery is not guaranteed.

<sub>There is no macOS build yet. Android has a project scaffold only.</sub>

### 03　Pair and try a task

Pair the first management device using the single-use code in your server’s private terminal. It expires in three minutes. Invite each additional device separately from the paired device’s server settings. **Keep pairing codes out of chat.**

Create a Global Bot and send it this message.

> Ask a Worker to calculate the missing rate for 30 out of 240 samples. Have it ask me for the batch ID using a question card, then put the ID and result in a report.

Keep chatting while it works. When the question appears, reply with a test ID. Check the report for that ID and a missing rate of **12.5%**.

## Documentation and license

Both clients offer English and Simplified Chinese. Most technical guides are in Chinese.

**Using BotMeld** · [Clients and updates](clients/README.md) · [Folder permissions](docs/file-previews.md) · [Skills and MCP](docs/capability-discovery.md) · [Demo walkthrough](prototype/README.md)<br>
**Maintaining BotMeld** · [Server and backups](server/README.md) · [Versioning](docs/versioning.md) · [Security and privacy](SECURITY.md) · [Design references](docs/design-background.md) · [Contributing](CONTRIBUTING.md) · [CLA](CLA.md)

Conversations and tasks live on your server. Model providers may receive messages, attachments and tool output. Check what you share with each engine.

<details>
<summary>Source-available · Sustainable Use License 1.0</summary>

[Full license](LICENSE) · Personal, noncommercial and internal business use and modification are free. Redistribution must be free and noncommercial, retain the license and notices, and clearly mark changes. Paid hosting, rebranding for sale and commercial redistribution require a [commercial license](COMMERCIAL.md). [Third-party notices](docs/third-party.md)

</details>

---

<p align="center">
  <img src="docs/images/worker.svg" width="32" height="32" alt=""><br>
  <strong>Design credits</strong><br>
  <sub>Thank you to the creators and contributors whose work inspired BotMeld.</sub>
</p>
<p align="center">
  <samp>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://github.com/wbopan/antigravity-swarm-app">Agentix</a></samp> · <samp>Shared boards&nbsp;</samp><br>
  <samp>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://github.com/pingdotgg/t3code">T3 Code</a></samp> · <samp>Engine handoff</samp><br>
  <samp>&nbsp;&nbsp;&nbsp;&nbsp;<a href="https://github.com/milind-soni/OpenMausBot">OpenMausBot</a></samp> · <samp>Bots &amp; pairing</samp><br>
  <samp><a href="https://github.com/matrix-org/matrix-rust-sdk">Matrix Rust SDK</a></samp> · <samp>Sync &amp; resume&nbsp;</samp>
</p>
