# cloudspire

<p align="center">
  <img src="docs/images/readme/cover-en.webp" alt="cloudspire — Claude Code for desktop and mobile" width="960">
</p>

<div align="center">

[![No Claude](https://img.shields.io/badge/No_Claude-D02020?style=for-the-badge)](LICENSE#L29-L47)

[![English](https://img.shields.io/badge/🇺🇸_English-Current-blue)](README.en.md)
[![中文](https://img.shields.io/badge/🇨🇳_简体中文-Available-green)](README.md)

[简体中文](README.md) · **English**

</div>

cloudspire is a **desktop Claude Code workspace** for macOS, Windows, and Linux: multi-session workspaces, global search, branch / Worktree launch, diff review, built-in browser preview, GUI permission approval, any model — Claude, ChatGPT, Grok, presets, or local endpoints — image generation, visual MCP & SubAgent managers, an Agent Teams workbench, dynamic Workflow orchestration, model trace, Computer Use, skill marketplace, colour themes, desktop pets, mobile app and H5 remote access, IM integration, and scheduled tasks, all in one app. **Computer Use keeps the existing native macOS engine and reuses agent-desktop on Windows / Linux. Supported background semantic actions leave the physical pointer alone; physical input still uses the foreground.** The companion Android / iPhone app pairs with your computer by QR code, so you can approve actions and start tasks away from your desk.

> [!TIP]
> **Antigravity CLI (ACP) integration is now supported!** Connect your local Antigravity CLI directly inside cloudspire across desktop, H5, and mobile to use native Composer, built-in Browser Use, Native Swarm, slash skills, and mid-turn steering out of the box.

<p align="center">
  <a href="#feature-preview">Feature Preview</a> · <a href="#install">Install</a> · <a href="#desktop-highlights">Highlights</a> · <a href="#more-documentation">More Docs</a> · <a href="#acknowledgements">Acknowledgements</a>
</p>

---

## Feature Preview

<p align="center">
  <a href="https://github.com/tripodxu/cloudspire/releases"><img src="https://img.shields.io/badge/⬇_Download_Desktop-macOS_%7C_Windows_%7C_Linux-FF7A00?style=for-the-badge" alt="Download Desktop"></a>
  <a href="https://github.com/tripodxu/cloudspire/releases/latest"><img src="https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Download the Android APK"></a>
  <a href="https://testflight.apple.com/join/Nd49JrWZ"><img src="https://img.shields.io/badge/iOS-TestFlight-1F1A17?style=for-the-badge&logo=apple&logoColor=white" alt="Install the iOS app with TestFlight"></a>
</p>

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/mobile-en.webp" width="100%" alt="Mobile app: approve actions, answer questions, and start new tasks away from your computer">
      <br><sub><a href="docs/en/desktop/remote.md">Mobile app</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/agent-teams-en.webp" width="100%" alt="Agent Teams: the lead splits the work and members run in parallel">
      <br><sub><a href="docs/en/internals/agent.md">Agent Teams</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/computer-use-en.webp" width="100%" alt="Computer Use macOS example: an agent cursor drives another app while the physical pointer remains usable">
      <br><sub><a href="docs/en/desktop/computer-use.md">Computer Use (macOS example)</a></sub>
    </td>
  </tr>
  <tr>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/models-en.webp" width="100%" alt="Models: the composer's model menu groups DeepSeek, Kimi, Zhipu GLM and other providers; Claude, ChatGPT, and Grok sign-in and local models work too (Chinese interface)">
      <br><sub><a href="docs/en/start/models.md">Models</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/workbench-en.webp" width="100%" alt="Desktop workbench: parallel sessions, built-in browser preview, and file-by-file diff review">
      <br><sub><a href="docs/en/desktop/workspace.md">Desktop workbench</a></sub>
    </td>
    <td width="33%" align="center" valign="top">
      <img src="docs/images/readme/skills-en.webp" width="100%" alt="Skills Market: browse curated ClawHub and SkillHub skills with their source and security scan status in plain view">
      <br><sub><a href="docs/en/desktop/skills.md">Skills Market</a></sub>
    </td>
  </tr>
</table>

---

## Install

1. Download the desktop installer for your system and processor from [Releases](https://github.com/tripodxu/cloudspire/releases). On Windows x64, pick the file ending in `Windows-x64-Setup.exe`. No separate Bun installation is required.
2. Follow the [installation guide](docs/en/start/install.md). If your system blocks the installer, check its source and version first.
3. Try the [weather research walkthrough](docs/en/cases/weather-research.md) with four synthetic forecast pairs and no API key. The [Nimbus-12 demo kit](examples/research-demo/README.md) adds a Chinese presentation guide, a sample paper, and a missing-data exercise. To chat with the agent or generate hypotheses, [connect a model](docs/en/start/models.md).
4. Mobile (optional; the app interface is currently Chinese only): on Android, download `cloudspire-mobile-*.apk` from Releases; on iPhone, install TestFlight and open the [public link](https://testflight.apple.com/join/Nd49JrWZ). The mobile app needs desktop v0.7.6 or later. Pair it by scanning the QR code under **Phone connection** in the desktop app: connect directly on the same Wi-Fi, or through Cloudflare when you are away. See [Mobile app and remote connection](docs/en/desktop/remote.md).

For source builds, see the [contributor guide](docs/en/internals/contributing.md). Use **Bun 1.5.0** on Windows.

Release trust and privacy: [Code signing policy](docs/en/start/code-signing.md) · [Privacy and network access](docs/en/start/privacy.md)

---

## Desktop Highlights

- **Multi-session workspace**: tabs, project switching, terminal entry, and session history in one place, with a resizable sidebar.
- **Global search**: press Cmd+K to search across every session and jump to the match.
- **Branch / Worktree launch**: choose a repository branch and decide whether to use the current working tree or an isolated Worktree.
- **Review edits file by file**: the workspace lists this turn's changes; open any file for a syntax-highlighted diff, or undo the whole turn.
- **Built-in browser preview**: the page your agent just edited renders right inside the app, cookies and login state included.
- **Five permission modes**: from "ask every time" to "skip permissions" — risky commands, tool calls, and follow-up questions are all approved in the GUI.
- **Bring your own model**: sign in to Claude, ChatGPT, or Grok; use presets for DeepSeek, Kimi, Zhipu GLM and others; or point it at LM Studio and Ollama running locally.
- **Image generation**: generate and edit images right in the chat — sign in with ChatGPT or Grok for instant use, or plug in any OpenAI-compatible Images API.
- **Visual MCP manager**: add and edit MCP servers in a GUI — STDIO / Streamable HTTP / SSE, with project, shared, or global scope.
- **Seven colour themes**: white, paper, warm classic, celadon, ink night, ink blue, and Neutral Dark — optionally following your system's light/dark setting.
- **Skill marketplace**: discover, preview, and install third-party skills from ClawHub / SkillHub, with source and safety status shown up front.
- **Session activity panel**: track task progress, background tasks, SubAgents, and sources in one side panel.
- **Visual SubAgent manager**: create and tune SubAgents in a GUI — model, tools, and permission mode.
- **Agent Teams workbench**: visualize multi-agent collaboration in the GUI — members, tasks, a communication feed, and a dependency-lane canvas.
- **Dynamic Workflow orchestration**: the model writes and runs orchestration scripts on the fly, driving subagents concurrently or in pipelines, with phase views, interrupts, and resume.
- **Model trace**: every model request is logged locally with status and timing — search and filter to diagnose stuck or failed calls.
- **Computer Use**: native desktop control on macOS / Windows / Linux, with no Python setup and one confirmation for all supported apps. Windows / Linux reuse agent-desktop and prefer background semantic actions; physical input remains subject to OS and foreground limits.
- **Desktop pets**: Dada, Huhu, Bubu, and Huihui change what they do with the task at hand — or raise one of your own (off by default).
- **Mobile app and H5**: pair the Android / iPhone app with your computer by QR code to approve tool calls, answer questions, start new tasks, review changes, and stop work from your phone, or connect from the phone browser. Tasks always run on the computer, so locking the phone won't interrupt them.
- **IM integration**: chat, switch projects, and approve actions through Telegram / Feishu / WeChat / DingTalk / WhatsApp / WeCom / QQ / Slack.
- **Scheduled tasks and usage stats**: run planned tasks in their own sessions and track local token usage trends.

---

## More Documentation

[Read the cloudspire documentation](docs/en/start/index.md)

| Section | Documents |
|------|------|
| **Getting started** | [What this is](docs/en/start/index.md) · [Download and install](docs/en/start/install.md) · [Connect a model provider](docs/en/start/models.md) · [Your first session](docs/en/start/first-session.md) · [Troubleshooting](docs/en/start/troubleshooting.md) |
| **Desktop features** | [Feature overview](docs/en/desktop/index.md) · [Computer Use](docs/en/desktop/computer-use.md) · [Desktop pets](docs/en/desktop/pets.md) · [Mobile app, H5, and IM relay](docs/en/desktop/remote.md) |
| **IM integrations** | [Overview and pairing](docs/en/im/index.md) · [Feishu](docs/en/im/feishu.md) · [Telegram](docs/en/im/telegram.md) · [WeChat](docs/en/im/wechat.md) · [DingTalk](docs/en/im/dingtalk.md) · [WhatsApp](docs/en/im/whatsapp.md) · [WeCom](docs/en/im/wecom.md) · [QQ](docs/en/im/qq.md) · [Slack](docs/en/im/slack.md) |
| **CLI** | [Install and run](docs/en/cli/index.md) · [Command reference](docs/en/cli/reference.md) · [Environment variables](docs/en/cli/env.md) |
| **Internals** | [Desktop architecture](docs/en/internals/desktop.md) · [Multi-agent system](docs/en/internals/agent.md) · [Skills system](docs/en/internals/skills.md) · [Memory system](docs/en/internals/memory.md) · [Computer Use architecture](docs/en/internals/computer-use.md) · [Local server and API](docs/en/internals/server.md) · [Channel system](docs/en/internals/channel.md) · [Project structure](docs/en/internals/structure.md) · [Contributing and quality gates](docs/en/internals/contributing.md) |

---

## Tech Stack

| Category | Technology |
|------|------|
| Language | TypeScript |
| Desktop app | Electron |
| Desktop UI | React + Vite |
| Local runtime | [Bun](https://bun.sh) |
| Terminal UI | React + [Ink](https://github.com/vadimdemedes/ink) |
| CLI parsing | Commander.js |
| API | Anthropic SDK |
| Protocols | MCP, LSP |

## Acknowledgements

Thanks to [https://github.com/NanmiCoder/cc-haha](https://github.com/NanmiCoder/cc-haha) for the foundation and inspiration of this project.

---

## License

Current terms are the [cc-haha Community Source License 1.1](LICENSE). **No Claude** (section 1A) excludes Anthropic, its affiliates and those acting for them. For eligible users, noncommercial personal use and internal business operations are allowed; paid client work, commercial deliverables, paid customization or secondary development, commercial distribution, and paid services require prior written commercial permission; redistributions require visible source attribution. Existing 1.0 and MIT grants and third-party licenses remain valid. See the [licensing guide](LICENSING.md). This is source-available, not an OSI-approved open-source license.

Original reused agent-desktop code remains under Apache-2.0; the project's Community Source License does not add restrictions to those existing grants. Third-party dependencies retain their own licenses; see [Third-Party Licenses](THIRD_PARTY_LICENSES.md).
