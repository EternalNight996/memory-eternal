# 🧠 memory-eternal — a second brain your AI can trust

<p align="center"><img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/icon-400.png" width="92" height="92" alt="memory-eternal icon" /></p>

<p align="center"><img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/hero.png" width="100%" alt="memory-eternal: local, reviewable, cloud-syncable long-term memory for AI" /></p>

<p align="center">
  <img src="https://img.shields.io/github/stars/EternalNight996/memory-eternal?style=flat" alt="stars" />
  <img src="https://img.shields.io/npm/v/@mengbot/mem" alt="npm" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="license" />
</p>

**English** · [简体中文](README.md)

A local SQLite knowledge base with a human review gate. One vault serves DSH, Claude Code, Codex, Cursor
and any MCP client. Writes queue up for approval; reads use FTS5 + vector recall.

> **v0.58.0 (stable)**: the Minimal UI now has **Load more** (server-side offset paging — a 10k+ vault is
> browsable, not just the first 150 cards); off-screen cards skip layout/paint via `content-visibility`;
> appending stops at 600 cards and points you at filters. 0.57.0 brought **two UI templates**
> (Classic / Minimal — switch in the top bar, no reload, no lost state), a **Flow view**,
> **two-line source rows**, host embedding params, and a separate Minimal chunk so classic users pay only
> **+1.7 KB** on first paint. See
> [CHANGELOG](https://github.com/EternalNight996/memory-eternal/blob/main/docs/CHANGELOG.md) ·
> [PERF](https://github.com/EternalNight996/memory-eternal/blob/main/docs/PERF.md).

---

## ✨ The three things that matter

| | |
|---|---|
| **Local first, cloud optional** | The vault is just `~/.dsh/memory-vault-ok/memory-eternal.db` — works offline. Sign in to cloud and the same cards follow you across machines and agents. |
| **Review before it lands** | Every agent write enters a pending queue. Reject / revise / archive all leave an audit trail; deletes go to trash (30 days). |
| **One vault, many hosts** | DSH plugin · MCP (stdio + Streamable HTTP) · CLI/TUI · Web panel. 15 hosts — see [docs/INTEGRATIONS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/INTEGRATIONS.md). |

## 🎨 Two UI templates (since v0.57)

Top bar has `Classic | Minimal`. Switching is instant: **no reload, no lost search, the open card follows you**.
The choice is stored in `localStorage`; the URL wins (`?ui=minimal` for deep links / iframes).

| Classic (default) | Minimal |
|---|---|
| Everything: sidebar, review center, backup, settings, skins, graph | Search / cards / flow / graph / detail only — denser, faster first paint |
| 3 columns, same card component | Same cards + **two-line source**: `💬 private · sender · bot` / `QQ … · session …` |

<p align="center">
  <img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/minimal-cards.png" width="100%" alt="Minimal UI: card list with two-line source rows" />
</p>

Minimal also ships a **Flow** view (source → bus → columns by type/scene/bot) and keeps the **Graph** view.
Its code is a separate chunk (`web/minimal.js`, 86 KB) loaded only when you switch — classic users don't pay for it
(measurements: [docs/PERF.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/PERF.md)).

### Embed it in your own product (rename / recolor / hide tabs — no code changes)

```text
http://127.0.0.1:7999/?ui=minimal&title=AutoKill%20Purge&accent=%237c3aed&hide=flow,graph
```

| Param | Effect |
|---|---|
| `?ui=classic` / `?ui=minimal` | Template (default classic) |
| `?title=<text>` | Brand name in the top bar |
| `?accent=#rrggbb` | Accent: active tab, source filters, detail highlights |
| `?hide=flow,graph` | Drop views you don't need |

<p align="center">
  <img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/minimal-embed.png" width="100%" alt="Host-customized minimal UI" />
</p>

Source fields (optional, degrade gracefully) and the API contract: [docs/EMBED.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/EMBED.md).

## ⚡ Quick start

```bash
# DSH desktop / web: install the plugin, reopen DSH -> sidebar "Memory"
dsh plugin --profile desktop add @mengbot/mem

# Same vault for Claude Code / Codex / Cursor (MCP)
npm i -g @mengbot/mem && dsh-memory connect claude     # codex / cursor too

# Any MCP client (MengBot / OpenClaw / Hermes …)
npx -y -p @mengbot/mem dsh-memory mcp

# Browser / terminal
dsh-memory open                                         # http://127.0.0.1:7999
npx -y -p @mengbot/mem dsh-memory tui                   # live review queue in the terminal
```

`memory`, `mem` and `dsh-memory` are the same command. Vault location:
`MEMORY_VAULT_DIR` / `MEMORY_DB_FILE` / `MEMORY_WEB_PORT`.

## 🧩 Hosts (summary)

DSH (bundled panel) · Claude Code · Codex · Cursor · Windsurf · Cline · Gemini CLI · Antigravity ·
Qwen Code · Kimi CLI · OpenClaw · Hermes · MengBot · remote agents over `POST /memory-eternal/api/mcp`.
Full table and gotchas: [docs/INTEGRATIONS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/INTEGRATIONS.md).

MCP exposes 5 tools: `memory_recall` / `memory_capture` / `memory_stats` / `memory_audit_list` / `memory_revise`.

## ☁️ Cloud memory (optional)

```bash
MEMORY_CLOUD=1 node lib/web.js --port 7999               # start a cloud instance (admin token is generated for you)
dsh-memory cloud keys issue --owner alice --note laptop  # issue an access key (me_…)
# panel -> Settings -> Experimental -> Cloud connection -> URL + key -> Save & switch
```

Per-owner isolated SQLite, hot vault switching, upload/download with resume. Details in
[docs/README-full.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/README-full.md) and [docs/DEPLOY.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/DEPLOY.md).

## ⭐ Core memory

Approved "core" cards are injected into the system prompt every session (no `memory_recall` needed), with a
configurable count/char budget. Never store secret values in a core card — store a pointer to your credential catalog.

## 📚 Docs

- Full manual: [docs/GUIDE.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/GUIDE.md) ·
  中文手册 [docs/GUIDE.zh-CN.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/GUIDE.zh-CN.md)
- Deploy (Docker / systemd): [docs/DEPLOY.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/DEPLOY.md)
- Long-form guide: [docs/README-full.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/README-full.md) ·
  architecture [docs/ARCHITECTURE.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/ARCHITECTURE.md)
- Embedding params: [docs/EMBED.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/EMBED.md) ·
  perf [docs/PERF.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/PERF.md) ·
  hosts [docs/INTEGRATIONS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/INTEGRATIONS.md)
- Skins [docs/UI-SKINS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/UI-SKINS.md) ·
  changelog [docs/CHANGELOG.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/CHANGELOG.md)

**Release channels**: `vX.Y.Z` is stable (npm `latest` + GitHub Release + Gitee Release);
`vX.Y.Z-beta.N` / `-rc.N` are GitHub Pre-releases only and never move `latest`.

## 📄 License

MIT © EternalNight996
