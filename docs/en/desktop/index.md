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

Start a new chat in **Standard mode** in a local project. Turn on **Research Brainstorm** beside the composer and enter your question and source locations together. When you send, Cloudspire connects **Research library**, **GitHub tracking** and **Brainstorm** automatically and uses them as needed.

For example, ask “Use the public temperature table in this project to compare the new and old forecasts and check whether missing observations change the conclusion.” The [weather research guide](../cases/weather-research.md) covers error checks, complete calendar periods for small tables and tracing citations back to papers.

With no sources selected, the agent may call the model and permitted tools over multiple rounds. When available, it uses the read-only `ResearchStudy` tool to organize checks. Chat shows short steps such as **Compare measurements** and **Review evidence**. **Records checked** means the evidence was matched to the objectives. The conclusion still needs validation. If you see **Evidence incomplete**, ask which comparison is missing.

**A local session can still use an external model.** Keep private data, paths and tool output within the approved environment by default. Before sending, confirm that the current model and tools may receive the material.

- **Local table analysis** works with Research Brainstorm off. Send a CSV or TSV path on its own line to inspect columns, missing data and numeric ranges. Keep the results open and ask “Compare forecast against obs and report errors and correlation.” Substitute the actual column names. Calculations run locally on rows valid for both columns. Handle numeric missing-data codes and check units and time coverage first. See the [local table guide](../cases/weather-research.md#local-tables) for file limits and threshold trials.
- Put each paper PDF or folder path on its own line. By default, Cloudspire imports the specified editions into the library and selects them. Only top-level PDFs are read. Turn on Research Brainstorm to propose hypotheses from selected excerpts, seek counterexamples and critique the proposals. Add a question on a new line or follow up in the same box.
- With Research Brainstorm on, GitHub repositories you name join the local watchlist and sync anonymously when needed. Put a public repository link and paper paths on separate lines in one message to compare both sources. With Research Brainstorm off, a repository link on its own prompts you to confirm in chat.
- A **research record for selected sources** uses at most **two model calls** per round. The question, excerpts and proposals for review may go to the displayed model. This limit applies only to that record. To organize the selected sources on this machine without calling a model, include “local only” in the same message.
- Expand **Research record** to check citations and original pages, especially PDF math symbols, subscripts and superscripts. After locating a quote, verify the publication separately and read the surrounding text to decide whether the paper supports the conclusion. Export records you want to keep before replacing the sources or turning the switch off. Imported papers and the watchlist stay in the project.

For source management, manual budgets or earlier records, open **Research** in the sidebar. Research Brainstorm leaves context insights and memory mode unchanged. It grants no permission to retrieve history.

| Goal | Where to start | What to check |
| --- | --- | --- |
| Organize papers | Research → Research library | Papers and notes belong to the project. Looking up metadata online and sharing a selection in chat are separate actions. |
| Track a repository | Research → GitHub tracking | A watchlist stays in the project. Choose when to refresh, get alerts or share evidence with a model. Reading private sources requires online verification. |
| Test a hypothesis | Research → Brainstorm | Paste material into **Compare sources** with a zero model budget, or try **Local calculation**. |
| [Inspect context use](./sessions.md#context-insights) | Context next to the session title → Enable insights for this session | Find a spike in input, compare agent usage or review recent local sessions on the dashboard. |
| [Recall earlier work](./sessions.md#session-memory) | Right-click a local CLI session → Session memory | Supported sessions default to Standard. **Billion Context** keeps a local archive. History tools need separate permission. |

To try a calculation first, jump to the [exercise without a model](../cases/weather-research.md#practice). Local calculation samples stay on the machine. For samples restricted to a cluster, follow [the Linux and HPC instructions](../cases/weather-research.md#offline) where the data already lives.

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
