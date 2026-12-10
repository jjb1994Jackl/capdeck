---
name: capdeck
description: Install and operate CapDeck, a local-first multi-agent command center that unifies desktop agents (Codex, Antigravity, Claude, Grok), ACP/CLI agents (Qwen Code, Kimi Code, DeepSeek Harness, CodeBuddy, MiniMax Code, Gemini CLI, OpenCode, Hermes, ZCode, OpenClaw), and OpenAI-compatible APIs (DeepSeek, DashScope, BigModel, Moonshot, Ollama, etc.) in one web and mobile workbench. Trigger when the user asks to install CapDeck, set up a local multi-agent control center, connect domestic or overseas agents, check workbench status/approvals, dispatch tasks, or configure phone remote access.
---

# CapDeck Operator Skill

You are helping the user install or operate **CapDeck** (AI 军团指挥台) with minimal friction. Speak naturally; do not dump raw commands unless the user asks.

## One-Sentence Installation Workflow

One Skill works for **all** supported agents (both overseas and domestic). Do **not** force the user to choose between a "Global version" and a "China version" — CapDeck defaults to unified `hybrid` auto-discovery and automatically connects every installed agent on this machine.

1. **Locate or fetch the full source**:
   - If this Skill lives inside a cloned CapDeck repository or an unpacked `capdeck-full.zip` (i.e., `vite.config.ts` and `package-lock.json` exist at the parent root), use that root directory directly.
   - If the user gave you a GitHub repo URL (e.g. `https://github.com/jjb1994Jackl/capdeck`), clone it into `~/.capdeck/app` (`git clone --depth 1 <repo-url> ~/.capdeck/app`) and work from `~/.capdeck/app`.
   - If installed standalone from `capdeck-skill.zip`, get `capdeck-full.zip` from [GitHub Releases](https://github.com/jjb1994Jackl/capdeck/releases), unpack it, and pass `--source <path-to-full-source>`.
2. **Auto-discover installed agents (~30 ms, read-only)**:
   - Run `node bin/capdeck.mjs probe --json`.
   - Note `detectedAgents`, `platform`, `node`, and `port`.
3. **Install with zero-friction defaults**:
   - Preview first if the user only asked to check: `node bin/capdeck.mjs install --dry-run`.
   - When installing: run `node bin/capdeck.mjs install` (defaults to unified `hybrid` auto-discovery across all installed overseas & domestic engines). Add `--cn-mirror` if npm downloads are slow in Mainland China, or `--autostart` on macOS if the user wants login startup.
   - On Linux or Windows, follow the returned `commands` (`npm ci`, `npm run build`, start command).
   - Register this Skill for shared use across local AI assistants when appropriate:
     ```sh
     mkdir -p ~/.agents/skills && ln -sfn "<capdeck-root>/skills/capdeck" ~/.agents/skills/capdeck
     ```
     (Also link into `~/.claude/skills/capdeck` or `~/.gemini/config/skills/capdeck` if those directories already exist.)
4. **Verify and hand back**:
   - Run `node bin/capdeck.mjs doctor`.
   - Report the local workbench URL (default `http://127.0.0.1:4100`), which agents were detected automatically, and remind macOS users to grant Accessibility permission once if they use native desktop adapters.

## Daily Control Commands

Use `node bin/capdeck.mjs <command>` (or `capdeck` / `acc` if linked globally; run `--help` for syntax):

- **Check live engine status**: `node bin/capdeck.mjs status`
- **Review pending approvals**: `node bin/capdeck.mjs approvals`
  - Only answer an approval card (`--card <id> --choice <n>` or `--text <msg>`) after the human user explicitly confirms the decision.
- **Dispatch work to an engine or orchestration preset**:
  - To an engine/session: `node bin/capdeck.mjs dispatch --engine <id> [--session <id>] --prompt "<task>"`
  - To an orchestration blueprint: `node bin/capdeck.mjs dispatch --preset <blueprint-id> --prompt "<task>"`
  - Keep the same `--id <uuid>` when retrying so dispatch remains idempotent.
- **Configure phone remote access**:
  - Read [remote access guide](references/remote-access.md) and run `node bin/capdeck.mjs remote-init --mode <lan|ssh-cn|tailscale|cloudflare> ...`.
- **Configure optional API keys, custom CLI paths, or IM webhooks**:
  - Read [profiles and credentials](references/profiles.md). Never store plaintext secrets in `~/.acc/config.json`; keep keys in process env or a `0600` `.env` file.

## Safety Boundaries

- `probe` is strictly read-only and never launches agents.
- Child agents invoked by CapDeck inherit `ACC_CHILD_AGENT=1`, which blocks recursive installation, remote gateway changes, dispatch, and approval decisions.
- Never publish, expose unauthenticated ports, or approve high-risk external actions without explicit user confirmation.
