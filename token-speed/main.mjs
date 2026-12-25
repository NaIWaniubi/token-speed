// token-speed — 在输入框状态位显示实时模型输出速度。
//
// 数据来源：ZCode 内核原生发出的 models.onDidGenerate 事件
//   { sessionId, workspace, requestId, model:{providerId,modelId},
//     phase: "streaming" | "final", outputTokensPerSecond,
//     outputTokens?, timeToFirstTokenMs? }
// 该能力 grant 为 "none"，不需要任何权限，也不需要读磁盘或猜路径。
//
// 显示：composer.status 插槽（scope=session，每插件最多 1 项）。
//   条面只有一行 text（上限 40 字符），明细全部放进 tooltip（上限 200）。

const MAX_TEXT = 40;
const MAX_TOOLTIP = 200;

let disposers = [];
// 最近一次终值，按 sessionId+requestId 记录：流式阶段缺 outputTokens/首字耗时时用它兜底。
// 必须带 requestId，否则同一会话的下一个请求会串到上一个请求的明细。
const lastFinal = new Map();
const reqKey = (e) => `${e.sessionId}\u0000${e.requestId ?? ""}`;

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

// 运行时降级：extension/slots 是未公开 API，未来版本可能改名或收紧。
// 一旦 slots.update 连续失败，就永久停用状态位（只留日志），不发散错误、不拖慢会话。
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
    ctx.slots.update("speed", patch, { sessionId });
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

        setSlot(ctx, e.sessionId, `${tps} tok/s`, detailLines(merged, e.phase), log);
      } catch (err) {
        log.error("token-speed: 处理生成事件失败", String(err && err.message ? err.message : err));
      }
    })
  );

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
  slotDisabled = false;
  slotFailures = 0;
}
