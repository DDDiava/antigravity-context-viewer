'use strict';

/**
 * Antigravity Context Meter - 独立 CLI 网页可视化看板服务
 * 仅监听 127.0.0.1 本地回环地址，脱离 Antigravity 桌面端也能独立运行与监控并发多 CLI 会话
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { getStateDir } = require('./asar-engine');
const core = require('./meter-core');
const { scanCliSessions, getSessionDetail, maskSessionId, queryCliUsage, queryCliRequestHistory, saveCliModelContextPreference, resolveCliModelContextBudget } = require('./meter-cli-monitor');
const { PROJECT_VERSION, DISPLAY_VERSION } = require('./modules-config');

const DEFAULT_CLI_UI_PORT = 56780;
const MAX_PORT_ATTEMPTS = 20;

function getCliUiLockFilePath(stateDir = null) {
  const dir = stateDir || getStateDir();
  return path.join(dir, '.cli-ui-server.json');
}

function readRunningUiServer(stateDir = null) {
  try {
    const lockFile = getCliUiLockFilePath(stateDir);
    if (!fs.existsSync(lockFile)) return null;
    const raw = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (!raw || !raw.port || !raw.pid) return null;
    try {
      process.kill(raw.pid, 0);
      return raw;
    } catch {
      try { fs.unlinkSync(lockFile); } catch {}
      return null;
    }
  } catch {
    return null;
  }
}

function writeRunningUiServer(info, stateDir = null) {
  try {
    const lockFile = getCliUiLockFilePath(stateDir);
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify(info, null, 2) + '\n', 'utf8');
  } catch {}
}

function clearRunningUiServer(stateDir = null) {
  try {
    const lockFile = getCliUiLockFilePath(stateDir);
    if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
  } catch {}
}

function openUrlInDefaultBrowser(url) {
  if (process.env.AG_NO_BROWSER_OPEN === '1') return;
  const platform = process.platform;
  try {
    if (platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

function renderDashboardHtml(initialData = {}) {
  const v = PROJECT_VERSION || '0.9.0';
  const dv = DISPLAY_VERSION || '0.9.0';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Antigravity CLI Dashboard · ${dv}</title>
  <link rel="icon" href="data:,">
  <style>
      .pt-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}.pt-stack{display:flex;flex-direction:column;gap:16px}
      .pt-tabs{box-sizing:border-box;display:inline-flex;align-items:center;min-height:32px;border:1px solid var(--border);border-radius:9999px;padding:2px;gap:2px;user-select:none;max-width:100%;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;background:color-mix(in oklab,var(--secondary) 20%,transparent);--pt-tab-active-bg:var(--secondary);--pt-tab-active-shadow:none;--pt-tab-radius:9999px}
      .pt-tabs::-webkit-scrollbar{display:none}
      .pt-tab{flex:none;display:inline-flex;align-items:center;justify-content:center;min-height:26px;padding:0 10px;white-space:nowrap;border-radius:9999px;border:0;background:transparent;color:var(--secondary-foreground);cursor:pointer;font:inherit;font-size:13px;font-weight:var(--agy-fw-normal,400);line-height:1.25;outline:none;transition:background-color var(--pt-motion-fast,120ms) ease,color var(--pt-motion-fast,120ms) ease}
      .pt-tab:not([aria-current=page]):hover{background:color-mix(in srgb,var(--foreground) 5%,transparent);color:var(--foreground)}
      .pt-tab[aria-current=page],.pt-qp-tab[aria-current=page]{background:var(--pt-tab-active-bg);color:var(--foreground);box-shadow:var(--pt-tab-active-shadow)}
      .pt-card{border:1px solid var(--border);border-radius:12px;background:var(--card);overflow:hidden;min-width:0}.pt-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px 10px;flex-wrap:wrap}.pt-card-head h2{font-size:14px;font-weight:var(--agy-fw-medium,500);line-height:1.35;margin:0}
      .pt-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.pt-table-wrap{overflow:auto;max-width:100%}.pt-table{width:100%;border-collapse:collapse;text-align:left;font-size:13px;font-variant-numeric:tabular-nums}.pt-table th{font-size:12px;color:var(--muted-foreground);font-weight:var(--agy-fw-normal,400);white-space:nowrap}.pt-table th,.pt-table td{padding:9px 11px;border-bottom:1px solid var(--border);vertical-align:middle}.pt-table tr:last-child td{border-bottom:0}.pt-status{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.pt-status[data-state=success]{color:var(--pt-success-text)}.pt-status[data-state=error]{color:var(--pt-error-text)}.pt-status-dot{width:6px;height:6px;flex:none;border-radius:50%;background:var(--muted-foreground)}.pt-status[data-state=success] .pt-status-dot{background:var(--success)}.pt-status[data-state=error] .pt-status-dot{background:var(--error)}.pt-requests{table-layout:fixed;min-width:840px}.pt-requests .pt-date{white-space:nowrap;font-size:12px;overflow:hidden;text-overflow:ellipsis}.pt-table .numeric{text-align:right;white-space:nowrap}
      .pt-donut-total{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:3px;pointer-events:none}
      .pt-donut-total strong{font-size:clamp(12px,13cqi,22px);line-height:1.2;font-weight:var(--agy-fw-medium,500);letter-spacing:-.025em;font-variant-numeric:tabular-nums;max-width:68%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:auto}
      .pt-donut-total .pt-muted{font-size:clamp(10px,7cqi,12px);line-height:1.25}
      .pt-donut-dot{width:7px;height:7px;border-radius:50%;background:var(--pt-chart);flex:none}

    /* Adapted from Agy Powertools native-panels.js, MIT, WhiteBr1ck and contributors.
       Full upstream license is retained in THIRD_PARTY_NOTICES.md. */
    :root {
      color-scheme: light;
      --background: #fff; --foreground: #202124; --card: #fff;
      --secondary: #f1f1f1; --secondary-foreground: #62666d;
      --muted-foreground: #85898f; --border: #ececee;
      --primary: #4c8fe8; --success: #579b45; --error: #df5158;
      --bg: var(--background); --text: var(--foreground); --text-muted: var(--muted-foreground);
      --card-bg: var(--card); --card-border: var(--border); --accent: var(--primary);
      --pt-success-text: #518d40; --pt-error-text: #d74850;
    }
    :root[data-theme="dark"] {
      color-scheme: dark;
      --background: #09090b; --foreground: #ededf0; --card: #111113;
      --secondary: #232326; --secondary-foreground: #b0b0b7;
      --muted-foreground: #8e8e99; --border: #262629;
      --pt-success-text: #83bc71; --pt-error-text: #f17c81;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body { margin: 0; background: var(--background); color: var(--foreground); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; -webkit-font-smoothing: antialiased; }
    button, input, select { font: inherit; }
    button, select { cursor: pointer; }
    button { color: inherit; }
    button:disabled { opacity: .4; cursor: default; }
    button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
    .app-header { max-width: 1240px; margin: auto; padding: 32px 30px 24px; display: flex; align-items: center; justify-content: space-between; gap: 20px; }
    .app-header h1 { margin: 0; font-size: 23px; letter-spacing: -.7px; font-weight: 650; }
    .app-header nav { margin-left: auto; }
    .header-actions { display: flex; gap: 8px; }
    .btn { border: 1px solid var(--border); border-radius: 8px; background: var(--card); padding: 7px 12px; font-size: 12px; }
    .btn:hover:not(:disabled) { background: var(--secondary); }
    .icon-button { width: 34px; height: 34px; border-radius: 50%; padding: 0; display: grid; place-items: center; font-size: 19px; }
    main { max-width: 1240px; margin: 0 auto; padding: 0 30px 40px; }
    .view { display: flex; flex-direction: column; gap: 20px; }
    .page-toolbar, .filter-toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 6px 0; }
    .page-toolbar .pt-tabs { margin-left: auto; }
    select, .form-input { border: 1px solid transparent; border-radius: 999px; padding: 9px 15px; color: var(--foreground); background: var(--secondary); min-height: 38px; max-width: 100%; }
    select { padding-right: 32px; }
    .filter-toolbar label { font-size: 12px; color: var(--muted-foreground); }
    .filter-toolbar input { flex: 1; min-width: 160px; }
    .metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: 1px solid var(--border); border-radius: 12px; background: var(--card); padding: 24px 0; }
    .metric { padding: 0 24px; border-right: 1px solid var(--border); }
    .metric:last-child { border-right: 0; }
    .metric-label { color: var(--muted-foreground); font-size: 12px; margin-bottom: 9px; }
    .metric-number { font-size: 30px; font-weight: 600; letter-spacing: -1px; line-height: 1.3; font-variant-numeric: tabular-nums; }
    .metric-note { font-size: 12px; color: var(--muted-foreground); margin-top: 8px; }
    .pt-card-head { padding: 20px 22px 12px; }
    .pt-card-head h2 { margin: 0; font-size: 14px; font-weight: 500; }
    .distribution { padding: 22px 26px 26px; display: grid; grid-template-columns: 210px 1fr; align-items: center; gap: 28px; }
    .donut { width: 172px; height: 172px; border-radius: 50%; background: var(--secondary); position: relative; margin: auto; }
    .donut::before { content: ''; position: absolute; inset: 24px; background: var(--card); border-radius: 50%; }
    .donut strong { font-size: 24px; }
    .legend { display: grid; gap: 15px; min-width: 0; }
    .legend-row { display: flex; align-items: center; gap: 9px; font-size: 13px; }
    .legend-row .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
    .legend-row b { font-weight: 500; font-variant-numeric: tabular-nums; }
    .legend-row small { color: var(--muted-foreground); min-width: 38px; text-align: right; }
    .pt-table td { height: 60px; }
    .pt-table th, .pt-table td { padding: 14px 18px; }
    .pt-table tbody tr:hover { background: color-mix(in srgb, var(--foreground) 2%, transparent); }
    .pt-table td.numeric { font-variant-numeric: tabular-nums; }
    .pt-table td.account-cell { max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted-foreground); }
    .pt-table .date-cell { color: var(--muted-foreground); white-space: nowrap; font-size: 12px; }
    .pt-table .model-cell { white-space: nowrap; }
    .request-history-table { overflow: auto; border: 1px solid var(--border); border-radius: 12px; }
    .request-history-table table { min-width: 1060px; }
    .pagination { display: flex; align-items: center; gap: 10px; padding: 4px 0 12px; }
    .pagination .page-info { margin-right: auto; color: var(--muted-foreground); font-size: 12px; }
    .empty-state { padding: 48px 24px; color: var(--muted-foreground); text-align: center; }
    .footer { margin-top: 22px; display: flex; justify-content: space-between; gap: 12px; font-size: 11px; color: var(--muted-foreground); }
    .footer a { color: inherit; text-decoration: none; }
    .session-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 18px; }
    .session-card, .target-banner { border: 1px solid var(--border); border-radius: 12px; padding: 22px; background: var(--card); min-width: 0; }
    .session-header, .session-footer, .context-header, .context-stats-row, .target-banner-hdr { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .session-workspace { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .session-id, .context-stats-row, .time-hint, .context-title { color: var(--muted-foreground); font-size: 12px; }
    .status-pill, .model-badge, .source-tag { display: inline-block; border-radius: 6px; padding: 3px 7px; background: var(--secondary); font-size: 11px; }
    .status-active, .status-started { color: var(--pt-success-text); }
    .model-badge { margin: 16px 0; }
    .context-percent { font-weight: 600; }
    .progress-bar-bg { height: 5px; border-radius: 4px; background: var(--secondary); margin: 10px 0; overflow: hidden; }
    .progress-bar-fill { height: 100%; background: var(--primary); }
    .progress-bar-fill.warn { background: #e6b144; } .progress-bar-fill.crit { background: var(--error); }
    .secondary-metrics { display: grid; grid-template-columns: repeat(2,1fr); gap: 16px; padding: 20px 0; }
    .metric-pill-label { font-size: 11px; color: var(--muted-foreground); }
    .metric-pill-val { margin-top: 5px; font-weight: 500; }
    .session-footer { border-top: 1px solid var(--border); padding-top: 15px; flex-wrap: wrap; }
    .cross-summary-strip { display: flex; gap: 12px; font-size: 12px; color: var(--muted-foreground); }
    .modal-overlay { display: none; position: fixed; inset: 0; background: #0006; z-index: 100; align-items: center; justify-content: center; padding: 20px; }
    .modal-overlay.open { display: flex; }
    .modal-card { width: 100%; max-width: 560px; max-height: 85vh; overflow: auto; border: 1px solid var(--border); border-radius: 16px; background: var(--card); box-shadow: 0 20px 80px #0003; padding: 26px; }
    .timeline-modal-card { max-width: 820px; }
    .modal-title { font-size: 18px; font-weight: 600; margin-bottom: 20px; }
    .form-group { margin-bottom: 16px; } .form-label { display: block; margin-bottom: 6px; }
    .form-group select, .form-group input { width: 100%; border-radius: 8px; }
    .modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
    .btn-primary { background: var(--foreground); color: var(--background); }
    .timeline-body { overflow: auto; max-height: 55vh; }
    .timeline-turn-box { border: 1px solid var(--border); border-radius: 8px; margin-top: 12px; padding: 16px; }
    .timeline-turn-hdr, .timeline-call-row { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 0; }
    .timeline-call-row { border-top: 1px solid var(--border); font-size: 12px; }
    .modal-tab-bar { display: flex; flex-wrap: wrap; gap: 5px; }
    .modal-tab-btn { background: transparent; border: 0; border-radius: 20px; padding: 6px 12px; }
    .modal-tab-btn.active { background: var(--secondary); }
    .insight-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .insight-table td, .insight-table th { padding: 8px; border-bottom: 1px solid var(--border); text-align: left; }
    .delta-chip { border-radius: 4px; padding: 2px 5px; background: var(--secondary); }
    .delta-chip.up { color: var(--error); } .delta-chip.down { color: var(--success); }
    @media(max-width:900px) { .pt-grid2 { grid-template-columns: 1fr; } .session-grid { grid-template-columns: 1fr; } .app-header { flex-wrap: wrap; } .app-header nav { order: 3; width: 100%; margin: 0; } }
    @media(max-width:560px) { main { padding: 0 16px 24px; } .app-header { padding: 22px 16px; } .metrics { grid-template-columns: repeat(2,1fr); gap: 22px 0; } .metric:nth-child(2) { border-right: 0; } .metric-number { font-size: 25px; } .distribution { grid-template-columns: 1fr; } .page-toolbar .pt-tabs { margin-left: 0; } .footer { flex-wrap: wrap; } }
  </style>
</head>
<body>

  <header class="app-header">
    <h1>Antigravity 用量</h1>
    <nav class="pt-tabs" aria-label="主导航">
      <button class="pt-tab" data-view="overview" aria-current="page">概览</button>
      <button class="pt-tab" data-view="requests">请求明细</button>
      <button class="pt-tab" data-view="sessions">会话</button>
    </nav>
    <div class="header-actions">
      <button class="btn icon-button" id="btn-toggle-theme" aria-label="切换深浅色主题" title="切换深浅色主题">◐</button>
      <button class="btn icon-button" id="btn-refresh" aria-label="刷新数据" title="刷新数据">↻</button>
    </div>
  </header>
  <main>
    <section class="view" id="overview-view" aria-label="用量概览">
      <div class="page-toolbar">
        <select id="overview-account" aria-label="概览账号"><option value="all">全部账号</option><option value="unattributed">未归属</option></select>
        <span id="period-caption" class="metric-note">累计用量</span>
        <div class="pt-tabs" aria-label="统计周期">
          <button class="pt-tab" data-period="today">今天</button><button class="pt-tab" data-period="week">近 7 天</button>
          <button class="pt-tab" data-period="month">本月</button><button class="pt-tab" data-period="all" aria-current="page">全部</button>
        </div>
      </div>
      <div class="metrics">
        <div class="metric"><div class="metric-label">总 Token</div><div class="metric-number" id="kpi-today-tokens">—</div><div class="metric-note" id="kpi-month-tokens">读取中</div></div>
        <div class="metric"><div class="metric-label">请求次数</div><div class="metric-number" id="kpi-requests">—</div><div class="metric-note">按去重后的请求统计</div></div>
        <div class="metric"><div class="metric-label">缓存命中率</div><div class="metric-number" id="kpi-cache-rate">—</div><div class="metric-note" id="kpi-cache-tokens">—</div></div>
        <div class="metric"><div class="metric-label">活跃会话</div><div class="metric-number" id="kpi-active-sessions">—</div><div class="metric-note" id="kpi-total-sessions">—</div></div>
      </div>
      <div class="pt-grid2">
        <section class="pt-card"><div class="pt-card-head"><h2>用量分布</h2></div><div class="distribution"><div id="token-donut" class="donut" role="img" aria-label="输入、缓存和输出用量"><div class="pt-donut-total"><strong id="donut-total">—</strong><span class="metric-note">Token</span></div></div><div class="legend" id="token-legend"></div></div></section>
        <section class="pt-card"><div class="pt-card-head"><h2>模型分布</h2></div><div class="distribution"><div id="model-donut" class="donut" role="img" aria-label="模型用量分布"><div class="pt-donut-total"><strong id="model-count">—</strong><span class="metric-note">模型</span></div></div><div class="legend" id="model-legend"></div></div></section>
      </div>
      <section class="pt-card"><div class="pt-card-head"><h2>模型数据</h2><span class="metric-note" id="kpi-source-ratio"></span></div><div class="pt-table-wrap"><table class="pt-table" aria-label="模型用量"><thead><tr><th>模型</th><th class="numeric">请求次数</th><th class="numeric">Token</th><th class="numeric">输入</th><th class="numeric">缓存读取</th><th class="numeric">缓存命中率</th><th class="numeric">输出</th></tr></thead><tbody id="model-rows"></tbody></table></div></section>
    </section>
    <section class="view request-history" id="request-history" aria-label="请求明细" hidden>
      <div class="filter-toolbar">
        <select id="request-account-filter" aria-label="请求账号"><option value="all">全部账号</option><option value="unattributed">未归属</option></select>
        <select id="request-source-filter" aria-label="请求来源"><option value="all">全部来源</option><option value="cli">CLI</option><option value="desktop">Desktop</option><option value="ide">IDE</option></select>
        <button class="btn" id="request-history-refresh">刷新明细</button>
      </div>
      <div class="request-history-table"><table class="pt-table" aria-label="逐笔请求明细"><thead><tr><th>时间</th><th>账号</th><th>来源</th><th>模型</th><th class="numeric">输入</th><th class="numeric">缓存读取</th><th class="numeric">输出</th><th class="numeric">总 Token</th><th>结果</th></tr></thead><tbody id="request-history-rows"></tbody></table></div>
      <nav class="pagination" aria-label="请求明细分页"><span class="page-info" id="request-history-status" role="status"></span><button class="btn" id="request-history-prev" disabled>上一页</button><button class="btn" id="request-history-next" disabled>下一页</button></nav>
    </section>
    <section class="view" id="sessions-view" aria-label="会话" hidden>
  <div id="targeted-session-host"></div>

  <div class="filter-toolbar" id="session-filter-bar">
    <input type="text" class="form-input" id="filter-session-query" placeholder="搜索工作区、会话 ID 或模型…" style="flex:1;min-width:180px;">
    <select class="form-select" id="filter-session-status">
      <option value="all">全部状态</option>
      <option value="active">仅看运行中</option>
      <option value="idle">仅看空闲</option>
      <option value="stale">已结束/历史</option>
    </select>
    <select class="form-select" id="sort-session-by">
      <option value="recent">排序: 最近活跃</option>
      <option value="context_desc">排序: 上下文占用降序</option>
      <option value="tokens_desc">排序: 累计 Token 降序</option>
    </select>
    <div id="cross-session-stats" class="cross-summary-strip"></div>
    <span id="filter-session-count" style="font-size:12px;color:var(--text-muted);white-space:nowrap;">—</span>
  </div>

  <div id="session-container" class="session-grid">
    <div class="empty-state">正在扫描本机 CLI 会话状态...</div>
  </div>


    </section>
    <footer class="footer"><span id="auto-refresh-indicator" role="status">正在读取本地记录…</span><a href="https://github.com/WhiteBr1ck/agy-powertools" target="_blank" rel="noreferrer">界面基于 Agy Powertools · MIT</a></footer>
  </main>
  <!-- 按模型上下文配置弹窗 -->
  <div id="context-modal" class="modal-overlay">
    <div class="modal-card">
      <div class="modal-title" id="modal-model-title">配置模型上下文上限</div>
      <input type="hidden" id="modal-model-id" value="">
      <div class="form-group">
        <label class="form-label">调整模式</label>
        <select class="form-select" id="modal-mode-select">
          <option value="fixed">固定上限 (Fixed Token Budget)</option>
          <option value="default">官方原版默认 (Default 128K)</option>
        </select>
      </div>
      <div class="form-group" id="group-limit-tokens">
        <label class="form-label">上下文上限 Tokens</label>
        <select class="form-select" id="modal-preset-select" style="margin-bottom: 8px;">
          <option value="128000">128K (128,000)</option>
          <option value="256000">256K (256,000)</option>
          <option value="512000">512K (512,000)</option>
          <option value="900000">900K (900,000)</option>
          <option value="custom">自定义数值...</option>
        </select>
        <input type="number" class="form-input" id="modal-limit-input" placeholder="输入整数 Token 数" value="128000">
      </div>
      <div style="font-size: 12px; color: var(--text-muted); margin-bottom: 16px;">
        💡 保存后立即写入共享磁盘配置. CLI 进程在下一次启动或新开会话后读取新上限.
      </div>
      <div class="modal-actions">
        <button class="btn" id="modal-btn-clear" style="margin-right:auto">恢复默认</button>
        <button class="btn" id="modal-btn-cancel">取消</button>
        <button class="btn btn-primary" id="modal-btn-save">立即保存</button>
      </div>
    </div>
  </div>

  <!-- 会话请求时间线与历史弹窗 -->
  <div id="timeline-modal" class="modal-overlay">
    <div class="modal-card timeline-modal-card">
      <div class="modal-title" id="timeline-modal-title">请求时间线与历史</div>
      <div id="timeline-modal-meta" style="font-size:12px;color:var(--text-muted);margin-bottom:8px"></div>
      <div class="modal-tab-bar" id="timeline-modal-tabs">
        <button class="modal-tab-btn active" data-tab="turns" type="button">轮次与 Δ</button>
        <button class="modal-tab-btn" data-tab="timing" type="button">阶段耗时</button>
        <button class="modal-tab-btn" data-tab="files" type="button">文件活动</button>
        <button class="modal-tab-btn" data-tab="commands" type="button">命令执行</button>
        <button class="modal-tab-btn" data-tab="fleet" type="button">Agent 家族</button>
      </div>
      <div id="timeline-modal-body" class="timeline-body">
        <div class="empty-state">加载中...</div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="timeline-btn-close">关闭</button>
      </div>
    </div>
  </div>

  <script>
    function formatTokens(n) {
      if (n === null || n === undefined || isNaN(n)) return '未知';
      const num = Number(n);
      if (num >= 1e9) return (num / 1e9).toFixed(2) + 'B';
      if (num >= 1e6) return (num / 1e6).toFixed(2) + 'M';
      if (num >= 1e3) return (num / 1e3).toFixed(1) + 'K';
      return String(Math.round(num));
    }

    function formatCliReportedUsage(usage) {
      return 'CLI 报告总量: <b>' + Number(usage.totalTokens).toLocaleString() + '</b> · 缓存读取: <b>' + Number(usage.cacheReadTokens).toLocaleString() + '</b>';
    }

    function escAttr(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/'/g, '&#39;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }

    function timeAgo(ms) {
      if (!ms) return '未知';
      const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
      if (sec < 10) return '刚刚';
      if (sec < 60) return sec + ' 秒前';
      if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前';
      return Math.floor(sec / 3600) + ' 小时前';
    }

    async function fetchApi(endpoint) {
      try {
        const res = await fetch(endpoint);
        return await res.json();
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    const requestHistory = document.getElementById('request-history');
    const requestAccount = document.getElementById('request-account-filter');
    const requestSource = document.getElementById('request-source-filter');
    const requestStatus = document.getElementById('request-history-status');
    const requestRows = document.getElementById('request-history-rows');
    const requestPrev = document.getElementById('request-history-prev');
    const requestNext = document.getElementById('request-history-next');
    let requestPage = 1;
    let requestRead = 0;

    async function loadRequestHistory(page) {
      const read = ++requestRead;
      const account = requestAccount.value;
      const query = new URLSearchParams({ account, source: requestSource.value, page: String(page) });
      requestStatus.textContent = '正在读取明细…';
      requestRows.replaceChildren();
      requestPrev.disabled = requestNext.disabled = true;
      const data = await fetchApi('/api/requests?' + query);
      if (read !== requestRead) return;
      if (!data?.ok) {
        requestStatus.textContent = data?.error || '读取明细失败';
        return;
      }

      const known = new Map([['all', '全部账号'], ['unattributed', '未归属']]);
      for (const entry of data.accounts) known.set(entry.key, entry.label);
      if (!known.has(account)) known.set(account, requestAccount.selectedOptions[0]?.textContent || account);
      requestAccount.replaceChildren(...Array.from(known, ([value, label]) => new Option(label, value)));
      requestAccount.value = account;

      const lastPage = Math.max(1, Math.ceil(data.total / data.limit));
      if (page > lastPage) return loadRequestHistory(lastPage);
      const fragment = document.createDocumentFragment();
      const sourceLabels = { cli: 'CLI', desktop: 'Desktop', ide: 'IDE' };
      const statusLabels = { success: '成功', failed: '失败', streaming: '进行中' };
      for (const row of data.requests) {
        const tr = document.createElement('tr');
        const values = [new Date(row.timestamp).toLocaleString(), row.account || '未归属', sourceLabels[row.source] || row.source, row.model || '—',
          row.inputTokens, row.cacheReadTokens, row.outputTokens, row.totalTokens, statusLabels[row.status] || '—'];
        for (const [index, value] of values.entries()) {
          const td = document.createElement('td');
          td.textContent = typeof value === 'number' ? formatTokens(value) : value;
          td.title = String(value);
          if (index >= 4 && index <= 7) td.className = 'numeric';
          if (index === 0) td.className = 'date-cell';
          if (index === 1) td.className = 'account-cell';
          if (index === 3) td.className = 'model-cell';
          if (index === 8) {
            const badge = document.createElement('span');
            badge.className = 'pt-status';
            badge.dataset.state = row.status === 'failed' ? 'error' : row.status;
            const dot = document.createElement('span');
            dot.className = 'pt-status-dot';
            badge.append(dot, document.createTextNode(String(value)));
            td.replaceChildren(badge);
          }
          tr.appendChild(td);
        }
        fragment.appendChild(tr);
      }
      if (!data.requests.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 9; td.className = 'empty-state'; td.textContent = '没有匹配的请求';
        tr.append(td); fragment.append(tr);
      }
      requestRows.replaceChildren(fragment);
      requestPage = data.page;
      requestStatus.textContent = data.total ? '共 ' + data.total + ' 笔 · 第 ' + data.page + ' / ' + lastPage + ' 页' : '没有匹配的请求';
      requestPrev.disabled = data.page <= 1;
      requestNext.disabled = data.page >= lastPage;
    }


    requestAccount.onchange = () => { document.getElementById('overview-account').value = requestAccount.value; loadRequestHistory(1); };
    requestSource.onchange = () => loadRequestHistory(1);
    document.getElementById('request-history-refresh').onclick = () => loadRequestHistory(requestPage);
    requestPrev.onclick = () => loadRequestHistory(requestPage - 1);
    requestNext.onclick = () => loadRequestHistory(requestPage + 1);

    let activeSessions = [];
    let currentTimelineData = null;
    let currentTimelineTab = 'turns';
    let urlParams = new URLSearchParams(window.location.search || '');
    let targetSessionId = (urlParams.get('sessionId') || '').trim();
    let targetSessionSource = (urlParams.get('source') || '').trim();
    let targetSessionDetail = null;
    let targetAutoModalOpened = false;

    function buildSessionShareUrl(sid, src) {
      const u = new URL(window.location.href);
      u.search = '';
      if (sid) u.searchParams.set('sessionId', sid);
      if (src) u.searchParams.set('source', src);
      return u.toString();
    }

    function copyTextFallback(txt) {
      if (navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(txt).catch(() => {});
        return;
      }
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }

    function clearTargetedSession() {
      targetSessionId = '';
      targetSessionSource = '';
      targetSessionDetail = null;
      targetAutoModalOpened = false;
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('sessionId');
        cleanUrl.searchParams.delete('source');
        window.history.replaceState({}, '', cleanUrl.toString());
      } catch {}
      renderTargetedSessionBanner();
    }

    function renderTargetedSessionBanner() {
      const hostEl = document.getElementById('targeted-session-host');
      if (!hostEl) return;
      if (!targetSessionId) {
        hostEl.innerHTML = '';
        return;
      }
      const res = targetSessionDetail;
      if (!res) {
        hostEl.innerHTML = '<div class="target-banner"><div class="target-banner-hdr"><span>正在按精确 ID 定位会话: <code>' + escAttr(targetSessionId) + '</code>...</span><button class="btn" onclick="clearTargetedSession()">取消定位</button></div></div>';
        return;
      }
      if (!res.ok) {
        hostEl.innerHTML = \`
          <div class="target-banner is-warn" id="missing-session-alert">
            <div class="target-banner-hdr">
              <div>
                <strong>⚠️ 未找到目标会话详情</strong>
                <span style="font-size:12px;color:var(--text-muted);margin-left:8px;">请求 ID: <code>\${escAttr(targetSessionId)}</code>\${targetSessionSource ? ' · 来源: ' + escAttr(targetSessionSource) : ''}</span>
              </div>
              <button class="btn" onclick="clearTargetedSession()">关闭提示</button>
            </div>
            <div style="font-size:12px;color:var(--text-muted);">
              \${escAttr(res.error || '本地尚无该会话的 transcript 或账本记录.')} 已保留完整 CLI 会话列表供手动查看，未替您自动选择其他会话.
            </div>
          </div>\`;
        return;
      }
      const s = res;
      const pct = s.contextPercent !== null ? s.contextPercent : 0;
      const pctDisplay = s.contextPercent !== null ? s.contextPercent + '%' : '未知';
      const fillCls = pct >= 90 ? 'crit' : (pct >= 75 ? 'warn' : '');
      const srcLabel = s.source === 'desktop' ? '🖥️ 桌面会话' : '💻 CLI 会话';
      const srcTagCls = s.source === 'desktop' ? 'source-tag desktop' : 'source-tag';
      const speed = (s.speedTokPerSec !== null && s.speedTokPerSec !== undefined) ? (s.speedTokPerSec + ' tok/s') : '— tok/s';
      const cacheHit = s.cacheHitRate !== undefined && s.cacheHitRate !== null ? (s.cacheHitRate + '%') : '--%';
      const modelLabel = s.modelLabel || s.model || '未识别模型';
      const usedStr = s.contextUsedTokens !== null ? formatTokens(s.contextUsedTokens) : '暂无用量';
      const limitStr = s.contextLimitTokens !== null ? formatTokens(s.contextLimitTokens) : '未知';
      const remainStr = s.contextRemainingTokens !== null ? formatTokens(s.contextRemainingTokens) : '未知';
      const shareUrl = buildSessionShareUrl(s.sessionId, s.source);

      hostEl.innerHTML = \`
        <div class="target-banner" id="targeted-session-banner" data-session-id="\${escAttr(s.sessionId)}" data-source="\${escAttr(s.source)}">
          <div class="target-banner-hdr">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="\${srcTagCls}">\${srcLabel}</span>
              <strong style="font-size:15px;">\${escAttr(s.titlePreview || (s.cwd ? s.cwd.split(/[\\\\/]/).pop() : '当前定位会话'))}</strong>
              <span style="font-family:monospace;font-size:12px;color:var(--text-muted);" title="\${escAttr(s.sessionId)}">ID: \${escAttr(s.maskedId || s.shortId)}</span>
              <span class="model-badge">\${escAttr(modelLabel)}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-primary" onclick="openTimelineModal('\${escAttr(s.sessionId)}', '\${escAttr(s.shortId)}', '\${escAttr(s.cwd || '')}', '\${escAttr(s.source || '')}')">📋 查看时间线与 5 维洞察</button>
              <button class="btn" onclick="copyTextFallback('\${escAttr(shareUrl)}')">🔗 复制定位链接</button>
              <button class="btn" onclick="loadTargetedSession()">刷新定位</button>
              <button class="btn" onclick="clearTargetedSession()">关闭定位</button>
            </div>
          </div>
          <div class="context-meter-box" style="padding:10px 12px;">
            <div class="context-header" style="margin-bottom:6px;">
              <span class="context-title">当前定位会话上下文 (\${escAttr(s.contextLimitSource || '未知')})</span>
              <span class="context-percent" style="font-size:16px;">\${pctDisplay}</span>
            </div>
            <div class="progress-bar-bg">
              <div class="progress-bar-fill \${fillCls}" style="width: \${Math.min(100, pct)}%;"></div>
            </div>
            <div class="context-stats-row">
              <span>已用: <b>\${usedStr}</b> / 上限: <b>\${limitStr}</b> · 剩余: <b>\${remainStr}</b></span>
              <span>\${s.cliReportedUsage ? formatCliReportedUsage(s.cliReportedUsage) : '累计: <b>' + formatTokens(s.sessionTotalTokens) + '</b>'} · 缓存命中: <b>\${cacheHit}</b> · 速度: <b>\${speed}</b> · \${s.turnCount || 0} 轮 \${s.stepCount || 0} 步</span>
            </div>
          </div>
        </div>\`;
    }

    async function loadTargetedSession() {
      if (!targetSessionId) return;
      renderTargetedSessionBanner();
      const qs = 'sessionId=' + encodeURIComponent(targetSessionId) + (targetSessionSource ? ('&source=' + encodeURIComponent(targetSessionSource)) : '');
      const detail = await fetchApi('/api/session-detail?' + qs);
      targetSessionDetail = detail;
      renderTargetedSessionBanner();
      if (!targetAutoModalOpened && urlParams.get('modal') !== '0' && detail && detail.ok && detail.timeline) {
        targetAutoModalOpened = true;
        document.getElementById('timeline-modal-title').innerText = '会话时间线与历史 · ' + (detail.shortId || detail.sessionId);
        document.getElementById('timeline-modal-meta').innerText = (detail.cwd ? ('工作目录: ' + detail.cwd + ' | ') : '') + '会话 ID: ' + detail.sessionId + (detail.source ? (' | 来源: ' + detail.source) : '');
        currentTimelineData = detail.timeline;
        currentTimelineTab = 'turns';
        document.getElementById('timeline-modal').classList.add('open');
        renderTimelineModalBody();
      }
    }

    function renderSessionsGrid() {
      const container = document.getElementById('session-container');
      const countEl = document.getElementById('filter-session-count');
      const q = (document.getElementById('filter-session-query')?.value || '').trim().toLowerCase();
      const statusFilter = document.getElementById('filter-session-status')?.value || 'all';
      const sortBy = document.getElementById('sort-session-by')?.value || 'recent';

      if (!Array.isArray(activeSessions) || activeSessions.length === 0) {
        container.innerHTML = '<div class="empty-state">当前未发现活跃或历史 CLI 会话. 请在终端运行 <code>agy</code> 后自动显示.</div>';
        if (countEl) countEl.innerText = '0 / 0 会话';
        return;
      }

      let filtered = activeSessions.filter(s => {
        if (statusFilter !== 'all' && String(s.status || 'stale') !== statusFilter) return false;
        if (q) {
          const hay = [s.cwd, s.sessionId, s.shortId, s.modelLabel, s.model].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      filtered = filtered.slice().sort((a, b) => {
        if (sortBy === 'context_desc') return (Number(b.contextPercent ?? -1)) - (Number(a.contextPercent ?? -1));
        if (sortBy === 'tokens_desc') return (Number(b.sessionTotalTokens ?? 0)) - (Number(a.sessionTotalTokens ?? 0));
        return (Number(b.lastActiveMs ?? 0)) - (Number(a.lastActiveMs ?? 0));
      });

      if (countEl) countEl.innerText = '显示 ' + filtered.length + ' / ' + activeSessions.length + ' 会话';
      const crossStatsEl = document.getElementById('cross-session-stats');
      if (crossStatsEl) {
        const sumTok = filtered.reduce((acc, item) => acc + Number(item.sessionTotalTokens || 0), 0);
        const sumInp = filtered.reduce((acc, item) => acc + Number(item.sessionInputTokens || 0), 0);
        const sumCap = filtered.reduce((acc, item) => acc + Number(item.sessionCacheTokens || 0), 0);
        const avgHit = (sumInp + sumCap) > 0 ? ((sumCap / (sumInp + sumCap)) * 100).toFixed(1) + '%' : '--%';
        crossStatsEl.innerHTML = '<span>筛选合计: <b>' + formatTokens(sumTok) + '</b></span><span>平均缓存命中: <b>' + avgHit + '</b></span>';
      }
      if (filtered.length === 0) {
        container.innerHTML = '<div class="empty-state">当前筛选条件下无匹配会话. 请尝试清空关键词或放宽状态筛选.</div>';
        return;
      }

      container.innerHTML = filtered.map(s => {
        const cwdName = s.cwd ? s.cwd.split(/[\\\\/]/).pop() || s.cwd : '独立会话';
        const pct = s.contextPercent !== null ? s.contextPercent : 0;
        const pctDisplay = s.contextPercent !== null ? s.contextPercent + '%' : '未知';
        const usedDisplay = formatTokens(s.contextUsedTokens);
        const limitDisplay = formatTokens(s.contextLimitTokens);
        const remainDisplay = s.contextRemainingTokens !== null ? formatTokens(s.contextRemainingTokens) : (s.contextLimitTokens && s.contextUsedTokens !== null ? formatTokens(Math.max(0, s.contextLimitTokens - s.contextUsedTokens)) : '未知');
        const statusClass = 'status-' + (s.status || 'stale');
        const statusLabel = s.status === 'active' ? '运行中' : (s.status === 'idle' ? '空闲' : (s.status === 'started' ? '刚启动' : '已结束'));
        const modelLabel = s.modelLabel || s.model || '未识别模型';
        const turns = s.turnCount || 0;
        const steps = s.stepCount || s.requestCount || 0;
        const speed = (s.speedTokPerSec !== null && s.speedTokPerSec !== undefined) ? (s.speedTokPerSec + ' tok/s') : '— tok/s';
        const cacheHit = s.cacheHitRate !== undefined && s.cacheHitRate !== null ? (s.cacheHitRate + '%') : '--%';
        const limitSrcLabel = s.contextLimitSource ? (s.contextLimitSource.startsWith('per_model_pref') ? '偏好' : (s.contextLimitSource === 'cli_settings_contextWindow' ? '设置' : s.contextLimitSource)) : '未知';
        const fillCls = pct >= 90 ? 'crit' : (pct >= 75 ? 'warn' : '');
        const shareUrl = buildSessionShareUrl(s.sessionId, 'cli');

        return \`
          <div class="session-card">
            <div class="session-header">
              <div class="session-title-group">
                <div class="session-workspace" title="\${s.cwd || s.sessionId}">
                  \${cwdName}
                </div>
                <div class="session-id">ID: \${s.shortId} \${s.isSubagent ? '(子代理)' : ''}</div>
              </div>
              <span class="status-pill \${statusClass}">\${statusLabel}</span>
            </div>

            <div>
              <span class="model-badge">\${modelLabel}</span>
            </div>

            <div class="context-meter-box">
              <div class="context-header">
                <span class="context-title">当前会话上下文已用</span>
                <span class="context-percent">\${pctDisplay}</span>
              </div>
              <div class="progress-bar-bg">
                <div class="progress-bar-fill \${fillCls}" style="width: \${Math.min(100, pct)}%;"></div>
              </div>
              <div class="context-stats-row">
                <span>已用: <b>\${usedDisplay}</b> / 上限: <b>\${limitDisplay}</b> <span style="opacity:0.7">(\${limitSrcLabel})</span></span>
                <span>剩余: <b>\${remainDisplay}</b></span>
              </div>
            </div>

            <div class="secondary-metrics">
              <div class="metric-pill">
                <div class="metric-pill-label">累计处理 Token</div>
                <div class="metric-pill-val">\${formatTokens(s.sessionTotalTokens)}</div>
              </div>
              <div class="metric-pill">
                <div class="metric-pill-label">缓存读取占比</div>
                <div class="metric-pill-val">\${cacheHit}</div>
              </div>
              <div class="metric-pill">
                <div class="metric-pill-label">轮次与步数</div>
                <div class="metric-pill-val">\${turns} 轮 \${steps} 步</div>
              </div>
              <div class="metric-pill">
                <div class="metric-pill-label">流式速度</div>
                <div class="metric-pill-val">\${speed}</div>
              </div>
            </div>

            <div class="session-footer">
              <span class="time-hint">最后活跃: \${timeAgo(s.lastActiveMs)}</span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn" onclick="openTimelineModal('\${escAttr(s.sessionId)}', '\${escAttr(s.shortId)}', '\${escAttr(s.cwd || '')}', 'cli')">
                  时间线
                </button>
                <button class="btn" title="复制本会话精确链接" onclick="copyTextFallback('\${escAttr(shareUrl)}')">🔗</button>
                <button class="btn" onclick="openContextModal('\${escAttr(s.model || s.modelLabel || '')}', '\${escAttr(s.modelLabel || s.model || '')}', \${s.contextLimitTokens || 128000})">
                  上下文配置
                </button>
              </div>
            </div>
          </div>
        \`;
      }).join('');
    }

    let dataLoading = false;
    let dataQueued = false;
    async function loadData() {
      if (dataLoading) { dataQueued = true; return; }
      dataLoading = true;
      try { await readDashboardData(); }
      finally {
        dataLoading = false;
        if (dataQueued) { dataQueued = false; loadData(); }
      }
    }
    async function readDashboardData() {
      const selectedAccount = document.getElementById('overview-account').value;
      const selectedPeriod = overviewPeriod;
      const [sessionsRes, usageRes] = await Promise.all([
        fetchApi('/api/sessions'),
        fetchApi('/api/usage?' + new URLSearchParams({ period: selectedPeriod, account: selectedAccount })),
        targetSessionId ? loadTargetedSession() : Promise.resolve(null)
      ]);

      if (usageRes?.ok && usageRes.totals && selectedAccount === document.getElementById('overview-account').value && selectedPeriod === overviewPeriod) renderOverview(usageRes);
      document.getElementById('auto-refresh-indicator').textContent = usageRes?.ok && sessionsRes?.ok
        ? '本机记录 · 更新于 ' + new Date().toLocaleTimeString()
        : '读取失败 · 请点击刷新重试';

      if (!sessionsRes || !sessionsRes.ok || !sessionsRes.sessions || sessionsRes.sessions.length === 0) {
        activeSessions = [];
        document.getElementById('kpi-active-sessions').innerText = '0';
        document.getElementById('kpi-total-sessions').innerText = '总会话: 0';
        renderSessionsGrid();
        return;
      }

      activeSessions = sessionsRes.sessions;
      const activeCount = activeSessions.filter(s => s.status === 'active' || s.status === 'started').length;
      const staleCount = activeSessions.filter(s => s.status === 'stale').length;
      document.getElementById('kpi-active-sessions').innerText = String(activeCount);
      document.getElementById('kpi-total-sessions').innerText = '总会话: ' + activeSessions.length + ' · 已结束: ' + staleCount;
      renderSessionsGrid();
    }

    function fmtDeltaChip(d, isMaxJump = false) {
      if (d === null || d === undefined || isNaN(d)) return '';
      const cls = d > 0 ? (isMaxJump ? 'up jump' : 'up') : (d < 0 ? 'down' : '');
      const sign = d > 0 ? '+' : (d < 0 ? '-' : '');
      const jumpTag = isMaxJump ? ' 最大跃升' : '';
      return '<span class="delta-chip ' + cls + '">Δ ' + sign + formatTokens(Math.abs(d)) + jumpTag + '</span>';
    }

    function renderTimelineModalBody() {
      const bodyEl = document.getElementById('timeline-modal-body');
      const data = currentTimelineData;
      if (!data || !data.ok) {
        bodyEl.innerHTML = '<div class="empty-state">读取时间线失败: ' + escAttr(data?.error || '未知错误') + '</div>';
        return;
      }

      document.querySelectorAll('#timeline-modal-tabs .modal-tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === currentTimelineTab);
      });

      if (currentTimelineTab === 'turns') {
        const turns = Array.isArray(data.turns) && data.turns.length > 0
          ? data.turns
          : (Array.isArray(data.calls) && data.calls.length > 0 ? [{ turnIndex: 1, preview: '请求明细', calls: data.calls }] : []);
        if (turns.length === 0) {
          bodyEl.innerHTML = '<div class="empty-state">当前会话暂无已记录的模型调用历史.</div>';
          return;
        }
        const deltaSum = data.contextDeltaSummary;
        const deltaHdr = (deltaSum && deltaSum.latestContextTokens != null)
          ? '<div class="timeline-turn-box" style="padding:8px 12px;font-size:12px;color:var(--text-muted)">上下文演化: 首帧 <b>' + formatTokens(deltaSum.initialContextTokens) + '</b> → 最新 <b>' + formatTokens(deltaSum.latestContextTokens) + '</b> ' + fmtDeltaChip(deltaSum.netDeltaTokens) + '</div>'
          : '';
        const mbList = Array.isArray(data.modelBreakdown) ? data.modelBreakdown : [];
        const mbTot = data.sessionTokenTotals;
        const cliUsage = data.cliReportedUsage;
        const cliUsageHtml = cliUsage ? '<div class="timeline-turn-box">' + formatCliReportedUsage(cliUsage) + '</div>' : '';
        const mbHtml = mbList.length > 0
          ? '<div class="timeline-turn-box">' +
            '<div class="timeline-turn-hdr"><span>按实际执行模型汇总' + (cliUsage ? '（含缓存读取）' : '') + '</span><span>' + (mbTot ? (mbTot.callCount + ' 次 · ' + formatTokens(mbTot.totalTokens) + (mbTot.isConsistent ? ' · 守恒✓' : '')) : '') + '</span></div>' +
            mbList.map(m => '<div class="timeline-call-row"><span><b>' + escAttr(m.modelLabel || m.modelKey || '未知模型') + '</b> (' + m.callCount + ' 次 · ' + (m.pct ?? 0) + '%)</span><span>In ' + formatTokens(m.inputTokens) + ' / Cache ' + formatTokens(m.cacheReadTokens) + ' / Out ' + formatTokens(m.outputTokens) + ' · 总 <b>' + formatTokens(m.totalTokens) + '</b></span></div>').join('') +
            '</div>'
          : '';
        bodyEl.innerHTML = cliUsageHtml + deltaHdr + mbHtml + turns.map(t => {
          const rows = (t.calls || []).map(c => {
            const modelName = escAttr(c.attributedModelLabel || c.modelLabel || (c.model && !/^unknown$/i.test(c.model) ? c.model : '') || '未知模型');
            const speedVal = c.streamingTps ?? c.speedTokPerSec ?? c.tps;
            const speedTxt = speedVal != null ? (speedVal + ' tok/s') : '—';
            const durTxt = c.durationSec != null ? (c.durationSec + 's') : '—';
            const tsTxt = c.created_at ? escAttr(String(c.created_at).replace('T', ' ').slice(0, 19)) : '—';
            const dBadge = fmtDeltaChip(c.deltaFromPrevStep, Boolean(c.isMaxContextJump));
            return '<div class="timeline-call-row">' +
              '<span><b>' + modelName + '</b> (Step ' + (c.stepIndex ?? '?') + ') ' + dBadge + '</span>' +
              '<span>In ' + formatTokens(c.inputTokens) + ' / Cache ' + formatTokens(c.cacheReadTokens) + ' / Out ' + formatTokens(c.outputTokens) + '</span>' +
              '<span>耗时 ' + durTxt + ' · ' + speedTxt + ' · ' + tsTxt + '</span>' +
              '</div>';
          }).join('');
          const turnDelta = fmtDeltaChip(t.deltaFromPrevTurn);
          return '<div class="timeline-turn-box">' +
            '<div class="timeline-turn-hdr"><span>第 ' + t.turnIndex + ' 轮 · ' + escAttr((t.preview || '').slice(0, 48)) + ' ' + turnDelta + '</span><span>' + (t.calls || []).length + ' 次调用</span></div>' +
            rows +
            '</div>';
        }).join('');
        return;
      }

      if (currentTimelineTab === 'timing') {
        const tm = data.timingSummary;
        if (!tm || tm.activeWallSec <= 0) {
          bodyEl.innerHTML = '<div class="empty-state">当前会话暂无可用的阶段耗时指标.</div>';
          return;
        }
        bodyEl.innerHTML = '<div class="timeline-turn-box">' +
          '<div class="timeline-turn-hdr"><span>活跃阶段总耗时: ' + tm.activeWallSec + 's</span><span>调用 ' + tm.durationCount + ' 次 · 工具 ' + tm.toolExecCount + ' 次</span></div>' +
          '<div class="timeline-call-row"><span>首字等待 (TTFT, ' + tm.ttftCount + ' 次)</span><b>' + tm.totalTtftSec + 's (' + tm.ttftPct + '%)</b></div>' +
          '<div class="timeline-call-row"><span>模型流式输出 (' + tm.streamingCount + ' 次)</span><b>' + tm.totalStreamingSec + 's (' + tm.streamingPct + '%)</b></div>' +
          '<div class="timeline-call-row"><span>工具执行开销' + (tm.toolExecEstimated ? ' (步间估算)' : '') + '</span><b>' + tm.totalToolExecSec + 's (' + tm.toolExecPct + '%)</b></div>' +
          '</div>';
        return;
      }

      if (currentTimelineTab === 'files') {
        const files = Array.isArray(data.fileActivities) ? data.fileActivities : [];
        const fsSum = data.fileActivitySummary || {};
        if (files.length === 0) {
          bodyEl.innerHTML = '<div class="empty-state">当前会话暂无可识别的文件读写或搜索记录.</div>';
          return;
        }
        bodyEl.innerHTML = '<div class="timeline-turn-box" style="font-size:12px;">共涉及 <b>' + (fsSum.uniqueFiles || files.length) + '</b> 个文件 · 读 ' + (fsSum.readCount || 0) + ' / 改 ' + (fsSum.writeCount || 0) + ' / 搜 ' + (fsSum.searchCount || 0) + ' (+' + (fsSum.totalAddedLines || 0) + '/-' + (fsSum.totalRemovedLines || 0) + ' 行)</div>' +
          files.slice(0, 80).map(f => {
            const ops = [f.readCount ? '读 ' + f.readCount : '', f.writeCount ? '改 ' + f.writeCount : '', f.searchCount ? '搜 ' + f.searchCount : ''].filter(Boolean).join(' · ');
            const linesTxt = (f.addedLines || f.removedLines) ? (' · +' + f.addedLines + '/-' + f.removedLines + '行') : '';
            const turnTxt = Array.isArray(f.turnNumbers) && f.turnNumbers.length ? ('T' + f.turnNumbers.join(',')) : '';
            return '<div class="timeline-call-row"><span title="' + escAttr(f.path) + '"><b>' + escAttr(f.basename) + '</b> <span style="opacity:0.7">' + escAttr(f.path) + '</span></span><span>' + ops + linesTxt + (turnTxt ? ' · ' + turnTxt : '') + '</span></div>';
          }).join('');
        return;
      }

      if (currentTimelineTab === 'commands') {
        const cmds = Array.isArray(data.commandExecutions) ? data.commandExecutions : [];
        const cs = data.commandSummary || {};
        if (cmds.length === 0) {
          bodyEl.innerHTML = '<div class="empty-state">当前会话暂无命令执行记录.</div>';
          return;
        }
        bodyEl.innerHTML = '<div class="timeline-turn-box" style="font-size:12px;">共执行 <b>' + (cs.totalCount || cmds.length) + '</b> 条命令 · 失败 ' + (cs.failedCount || 0) + ' · 慢命令 ' + (cs.slowCount || 0) + ' · 后台 ' + (cs.backgroundCount || 0) + ' (已自动脱敏凭据)</div>' +
          cmds.slice().reverse().slice(0, 80).map(c => {
            const flags = [c.status === 'failed' ? '失败' : '', c.isSlow ? '慢命令' : '', c.isBackground ? '后台' : ''].filter(Boolean).join('/');
            return '<div class="timeline-call-row"><span><b>[' + escAttr(c.program) + ']</b> <code>' + escAttr(c.command) + '</code></span><span>' + (flags ? flags + ' · ' : '') + (c.durationSec != null ? c.durationSec + 's · ' : '') + (c.turnNumber != null ? 'T' + c.turnNumber + ' ' : '') + 'S' + (c.stepIndex ?? '?') + '</span></div>';
          }).join('');
        return;
      }

      if (currentTimelineTab === 'fleet') {
        const fleet = data.agentFleetSummary;
        if (!fleet || !fleet.mainAgent) {
          bodyEl.innerHTML = '<div class="empty-state">暂无 Agent 家族归属统计.</div>';
          return;
        }
        const m = fleet.mainAgent;
        const mainHtml = '<div class="timeline-turn-box"><div class="timeline-turn-hdr"><span>主会话自身 (' + escAttr((m.models || []).join(', ') || '默认') + ')</span><span>' + m.callCount + ' 次调用 · ' + formatTokens(m.totalTokens) + '</span></div></div>';
        const subHtml = (fleet.subagents || []).map(sa =>
          '<div class="timeline-turn-box"><div class="timeline-turn-hdr"><span>子代理 · ' + escAttr(sa.type || sa.role || sa.childCid) + ' (' + escAttr(sa.confidence || '') + ')</span><span>' + sa.callCount + ' 次调用 · ' + formatTokens(sa.totalTokens) + '</span></div></div>'
        ).join('');
        const unlinkedHtml = fleet.unlinkedCount > 0 ? '<div class="timeline-turn-box" style="font-size:12px;">存在 ' + fleet.unlinkedCount + ' 次父级不明调用 (' + formatTokens(fleet.unlinkedTotalTokens) + '), 未盲目合并.</div>' : '';
        const collabList = Array.isArray(fleet.collaborationTimeline) ? fleet.collaborationTimeline : [];
        const collabHtml = collabList.length > 0
          ? '<div class="timeline-turn-box"><div class="timeline-turn-hdr"><span>主子协作时间线</span><span>' + collabList.length + ' 条节点</span></div>' +
            collabList.slice(0, 40).map(ev => '<div class="timeline-call-row"><span>Step ' + (ev.stepIndex ?? '?') + ' · [' + escAttr(ev.role || ev.kind) + '] ' + escAttr(ev.detail || '') + '</span><span>' + escAttr(ev.modelLabel || '') + '</span></div>').join('') + '</div>'
          : '';
        const tasks = Array.isArray(fleet.taskEvents) ? fleet.taskEvents : [];
        const taskHtml = '<div class="timeline-turn-box"><div class="timeline-turn-hdr"><span>任务与调度记录</span><span>' + tasks.length + ' 条 · 任务依赖 DAG: 宿主暂未提供</span></div>' +
          (tasks.length > 0 ? tasks.slice(0, 30).map(te => '<div class="timeline-call-row"><span>Step ' + (te.stepIndex ?? '?') + ' · [' + escAttr(te.toolName) + '] ' + escAttr(te.summary || '') + '</span><span>' + escAttr(te.status || 'completed') + '</span></div>').join('') : '<div style="font-size:12px;color:var(--text-muted)">暂无显式任务或调度调用.</div>') +
          '</div>';
        bodyEl.innerHTML = '<div class="timeline-turn-box" style="font-size:12px;">主会话独占 <b>' + formatTokens(fleet.mainOnlyTotalTokens) + '</b> · 家族总计 <b>' + formatTokens(fleet.fleetCombinedTotalTokens) + '</b> (去重守恒: ' + (fleet.dedupVerified ? '通过' : '否') + ')</div>' + mainHtml + subHtml + unlinkedHtml + collabHtml + taskHtml;
      }
    }

    async function openTimelineModal(sessionId, shortId, cwd, src) {
      document.getElementById('timeline-modal-title').innerText = '会话时间线与历史 · ' + (shortId || sessionId);
      document.getElementById('timeline-modal-meta').innerText = (cwd ? ('工作目录: ' + cwd + ' | ') : '') + '会话 ID: ' + sessionId + (src ? (' | 来源: ' + src) : '');
      const bodyEl = document.getElementById('timeline-modal-body');
      bodyEl.innerHTML = '<div class="empty-state">正在读取请求历史...</div>';
      currentTimelineData = null;
      currentTimelineTab = 'turns';
      document.getElementById('timeline-modal').classList.add('open');

      const qs = 'sessionId=' + encodeURIComponent(sessionId) + (src ? ('&source=' + encodeURIComponent(src)) : '');
      const data = await fetchApi('/api/session-timeline?' + qs);
      currentTimelineData = data;
      renderTimelineModalBody();
    }

    document.getElementById('filter-session-query')?.addEventListener('input', renderSessionsGrid);
    document.getElementById('filter-session-status')?.addEventListener('change', renderSessionsGrid);
    document.getElementById('sort-session-by')?.addEventListener('change', renderSessionsGrid);
    document.querySelectorAll('#timeline-modal-tabs .modal-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        currentTimelineTab = btn.getAttribute('data-tab') || 'turns';
        renderTimelineModalBody();
      });
    });

    document.getElementById('timeline-btn-close').onclick = () => {
      document.getElementById('timeline-modal').classList.remove('open');
    };

    function openContextModal(modelId, modelLabel, currentLimit) {
      document.getElementById('modal-model-title').innerText = '配置 ' + (modelLabel || modelId || '当前模型') + ' 上下文上限';
      document.getElementById('modal-model-id').value = modelId;
      document.getElementById('modal-limit-input').value = currentLimit || 128000;
      document.getElementById('context-modal').classList.add('open');
    }

    document.getElementById('modal-btn-cancel').onclick = () => {
      document.getElementById('context-modal').classList.remove('open');
    };

    document.getElementById('modal-preset-select').onchange = (e) => {
      if (e.target.value !== 'custom') {
        document.getElementById('modal-limit-input').value = e.target.value;
      }
    };

    document.getElementById('modal-btn-save').onclick = async () => {
      const modelId = document.getElementById('modal-model-id').value;
      const mode = document.getElementById('modal-mode-select').value;
      const limit = Number(document.getElementById('modal-limit-input').value);
      if (!modelId) {
        alert('无法识别目标模型标识');
        return;
      }
      const res = await fetch('/api/context-set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, mode, limitTokens: limit, syncCliSettings: false })
      }).then(r => r.json());

      if (res && res.ok) {
        alert('✅ 上下文偏好已立即保存至磁盘！\\n生效说明: ' + (res.effectiveTiming?.explanation || '重启 CLI 或新开会话生效'));
        document.getElementById('context-modal').classList.remove('open');
        loadData();
      } else {
        alert('❌ 保存失败: ' + (res?.error || '未知错误'));
      }
    };

    document.getElementById('modal-btn-clear').onclick = async () => {
      const modelId = document.getElementById('modal-model-id').value;
      if (!modelId) return;
      const res = await fetch('/api/context-set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, clear: true, syncCliSettings: false })
      }).then(r => r.json());
      if (res && res.ok) {
        document.getElementById('context-modal').classList.remove('open');
        loadData();
      } else {
        alert('❌ 清除失败: ' + (res?.error || '未知错误'));
      }
    };

    let overviewPeriod = 'all';
    let activeView = 'overview';
    const palette = ['#60a5fa', '#fbbf24', '#34d399', '#a78bfa', '#fb7185', '#22d3ee'];

    function renderDonut(elementId, legendId, rows) {
      const total = rows.reduce((sum, row) => sum + row.value, 0);
      let position = 0;
      const stops = [];
      const legend = document.getElementById(legendId);
      legend.replaceChildren();
      rows.forEach((row, index) => {
        const color = palette[index % palette.length];
        const start = position;
        position += total ? row.value / total * 100 : 0;
        stops.push(color + ' ' + start + '% ' + position + '%');
        const item = document.createElement('div');
        item.className = 'legend-row';
        const dot = document.createElement('span');
        dot.className = 'pt-donut-dot';
        dot.style.background = color;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = row.name;
        name.title = row.name;
        const value = document.createElement('b');
        value.textContent = formatTokens(row.value);
        value.title = row.value.toLocaleString();
        const share = document.createElement('small');
        share.textContent = (total ? row.value / total * 100 : 0).toFixed(1) + '%';
        item.append(dot, name, value, share);
        legend.append(item);
      });
      document.getElementById(elementId).style.background = total ? 'conic-gradient(' + stops.join(',') + ')' : 'var(--secondary)';
      if (!rows.length) { legend.textContent = '此范围暂无用量'; }
    }

    function renderOverview(data) {
      const totals = data.totals;
      const input = Number(totals.inputTokens || 0);
      const cache = Number(totals.cacheTokens || 0);
      const output = Number(totals.outputTokens || 0);
      document.getElementById('kpi-today-tokens').textContent = formatTokens(totals.totalTokens);
      document.getElementById('kpi-month-tokens').textContent = '输入、缓存读取与输出';
      document.getElementById('kpi-requests').textContent = Number(totals.steps || 0).toLocaleString();
      document.getElementById('kpi-cache-rate').textContent = (input + cache ? cache / (input + cache) * 100 : 0).toFixed(1) + '%';
      document.getElementById('kpi-cache-tokens').textContent = '缓存读取 ' + formatTokens(cache);
      document.getElementById('donut-total').textContent = formatTokens(totals.totalTokens);
      document.getElementById('kpi-source-ratio').textContent = data.sourceBreakdown ? 'CLI ' + formatTokens(data.sourceBreakdown.cli) + ' · Desktop ' + formatTokens(data.sourceBreakdown.desktop) : '';
      renderDonut('token-donut', 'token-legend', [{name:'输入', value:input}, {name:'缓存读取', value:cache}, {name:'输出', value:output}]);
      const models = data.topModels || [];
      const shown = models.slice(0, 4).map(model => ({name:model.label || model.modelKey, value:model.totalTokens}));
      const remainder = Math.max(0, totals.totalTokens - shown.reduce((sum, row) => sum + row.value, 0));
      if (remainder) shown.push({name:'其他模型', value:remainder});
      renderDonut('model-donut', 'model-legend', shown);
      document.getElementById('model-count').textContent = models.length === 10 ? '10+' : String(models.length);
      const body = document.getElementById('model-rows');
      body.replaceChildren();
      models.forEach((model, index) => {
        const tr = document.createElement('tr');
        const inp = Number(model.inputTokens || 0), cap = Number(model.cacheTokens || 0);
        const cells = [model.label || model.modelKey, Number(model.steps || 0).toLocaleString(), formatTokens(model.totalTokens), formatTokens(inp), formatTokens(cap), (inp + cap ? cap / (inp + cap) * 100 : 0).toFixed(1) + '%', formatTokens(model.outputTokens)];
        cells.forEach((value, column) => {
          const td = document.createElement('td');
          td.textContent = value;
          if (column) td.className = 'numeric';
          else {
            const dot = document.createElement('span');
            dot.className = 'pt-donut-dot';
            dot.style.background = palette[index % palette.length];
            dot.style.display = 'inline-block';
            dot.style.marginRight = '9px';
            td.prepend(dot);
          }
          if (column === 5) td.style.color = 'var(--pt-success-text)';
          tr.append(td);
        });
        body.append(tr);
      });
      if (!models.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.className = 'empty-state';
        td.textContent = '此范围暂无模型用量';
        tr.append(td);
        body.append(tr);
      }
      for (const select of [document.getElementById('overview-account'), requestAccount]) {
        const selected = select.value;
        const options = new Map([['all','全部账号'], ['unattributed','未归属']]);
        for (const account of data.accounts || []) options.set(account.accountScopeKey, account.email || account.accountScopeKey);
        for (const option of select.options) if (!options.has(option.value)) options.set(option.value, option.textContent);
        select.replaceChildren(...Array.from(options, ([value, label]) => new Option(label, value)));
        select.value = selected;
      }
    }

    function selectView(view) {
      activeView = view;
      for (const button of document.querySelectorAll('[data-view]')) {
        if (button.dataset.view === view) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      }
      document.getElementById('overview-view').hidden = view !== 'overview';
      requestHistory.hidden = view !== 'requests';
      document.getElementById('sessions-view').hidden = view !== 'sessions';
      if (view === 'requests') loadRequestHistory(requestPage); else loadData();
    }
    for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => selectView(button.dataset.view);
    for (const button of document.querySelectorAll('[data-period]')) button.onclick = () => {
      overviewPeriod = button.dataset.period;
      for (const item of document.querySelectorAll('[data-period]')) { if (item === button) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current'); }
      document.getElementById('period-caption').textContent = {today:'今日用量', week:'近 7 天用量', month:'本月用量', all:'累计用量'}[overviewPeriod];
      loadData();
    };
    document.getElementById('overview-account').onchange = event => { requestAccount.value = event.target.value; requestPage = 1; loadData(); };
    document.getElementById('btn-refresh').onclick = () => { if (activeView === 'requests') loadRequestHistory(requestPage); else loadData(); };
    let savedTheme = 'light';
    try { savedTheme = localStorage.getItem('agy-dashboard-theme') || 'light'; } catch {}
    document.documentElement.setAttribute('data-theme', savedTheme === 'dark' ? 'dark' : 'light');
    document.getElementById('btn-toggle-theme').onclick = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('agy-dashboard-theme', next); } catch {}
    };
    selectView(targetSessionId ? 'sessions' : 'overview');
    setInterval(() => { if (!document.hidden && !dataLoading && activeView !== 'requests') loadData(); }, 30000);
  </script>
</body>
</html>`;
}

/**
 * 只读聚合单个 CLI 会话的请求时间线与历史调用明细（严格隔离会话，不修改磁盘）
 */
function getCliSessionTimeline({ sessionId, source = null, agCliDir = null, agDir = null } = {}) {
  const cleanSid = String(sessionId || '').trim();
  if (!cleanSid || /[/\\]|\.\./.test(cleanSid)) {
    return { ok: false, error: '无效会话 ID' };
  }
  const home = os.homedir();
  const resolvedCliDir = agCliDir || process.env.AG_CLI_DIR || path.join(home, '.gemini', 'antigravity-cli');
  const resolvedAgDir = agDir || process.env.AG_DIR || path.join(home, '.gemini', 'antigravity');

  const collector = require('./meter-collector');
  const cliTranscript = path.join(resolvedCliDir, 'brain', cleanSid, '.system_generated', 'logs', 'transcript.jsonl');
  const desktopTranscript = path.join(resolvedAgDir, 'brain', cleanSid, '.system_generated', 'logs', 'transcript.jsonl');
  const reqSrc = source ? String(source).trim().toLowerCase() : '';
  const hasCliTranscript = fs.existsSync(cliTranscript);
  const hasDesktopTranscript = fs.existsSync(desktopTranscript);
  const useDesktop = reqSrc === 'desktop' || (reqSrc !== 'cli' && !hasCliTranscript && hasDesktopTranscript);
  const transcriptPath = useDesktop ? desktopTranscript : (hasCliTranscript ? cliTranscript : desktopTranscript);
  const actualSource = useDesktop ? 'desktop' : 'cli';
  const convDir = path.join(path.dirname(path.dirname(path.dirname(path.dirname(transcriptPath)))), 'conversations');
  const parsed = typeof collector.parseTranscriptForSessionTimeline === 'function'
    ? collector.parseTranscriptForSessionTimeline(transcriptPath, cleanSid, convDir, actualSource)
    : { turns: [], calls: [], subagentLinks: [], rawSteps: [], toolEntries: [] };

  const ledger = collector.loadPricingLedger(resolvedAgDir, { readOnly: true });
  const allLedgerCalls = (ledger && !ledger.__corrupted && !ledger.__unreadable && ledger.calls)
    ? Object.values(ledger.calls).filter(c => c && typeof c === 'object')
    : [];
  const ledgerCalls = allLedgerCalls.filter(c => String(c.cascadeId || '').trim() === cleanSid);
  const isCliUsage = !useDesktop && (hasCliTranscript || (!hasDesktopTranscript && ledgerCalls.some(c => c.source === 'cli')));

  const subagentInfo = typeof collector.collectVerifiedSubagentCallsForSessionSync === 'function'
    ? collector.collectVerifiedSubagentCallsForSessionSync({
        cascadeId: cleanSid,
        rootEntries: useDesktop
          ? [{ dir: resolvedAgDir, source: 'desktop' }, { dir: resolvedCliDir, source: 'cli' }]
          : [{ dir: resolvedCliDir, source: 'cli' }, { dir: resolvedAgDir, source: 'desktop' }],
        initialLinks: parsed.subagentLinks || [],
        ledgerCalls: allLedgerCalls
      })
    : { subagentCalls: [] };

  const rawMergedCalls = [...(parsed.calls || []), ...ledgerCalls, ...(subagentInfo.subagentCalls || [])];
  const prelimTurns = [...(parsed.turns || [])]
    .sort((a, b) => ((a.stepIndex ?? 0) - (b.stepIndex ?? 0)) || ((a.timestamp || 0) - (b.timestamp || 0)))
    .map((t, idx) => ({ ...t, turnIndex: idx + 1 }));
  const toolInsights = typeof collector.extractSessionToolInsights === 'function'
    ? collector.extractSessionToolInsights(parsed.toolEntries || [], prelimTurns)
    : { fileActivities: [], fileActivitySummary: null, commandExecutions: [], commandSummary: null, taskEvents: [], toolExecEvents: [] };

  const grouped = typeof core.groupSessionCallsByTurns === 'function'
    ? core.groupSessionCallsByTurns(parsed.turns || [], rawMergedCalls, {
        cascadeId: cleanSid,
        sessionSource: isCliUsage ? 'cli' : 'desktop',
        toolExecEvents: toolInsights.toolExecEvents,
        taskEvents: toolInsights.taskEvents
      })
    : { turns: [], calls: rawMergedCalls, totalCalls: rawMergedCalls.length };
  const flatCalls = [
    ...(grouped.turns || []).flatMap(t => t.calls || []),
    ...(grouped.unlinkedSubagentCalls || [])
  ];
  const contextChangeEvents = typeof core.detectContextChangeEvents === 'function'
    ? core.detectContextChangeEvents(parsed.rawSteps || [], flatCalls, { cascadeId: cleanSid })
    : [];

  return {
    ok: true,
    sessionId: cleanSid,
    totalCalls: grouped.totalCalls ?? flatCalls.length,
    mainCallsCount: grouped.mainCallsCount ?? flatCalls.filter(c => c.agentRole !== 'subagent').length,
    subagentCallsCount: grouped.subagentCallsCount ?? flatCalls.filter(c => c.agentRole === 'subagent').length,
    turns: grouped.turns || [],
    calls: flatCalls,
    modelBreakdown: grouped.modelBreakdown || [],
    sessionTokenTotals: grouped.sessionTokenTotals || null,
    ...(grouped.cliReportedUsage ? { cliReportedUsage: grouped.cliReportedUsage } : {}),
    contextChangeEvents,
    contextDeltaSummary: grouped.contextDeltaSummary || null,
    timingSummary: grouped.timingSummary || null,
    agentFleetSummary: grouped.agentFleetSummary || null,
    fileActivities: toolInsights.fileActivities || [],
    fileActivitySummary: toolInsights.fileActivitySummary || null,
    commandExecutions: toolInsights.commandExecutions || [],
    commandSummary: toolInsights.commandSummary || null
  };
}

/**
 * 启动或复用本地独立的 CLI 看板服务
 */
async function startCliUiServer(options = {}) {
  const stateDir = options.stateDir || getStateDir();
  const existing = readRunningUiServer(stateDir);
  const preferredPort = Number(options.port) || DEFAULT_CLI_UI_PORT;

  if (existing && existing.port && (!options.port || Number(options.port) === existing.port)) {
    const isAlive = await new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${existing.port}/api/status`, { timeout: 800 }, (res) => {
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
    if (isAlive) {
      const baseUrl = `http://127.0.0.1:${existing.port}`;
      const qsParts = [];
      if (options.sessionId) qsParts.push(`sessionId=${encodeURIComponent(String(options.sessionId).trim())}`);
      if (options.source) qsParts.push(`source=${encodeURIComponent(String(options.source).trim())}`);
      const url = qsParts.length ? `${baseUrl}/?${qsParts.join('&')}` : baseUrl;
      if (options.open !== false && !options.noOpen) {
        openUrlInDefaultBrowser(url);
      }
      return {
        ok: true,
        reused: true,
        port: existing.port,
        pid: existing.pid,
        baseUrl,
        url
      };
    }
  }

  let server = null;
  let allocatedPort = preferredPort;
  let attempts = 0;

  while (attempts < MAX_PORT_ATTEMPTS) {
    try {
      const testPort = preferredPort + attempts;
      const srv = http.createServer(async (req, res) => {
        const reqUrl = new URL(req.url, `http://127.0.0.1:${testPort}`);
        const pathname = reqUrl.pathname;

        // 统一 CORS 响应头，仅放行本机回环 Origin，拒绝通配 *
        const reqOrigin = String(req.headers?.origin || '').trim();
        if (reqOrigin && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(reqOrigin)) {
          res.setHeader('Access-Control-Allow-Origin', reqOrigin);
          res.setHeader('Vary', 'Origin');
        }
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (pathname === '/api/status') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ok: true,
            version: PROJECT_VERSION || '0.9.0',
            displayVersion: DISPLAY_VERSION || '0.9.0',
            port: testPort,
            pid: process.pid,
            uptimeSec: Math.round(process.uptime()),
            now: new Date().toISOString()
          }));
          return;
        }

        if (pathname === '/api/sessions') {
          try {
            const scan = scanCliSessions({
              stateDir: options.stateDir,
              agCliDir: options.agCliDir,
              agDir: options.agDir
            });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(scan));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
          return;
        }

        if (pathname === '/api/usage') {
          try {
            const period = reqUrl.searchParams.get('period') || 'all';
            const usage = await queryCliUsage({
              period,
              account: reqUrl.searchParams.get('account') === 'all' ? undefined : (reqUrl.searchParams.get('account') || undefined),
              stateDir: options.stateDir,
              agCliDir: options.agCliDir,
              agDir: options.agDir,
              readOnly: true
            });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(usage));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
          return;
        }

        if (pathname === '/api/requests' && req.method === 'GET') {
          const host = req.headers.host;
          if (![`127.0.0.1:${testPort}`, `localhost:${testPort}`].includes(host) || (reqOrigin && reqOrigin !== `http://${host}`)) {
            res.writeHead(403);
            res.end();
            return;
          }
          try {
            const data = await queryCliRequestHistory({
              stateDir,
              agDir: options.agDir,
              agCliDir: options.agCliDir,
              account: reqUrl.searchParams.get('account'),
              source: reqUrl.searchParams.get('source'),
              page: reqUrl.searchParams.get('page')
            });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
          } catch (err) {
            res.writeHead(err instanceof TypeError ? 400 : 500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err instanceof TypeError ? err.message : '读取请求明细失败' }));
          }
          return;
        }

        if (pathname === '/api/session-timeline') {
          try {
            const sessionId = reqUrl.searchParams.get('sessionId') || '';
            const source = reqUrl.searchParams.get('source') || '';
            const timeline = getCliSessionTimeline({
              sessionId,
              source,
              agCliDir: options.agCliDir,
              agDir: options.agDir
            });
            res.writeHead(timeline.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(timeline));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
          return;
        }

        if (pathname === '/api/session-detail') {
          try {
            const sessionId = reqUrl.searchParams.get('sessionId') || '';
            const source = reqUrl.searchParams.get('source') || '';
            const detail = getSessionDetail({
              sessionId,
              source,
              stateDir: options.stateDir,
              agCliDir: options.agCliDir,
              agDir: options.agDir
            });
            const status = detail.ok ? 200 : (detail.code === 'SESSION_NOT_FOUND' ? 404 : 400);
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(detail));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
          return;
        }

        if (pathname === '/api/context-set' && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body || '{}');
              const saveRes = saveCliModelContextPreference({
                model: parsed.model,
                mode: parsed.mode || 'fixed',
                limitTokens: parsed.limitTokens ? Number(parsed.limitTokens) : null,
                clear: Boolean(parsed.clear),
                syncCliSettings: parsed.syncCliSettings !== false,
                stateDir: options.stateDir,
                agCliDir: options.agCliDir
              });
              res.writeHead(saveRes.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify(saveRes));
            } catch (err) {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, error: '无效请求 JSON: ' + err.message }));
            }
          });
          return;
        }

        if (pathname === '/' || pathname === '/index.html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderDashboardHtml());
          return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      });

      await new Promise((resolve, reject) => {
        srv.once('error', reject);
        srv.listen(testPort, '127.0.0.1', () => {
          server = srv;
          allocatedPort = testPort;
          resolve();
        });
      });
      break;
    } catch (e) {
      if (e.code === 'EADDRINUSE') {
        attempts++;
        continue;
      }
      throw e;
    }
  }

  if (!server) {
    throw new Error(`无法在 127.0.0.1 分配端口 (${preferredPort}~${preferredPort + attempts}) 启动独立看板`);
  }

  const baseUrl = `http://127.0.0.1:${allocatedPort}`;
  const qsParts = [];
  if (options.sessionId) qsParts.push(`sessionId=${encodeURIComponent(String(options.sessionId).trim())}`);
  if (options.source) qsParts.push(`source=${encodeURIComponent(String(options.source).trim())}`);
  const url = qsParts.length ? `${baseUrl}/?${qsParts.join('&')}` : baseUrl;
  writeRunningUiServer({
    port: allocatedPort,
    pid: process.pid,
    url: baseUrl,
    startedAt: new Date().toISOString()
  }, stateDir);

  const cleanup = () => {
    clearRunningUiServer(stateDir);
    try {
      if (server) {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
        server.close();
        if (typeof server.unref === 'function') server.unref();
      }
    } catch {}
  };
  process.once('exit', cleanup);
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);

  if (options.open !== false && !options.noOpen) {
    openUrlInDefaultBrowser(url);
  }

  return {
    ok: true,
    reused: false,
    port: allocatedPort,
    pid: process.pid,
    baseUrl,
    url,
    server,
    close: cleanup
  };
}

module.exports = {
  DEFAULT_CLI_UI_PORT,
  getCliUiLockFilePath,
  readRunningUiServer,
  writeRunningUiServer,
  clearRunningUiServer,
  getCliSessionTimeline,
  renderDashboardHtml,
  startCliUiServer
};
