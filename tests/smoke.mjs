// token-speed 冒烟测试：不依赖 ZCode，用 mock ctx 验证主链路。
// 运行：node tests/smoke.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const mod = await import(pathToFileURL(path.join(root, "token-speed", "main.mjs")).href);

const calls = { slot: [], openView: [], warn: [], error: [] };
let viewDef = null;
const cmds = {};

const ctx = {
  log: {
    info() {},
    warn: (...a) => calls.warn.push(a),
    error: (...a) => calls.error.push(a),
  },
  slots: {
    update: (id, patch, scope) => calls.slot.push({ id, patch, scope }),
  },
  commands: {
    register: (id, fn) => {
      cmds[id] = fn;
      return { dispose() {} };
    },
  },
  views: {
    register: (id, def) => {
      viewDef = { id, def };
      return { dispose() {} };
    },
    open: async (id, scope) => calls.openView.push({ id, scope }),
  },
  models: {
    onDidGenerate: (fn) => {
      globalThis.__emit = fn;
      return { dispose() {} };
    },
  },
  context: {
    get: async ({ sessionId }) => ({
      sessionId,
      model: { providerId: "p", modelId: "M", contextWindow: 1000000 },
      estimatedTokens: 235000,
      providerContextTokens: 240000,
      categories: [
        { id: "system_prompt", tokens: 1200, chars: 4800 },
        { id: "messages", tokens: 238800, chars: 900000 },
      ],
    }),
    onDidChange: () => ({ dispose() {} }),
  },
  workbench: {
    visibleSessions: async () => [{ sessionId: "sA", focused: true, isDraft: false }],
    onDidChange: () => ({ dispose() {} }),
  },
  env: { get: async () => ({ locale: "zh-CN" }), onDidChange: () => ({ dispose() {} }) },
};

mod.activate(ctx);
await new Promise((r) => setTimeout(r, 30));

// 1. 流式 + 终值事件 -> 状态位更新
globalThis.__emit({ sessionId: "sA", requestId: "r1", model: { providerId: "p", modelId: "GLM-5.4" }, phase: "streaming", outputTokensPerSecond: 89.94, outputTokens: 1247, timeToFirstTokenMs: 380 });
globalThis.__emit({ sessionId: "sA", requestId: "r1", model: { providerId: "p", modelId: "GLM-5.4" }, phase: "final", outputTokensPerSecond: 89.9, outputTokens: 1247, timeToFirstTokenMs: 380 });
const lastSlot = calls.slot.at(-1);
assert.equal(lastSlot.id, "speed");
assert.match(lastSlot.patch.text, /^89\.9 tok\/s · ctx 24%$/);
assert.equal(lastSlot.scope.sessionId, "sA");

// 2. 视图注册与快照工具
assert.equal(viewDef.id, "details");
assert.equal(viewDef.def.entry, "./view-details.js");
const snap = await viewDef.def.tools.details_snapshot.run({}, { view: { sessionId: "sA" } });
assert.equal(snap.ok, true);
assert.equal(snap.speed.model, "GLM-5.4");
assert.equal(snap.context.pct, 24);
assert.equal(snap.history.length, 1);
assert.equal(snap.totals.requests, 1);

// 3. 命令打开视图（带会话作用域）
await cmds.show({ scope: { kind: "session", sessionId: "sA" } });
assert.deepEqual(calls.openView, [{ id: "details", scope: { sessionId: "sA" } }]);

// 4. 无事件错误
assert.equal(calls.error.length, 0);

mod.deactivate();
console.log("smoke OK");
