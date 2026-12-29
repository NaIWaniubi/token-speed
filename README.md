# token-speed

在 ZCode 输入框状态位实时显示模型输出速度（tok/s）与上下文占用，点击打开原生明细面板。

Show live model output speed (tok/s), TTFT, context usage and recent requests in the ZCode composer status slot — plus a native details panel.

## 效果

输入框底部出现一行 `89.9 tok/s · ctx 24%`，模型输出时实时变化。鼠标悬停看明细：

```
1247 tok · 首字 380ms · GLM-5.4 · 生成中 · 上下文 240k/1.0M（24%）
```

- `89.9 tok/s` —— 模型输出速度，来自内核原生的 `models.onDidGenerate` 事件
- `ctx 24%` —— 当前会话上下文占用，来自内核原生的 `context.get`（`providerContextTokens` / `model.contextWindow`）

**点击状态位**（或侧栏的「输出速度明细」入口）打开原生明细面板，展示：

- 当前速度、阶段（生成中/已完成）、模型、首字延迟、输出 tokens
- 汇总：请求数、输出 tokens 总量、平均速度
- 上下文占用进度条 + 分类构成（系统提示 / 工具定义 / 消息 / 压缩摘要等）
- 最近请求列表（时间、速度条、tok/s、tokens）

## 架构（与常见的 asar 注入方案的区别）

**只用 ZCode 原生扩展 API，不修改 `app.asar`，不注入 DOM，不常驻后台进程。**

| 能力 | 用途 | 权限 |
|---|---|---|
| `models.onDidGenerate` | 流式/终值的 `outputTokensPerSecond`、`timeToFirstTokenMs`、`outputTokens` | `grant: "none"` |
| `context.get` | 当前会话的上下文组成（`estimatedTokens` / `providerContextTokens` / `model.contextWindow` / `categories`） | `grant: "none"` |
| `context.onDidChange` | 上下文变化时重新拉取 | `grant: "none"` |
| `workbench.visibleSessions` / `onDidChange` | 当前可见会话列表 | `grant: "none"` |
| `slots.update` | 更新 `composer.status` 插槽（`text` ≤ 40 字符、`tooltip` ≤ 200 字符） | 本地 API |
| `views.register` / `views.open` | 原生明细面板（沙箱 HTML 视图，`details_snapshot` 工具取数） | 本地 API |

这意味着：

- 不申请任何权限
- 不读取本地文件、不发起网络请求
- ZCode 升级后不需要重新注入，也不会因为 `app.asar` 被覆盖而失效
- 空闲时零开销（无轮询、无常驻进程）

### 与 ByteRax/zcode-token-usage-statusbar 的对比

两者不是替代关系，定位不同：

| 维度 | token-speed | zcode-token-usage-statusbar |
|---|---|---|
| 实现方式 | 原生扩展 API（extension / slots / views） | 改 `app.asar` + 注入 DOM + 常驻 Python |
| 权限 | 零（全部 `grant: "none"`） | 声明 `sessions.write` |
| ZCode 升级后 | 无需处理 | 需重新注入 |
| 常驻开销 | 无 | Python 常驻进程约 80–140 MB |
| 覆盖范围 | 速度 / TTFT / 上下文占用 / 最近请求 / 明细面板 | 50+ 功能（主题、宠物、行情、多源额度、账号管家…） |
| 体积 | 约 25 KB（3 个文件） | 约 132 MB（2086 个文件） |

想要全套增强功能用上游；想要一个零权限、升级不失效的速度与上下文读数用这个。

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

- **状态位只能显示一行文字**，最多 40 字符；完整的悬浮条样式（进度条、动画）无法通过插槽实现。明细数据由点击打开的面板展示。
- 本插件依赖 ZCode 的扩展机制（`extension` / `slots` / `views` 字段与 `models.onDidGenerate` / `context.get` 能力）。该机制在编写时未见于公开文档，属于逆向确认的客户端行为。若未来版本调整，插件会自动降级为静默（连续失败 3 次后停用状态位，不影响 ZCode 本身运行），而不会报错或崩溃。
- 若 `context.get` 不可用或该会话没有上下文数据，只显示速度，不报错。
- 最近请求历史只保留本次插件激活以来的最近 30 条（内存中，不落盘）。
- 状态位按会话隔离，多窗口各自显示自己会话的速度与上下文。
- 速度无法计算时（例如零字节输出）不占用状态位。

## 结构

```
.
├── marketplace.json                 市场清单
└── token-speed/
    ├── .zcode-plugin/plugin.json    插件清单（含 extension / slots / views 声明）
    ├── main.mjs                     订阅生成事件与上下文，更新状态位、注册明细面板
    └── view-details.js              明细面板页面（宿主按纯文本读取的沙箱 HTML）
tests/
└── smoke.mjs                        冒烟测试（mock ctx，node tests/smoke.mjs）
```

## 许可证

MIT
