# token-speed

在 ZCode 输入框状态位实时显示模型输出速度（tokens/秒）与上下文占用。

Show live model output speed (tok/s), TTFT and context usage in the ZCode composer status slot.

## 效果

输入框底部出现一行 `89.9 tok/s · ctx 24%`，模型输出时实时变化。鼠标悬停看明细：

```
1247 tok · 首字 380ms · GLM-5.4 · 生成中 · 上下文 240k/1.0M（24%）
```

- `89.9 tok/s` —— 模型输出速度，来自内核原生的 `models.onDidGenerate` 事件
- `ctx 24%` —— 当前会话上下文占用，来自内核原生的 `context.get`（`providerContextTokens` / `model.contextWindow`）

## 架构（与常见的 asar 注入方案的区别）

**只用 ZCode 原生扩展 API，不修改 `app.asar`，不注入 DOM，不常驻后台进程。**

| 能力 | 用途 | 权限 |
|---|---|---|
| `models.onDidGenerate` | 流式/终值的 `outputTokensPerSecond`、`timeToFirstTokenMs`、`outputTokens` | `grant: "none"` |
| `context.get` | 当前会话的上下文组成（`estimatedTokens` / `providerContextTokens` / `model.contextWindow`） | `grant: "none"` |
| `context.onDidChange` | 上下文变化时重新拉取 | `grant: "none"` |
| `workbench.visibleSessions` / `onDidChange` | 当前可见会话列表 | `grant: "none"` |
| `slots.update` | 更新 `composer.status` 插槽（`text` ≤ 40 字符、`tooltip` ≤ 200 字符） | 本地 API |

这意味着：

- 不申请任何权限
- 不读取本地文件、不发起网络请求
- ZCode 升级后不需要重新注入，也不会因为 `app.asar` 被覆盖而失效
- 空闲时零开销（无轮询、无常驻进程）

## 安装

### 通过 Git 仓库

1. 打开 **插件市场 → 添加 → 添加插件市场**
2. 粘贴本仓库地址：`https://github.com/NaIWaniubi/token-speed`
3. 在 **个人** 找到 `Token Speed`，点击安装
4. 完全重启 ZCode

### 通过本地目录

克隆本仓库后，在市场添加界面粘贴仓库根目录的绝对路径。

## 环境要求

| 项目 | 要求 |
|---|---|
| ZCode | 4.2.1 或更高（扩展 API `^1.4.0`） |
| 操作系统 | Windows / macOS / Linux |

## 已知限制

- **状态位只能显示一行文字**，最多 40 字符；完整的悬浮条样式（进度条、动画）无法通过插槽实现。
- 本插件依赖 ZCode 的扩展机制（`extension` / `slots` 字段与 `models.onDidGenerate` / `context.get` 能力）。该机制在编写时未见于公开文档，属于逆向确认的客户端行为。若未来版本调整，插件会自动降级为静默（连续失败 3 次后停用显示，不影响 ZCode 本身运行），而不会报错或崩溃。
- 若 `context.get` 不可用或该会话没有上下文数据，只显示速度，不报错。
- 状态位按会话隔离，多窗口各自显示自己会话的速度与上下文。
- 速度无法计算时（例如零字节输出）不占用状态位。

## 结构

```
.
├── marketplace.json                 市场清单
└── token-speed/
    ├── .zcode-plugin/plugin.json    插件清单（含 extension 与 slots 声明）
    └── main.mjs                     订阅生成事件与上下文，更新状态位
```

## 许可证

MIT
