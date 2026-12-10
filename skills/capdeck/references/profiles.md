# CapDeck Configuration, Profiles, and Credentials

CapDeck reads `ACC_CONFIG_FILE` or `~/.acc/config.json`.

By default (no config file needed), CapDeck runs in unified **`hybrid` auto-discovery mode**: every supported overseas and domestic engine installed on this machine is discovered automatically. You only need to write `~/.acc/config.json` when you want to filter engines, add API-backed providers (e.g. DeepSeek, DashScope, Ollama), override CLI launch flags, or enable IM webhook notifications.

```json
{
  "profile": "hybrid",
  "locale": "zh-CN",
  "enabledEngines": ["codex", "antigravity", "qwen-code", "kimi-code", "api-deepseek", "api-ollama"],
  "blueprints": ["multi-agent-dev", "content-studio-demo"],
  "artifactRoots": ["~/.acc/artifacts"],
  "engines": {
    "api-deepseek": { "envFile": "~/.acc/models.env", "model": "deepseek-chat" }
  },
  "notifications": [
    { "channel": "feishu", "urlEnv": "ACC_FEISHU_URL", "secretEnv": "ACC_FEISHU_SECRET", "envFile": "~/.acc/notify.env" }
  ]
}
```

## Credential Rules

- Never place API keys, tokens, or webhook URLs directly inside `config.json`.
- Store secrets either in the server process environment or in a regular file owned by the current user with mode `0600` on Unix (restricted to the current account ACL on Windows), referenced via `envFile`.
- See `src/server/config/openai-providers.json` for built-in environment variable names and public endpoints (DeepSeek, DashScope, BigModel, Moonshot, Volcengine Ark, MiniMax, SiliconFlow, OpenAI, OpenRouter, Ollama).
- Ollama connects to local loopback (`http://127.0.0.1:11434/v1`) and requires no API key.

## ACP and One-Shot CLI Overrides

- `src/server/config/acp-registry.json` lists auto-discovered CLI tools across overseas and domestic ecosystems.
- Use `engines.<id>.bin` and `engines.<id>.args` to pin a verified binary path or custom flags.
- ACP adapters start an isolated child process per turn, reconstruct bounded conversation context, and reject unsolicited client permission requests automatically.
- One-shot CLI adapters pass prompts via stdin unless an argument is `{prompt}`; `{sessionId}` expands to the local conversation UUID.

## Webhook Notifications

Supported channels: `feishu`, `dingtalk`, `wecom`, `slack`, `discord`, `telegram`.
- Configure `urlEnv` (and optional `secretEnv` for Feishu/DingTalk signing; `chatIdEnv` for Telegram).
- Webhook payloads send concise approval reminders without leaking conversation transcripts or credentials.
