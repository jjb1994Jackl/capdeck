# CapDeck — Local-First Multi-Agent Command Center

[简体中文](README.zh-CN.md) · [Download Releases](https://github.com/jjb1994Jackl/capdeck/releases) · [Compatibility Matrix](docs/compatibility.md) · [Operator Skill (One-Sentence AI Install)](skills/capdeck/SKILL.md) · [Add a Desktop Engine](docs/add-agent.md)

**CapDeck** is a persistent, **local-first command center** that unifies your AI agents — native desktop apps, ACP/CLI coding agents, and OpenAI-compatible APIs — into one web and mobile cockpit. You keep every agent's own account, model, and permissions; CapDeck brings live status, unified task tracking, phone approvals, optional event-driven orchestration, and zero-token deterministic helper tools under one roof.

---

## 1. Effortless One-Sentence Install (One Skill, All Agents)

**No split between "Global" and "China" installers.** CapDeck defaults to unified auto-discovery (`hybrid`): it scans your machine in ~30 ms and automatically connects every supported overseas or domestic agent you already have installed.

### Option A: One Sentence to Any AI Assistant (Recommended)

Paste this single sentence to Claude Code, Codex, Antigravity, Qwen Code, Kimi Code, or OpenClaw (or hand it `capdeck-skill.zip` + `capdeck-full.zip` from Releases):

```text
Install and start CapDeck for me: https://github.com/jjb1994Jackl/capdeck
```

Your AI reads [skills/capdeck/SKILL.md](skills/capdeck/SKILL.md), probes installed engines, installs dependencies (auto-selecting an HTTPS mirror if needed), links the shared Skill, runs `doctor`, and hands you `http://127.0.0.1:4100`.

### Option B: One-Line Terminal Install

Prerequisites: [Node.js 22.16+](https://nodejs.org/) with npm. On macOS, also run `xcode-select --install` if you use native desktop adapters.

```sh
./install.sh
```

- **Mainland China mirror**: auto-selected on Chinese system locales, or pass `./install.sh --cn-mirror` / `--registry <HTTPS_URL>`.
- **macOS login startup**: `./install.sh --autostart`.
- **Linux / Windows**: `node bin/capdeck.mjs install` initializes your config and prints native build/start commands for ACP CLI and OpenAI-compatible API engines.
- **Health check**: `node bin/capdeck.mjs doctor`

---

## 2. What Problems Does CapDeck Solve?

| Real Pain Point | Limitation of Ad-Hoc Tools | How CapDeck Solves It |
|---|---|---|
| **1. Window & terminal sprawl** | Desktop apps and CLIs live in separate windows; hard to see who is busy, stuck, or out of quota | **One unified cockpit**: single sidebar, live task board, and quota/usage telemetry |
| **2. Tethered to your desk** | Long-running tasks require staying at your laptop to check progress or approve actions | **Phone-ready control loop**: mobile-responsive PWA + incremental SSE streams for live previews, approvals, and follow-up dispatches |
| **3. Stateless CLI peer scripts** | One-off CLI wrapper skills block inside one chat turn, cannot attach to native desktop sessions, and have no approval gate | **Persistent control plane + optional orchestration**: durable SQLite task book, native desktop session continuity, and human approval cards |
| **4. Slow, token-heavy mechanical steps** | Running LLMs to batch-render images or verify text/pixel constraints wastes minutes and hundreds of thousands of tokens | **AI + deterministic local tools**: built-in generic headless batch renderer (`tools/visual-renderer/`) and rule/hash verifier (`tools/rule-gate/`) |
| **5. Fragmented agent protocols** | Some agents expose desktop UIs/RPC, others expose ACP stdio, and others expose HTTP APIs | **One core, four unified adapter tracks**: install one CapDeck Skill and connect every agent through its strongest native protocol |

---

## 3. Technical Architecture & Implementation Path

```mermaid
flowchart TB
    User["Browser / Mobile PWA / Any AI via CapDeck Skill"] -->|"Delta SSE / REST / CLI"| CP["CapDeck Control Plane (Express + WAL TaskBook + 127.0.0.1:4100)"]
    CP --> PH["Unified PluginHost Contract"]

    subgraph Engines["Four Engine Adapter Tracks (Auto-Discovered by One Install)"]
        T1["Track 1 · Native Desktop Bridges\nCodex / Antigravity / Claude / Grok\n(Local RPC / Session DB / macOS AX)"]
        T2["Track 2 · Standard ACP & CLI Bridge\nGemini CLI / OpenCode / Hermes / Grok Build\nQwen Code / Kimi Code / DeepSeek / CodeBuddy / MiniMax / ZCode / OpenClaw"]
        T3["Track 3 · OpenAI-Compatible SSE API\nOpenAI / OpenRouter / Ollama\nDeepSeek / DashScope / BigModel / Moonshot / Ark / MiniMax / SiliconFlow"]
        T4["Track 4 · Additional Desktop Guides (Roadmap)\nQianwen / QwenWork / Kimi Desktop / WorkBuddy"]
    end

    PH --> T1
    PH --> T2
    PH --> T3
    PH -.-> T4

    CP --> Tools["Deterministic 0-Token Tools\ntools/visual-renderer · tools/rule-gate"]
    CP --> Orch["Optional Event Orchestration & Approvals\nautoloop-proxy + blueprints/"]
    CP --> Remote["Optional Remote Gateways & Webhooks\nLAN QR / SSH+Nginx / Tailscale / Cloudflare\nSlack / Discord / Telegram / Feishu / DingTalk / WeCom"]
```

### Why One Skill Works Across Both Global and Domestic Agents

The difference is **adapter protocol, not user category**:

1. **Track 1 — Native Desktop Deep Integration (macOS)**: Connects directly to Codex, Antigravity, Claude, and Grok Bot native sessions via local RPC, read-only session stores, or user-authorized Accessibility — no forked CLI transcripts.
2. **Track 2 — Universal ACP & One-Shot CLI Bridge**: `src/server/acp-bridge.ts` implements a strict TypeScript [Agent Client Protocol](https://agentclientprotocol.com) JSON-RPC stdio client plus controlled one-shot CLI execution across 11 global and domestic CLIs (`src/server/config/acp-registry.json`), with process-group cleanup and `ACC_CHILD_AGENT=1` anti-recursion guards.
3. **Track 3 — OpenAI-Compatible SSE API Workers**: `src/server/openai-compat-bridge.ts` provides zero-client streaming chat, abort handling, and token accounting across 10 cloud providers plus local Ollama (`src/server/config/openai-providers.json`) on macOS, Linux, and Windows.
4. **Track 4 — Desktop Expansion Guides (Honest Roadmap)**: `docs/agents/` documents verified onboarding paths for Qianwen, QwenWork, Kimi Desktop, and WorkBuddy using the shared [desktop engine contract](docs/add-agent.md); marked honestly as guides pending live field verification in [docs/compatibility.md](docs/compatibility.md).

### Key Control-Plane Engineering Choices

- **Low-overhead real-time updates**: Incremental `activity_delta` SSE patches instead of full broadcasts, `passiveActivity` suppression for idle UI bridges, O(1) `revision()` checks before history parsing, and SQLite WAL task storage.
- **Zero external frontend CDNs**: Fonts, icons, and lazy-loaded KaTeX assets are bundled locally so the workbench loads instantly even in offline or restricted networks.
- **Zero-secret config**: Listens only on loopback (`127.0.0.1`) by default; `~/.acc/config.json` rejects plaintext secrets and loads credentials only from process env or `0600`-protected `.env` files.

---

## 4. Daily CLI, Remote Access & Releases

```sh
node bin/capdeck.mjs probe --json
node bin/capdeck.mjs status
node bin/capdeck.mjs approvals
node bin/capdeck.mjs dispatch --engine api-ollama --prompt 'Summarize this architecture plan'
node bin/capdeck.mjs remote-init --mode tailscale --host desk.tailnet.example --out ./tailscale-setup
```

- [Profiles, optional engine filtering, credentials & IM webhooks](skills/capdeck/references/profiles.md)
- [Phone remote access gateways (LAN QR, SSH+Nginx, Tailscale, Cloudflare)](skills/capdeck/references/remote-access.md)
- [Generic orchestration blueprints](blueprints/README.md)
- [Deterministic visual renderer](tools/visual-renderer/README.md) & [text/image rule gate](tools/rule-gate/README.md)

### Pure-Tech Open-Source Release Audit & Packaging

This repository open-sources **pure technical architecture, adapters, control plane, generic tools, and sanitized demo blueprints only** — enforced by a hard audit gate before packaging:

```sh
node scripts/release/audit-oss.mjs
node scripts/release/build-release.mjs /tmp/capdeck-release
```

Outputs `capdeck-full.zip`, `capdeck-skill.zip`, `SHA256SUMS.txt`, and `public-files.txt`.

---

## License & Attribution

[MIT](LICENSE). Built on [Agent Frontdesk 0.3.1](https://github.com/Phz-06/agent-frontdesk/tree/3151d8096813a01613a0fb1e71ef089f0e76a69f). CapDeck is an independent open-source project and is not affiliated with any agent vendor.
