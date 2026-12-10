## Summary / 改动说明

<!-- What changes for users? Link the related issue if there is one. / 说明用户能看到的变化，有 Issue 时请关联。 -->

## Verification / 验证

- [ ] `npm run check` passes / 类型检查与构建通过
- [ ] `npm test` passes / 测试通过
- [ ] `node scripts/release/audit-oss.mjs` reports 0 violations / 开源审计无违规
- [ ] One focused change, with engine-specific logic kept in the adapter or registry / 单项改动，引擎专用逻辑放在适配器或注册表
- [ ] Test evidence uses synthetic chats and contains no secrets, private paths or real chat screenshots / 证据使用模拟会话，不含凭据、私有路径或真实聊天截图

### ACP/CLI or API adapter / ACP、CLI 或 API 适配

<!-- Complete this section when applicable. / 适用时填写。 -->

- Executable, version and protocol, or provider, public endpoint and model / 可执行文件、版本和协议，或服务商、公开端点和模型：
- Mock results for the affected operations, such as auth, streaming, cancellation or failure handling / 受影响操作的 Mock 结果，例如认证、流式输出、中断或故障处理：
- Live verification scope or remaining limitations / 实机验证范围或待验证事项：

### Native desktop adapter / 原生桌面端适配

<!-- Complete this section when applicable. / 适用时填写。 -->

- Official app, tested version, OS and architecture / 官方应用、实测版本、系统和架构：
- Evidence that two distinct test messages reach the intended original sessions, with replies read back and no resend on refresh / 两条测试消息分别进入正确原会话的证据，含回读和刷新不重发：
- Behavior with duplicate names, missing permissions, signed-out accounts or unsupported capabilities / 同名会话、缺权限、未登录或不支持能力时的表现：
