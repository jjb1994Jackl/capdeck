# CapDeck Compatibility and Verification · 兼容性与验收矩阵

One CapDeck installation auto-discovers all available adapters below by **protocol track** (Native Desktop, ACP/CLI, OpenAI-Compatible API). Each row states honest verification scope.

| Track / 通道 | Surface / 目标 | Interface / 接口 | Evidence and limits / 验收证据与边界 |
|---|---|---|---|
| Track 1 · Native Desktop | Codex, Antigravity | Local RPC / native Mac adapters | Live workbench runs verified native session continuity, streaming, and recovery. |
| Track 1 · Native Desktop | Grok Bot | Native Mac chat & group bridge | Live runs verified main-bot receipts and group read/write. Hard stop depends on native app UI state. |
| Track 1 · Native Desktop | Claude | Native adapter (upstream) | Retained from upstream `Agent Frontdesk`. Live account & login-launch acceptance pending. |
| Track 2 · ACP / CLI | Gemini CLI, OpenCode, Hermes, Grok Build | ACP JSON-RPC stdio | Registered in `acp-registry.json`; protocol transport, streaming, cancel, and cleanup covered by mock tests. Verify local CLI version and login. |
| Track 2 · ACP / CLI | Qwen Code, Kimi Code, DeepSeek Harness, CodeBuddy, MiniMax Code | ACP JSON-RPC stdio | Registered in `acp-registry.json`; same universal ACP bridge as global CLIs, covered by mock tests. Verify vendor flags on your installed version. |
| Track 2 · ACP / CLI | ZCode, OpenClaw | One-shot CLI runner | Covered by mock tests; requires local CLI login and explicit enablement. |
| Track 3 · API Workers | OpenAI, OpenRouter, Ollama | OpenAI-compatible SSE | Loopback mock verifies streaming, abort, and token accounting. Runs on macOS, Linux, and Windows with zero desktop client required. |
| Track 3 · API Workers | DeepSeek, DashScope, BigModel, Moonshot, Volcengine Ark, MiniMax, SiliconFlow | OpenAI-compatible SSE | Preset public endpoints (zero keys stored) + loopback mock coverage. Set your own `0600` `.env` credentials (and Ark endpoint/model ID) locally. |
| Platform | macOS, Linux, Windows | Node.js 22.16+ workbench | macOS full build & CLI tested live. Linux/Windows bootstrap commands generated via `capdeck install`; field acceptance pending. |
| Remote & Notify | LAN QR, SSH+Nginx, Tailscale, Cloudflare; Feishu/DingTalk/WeCom/Slack/Discord/Telegram | Parameterized templates & HTTP webhooks | Template generation, auth/SSE flags, and webhook formatting covered by unit tests. Validate TLS certs & firewall rules in your environment. |

Launch flags reference [Grok Build ACP guide](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md), [ZCode non-interactive quickstart](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/01-quickstart.md), and [OpenClaw CLI reference](https://docs.openclaw.ai/cli/agent).

## Track 4 · 国产桌面端原生接入路线图（Roadmap）

以下四款国产桌面客户端目前仅提供**接入开发规范**，尚未实现适配器或完成真机验收（上表 CLI/API 通道验收结果不代表桌面 App 已接管）：

| 桌面客户端 | 当前状态 | 接入指南 |
|---|---|---|
| 普通千问 | 接入指南 / 待真机验收 | [docs/agents/qianwen.md](agents/qianwen.md) |
| 千问办公 QwenWork | 接入指南 / 待真机验收 | [docs/agents/qwenwork.md](agents/qwenwork.md) |
| Kimi Desktop (Chat & Work) | 接入指南 / 待真机验收 | [docs/agents/kimi.md](agents/kimi.md) |
| 腾讯 WorkBuddy | 接入指南 / 待真机验收 | [docs/agents/workbuddy.md](agents/workbuddy.md) |
