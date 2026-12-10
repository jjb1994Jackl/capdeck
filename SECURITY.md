# CapDeck security / 安全说明

CapDeck is a local control plane. Local users and processes that can access the workbench can read its conversations and dispatch work through enabled agents. Keep access to the workbench and its runtime data under the intended local account.

## Security boundaries / 安全边界

- **Loopback and remote access / 回环与远程访问.** The server binds to `127.0.0.1`. Requests must use a local host name or an explicitly allowed host from a loopback proxy. For phone access, follow the [authenticated remote-access guide](skills/capdeck/references/remote-access.md) and keep the raw workbench port on loopback.
- **Same-origin writes / 同源写请求.** State-changing API requests with an `Origin` header must match the request origin. This check runs alongside host validation.
- **Local credentials / 本机凭据.** Provider and webhook secrets come from environment variables or a regular `.env` file owned by the current user, with mode `0600` on Unix. Use a user-only ACL on Windows. CapDeck's JSON configuration references credential sources and does not store plaintext keys. Existing native agents keep their own sign-in.
- **Child process limits / 子进程限制.** ACP and CLI children receive `ACC_CHILD_AGENT=1` to block recursive CLI installation, remote setup, dispatch and approval decisions. This marker is a CapDeck guard. OS and engine permissions govern the child process itself.
- **File isolation / 文件隔离.** File preview resolves real paths and restricts access to approved roots. Orchestration artifact responses use a sandboxed content security policy. Uploads are served as downloads, and remote images in Markdown replies are blocked.
- **Desktop permissions and records / 桌面权限与记录.** Scope macOS Accessibility to the dedicated CapDeck launcher when installed. Store task databases, uploads, exports and logs locally. Keep them out of public reports, along with real chats, credentials and private paths.

## Reporting a vulnerability / 私密漏洞上报

Use **Report a vulnerability** under [CapDeck Security](https://github.com/jjb1994Jackl/capdeck/security) to send a private report. If the option is unavailable, contact a maintainer through a verified private channel before sharing any details. Keep security findings out of public issues.

请在 CapDeck 的 Security 页面选择 **Report a vulnerability** 私密提交。如果入口不可用，请通过已核实的私密渠道联系维护者，再提供细节。报告可用中文或英文，请附受影响的版本或提交、最小复现步骤和影响，并脱敏相关证据。
