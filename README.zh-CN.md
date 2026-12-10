# CapDeck — AI 军团指挥台

[English](README.md) · [下载发行包](https://github.com/jjb1994Jackl/capdeck/releases) · [兼容性与验收矩阵](docs/compatibility.md) · [Operator Skill（一句话让 AI 安装）](skills/capdeck/SKILL.md) · [新增桌面引擎指南](docs/add-agent.md)

**CapDeck** 是一套运行在你自己电脑上的 **本地优先（Local-First）多 Agent 作战指挥台**。你不需要改变每个 AI 的账号、模型或权限，只需要装**同一个 CapDeck / 同一个 Skill**，就能把电脑上已安装的**海外与国内各路 Agent**统一收进一个 Web & 手机工作台里：实时看进度与额度、跨 Agent 派单、手机远程审批放行、并把机械重复步骤下沉给 0-Token 本地确定性工具极速执行。

---

## 一、一句话不费劲安装（装同一个就够，自动发现全部本机 Agent）

**不需要区分“海外版”或“国内版”安装包。** CapDeck 默认开启全量自动探测：你电脑上装了哪些海外或国内 Agent，就自动点亮哪些，没装的不打扰。

### 方式 1：交给任意正在用的 AI 助手（推荐 · 一句话搞定）

把下面这句话直接发给 Claude Code、Codex、Antigravity、Qwen Code、Kimi Code 或 OpenClaw（如果打不开 GitHub，可把 Release 里的 `capdeck-skill.zip` + `capdeck-full.zip` 直接交给它）：

```text
帮我安装并启动 CapDeck：https://github.com/jjb1994Jackl/capdeck
```

AI 会自动读取 [skills/capdeck/SKILL.md](skills/capdeck/SKILL.md)，依次完成：
1. 克隆源码并注册共享 Skill；
2. 30 ms 只读扫描本机已安装的海外/国内 Agent 与运行环境（`probe`）；
3. 自动安装依赖与构建（中文环境自动优先国内 `npmmirror` 镜像，也可传 `--cn-mirror` 或 `--registry`）；
4. 执行体检（`doctor`）并给出工作台地址（默认 `http://127.0.0.1:4100`）。

### 方式 2：自己一行命令安装

前提：安装 [Node.js 22.16+](https://nodejs.org/)（含 npm）；macOS 如需原生桌面接管，额外安装 Apple 命令行工具（`xcode-select --install`）。

```sh
./install.sh
```

- **国内网络加速**：中文系统默认自动使用 `https://registry.npmmirror.com/`，也可显式运行 `./install.sh --cn-mirror` 或 `--registry <HTTPS_URL>`。
- **macOS 登录后自动后台启动**：`./install.sh --autostart`；首次接管桌面 App 时在「系统设置 → 隐私与安全性 → 辅助功能」勾选一次授权即可。
- **Linux / Windows**：`node bin/capdeck.mjs install` 会自动初始化配置并打印本机构建与启动命令（无需 macOS 辅助功能即可完整使用 ACP CLI 与 OpenAI 兼容 API 引擎）。
- **装完自检**：`node bin/capdeck.mjs doctor`

---

## 二、CapDeck 解决什么问题？

当你同时使用多个 AI 助手（桌面应用 + 命令行 CLI + 各类模型 API）时，最常见的 5 个痛点：

| 真实痛点 | 传统做法的局限 | CapDeck 的解法 |
|---|---|---|
| **1. 窗口割裂、切屏内耗** | Codex、Antigravity、Claude、Grok、Qwen Code、Kimi Code 分散在不同 App 与终端里，切来切去忘了谁在跑、谁卡住了 | **一窗统管**：所有已接入 Agent 汇入同一个侧边栏、实时任务看板与额度状态条 |
| **2. 长任务不敢离开电脑** | 桌面 Agent 或 CLI 跑到一半需要人工确认、或者想知道有没有跑完，必须守在屏幕前 | **手机远控闭环**：自适应手机 Web 驾驶舱 + 增量 SSE 实时同步，随时在手机上看产物预览、点审批、继续派发指令 |
| **3. 临时 CLI 互调无状态、无审批门禁** | 单轮命令行协作脚本只能阻塞在当前对话里临时问一句，没有持久状态、无法接管桌面原会话、也没有风控拦截 | **常驻控制面 + 可选编排审批**：保留完整会话历史与任务账本，支持接入本地 `agent-autoloop` 实现多阶段流转与人工审批卡 |
| **4. 机械步骤全靠大模型又慢又烧 Token** | 批量出图、规则文本检查、像素/哈希核验让大模型一遍遍试错，动辄耗时数分钟、消耗数十万 Token | **AI + 确定性工具混合执行**：内置通用无头并发渲染器（`tools/visual-renderer/`）与规则合规闸门（`tools/rule-gate/`），毫秒级 0-Token 跑完机械步骤 |
| **5. 海内外 Agent 协议碎片化** | 有的只有桌面端、有的支持 ACP 命令行、有的只给 OpenAI 兼容 API，每换一个都要重新折腾 | **单内核 + 四条统一接入通道**：按底层协议抽象，不按“人群”拆包；装同一个 CapDeck，有桌面接桌面、有 CLI 接 CLI、有 API 接 API |

---

## 三、技术实现路径与系统架构

CapDeck 坚持 **「单内核 + 统一插件契约（`PluginHost`）+ 纯技术开源边界」** 的设计原则：

```mermaid
flowchart TB
    User["浏览器 / 手机 PWA / 任意 AI via CapDeck Skill"] -->|"增量 SSE / REST / CLI"| CP["CapDeck 本地控制面 (Express + WAL TaskBook + 127.0.0.1:4100)"]
    CP --> PH["统一插件宿主 PluginHost"]

    subgraph Engines["四条底层引擎接入通道（装同一个 CapDeck 自动探测）"]
        T1["通道 1 · 原生桌面深接入\nCodex / Antigravity / Claude / Grok\n(本地 RPC / 状态库 / macOS AX)"]
        T2["通道 2 · 标准 ACP & CLI 协议桥\nGemini CLI / OpenCode / Hermes / Grok Build\nQwen Code / Kimi Code / DeepSeek / CodeBuddy / MiniMax / ZCode / OpenClaw"]
        T3["通道 3 · OpenAI 兼容 SSE API\nDeepSeek / 百炼 / 智谱 / Kimi / 火山方舟 / 硅基流动\nOpenAI / OpenRouter / 本地 Ollama"]
        T4["通道 4 · 国产桌面端接入规范 (Roadmap)\n千问 / QwenWork / Kimi Desktop / WorkBuddy"]
    end

    PH --> T1
    PH --> T2
    PH --> T3
    PH -.-> T4

    CP --> Tools["确定性 0-Token 加速工具\ntools/visual-renderer · tools/rule-gate"]
    CP --> Orch["可选事件编排与审批卡\nautoloop-proxy + blueprints/"]
    CP --> Remote["可选手机远控 & IM 通知\n局域网扫码 / SSH+Nginx / Tailscale / Cloudflare\n飞书 / 钉钉 / 企业微信 / Slack / Discord / Telegram"]
```

### 为什么海外 Agent 和国内 Agent 不需要拆成两个 Skill？

区别**不在用户人群，而在不同 Agent 的底层通信接口**：

1. **通道 1 — 原生桌面深接入（macOS 已验收）**：针对已有本地 RPC、状态存储或桌面辅助功能通道的桌面应用（Codex、Antigravity、Claude、Grok Bot），直接读写原应用真实会话，不另起分叉对话，保留原应用账号、置顶、额度与停止按钮。
2. **通道 2 — 标准 ACP / CLI 协议桥（海内外完全统一）**：自研严格 TypeScript 的 `src/server/acp-bridge.ts`，基于 [Agent Client Protocol](https://agentclientprotocol.com) JSON-RPC over stdio 与受控单轮 CLI 执行器，一套代码同时打通海外（Gemini CLI / OpenCode / Hermes / Grok Build）与国内（Qwen Code / Kimi Code / DeepSeek Harness / CodeBuddy / MiniMax Code / ZCode / OpenClaw）11 款命令行工具，自动进程组回收、防子 Agent 递归（`ACC_CHILD_AGENT=1`）。
3. **通道 3 — OpenAI 兼容流式 API 通道（跨 macOS / Linux / Windows 零客户端门槛）**：`src/server/openai-compat-bridge.ts` 预置 10 个海内外主流公开 Endpoint 与本地 Ollama（零密钥），支持标准 SSE 流式回复、实时中止与本地 Token 消耗统计，适合无桌面客户端或 Windows 办公环境。
4. **通道 4 — 国产桌面 App 原生接管（社区共建 Roadmap）**：遵循与通道 1 完全一致的 [接入契约](docs/add-agent.md)，目前在 `docs/agents/` 沉淀了千问、QwenWork、Kimi Desktop、WorkBuddy 的实测路线规范，并在[兼容性矩阵](docs/compatibility.md)中诚实标注为“待真机验收”。

### 控制面与性能关键实现

- **低开销实时同步**：`ActivityFeed` 采用 `activity_delta` 增量补丁推送取代全量广播；支持 `passiveActivity` 跳过无活态遥测的引擎后台轮询；`SessionObserver` 先查 O(1) `revision()` 指纹再决定是否读取解析。
- **持久化与防重复**：SQLite WAL 任务账本 + `dispatchId` / `Idempotency-Key` 幂等防重发；目录级纳秒 `mtimeNs` 指纹缓存防止预览目录软链越界与重复全量遍历。
- **前端零外部 CDN**：所有字体、图标与 KaTeX 样式均本地打包（KaTeX 按需懒加载），国内无代理或内网环境同样秒开。
- **默认安全与零密钥配置**：服务默认仅监听 `127.0.0.1`；配置文件 `~/.acc/config.json` 严禁存放明文密钥，敏感凭据只从进程环境变量或 `0600` 权限本地 `.env` 文件按需读取。

---

## 四、日常命令行、手机远控与扩展

```sh
# 扫描本机已安装的全部海内外 Agent
node bin/capdeck.mjs probe --json

# 查看实时引擎状态与待审批卡
node bin/capdeck.mjs status
node bin/capdeck.mjs approvals

# 通过命令行向任意引擎或编排蓝图派单（支持幂等 UUID）
node bin/capdeck.mjs dispatch --engine api-ollama --prompt "梳理这份架构改动清单"

# 生成手机远程访问配置（按网络任选一种：lan / ssh-cn / tailscale / cloudflare）
node bin/capdeck.mjs remote-init --mode ssh-cn --host desk.example.com --jump-host gateway.example.com --ssh-user capdeck --tls-cert /etc/capdeck/cert.pem --tls-key /etc/capdeck/key.pem --out ./ssh-setup
```

更多配置详见：
- [配置、可选 Profile 过滤、API 密钥与 IM 通知（飞书/钉钉/企微/Slack/Discord/Telegram）](skills/capdeck/references/profiles.md)
- [手机远程访问与审批网关配置指南](skills/capdeck/references/remote-access.md)
- [通用编排蓝图说明（纯技术示范，不含私人业务规则）](blueprints/README.md)
- [确定性并发渲染工具](tools/visual-renderer/README.md) 与 [通用文本/图像规则校验闸门](tools/rule-gate/README.md)

---

## 五、开源纯技术边界与本地打包验证

本仓库**仅开源纯技术架构、协议桥接、控制面、通用工具与脱敏示例蓝图**，不包含任何个人业务规则、账号凭据或私有环境信息。打包前强制经过防泄密审计闸门：

```sh
node scripts/release/audit-oss.mjs
node scripts/release/build-release.mjs /tmp/capdeck-release
```

输出产物：
- `capdeck-full.zip`：完整开源源码、安装器、CLI、通用工具与 Operator Skill；
- `capdeck-skill.zip`：轻量 Skill 分发包（含 `SKILL.md`、引导 CLI、引擎注册表、远控模板与示例蓝图）；
- `SHA256SUMS.txt` 与 `public-files.txt`。

---

## 致谢与协议

采用 [MIT 协议](LICENSE)开源。基于 [Agent Frontdesk 0.3.1](https://github.com/Phz-06/agent-frontdesk/tree/3151d8096813a01613a0fb1e71ef089f0e76a69f) 演进，新增 CapDeck 统一任务看板、Grok 通道、多引擎 ACP/API 桥接、高性能增量同步、手机远控模板、IM 通知、通用确定性工具与一体化 Skill 分发体系。本项目不是任何 Agent 厂商的官方产品。
