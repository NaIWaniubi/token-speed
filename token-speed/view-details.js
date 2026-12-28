<!--
  token-speed 明细面板（原生扩展视图）。
  宿主按纯文本读取本文件作为沙箱页面内容；扩展名用 .js 仅为兼容旧版解包器（只放行 .js/.cjs/.py），
  本文件不是 JavaScript，不要用 node --check 检查。
-->
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Token Speed</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: var(--color-background, #ffffff);
      --card: var(--color-card, #f7f8fa);
      --fg: var(--color-foreground, #171717);
      --muted: var(--color-foreground-subtle, #737373);
      --border: var(--color-border, rgba(128, 128, 128, 0.22));
      --accent: var(--color-primary, #3b82f6);
      --ok: #10b981;
      --warn: #f59e0b;
      --bad: #ef4444;
    }
    html[data-theme="dark"] {
      --bg: var(--color-background, #141417);
      --card: var(--color-card, #1d1e23);
      --fg: var(--color-foreground, #f5f5f5);
      --muted: var(--color-foreground-subtle, #9ca3af);
      --border: var(--color-border, rgba(255, 255, 255, 0.14));
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 12px 14px 24px; background: var(--bg); color: var(--fg);
      font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .title { font-size: 15px; font-weight: 600; }
    .sid { color: var(--muted); font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 10px;
      padding: 12px 14px; margin-bottom: 10px;
    }
    .empty { color: var(--muted); padding: 10px 0; }
    .hero { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
    .hero-v { font-size: 30px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.5px; }
    .hero-u { color: var(--muted); font-size: 12px; }
    .hero-sub { color: var(--muted); margin-top: 4px; font-size: 11.5px; }
    .kpis { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
    .kpi { flex: 1 1 90px; background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
    .kpi-v { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .kpi-k { color: var(--muted); font-size: 11px; }
    .sec-h { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px; }
    .sec-t { font-weight: 600; }
    .sec-n { color: var(--muted); font-size: 11px; }
    .bar { height: 8px; border-radius: 4px; background: rgba(128,128,128,0.16); overflow: hidden; }
    .bar > i { display: block; height: 100%; background: var(--accent); }
    .bar.warn > i { background: var(--warn); }
    .bar.bad > i { background: var(--bad); }
    .bars { display: flex; flex-direction: column; gap: 8px; }
    .row { display: flex; align-items: center; gap: 8px; }
    .row .lab { width: 70px; flex: none; color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row .grow { flex: 1; }
    .row .val { width: 110px; flex: none; text-align: right; font-variant-numeric: tabular-nums; }
    .hist .row:hover { background: rgba(128,128,128,0.08); }
    .pill { display: inline-block; padding: 1px 6px; border-radius: 5px; background: rgba(128,128,128,0.14); color: var(--muted); font-size: 10.5px; }
    .st-room { color: var(--ok); }
    .st-warn { color: var(--warn); }
    .st-bad { color: var(--bad); }
    .foot { color: var(--muted); font-size: 11px; margin-top: 10px; }
    .u { font-size: 11px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="title">⚡ 输出速度明细</div>
    <div class="sid" id="sid"></div>
  </div>

  <div id="content"><div class="card"><div class="empty">正在读取…</div></div></div>

  <script>
    (function () {
      var STATE_URI = "ui://token-speed/details/state";
      var snap = null;
      var zh = true;
      var reqSeq = 0;

      var CAT_LABELS = {
        system_prompt: ["系统提示", "System prompt"],
        meta_user_context: ["用户上下文", "User context"],
        skills: ["技能", "Skills"],
        tool_prompt: ["工具提示", "Tool prompt"],
        system_tool_schemas: ["系统工具定义", "System tool schemas"],
        mcp_tool_schemas: ["MCP 工具定义", "MCP tool schemas"],
        app_tool_schemas: ["应用工具定义", "App tool schemas"],
        deferred_tool_schemas: ["延迟工具定义", "Deferred tool schemas"],
        reminders: ["提醒", "Reminders"],
        compact_summary: ["压缩摘要", "Compact summary"],
        messages: ["消息", "Messages"]
      };

      function isZh(locale) { return !locale || String(locale).toLowerCase().indexOf("zh") === 0; }
      function applyTheme(ctx) {
        if (ctx && ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
      }
      function esc(s) {
        return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      }
      function fmtTok(n) {
        if (typeof n !== "number" || !isFinite(n)) return "-";
        if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
        if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
        return String(Math.round(n));
      }
      function fmtTps(v) {
        if (typeof v !== "number" || !isFinite(v) || v <= 0) return "-";
        if (v >= 1000) return String(Math.round(v));
        if (v >= 100) return v.toFixed(0);
        return v.toFixed(1);
      }
      function fmtMs(v) {
        if (typeof v !== "number" || !isFinite(v)) return "-";
        if (v >= 1000) return (v / 1000).toFixed(2) + "s";
        return Math.round(v) + "ms";
      }
      function timeStr(ts) {
        if (!ts) return "";
        var d = new Date(ts);
        var p = function (n) { return (n < 10 ? "0" : "") + n; };
        return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
      }
      function catLabel(id) {
        var l = CAT_LABELS[id];
        if (!l) return id;
        return zh ? l[0] : l[1];
      }

      function ctxBarClass(pct) {
        return pct >= 90 ? "bar bad" : pct >= 70 ? "bar warn" : "bar";
      }

      function render() {
        var el = document.getElementById("content");
        var sidEl = document.getElementById("sid");
        if (!snap || snap.ok === false) {
          sidEl.textContent = "";
          el.innerHTML = '<div class="card"><div class="empty">正在读取…</div></div>';
          return;
        }
        zh = isZh(snap.locale);
        sidEl.textContent = snap.sessionId ? snap.sessionId.slice(0, 20) : "";

        var html = "";

        // 当前速度
        var s = snap.speed;
        if (s) {
          html += '<div class="card">';
          html += '<div class="hero"><span class="hero-v">' + esc(fmtTps(s.tps)) + '</span><span class="hero-u">tok/s</span>' +
            '<span class="pill">' + esc(s.phase === "final" ? (zh ? "已完成" : "done") : (zh ? "生成中" : "streaming")) + '</span></div>';
          var subParts = [];
          if (s.model) subParts.push(s.model);
          if (s.timeToFirstTokenMs != null) subParts.push((zh ? "首字 " : "TTFT ") + fmtMs(s.timeToFirstTokenMs));
          if (s.outputTokens != null) subParts.push(fmtTok(s.outputTokens) + " tok");
          html += '<div class="hero-sub">' + esc(subParts.join(" · ")) + '</div>';
          html += '</div>';
        } else {
          html += '<div class="card"><div class="empty">' + (zh ? "还没有生成记录。发一条消息试试。" : "No generation yet. Send a message to see the speed.") + '</div></div>';
        }

        // 汇总 KPI
        if (snap.totals && snap.totals.requests > 0) {
          html += '<div class="kpis">';
          html += '<div class="kpi"><div class="kpi-v">' + snap.totals.requests + '</div><div class="kpi-k">' + (zh ? "请求数" : "Requests") + '</div></div>';
          html += '<div class="kpi"><div class="kpi-v">' + fmtTok(snap.totals.outputTokens) + '</div><div class="kpi-k">' + (zh ? "输出 tokens" : "Output tokens") + '</div></div>';
          html += '<div class="kpi"><div class="kpi-v">' + (snap.totals.avgTps != null ? fmtTps(snap.totals.avgTps) : "-") + '</div><div class="kpi-k">' + (zh ? "平均速度 tok/s" : "Avg tok/s") + '</div></div>';
          html += '</div>';
        }

        // 上下文占用
        var c = snap.context;
        if (c) {
          html += '<div class="card">';
          html += '<div class="sec-h"><div class="sec-t">' + (zh ? "上下文占用" : "Context usage") + '</div>' +
            '<div class="sec-n">' + esc(fmtTok(c.used) + " / " + fmtTok(c.window) + " (" + c.pct + "%)") + '</div></div>';
          html += '<div class="' + ctxBarClass(c.pct) + '"><i style="width:' + Math.max(1, Math.min(100, c.pct)) + '%"></i></div>';
          if (c.categories && c.categories.length) {
            html += '<div class="bars" style="margin-top:10px">';
            c.categories.forEach(function (x) {
              if (!x || !x.tokens) return;
              var pctOfUsed = c.used > 0 ? Math.round(x.tokens / c.used * 100) : 0;
              html += '<div class="row"><div class="lab" title="' + esc(x.id) + '">' + esc(catLabel(x.id)) + '</div>' +
                '<div class="grow"><div class="bar"><i style="width:' + Math.max(1, Math.min(100, pctOfUsed)) + '%"></i></div></div>' +
                '<div class="val">' + esc(fmtTok(x.tokens)) + ' (' + pctOfUsed + '%)</div></div>';
            });
            html += '</div>';
          }
          html += '</div>';
        }

        // 最近请求
        var hist = snap.history || [];
        if (hist.length) {
          var maxTps = 0;
          hist.forEach(function (h) { if (h.tps > maxTps) maxTps = h.tps; });
          if (maxTps <= 0) maxTps = 1;
          html += '<div class="card">';
          html += '<div class="sec-h"><div class="sec-t">' + (zh ? "最近请求" : "Recent requests") + '</div>' +
            '<div class="sec-n">' + hist.length + '</div></div>';
          html += '<div class="bars hist">';
          for (var i = hist.length - 1; i >= 0; i--) {
            var h = hist[i];
            var w = Math.max(2, Math.min(100, Math.round((h.tps / maxTps) * 100)));
            html += '<div class="row">' +
              '<div class="lab">' + esc(timeStr(h.at)) + '</div>' +
              '<div class="grow"><div class="bar"><i style="width:' + w + '%"></i></div></div>' +
              '<div class="val">' + esc(fmtTps(h.tps)) + ' tok/s · ' + esc(fmtTok(h.outputTokens)) + ' tok</div>' +
              '</div>';
          }
          html += '</div></div>';
        }

        html += '<div class="foot">' + (zh ? "数据来自 ZCode 内核原生事件（models.onDidGenerate / context.get），仅在本机内存中。" : "Data from ZCode native events (models.onDidGenerate / context.get), kept in local memory only.") + '</div>';
        el.innerHTML = html;
      }

      async function refresh() {
        var mySeq = ++reqSeq;
        try {
          var res = await window.zcode.callTool("details_snapshot", {});
          if (mySeq !== reqSeq) return;
          snap = res && (res.structuredContent || res);
          if (typeof snap === "string") snap = JSON.parse(snap);
          render();
        } catch (e) {
          if (mySeq === reqSeq) render();
        }
      }

      window.zcode.ready().then(function () {
        applyTheme(window.zcode.hostContext);
        window.zcode.subscribe(function (ctx) { applyTheme(ctx); });
        window.zcode.onResourceUpdated(function (uri) {
          if (!uri || uri === STATE_URI) void refresh();
        });
        if (window.zcode.subscribeResource) {
          void window.zcode.subscribeResource(STATE_URI);
        }
        void refresh();
      });
    })();
  </script>
</body>
</html>
