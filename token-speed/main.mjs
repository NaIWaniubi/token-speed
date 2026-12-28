// token-speed — 在输入框状态位显示实时输出速度与上下文占用。
//
// 架构：只用 ZCode 原生扩展 API（无 app.asar 修改、无 DOM 注入、零常驻进程）。
//   - models.onDidGenerate      流式/终值事件，带 outputTokensPerSecond、timeToFirstTokenMs
//   - context.get          {sessionId} → 上下文组成（estimatedTokens / providerContextTokens / model.contextWindow）
//   - context.onDidChange          → {sessionId} 变化时重取
//   - workbench.visibleSessions / onDidChange → 当前可见会话列表（找焦点会话）
//  这些能力在宿主里都是 grant: "none"，不需要任何权限。
//
// 显示：composer.status 插槽（scope=session，每插件最多 1 项）。
//   条面一行 text（上限 40 字符），明细进 tooltip（上限 200）。

const MAX_TEXT = 40;
const MAX_TOOLTIP = 200;
const SLOT_ID = "speed";

let disposers = [];
// 最近一次终值，按 sessionId+requestId 记录：流式阶段缺 outputTokens/首字耗时时用它兜底。
const lastFinal = new Map();
const reqKey = (e) => `${e.sessionId}\u0000${e.requestId ?? ""}`;

// 每会话的当前显示状态
const speedState = new Map(); // sessionId -> { tps, detail }
const ctxState = new Map(); // sessionId -> { used, window, pct }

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

function storeSpeed(sessionId, tps, detail) {
  speedState.set(sessionId, { tps, detail });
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
    ctxState.set(sessionId, { used, window: win, pct });
    render(ctx, sessionId, log);
  } catch {
    /* context.get 不可用或该会话无上下文数据：静默跳过 */
  }
}

function refreshSessions(ctx, sessions, log) {
  if (!Array.isArray(sessions)) return;
  for (const s of sessions) {
    if (s && typeof s.sessionId === "string" && s.sessionId) void refreshContext(ctx, s.sessionId, log);
  }
}

export function activate(ctx) {
  const log = ctx?.log ?? { info() {}, warn() {}, error() {} };

  if (!ctx?.models?.onDidGenerate || !ctx?.slots?.update) {
    log.warn("token-speed: 当前客户端未提供 models.onDidGenerate / slots.update，插件不生效");
    return;
  }

  disposers.push(
    ctx.models.onDidGenerate((e) => {
      try {
        if (!e || typeof e.sessionId !== "string" || !e.sessionId) return;
        if (e.phase !== "streaming" && e.phase !== "final") return;

        const modelId = e.model?.modelId;
        const rec = {
          outputTokens: e.outputTokens,
          timeToFirstTokenMs: e.timeToFirstTokenMs,
          model: modelId,
        };

        if (e.phase === "final") lastFinal.set(reqKey(e), rec);

        const tps = fmtTps(e.outputTokensPerSecond);
        if (tps === null) {
          // 速度算不出来（例如 0 字节输出）时不霸占状态位，静默跳过。
          return;
        }

        // 流式阶段 outputTokens / 首字耗时可能还没到，用同一请求的终值兜底（同 requestId 才是同一请求）。
        const merged = e.phase === "streaming" ? { ...(lastFinal.get(reqKey(e)) ?? {}), ...stripUndef(rec) } : rec;

        storeSpeed(e.sessionId, tps, detailLines(merged, e.phase));
        render(ctx, e.sessionId, log);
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

  // 状态位 target 必须指向一个已声明的 command；注册成点击查看明细。
  if (ctx.commands?.register) {
    disposers.push(
      ctx.commands.register("show", () => {
        // 目前没有独立面板，点击只把明细写进日志，避免静默失败。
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
  slotDisabled = false;
  slotFailures = 0;
}
