// token-speed — 在输入框状态位显示实时输出速度与上下文占用，并提供原生的明细面板。
//
// 架构：只用 ZCode 原生扩展 API（无 app.asar 修改、无 DOM 注入、零常驻进程）。
//   - models.onDidGenerate         流式/终值事件：outputTokensPerSecond、timeToFirstTokenMs、outputTokens
//   - context.get / onDidChange   上下文组成：estimatedTokens / providerContextTokens / model.contextWindow + categories
//   - workbench.visibleSessions / onDidChange   当前可见会话（找焦点会话）
//   - slots.update                composer.status 插槽（text ≤ 40 字符，tooltip ≤ 200 字符）
//   - views.register              "details" 明细面板（原生扩展视图）
//   - commands.register           "show" → 打开明细面板
// 这些能力在宿主里均为 grant: "none"，不需要任何权限。

const MAX_TEXT = 40;
const MAX_TOOLTIP = 200;
const SLOT_ID = "speed";
const VIEW_ID = "details";
const DETAILS_STATE_URI = "ui://token-speed/details/state";
const MAX_HISTORY = 30;

let disposers = [];
// 最近一次终值，按 sessionId+requestId 记录：流式阶段缺 outputTokens/首字耗时时用它兜底。
const lastFinal = new Map();
const reqKey = (e) => `${e.sessionId}\u0000${e.requestId ?? ""}`;

// 每会话的当前显示状态
const speedState = new Map(); // sessionId -> { tps, tpsNum, phase, outputTokens, timeToFirstTokenMs, model }
const ctxState = new Map(); // sessionId -> { used, window, pct, categories }
const historyMap = new Map(); // sessionId -> 最近的已完成请求（旧 → 新）
const detailViews = new Set();
let currentSessions = [];
let currentLocale = "zh-CN";
let lastActiveSessionId = "";

function clampText(s) {
  const t = String(s ?? "");
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT - 1) + "…" : t;
}

function clampTooltip(s) {
  const t = String(s ?? "");
  return t.length > MAX_TOOLTIP ? t.slice(0, MAX_TOOLTIP - 1) + "…" : t;
}

function fmtTps(v) {
  // 三位有效数字以内：0.0 / 12.3 / 123 / 1234
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v >= 1000) return String(Math.round(v));
  if (v >= 100) return v.toFixed(0);
  return v.toFixed(1);
}

function fmtTokens(n) {
  if (!Number.isFinite(n) || n < 0) return "?";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + "k";
  return String(Math.round(n));
}

// 运行时降级：extension/slots 未来版本可能改名或收紧。
// 一旦 slots.update 连续失败，就永久停用状态位（只留日志），不拖慢会话。
let slotDisabled = false;
let slotFailures = 0;
const SLOT_FAILURE_LIMIT = 3;

function setSlot(ctx, sessionId, text, tooltip, log) {
  if (slotDisabled) return false;
  const patch = { visible: true };
  if (text) patch.text = clampText(text);
  if (tooltip) patch.tooltip = clampTooltip(tooltip);
  try {
    // composer.status 是 session 作用域，必须带上 sessionId，
    // 否则值会落到 app 作用域、在别的会话里也串显。
    ctx.slots.update(SLOT_ID, patch, { sessionId });
    slotFailures = 0;
    return true;
  } catch (err) {
    slotFailures += 1;
    const msg = String(err && err.message ? err.message : err);
    if (slotFailures >= SLOT_FAILURE_LIMIT) {
      slotDisabled = true;
      log?.warn?.(`token-speed: 状态位不可用（${msg}），已停用显示；数据仍在日志中`);
    } else {
      log?.warn?.(`token-speed: slots.update 失败(${slotFailures}/${SLOT_FAILURE_LIMIT})：${msg}`);
    }
    return false;
  }
}

function detailLines(rec, phase) {
  const parts = [];
  if (rec.outputTokens != null) parts.push(`${rec.outputTokens} tok`);
  if (Number.isFinite(rec.timeToFirstTokenMs)) parts.push(`首字 ${Math.round(rec.timeToFirstTokenMs)}ms`);
  if (rec.model) parts.push(rec.model);
  parts.push(phase === "final" ? "已完成" : "生成中");
  return parts.join(" · ");
}

// 把「速度」和「上下文占用」合成一次状态位更新。
function render(ctx, sessionId, log) {
  const s = speedState.get(sessionId);
  const c = ctxState.get(sessionId);
  if (!s && !c) return;

  const head = [];
  if (s && s.tps) head.push(`${s.tps} tok/s`);
  if (c) head.push(`ctx ${c.pct}%`);

  const tip = [];
  if (s && s.detail) tip.push(s.detail);
  if (c) tip.push(`上下文 ${fmtTokens(c.used)}/${fmtTokens(c.window)}（${c.pct}%）`);

  setSlot(ctx, sessionId, head.join(" · "), tip.join(" · "), log);
}

function recordHistory(sessionId, rec) {
  const arr = historyMap.get(sessionId) || [];
  const i = rec.requestId ? arr.findIndex((x) => x.requestId === rec.requestId) : -1;
  if (i >= 0) arr[i] = rec;
  else arr.push(rec);
  if (arr.length > MAX_HISTORY) arr.splice(0, arr.length - MAX_HISTORY);
  historyMap.set(sessionId, arr);
}

async function refreshContext(ctx, sessionId, log) {
  if (!ctx?.context?.get || typeof sessionId !== "string" || !sessionId) return;
  try {
    const comp = await ctx.context.get({ sessionId });
    if (!comp) return;
    const win = comp.model?.contextWindow;
    if (!Number.isFinite(win) || win <= 0) return;
    const used =
      typeof comp.providerContextTokens === "number"
        ? comp.providerContextTokens
        : typeof comp.estimatedTokens === "number"
          ? comp.estimatedTokens
          : null;
    if (used === null) return;
    const pct = Math.max(0, Math.min(100, Math.round((used / win) * 100)));
    const categories = Array.isArray(comp.categories)
      ? comp.categories.map((x) => ({ id: x.id, tokens: x.tokens, chars: x.chars }))
      : [];
    ctxState.set(sessionId, { used, window: win, pct, categories });
    render(ctx, sessionId, log);
    notifyViews(sessionId);
  } catch {
    /* context.get 不可用或该会话无上下文数据：静默跳过 */
  }
}

function refreshSessions(ctx, sessions, log) {
  if (!Array.isArray(sessions)) return;
  currentSessions = sessions;
  for (const s of sessions) {
    if (s && typeof s.sessionId === "string" && s.sessionId) void refreshContext(ctx, s.sessionId, log);
  }
}

function notifyViews(sessionId) {
  for (const v of detailViews) {
    try {
      if (!v.sessionId || !sessionId || v.sessionId === sessionId) v.notify(DETAILS_STATE_URI);
    } catch {
      /* 视图已关闭或宿主拒绝：忽略 */
    }
  }
}

function pickSessionId(view) {
  if (view && typeof view.sessionId === "string" && view.sessionId) return view.sessionId;
  const focused = currentSessions.find((s) => s && s.focused);
  if (focused && focused.sessionId) return focused.sessionId;
  if (lastActiveSessionId) return lastActiveSessionId;
  const first = currentSessions.find((s) => s && s.sessionId);
  return first ? first.sessionId : "";
}

function buildSnapshot(view) {
  const sid = pickSessionId(view);
  const s = speedState.get(sid) || null;
  const c = ctxState.get(sid) || null;
  const history = (historyMap.get(sid) || []).slice(-MAX_HISTORY);

  let requests = 0;
  let outputTokens = 0;
  let genMs = 0;
  for (const r of history) {
    if (r.outputTokens != null && r.tps > 0) {
      outputTokens += r.outputTokens;
      genMs += (r.outputTokens / r.tps) * 1000;
      requests += 1;
    }
  }

  return {
    ok: true,
    sessionId: sid,
    locale: currentLocale,
    updatedAt: Date.now(),
    speed: s
      ? {
          tps: s.tpsNum,
          tpsText: s.tps,
          phase: s.phase,
          outputTokens: s.outputTokens ?? null,
          timeToFirstTokenMs: s.timeToFirstTokenMs ?? null,
          model: s.model || "",
        }
      : null,
    context: c ? { used: c.used, window: c.window, pct: c.pct, categories: c.categories } : null,
    history,
    totals: { requests, outputTokens, avgTps: genMs > 0 ? outputTokens / (genMs / 1000) : null },
  };
}

export function activate(ctx) {
  const log = ctx?.log ?? { info() {}, warn() {}, error() {} };

  if (!ctx?.models?.onDidGenerate || !ctx?.slots?.update) {
    log.warn("token-speed: 当前客户端未提供 models.onDidGenerate / slots.update，插件不生效");
    return;
  }

  // 环境信息（语言）：只用于明细面板文案，拿不到不影响。
  if (ctx.env?.get) {
    void (async () => {
      try {
        const e = await ctx.env.get();
        if (e && typeof e.locale === "string" && e.locale) currentLocale = e.locale;
      } catch {
        /* ignore */
      }
    })();
    if (ctx.env.onDidChange) {
      disposers.push(
        ctx.env.onDidChange((e) => {
          if (e && typeof e.locale === "string" && e.locale) currentLocale = e.locale;
        })
      );
    }
  }

  disposers.push(
    ctx.models.onDidGenerate((e) => {
      try {
        if (!e || typeof e.sessionId !== "string" || !e.sessionId) return;
        if (e.phase !== "streaming" && e.phase !== "final") return;

        const rec = {
          outputTokens: e.outputTokens,
          timeToFirstTokenMs: e.timeToFirstTokenMs,
          model: e.model?.modelId,
        };

        if (e.phase === "final") lastFinal.set(reqKey(e), rec);

        const tps = fmtTps(e.outputTokensPerSecond);
        if (tps === null) {
          // 速度算不出来（例如 0 字节输出）时不霸占状态位，静默跳过。
          return;
        }

        // 流式阶段 outputTokens / 首字耗时可能还没到，用同一请求的终值兜底（同 requestId 才是同一请求）。
        const merged = e.phase === "streaming" ? { ...(lastFinal.get(reqKey(e)) ?? {}), ...stripUndef(rec) } : rec;

        speedState.set(e.sessionId, {
          tps,
          tpsNum: e.outputTokensPerSecond,
          phase: e.phase,
          outputTokens: merged.outputTokens,
          timeToFirstTokenMs: merged.timeToFirstTokenMs,
          model: merged.model,
          detail: detailLines(merged, e.phase),
        });
        lastActiveSessionId = e.sessionId;
        if (e.phase === "final") {
          recordHistory(e.sessionId, {
            requestId: e.requestId || "",
            tps: e.outputTokensPerSecond,
            outputTokens: merged.outputTokens ?? null,
            timeToFirstTokenMs: merged.timeToFirstTokenMs ?? null,
            model: merged.model || "",
            at: Date.now(),
          });
        }
        render(ctx, e.sessionId, log);
        notifyViews(e.sessionId);
      } catch (err) {
        log.error("token-speed: 处理生成事件失败", String(err && err.message ? err.message : err));
      }
    })
  );

  // 上下文占用（原生能力，可选）：拿不到就只显示速度，不报错。
  if (ctx.context?.onDidChange) {
    disposers.push(
      ctx.context.onDidChange((e) => {
        if (e && typeof e.sessionId === "string" && e.sessionId) void refreshContext(ctx, e.sessionId, log);
      })
    );
  }
  if (ctx.workbench?.visibleSessions) {
    void (async () => {
      try {
        const list = await ctx.workbench.visibleSessions();
        refreshSessions(ctx, list, log);
      } catch {
        /* ignore */
      }
    })();
    if (ctx.workbench.onDidChange) {
      disposers.push(
        ctx.workbench.onDidChange((e) => {
          if (e && Array.isArray(e.sessions)) refreshSessions(ctx, e.sessions, log);
        })
      );
    }
  }

  // 明细面板（原生扩展视图）：一条会话级视图，内部用 details_snapshot 工具取数据、资源订阅做刷新。
  if (ctx.views?.register) {
    disposers.push(
      ctx.views.register(VIEW_ID, {
        entry: "./view-details.js",
        onDidOpen(view) {
          detailViews.add(view);
          if (view && typeof view.onDidClose === "function") {
            view.onDidClose(() => detailViews.delete(view));
          }
        },
        tools: {
          details_snapshot: {
            description: "Read current session output speed, TTFT, context usage and recent requests",
            inputSchema: { type: "object", properties: {} },
            run: async (_input, call) => buildSnapshot(call && call.view),
          },
        },
        resources: {
          [DETAILS_STATE_URI]: {
            mimeType: "application/json",
            read: async () => JSON.stringify({ ts: Date.now() }),
          },
        },
      })
    );
  }

  // 状态位 target 必须指向一个已声明的 command；点击打开明细面板。
  if (ctx.commands?.register) {
    disposers.push(
      ctx.commands.register("show", async (call) => {
        const scope =
          call && call.scope && call.scope.kind === "session" && call.scope.sessionId
            ? { sessionId: call.scope.sessionId }
            : undefined;
        try {
          if (ctx.views && typeof ctx.views.open === "function") {
            await ctx.views.open(VIEW_ID, scope);
            return;
          }
        } catch (err) {
          log.warn("token-speed: 打开明细面板失败", String(err && err.message ? err.message : err));
        }
        // 兜底：没有视图能力时只写日志
        for (const [key, rec] of lastFinal) {
          log.info(`token-speed: ${key.replace("\u0000", " / ")} ${detailLines(rec, "final")}`);
        }
      })
    );
  }

  log.info("token-speed: activated");
}

function stripUndef(o) {
  const r = {};
  for (const k of Object.keys(o)) if (o[k] !== undefined) r[k] = o[k];
  return r;
}

export function deactivate() {
  for (const d of disposers) {
    try {
      d?.dispose?.();
    } catch {
      /* 忽略卸载期错误 */
    }
  }
  disposers = [];
  lastFinal.clear();
  speedState.clear();
  ctxState.clear();
  historyMap.clear();
  detailViews.clear();
  slotDisabled = false;
  slotFailures = 0;
}
