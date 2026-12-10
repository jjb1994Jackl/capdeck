# Contributing to CapDeck / 参与 CapDeck 贡献

Issues and pull requests are welcome in English or Simplified Chinese. Please keep each PR focused on one fix, adapter, or documentation change and describe the behavior it changes.

欢迎用简体中文或英文提交 Issue 和 PR。每个 PR 聚焦一项修复、一个适配器或一项文档改动，并说明用户能观察到的变化。

## Set up / 本地准备

Use Node.js 22.16 or later. Windows, macOS, and Linux run the automated checks. Test native integrations on a supported OS with the matching app version and permissions.

```sh
git clone https://github.com/jjb1994Jackl/capdeck.git
cd capdeck
npm ci --ignore-scripts
```

For interactive development, use an unused port pair. For example, run `PORT=4110 npm run dev` on macOS/Linux or `$env:PORT = '4110'; npm run dev` in PowerShell. The web dev server uses the chosen port and the backend uses the next port.

## Contribution paths / 四条贡献通道

| Path / 通道 | Where to start / 入口 | Evidence / 验收 |
| --- | --- | --- |
| Native desktop adapter / 原生桌面适配器 | [Desktop adapter guide](docs/add-agent.md), `src/server/plugins/` and `src/server/native/` | Preserve the original session and native execution. Report app version, OS and architecture, and verify the supported actions in the original app. |
| ACP and CLI registry or bridge / ACP 与 CLI 注册表及桥接 | `src/server/config/acp-registry.json`, `src/server/acp-bridge.ts` | Document the executable, tested version, protocol and command. Use local mocks for lifecycle, permission and output handling where applicable. |
| OpenAI-compatible API preset / OpenAI 兼容 API 预设 | `src/server/config/openai-providers.json`, `src/server/openai-compat-bridge.ts` | Cite official documentation for a public endpoint and model. Test auth, streaming and failures with a mock endpoint and synthetic keys. |
| Domestic desktop integration guide / 国产桌面端接入规范 | [Compatibility](docs/compatibility.md), `docs/agents/` | Document the official download and test procedure. Mark integration and live acceptance as pending until there is evidence. |

Keep per-engine differences inside the adapter, plugin, or registry. The shared [plugin contract](src/shared/contract.ts) and UI should express capabilities that apply to multiple engines. Use the native session for native adapters and use ACP/CLI or the API transport for engines registered through those channels.

单一引擎的特判放在适配器、插件或注册表。共享核心按通用能力建模。原生桌面适配保留原会话与原生执行，独立 ACP、CLI 和 API 引擎按各自协议接入。测试数据使用模拟会话。请勿上传真实聊天截图、凭据、未脱敏日志或本地会话库。

## Before opening a PR / 提交 PR 前

Run all three commands / 本地三项必跑：

```sh
npm run check
npm test
node scripts/release/audit-oss.mjs
```

- Include versions, reproduction steps, test results and limitations. / 附版本、复现步骤、测试结果和适用范围。
- Add English mappings in `src/client/js/i18n.ts` for new user-facing Chinese strings. / 新增中文界面或服务端文案时同步英文映射。
- Use [private vulnerability reporting](SECURITY.md) for security findings. / 漏洞按安全文档走私密上报。

CapDeck is based on [Agent Frontdesk 0.3.1](https://github.com/Phz-06/agent-frontdesk/tree/3151d8096813a01613a0fb1e71ef089f0e76a69f) and retains the upstream [MIT license and attribution](LICENSE).
