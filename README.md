# magpie-plugin-phanthywork

[magpie](https://usemagpie.ai) 插件：接入 **PhanthyWork**（code.phanthy.com）云端模型，OAuth PKCE 登录，Phanthy-fast 免费额度。

## 功能

- **登录方式**：OAuth PKCE + 本机回环回调——插件起 loopback 服务并打开**独立的一次性 Chrome 窗口**，你在窗口内完成授权后自动换取 token。
- **协议**：`@ai-sdk/anthropic`，`https://code.phanthy.com/v1`（`/v1/messages`）。
- **内置模型**：13 条目录模型（`Phanthy-fast` 免费，context 1.05M）。
- **官方客户端伪装**：UA / 会话头 / canonical 签名对齐官方 CLI（防 403 `TM.00000001`），403 `request_not_authorized` 自动换票重签。
- **签到与用量**：每日签到领取额度，用量窗口按账户接口展示。

## 安装

```bash
magpie plugin add github:szz678066-pixel/magpie-plugin-phanthywork
```

## 特性

- 每次登录都会打开**全新的临时 profile 独立 Chrome 窗口**（用完自动清理）。
- 会话头从入站请求正确映射（`x-phanthycode-session` → `x-claude-code-session-id`）且不泄漏内部头到上游。
- 仅在本地存储凭据，无任何遥测。
- 注意：第三方客户端使用有封号风险，勿用主力账号。

## License

MIT
