---
title: Desktop feature map
nav_title: Feature map
description: Everything the desktop app can do, on one screen, with a link to each page.
order: 0
---

# Desktop feature map

The desktop app puts "talking to Claude" and "seeing what it actually changed" in the same window: projects and history on the left, the conversation in the middle, files, diffs, and a browser preview one click away on the right.

This page is a map, not a manual. One line per feature — click through for the details. If you haven't installed it or connected a model yet, start with [Get started](../start/index.md).

To learn by doing, choose a task from the [practical guides](../cases/index.md).

## Three places to know

- **Sidebar** — under the brand seal: New session, Scheduled, Skills Market. Below that, the search bar and your projects and past sessions. Settings sits at the bottom. Drag the edge to resize it.
- **Tab bar** — sessions side by side, switched like browser tabs. The four buttons on the right are Activity, Open project, Open terminal, and Show/hide workspace.
- **Composer toolbar** — left to right: attachments, permission mode, launch location, context usage ring, model and effort, and the run button.

## What you'll use daily

- [Sessions, permissions, and review](./sessions.md) — starting a session, reading tool cards, answering permission prompts, undoing a turn that went wrong.
- [Workspace](./workspace.md) — the right-hand panel: changed files, diff review, line comments, isolated worktrees, built-in browser.
- [Settings reference](./settings.md) — all 16 tabs, one paragraph each: themes, languages, proxy, terminal, MCP, token usage.

## Research in a local session

In a local desktop project, send a PDF path or the path to a folder of papers in the chat box. Cloudspire imports the papers into the local project library and selects the editions you supplied. To also propose hypotheses, look for counterexamples and run an independent critique, turn on **Research Brainstorm** before sending.

- A path is enough. Put each path on its own line. A folder search reads PDFs at the top level only. You can add a question to the message or ask a follow-up in the same box.
- Send `Follow and sync GitHub pydata/xarray` to follow this public repository and fetch its activity. A repository link by itself asks you to confirm once in chat. Include the command and paper paths on separate lines in one message to compare both sources.
- With Research Brainstorm on, check the displayed model. Each study of selected sources makes up to two calls with the question, selected excerpts and proposals for critique. Include “local only” to keep the work on your machine. Calculation samples always stay local.
- Expand **Research record** to check citations and original pages. Export records you want to keep before changing sessions, replacing the sources or turning the switch off. Imported papers and the watchlist stay in the project.

For source management, manual budgets or earlier records, open **Research** in the sidebar. Memory defaults to **Standard**. Each module applies to the selected session.

| Goal | Where to start | What to check |
| --- | --- | --- |
| Organize papers | Research → Research library | Papers and notes belong to the project. Looking up metadata online and sharing a selection in chat are separate actions. |
| Track a repository | Research → GitHub tracking | A watchlist stays in the project. Choose when to refresh, get alerts or share evidence with a model. Reading private sources requires online verification. |
| Test a hypothesis | Research → Research Brainstorm | Paste material into **Compare sources** with a zero model budget, or try **Local calculation**. Export results before switching sessions or closing the window. |
| Inspect context use | Context usage ring in the composer → Context insights | After a conversation, inspect the local request timeline. The dashboard can include other recent sessions. Basic usage stays visible when insights are off. |
| Recall earlier work | Right-click a supported local CLI session → Session memory | **Billion Context** keeps a local archive. Authorize history tools separately for the next message if the model may read earlier content. |

Try [the weather research walkthrough](../cases/weather-research.md) without a model. For restricted samples, follow [the Linux and HPC instructions](../cases/weather-research.md#offline) where the data already lives.

## Getting more work out of it

- [Subagents](./agents.md) — when to delegate, which agents ship built in, how to write your own.
- [Skills and the Skills Market](./skills.md) — what a skill is, how it differs from an agent, what to check before installing one.
- [Scheduled tasks](./schedule.md) — have Claude review yesterday's commits every morning.
- [Computer Use](./computer-use.md) — control other apps on macOS without taking over your physical mouse or keyboard.

## Continuing somewhere else

- [Cloud deployment and remote connection](../server/index.md) — run cloudspire 24/7 on a Mac mini or Linux cloud VM and connect from your laptop's Desktop app.
- [Phone (H5) and IM](./remote.md) — scan a QR code to continue the same session in your phone's browser, or chat from WeChat, Feishu, or Telegram.
- [IM integrations](../im/index.md) — full setup steps for each supported messaging platform.

## Making it yours

- [Desktop pet](./pets.md) — a little robot that floats on your desktop and shows you how the current task is going. Off by default.

## Curious how it works inside

The pages above cover usage. For architecture and source, start at the [architecture overview](../internals/index.md); the desktop process boundaries are in [Desktop Architecture](../internals/desktop.md).
