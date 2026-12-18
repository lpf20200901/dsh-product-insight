/* eslint-disable */
/**
 * dsh-product-insight 的**客户端半边**：侧栏一个图标 + 一个 `main` 全屏页。
 *
 * ⚠️ 手写、零构建的 client bundle（不是普通 ES 模块）：
 *   · 浏览器当 `classic script` 直接执行 → **不能有 `import` / `export`**；
 *   · 顶部 `window.__ModuleLoader__.load({ id, factory })` 向宿主注册自己；
 *   · factory 里的 `require` 走宿主冻结模块表（react / react-dom）；
 *   · id 必须是**包名**，否则页签静默不出现。
 *
 * 两个 seat 共用一个 id（`dsh-product-insight`）：`sidebar.panellist` 给图标，
 * `main` 给 keyed 全屏页：点图标进入、离开时卸载 —— 所以数据在模块作用域缓存 60 秒，
 * 来回切换不重复打路由。绝不 iframe 宿主 HTML（dsh-doc practices 明确禁止）。
 *
 * 数据来自 `POST /dsh-product-insight/state`；「立即采集」常显（出错时尤其要能点它），
 * 「可接入的项目」来自 state.candidates，一键建 flow.json / project.json。
 */

window.__ModuleLoader__.load({
  id: 'dsh-product-insight',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo } = React;
    require('react-dom');

    const PLUGIN_ID = 'dsh-product-insight';
    const STATE_URL = '/dsh-product-insight/state';
    const REFRESH_URL = '/dsh-product-insight/refresh';
    const ONBOARD_URL = '/dsh-product-insight/onboard';
    const DOC_URL = '/dsh-product-insight/doc';
    const STYLE_ID = 'dsh-product-insight/page.css';
    const NS = 'dsh-product-insight';
    // 「撞限额」横幅里「复制给模型处理」要复制的那句话：粘进对话框，模型就接手配 token。
    const QUOTA_PROMPT = '产品洞察撞了 GitHub 匿名限额，帮我配一个只读的 GITHUB_TOKEN（给我一步步的做法）。';
    const TOKEN_PROMPT = '产品洞察的 GITHUB_TOKEN 失效了（HTTP 401），帮我换一个只读 token，或者告诉我怎么删掉它退回匿名。';

    // 「插件信息」卡（学 dsh-context）：在面板里就能看到插件名/版本、点到 GitHub 仓库。
    // version 必须与 package.json 一致 —— client-tests 有断言钉住，发版改版本时一起改。
    const PLUGIN_INFO = {
      name: 'dsh-product-insight',
      version: '1.0.0',
      github: 'lpf20200901/dsh-product-insight',
      slogan: '一眼看清「我的产品在四个渠道发了哪一版」· 欢迎 Star ⭐',
    };

    /* ------------------------------------------------------------------ 样式 */
    // 颜色优先吃 DSH 主题 token（`--dsw-alias-*`），取不到才回落到样张的暗色赛博配色。
    // 注意：这个数组里**不许出现反引号**（模板字符串提前闭合的老坑）。
    const CSS = [
      '.pi-root{--pi-bg:var(--dsw-alias-bg-base,#070a12);--pi-panel:var(--dsw-alias-bg-layer-1,#0d1220);--pi-panel2:var(--dsw-alias-bg-layer-2,#121a2b);--pi-border:var(--dsw-alias-border-l2,rgba(120,150,200,.18));--pi-text:var(--dsw-alias-label-primary,#e6edf7);--pi-muted:var(--dsw-alias-label-secondary,#8ea0bd);--pi-cyan:#6ee7ff;--pi-violet:#a78bfa;--pi-green:#34d399;--pi-amber:#fbbf24;--pi-red:#f87171;background:var(--pi-bg);color:var(--pi-text);height:100%;min-height:0;overflow-y:auto;box-sizing:border-box;font-size:13px;line-height:1.55}',
      '.pi-root::-webkit-scrollbar{width:10px}.pi-root::-webkit-scrollbar-thumb{background:rgba(128,150,190,.3);border-radius:5px}',
      '.pi-wrap{max-width:1180px;margin:0 auto;padding:26px clamp(18px,4vw,40px) 48px;box-sizing:border-box}',
      '.pi-head{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap;margin-bottom:22px}',
      '.pi-title{font-size:22px;font-weight:600;letter-spacing:.5px;margin:0}',
      '.pi-sub{color:var(--pi-muted);font-size:12px}',
      '.pi-head-actions{margin-left:auto;display:flex;gap:8px;align-items:center}',
      '.pi-btn{border:1px solid var(--pi-border);background:var(--pi-panel);color:var(--pi-text);border-radius:8px;padding:5px 12px;font:inherit;font-size:12px;cursor:pointer}',
      '.pi-btn:hover{border-color:var(--pi-cyan)}.pi-btn[disabled]{opacity:.45;cursor:default}',
      '.pi-btn-on{border-color:rgba(110,231,255,.55);color:var(--pi-cyan)}',
      '.pi-project{background:var(--pi-panel);border:1px solid var(--pi-border);border-radius:14px;margin-bottom:18px;overflow:hidden}',
      '.pi-project-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 18px;border-bottom:1px solid var(--pi-border)}',
      '.pi-project-head.is-toggle{cursor:pointer;user-select:none}',
      '.pi-project.pi-collapsed > :not(.pi-project-head){display:none}',
      '.pi-caret{width:12px;flex:none;color:var(--pi-muted);font-size:11px}',
      '.pi-versions-toggle{cursor:pointer;list-style:none}',
      '.pi-versions-toggle::-webkit-details-marker{display:none}',
      '.pi-versions-toggle .pi-caret::before{content:"▾"}',
      'details.pi-section:not([open]) .pi-versions-toggle .pi-caret::before{content:"▸"}',
      '.pi-project-name{font-weight:600;font-size:15px}',
      '.pi-chip{border:1px solid var(--pi-border);border-radius:999px;padding:1px 9px;font-size:11px;color:var(--pi-muted);white-space:nowrap}',
      '.pi-chip-stage{color:var(--pi-cyan);border-color:rgba(110,231,255,.35);background:rgba(110,231,255,.08)}',
      '.pi-chip-dev{color:var(--pi-violet);border-color:rgba(167,139,250,.35);background:rgba(167,139,250,.08)}',
      '.pi-spacer{flex:1}',
      '.pi-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:16px 18px 6px}',
      '@media (max-width:880px){.pi-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      '.pi-kpi{background:var(--pi-panel2);border:1px solid var(--pi-border);border-radius:10px;padding:10px 12px;min-width:0}',
      '.pi-kpi-label{color:var(--pi-muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.pi-kpi-value{font-size:21px;font-weight:600;font-variant-numeric:tabular-nums;margin-top:2px;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}',
      '.pi-kpi-note{font-size:11px;color:var(--pi-muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.pi-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none;background:currentColor}',
      '.pi-tone-green{color:var(--pi-green)}.pi-tone-amber{color:var(--pi-amber)}.pi-tone-red{color:var(--pi-red)}.pi-tone-gray{color:var(--pi-muted)}',
      '.pi-section{padding:16px 18px;border-top:1px solid var(--pi-border)}',
      '.pi-section-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:10px}',
      '.pi-section-title{font-weight:600;font-size:13px}',
      '.pi-table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}',
      '.pi-table th{color:var(--pi-muted);font-weight:500;text-align:left;padding:5px 8px;border-bottom:1px solid var(--pi-border);white-space:nowrap}',
      '.pi-table td{padding:5px 8px;border-bottom:1px solid rgba(120,150,200,.1);white-space:nowrap}',
      '.pi-table tr.pi-latest td{background:rgba(110,231,255,.05)}',
      '.pi-tag{font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:12px}',
      '.pi-num{text-align:right}',
      '.pi-verdict{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}',
      '.pi-note{color:var(--pi-muted);font-size:11px;padding-left:2px;white-space:normal}',
      '.pi-empty{border:1px dashed var(--pi-border);border-radius:10px;padding:16px;color:var(--pi-muted);font-size:12px}',
      '.pi-err{border:1px solid rgba(248,113,113,.35);background:rgba(248,113,113,.08);border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:12px}',
      '.pi-warn{border:1px solid rgba(251,191,36,.3);background:rgba(251,191,36,.07);border-radius:10px;padding:8px 12px;margin-bottom:12px;font-size:12px}',
      '.pi-quota{border:1px solid rgba(251,191,36,.45);background:rgba(251,191,36,.08);border-radius:10px;padding:12px 14px;margin-bottom:12px;font-size:12px}',
      '.pi-quota-title{font-weight:600;font-size:13px;margin-bottom:4px}',
      '.pi-quota-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}',
      '.pi-quota-steps{margin-top:8px;color:var(--pi-muted);line-height:1.9;word-break:break-all}',
      '.pi-chart{width:100%;height:168px;display:block;overflow:visible}',
      '.pi-grid{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:18px;padding:16px 18px}',
      '@media (max-width:900px){.pi-grid{grid-template-columns:minmax(0,1fr)}}',
      '.pi-flow-line{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0}',
      '.pi-gate{margin:3px 0;color:var(--pi-amber)}.pi-gate-item{padding-left:12px;color:var(--pi-muted)}',
      '.pi-list{margin:2px 0;padding-left:16px;color:var(--pi-muted)}',
      '.pi-docs{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}',
      '.pi-doc{border:1px solid var(--pi-border);border-radius:5px;padding:0 6px;font-size:11px;color:var(--pi-muted)}',
      '.pi-doc-on{color:var(--pi-green);border-color:rgba(52,211,153,.4)}',
      '.pi-foot{padding:10px 18px;border-top:1px solid var(--pi-border);color:var(--pi-muted);font-size:11px}',
      '.pi-mono{font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace)}',
      '.pi-loading{padding:60px 20px;text-align:center;color:var(--pi-muted)}',
      '.pi-tiny{font-size:11px;color:var(--pi-muted)}',
      '.pi-integrity-sum{margin:2px 0 6px;font-size:12px;padding:5px 10px;border-radius:5px;display:inline-block}',
      '.pi-integrity-sum.is-ok{color:var(--pi-green);background:rgba(52,211,153,.1)}',
      '.pi-integrity-sum.is-bad{color:#fca5a5;background:rgba(248,113,113,.12)}',
      '.pi-integrity-sum.is-warn{color:var(--pi-amber);background:rgba(251,191,36,.1)}',
      '.pi-integrity-sum.is-unknown{color:var(--pi-muted);background:rgba(148,163,184,.12)}',
      '.pi-integrity{display:flex;flex-direction:column;gap:3px}',
      '.pi-integrity-row{display:flex;gap:8px;align-items:baseline;font-size:12px}',
      '.pi-integrity-icon{width:12px;flex:none;text-align:center;font-weight:700}',
      '.pi-integrity-label{width:118px;flex:none;color:var(--pi-text)}',
      '.pi-integrity-detail{color:var(--pi-muted)}',
      '.pi-integrity-row.is-ok .pi-integrity-icon{color:var(--pi-green)}',
      '.pi-integrity-row.is-bad .pi-integrity-icon,.pi-integrity-row.is-bad .pi-integrity-detail{color:#fca5a5}',
      '.pi-integrity-row.is-warn .pi-integrity-icon,.pi-integrity-row.is-warn .pi-integrity-detail{color:var(--pi-amber)}',
      '.pi-integrity-row.is-unknown .pi-integrity-icon{color:var(--pi-muted)}',
      '.pi-chip-btn{cursor:pointer;font:inherit;background:transparent}',
      '.pi-chip-btn:hover{border-color:var(--pi-cyan);color:var(--pi-cyan)}',
      '.pi-doc-mask{position:fixed;inset:0;background:rgba(3,6,12,.62);display:flex;align-items:center;justify-content:center;z-index:60;padding:24px;box-sizing:border-box}',
      '.pi-doc-modal{background:var(--pi-panel);border:1px solid var(--pi-border);border-radius:14px;width:min(920px,100%);max-height:88vh;display:flex;flex-direction:column;padding:16px 18px;box-sizing:border-box}',
      '.pi-doc-head{display:flex;align-items:center;gap:10px;margin-bottom:10px}',
      '.pi-doc-title{font-size:14px;font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.pi-doc-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}',
      '.pi-doc-body{margin:0;flex:1;min-height:0;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px/1.65 ui-monospace,Consolas,monospace;color:var(--pi-text);background:var(--pi-panel2);border:1px solid var(--pi-border);border-radius:8px;padding:12px 14px}',
      '.pi-doc-mode{display:flex;gap:4px}',
      '.pi-doc-md{white-space:normal;font:13px/1.75 var(--dsw-font-sans,system-ui,"Segoe UI",sans-serif)}',
      '.pi-doc-md h1,.pi-doc-md h2,.pi-doc-md h3,.pi-doc-md h4,.pi-doc-md h5,.pi-doc-md h6{margin:.9em 0 .4em;line-height:1.35}',
      '.pi-doc-md h1{font-size:1.45em}.pi-doc-md h2{font-size:1.25em}.pi-doc-md h3{font-size:1.1em}',
      '.pi-doc-md h1:first-child,.pi-doc-md h2:first-child,.pi-doc-md p:first-child{margin-top:0}',
      '.pi-doc-md p{margin:.5em 0}',
      '.pi-doc-md ul,.pi-doc-md ol{margin:.4em 0;padding-left:1.4em}',
      '.pi-doc-md li{margin:.2em 0}',
      '.pi-doc-md code{font-family:ui-monospace,Consolas,monospace;font-size:.92em;background:rgba(128,128,128,.16);padding:1px 4px;border-radius:4px}',
      '.pi-doc-md pre.pi-md-code{background:rgba(0,0,0,.28);border:1px solid var(--pi-border);border-radius:6px;padding:8px 10px;overflow:auto}',
      '.pi-doc-md pre.pi-md-code code{background:none;padding:0}',
      '.pi-doc-md blockquote{margin:.5em 0;padding:.2em .8em;border-left:3px solid var(--pi-border);opacity:.9}',
      '.pi-doc-md a{color:var(--pi-cyan)}',
      '.pi-md-tablewrap{overflow:auto}',
      '.pi-md-table{border-collapse:collapse;margin:.5em 0;font-size:.95em}',
      '.pi-md-table th,.pi-md-table td{border:1px solid var(--pi-border);padding:4px 8px;text-align:left;vertical-align:top}',
      '.pi-doc-md hr{border:0;border-top:1px solid var(--pi-border);margin:1em 0}',
      '.pi-info{margin-top:14px;border:1px solid var(--pi-border);border-radius:12px;background:var(--pi-panel);padding:10px 12px}',
      '.pi-info-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px}',
      '.pi-info-title{font-weight:600;color:var(--pi-text)}',
      '.pi-info-slogan{color:var(--pi-cyan);font-size:12px;text-decoration:none}',
      '.pi-info-slogan:hover{text-decoration:underline}',
      '.pi-info-row{display:flex;align-items:baseline;gap:10px;padding:2px 0;color:inherit;text-decoration:none;cursor:pointer;background:transparent;border:0;font:inherit;text-align:left}',
      '.pi-info-row:hover .pi-info-value{text-decoration:underline}',
      '.pi-info-label{width:64px;flex:none;color:var(--pi-muted)}',
      '.pi-info-value{color:var(--pi-text);word-break:break-all}',
      '.pi-info-btn{width:100%}',
    ].join('\n');

    let styleInjected = false;
    function ensureStyles() {
      if (styleInjected) return;
      styleInjected = true;
      try {
        if (typeof document === 'undefined') return;
        if (document.querySelector('style[data-plugin-css=' + JSON.stringify(STYLE_ID) + ']') !== null) return;
        const tag = document.createElement('style');
        tag.dataset.plugin = PLUGIN_ID;
        tag.dataset.pluginCss = STYLE_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
      } catch (error) {
        /* 样式失败不该拖垮面板 */
      }
    }

    /* ------------------------------------------------------------------ 图标 */
    function InsightIcon({ size = 18 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, [
        h('path', { key: 'a', d: 'M4 19V5', opacity: 0.55 }),
        h('path', { key: 'b', d: 'M4 19h16', opacity: 0.55 }),
        h('path', { key: 'c', d: 'M7.5 15.5v-3' }),
        h('path', { key: 'd', d: 'M12 15.5V8' }),
        h('path', { key: 'e', d: 'M16.5 15.5v-5.5' }),
        h('circle', { key: 'f', cx: 16.5, cy: 7, r: 1.6, fill: 'currentColor', stroke: 'none' }),
      ]);
    }

    /* ------------------------------------------------------------------ 工具 */
    const EMPTY = '—';
    function fmt(value) {
      if (!Number.isFinite(value)) return EMPTY;
      return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    function fmtDelta(value, suffix) {
      if (!Number.isFinite(value)) return null;
      const sign = value > 0 ? '+' : '';
      return sign + fmt(value) + (suffix ?? '');
    }
    function toneClass(tone) {
      return 'pi-tone-' + (tone === 'green' || tone === 'amber' || tone === 'red' ? tone : 'gray');
    }
    /** 本机时间 HH:MM；无效返回 null（面板上不显示"Invalid Date"）。 */
    function clockOf(iso) {
      if (!iso) return null;
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return null;
      return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }
    function dayOf(iso) {
      if (!iso) return null;
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return null;
      return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
    }

    /* -------------------------------------------------------------- 数据获取 */
    const cache = { at: 0, data: null };
    const CACHE_MS = 60000;

    function useInsightData() {
      const [state, setState] = useState(cache.data);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(!cache.data);
      const [busy, setBusy] = useState(false);

      const load = useCallback(async (force) => {
        if (!force && cache.data && Date.now() - cache.at < CACHE_MS) {
          setState(cache.data);
          setLoading(false);
          return;
        }
        setLoading(true);
        try {
          const response = await fetch(STATE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          });
          if (!response.ok) throw new Error('HTTP ' + response.status);
          const data = await response.json();
          if (!data || !data.ok) throw new Error((data && data.error) || '宿主返回失败');
          cache.at = Date.now();
          cache.data = data;
          setState(data);
          setError(null);
        } catch (err) {
          setError(String((err && err.message) || err));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        load(false);
      }, [load]);

      const refresh = useCallback(async () => {
        setBusy(true);
        try {
          const response = await fetch(REFRESH_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          });
          const body = await response.json().catch(() => null);
          if (!response.ok || !body || body.ok === false) {
            throw new Error((body && (body.error || body.message)) || 'HTTP ' + response.status);
          }
          const results = Array.isArray(body.results) ? body.results : [];
          const failed = results.filter((item) => item && item.ok === false);
          const reasons = failed.map((item) => (item.errors && item.errors[0]) || item.reason).filter(Boolean);
          await load(true);
          // 采集失败/不完整要说出来：2026-12-14 配额用完时旧版只默默写脏行，人看到的是数字塌了却不知道为什么。
          setError(
            failed.length
              ? '采集有失败：' + failed.map((item) => item.name).join('、') + (reasons.length ? '（' + reasons[0] + '）' : '')
              : '',
          );
        } catch (err) {
          setError(String((err && err.message) || err));
        } finally {
          setBusy(false);
        }
      }, [load]);

      /** 接入向导：建 flow.json / project.json（宿主会顺手补采一次）。 */
      const onboard = useCallback(async (name, what) => {
        setBusy(true);
        try {
          const response = await fetch(ONBOARD_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, what: what || undefined }),
          });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result || !result.ok) {
            throw new Error((result && (result.error || result.message)) || 'HTTP ' + response.status);
          }
          await load(true);
          return result;
        } finally {
          setBusy(false);
        }
      }, [load]);

      return { state, error, loading, busy, reload: () => load(true), refresh, onboard };
    }

    /* ------------------------------------------------------------------ 图表 */
    function AreaChart({ points }) {
      const series = (points || []).filter((point) => Number.isFinite(point.total));
      if (series.length < 2) {
        return h('div', { className: 'pi-empty' }, '数据不足两天，暂时画不出趋势。采集会每天自动跑一次。');
      }
      const W = 760;
      const H = 150;
      const pad = 6;
      const max = Math.max(...series.map((p) => p.total));
      const min = Math.min(...series.map((p) => p.total));
      const span = max - min || 1;
      const x = (index) => pad + (index / (series.length - 1)) * (W - pad * 2);
      const y = (value) => H - pad - ((value - min) / span) * (H - pad * 2 - 14);
      const line = series.map((p, i) => (i === 0 ? 'M' : 'L') + x(i).toFixed(1) + ' ' + y(p.total).toFixed(1)).join(' ');
      const area = line + ' L ' + x(series.length - 1).toFixed(1) + ' ' + (H - pad) + ' L ' + x(0).toFixed(1) + ' ' + (H - pad) + ' Z';
      const last = series[series.length - 1];
      const first = series[0];
      const totalDelta = Number.isFinite(last.total) && Number.isFinite(first.total) ? last.total - first.total : null;

      return h('div', null, [
        h('svg', {
          key: 'svg', className: 'pi-chart', viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none',
        }, [
          h('path', { key: 'area', d: area, fill: 'rgba(110,231,255,.12)', stroke: 'none' }),
          h('path', { key: 'line', d: line, fill: 'none', stroke: 'var(--pi-cyan)', strokeWidth: 2, strokeLinejoin: 'round' }),
          h('circle', { key: 'dot', cx: x(series.length - 1), cy: y(last.total), r: 4, fill: 'var(--pi-cyan)' }),
        ]),
        h('div', { key: 'scale', className: 'pi-tiny', style: { display: 'flex', justifyContent: 'space-between', marginTop: 4 } }, [
          h('span', { key: 'first' }, first.date + ' · ' + fmt(first.total)),
          h('span', { key: 'delta' }, (totalDelta == null ? '' : '期间 ' + fmtDelta(totalDelta) + ' · ') + '最新 ' + fmt(last.total)),
          h('span', { key: 'last' }, last.date),
        ]),
      ]);
    }

    /* ------------------------------------------------------------------ 组件 */
    function ToneDot({ tone, title }) {
      return h('span', { className: 'pi-dot ' + toneClass(tone), title: title || '' });
    }

    function KpiCard({ label, value, note, tone, extra }) {
      return h('div', { className: 'pi-kpi' }, [
        h('div', { key: 'l', className: 'pi-kpi-label' }, label),
        h('div', { key: 'v', className: 'pi-kpi-value' }, [
          h('span', { key: 'value' }, value),
          tone ? h(ToneDot, { key: 'dot', tone, title: note }) : null,
          extra ? h('span', { key: 'extra', className: 'pi-tiny', style: { color: 'var(--pi-muted)' } }, extra) : null,
        ]),
        note ? h('div', { key: 'n', className: 'pi-kpi-note', title: note }, note) : null,
      ]);
    }

    function ChannelTable({ project, onOpenDoc }) {
      const rows = project.channels && Array.isArray(project.channels.rows) ? project.channels.rows : [];
      if (!rows.length) {
        return h('div', { className: 'pi-empty' }, '还没有任何发布记录：等第一次采集完成，或先给项目建 metrics 快照。');
      }
      const visible = rows.slice(0, 8);
      const releaseDocs = (row) => {
        const releases = project.docs && Array.isArray(project.docs.releases) ? project.docs.releases : [];
        const hit = releases.find((release) => release.version === row.tag || release.version === row.displayTag);
        if (!hit || !hit.files) return null;
        const count = RELEASE_FILES.filter((doc) => hit.files[doc.key]).length;
        return count ? { release: hit, count } : null;
      };
      return h('div', null, [
        h('table', { key: 't', className: 'pi-table' }, [
          h('thead', { key: 'h' }, h('tr', null, [
            h('th', { key: 'v' }, '版本'),
            h('th', { key: 'g' }, 'GitHub'),
            h('th', { key: 'e' }, 'Gitee'),
            h('th', { key: 'n' }, 'npm'),
            h('th', { key: 'm' }, '市场'),
            h('th', { key: 'd', className: 'pi-num' }, '累计取件'),
            h('th', { key: 'doc' }, '文档'),
            h('th', { key: 's' }, '判定'),
          ])),
          h('tbody', { key: 'b' }, visible.map((row) => {
            const docsHere = releaseDocs(row);
            return h('tr', { key: row.tag, className: row.isLatest ? 'pi-latest' : '' }, [
            h('td', { key: 'v', className: 'pi-tag' }, row.displayTag),
            h('td', { key: 'g' }, row.channels.github ? '✓' : '–'),
            h('td', { key: 'e' }, row.channels.gitee ? '✓' : '–'),
            h('td', { key: 'n' }, row.channels.npm ? '✓' : '–'),
            h('td', { key: 'm' }, row.channels.market ? '钉' : '–'),
            h('td', { key: 'd', className: 'pi-num' }, Number.isFinite(row.downloads) ? fmt(row.downloads) : EMPTY),
            h('td', { key: 'doc' }, docsHere
              ? h('button', {
                  type: 'button',
                  className: 'pi-chip pi-chip-btn',
                  title: '查看 ' + docsHere.release.version + ' 的文档',
                  onClick: () => typeof onOpenDoc === 'function' && onOpenDoc(project, docsHere.release),
                }, '文档 ' + docsHere.count)
              : EMPTY),
            h('td', { key: 's' }, h('span', { className: 'pi-verdict ' + toneClass(row.tone) }, [
              h(ToneDot, { key: 'dot', tone: row.tone }),
              h('span', { key: 'label' }, row.label || (row.isLatest ? '' : '历史')),
            ])),
          ]);
          })),
        ]),
        h('div', { key: 'note', className: 'pi-tiny', style: { marginTop: 6 } },
          '“取件” = HTTP 下载次数（GitHub Release 资产 / Gitee 附件），不是用户数：镜像、爬虫、重装都会计数。'),
        project.channels && project.channels.rows && project.channels.rows.length > 8
          ? h('div', { key: 'more', className: 'pi-tiny', style: { marginTop: 4 } }, '只列最近 8 个版本，共 ' + rows.length + ' 个。')
          : null,
      ]);
    }

    function FlowHealth({ project, onOpenDoc }) {
      const gates = Array.isArray(project.openGates) ? project.openGates : [];
      const docs = project.docs;
      return h('div', null, [
        h('div', { key: 'stage', className: 'pi-flow-line' }, [
          h('span', { key: 's', className: 'pi-chip pi-chip-stage' }, project.stageLabel || '未知'),
          project.current ? h('span', { key: 'c', className: 'pi-chip' }, '当前 ' + project.current) : null,
          project.docs && project.docs.currentRelease ? h('span', { key: 'd', className: 'pi-chip' }, '文档 ' + docs.complete.have + '/' + docs.complete.total) : null,
        ]),
        project.flow && project.flow.ok === false
          ? h('div', { key: 'noflow', className: 'pi-tiny' }, '未接入产品流程（' + (project.flow.error || '没有 flow.json') + '）')
          : null,
        gates.length
          ? h('div', { key: 'gates' }, gates.map((gate) => h('div', { key: gate.name, className: 'pi-gate' }, [
              h('div', { key: 'n' }, '闸门 ' + gate.name + ' 未通过'),
              ...(gate.missing || []).map((item, index) => h('div', { key: 'm' + index, className: 'pi-gate-item' }, '· ' + item)),
            ])))
          : h('div', { key: 'ok', className: 'pi-tiny' }, '闸门全过，没有欠账。'),
      ]);
    }

    function IntegrityBlock({ project }) {
      const data = project && project.integrity;
      if (!data || !Array.isArray(data.rows) || !data.rows.length) return null;
      const s = data.summary || {};
      const icon = (st) => (st === 'ok' ? '✓' : st === 'warn' ? '!' : st === 'bad' ? '!' : '?');
      const headline = s.bad
        ? '这一版没发完整'
        : s.warn
          ? '四渠道还没对齐（不算失败）'
          : s.unknown
            ? '有项查不到数据（不算失败）'
            : '这一版发齐了';
      const tone = s.bad ? 'is-bad' : s.warn ? 'is-warn' : s.unknown ? 'is-unknown' : 'is-ok';
      return h('div', { key: 'integrity', className: 'pi-section' }, [
        h('div', { key: 'h', className: 'pi-section-head' }, [
          h('div', { key: 't', className: 'pi-section-title' }, '发布完整性'),
          h('div', { key: 's', className: 'pi-tiny' }, '只看已采集到的快照：Release 有没有附件、npm 上有没有这版、市场钉的是不是同一版；不额外发请求。'),
        ]),
        h('div', { key: 'sum', className: 'pi-integrity-sum ' + tone }, headline),
        h('div', { key: 'rows', className: 'pi-integrity' }, data.rows.map((row) =>
          h('div', { key: row.id, className: 'pi-integrity-row is-' + row.status }, [
            h('span', { key: 'i', className: 'pi-integrity-icon' }, icon(row.status)),
            h('span', { key: 'l', className: 'pi-integrity-label' }, row.label),
            h('span', { key: 'd', className: 'pi-integrity-detail' }, row.detail),
          ]))),
      ]);
    }

    function ProjectCard({ project, collect, t, defaultOpen, onOpenDoc }) {
      const [open, setOpen] = useState(defaultOpen !== false);
      const kpi = project.kpi || {};
      const latest = kpi.latestStatus;
      const stale = project.history && project.history.lastTs ? clockOf(project.history.lastTs) : null;
      const historyErrors = project.history && Array.isArray(project.history.errors) ? project.history.errors : [];
      const noMetrics = !project.history || project.history.rows === 0;

      return h('section', { className: 'pi-project' + (open ? '' : ' pi-collapsed') }, [
        h('header', {
          key: 'head',
          className: 'pi-project-head is-toggle',
          onClick: () => setOpen((value) => !value),
          'aria-expanded': open,
        }, [
          h('span', { key: 'caret', className: 'pi-caret' }, open ? '▾' : '▸'),
          h('div', { key: 'name', className: 'pi-project-name' }, project.title || project.name),
          project.stage ? h('span', { key: 'stage', className: 'pi-chip pi-chip-stage' }, project.stageLabel) : null,
          project.current ? h('span', { key: 'cur', className: 'pi-chip pi-chip-dev' }, project.current) : null,
          h('div', { key: 'sp', className: 'pi-spacer' }),
          h('span', { key: 'at', className: 'pi-tiny' }, stale ? '数据截至 ' + stale : '还没有采集过'),
        ]),
        noMetrics
          ? h('div', { key: 'empty', className: 'pi-section' }, h('div', { className: 'pi-empty' },
              '这个项目还没有指标快照：在 ' + (project.name) + '/metrics 里建一个 project.json（写 github / gitee / npm / marketUrl），下一次采集就会开始记录。'))
          : h('div', { key: 'kpis', className: 'pi-kpis' }, [
              h(KpiCard, {
                key: 'total', label: '累计取件', value: fmt(kpi.totalDownloads),
                note: Number.isFinite(kpi.totalDelta) ? '较上次 ' + fmtDelta(kpi.totalDelta) : '首次采集',
              }),
              h(KpiCard, {
                key: 'latest', label: '最新版本', value: kpi.latestVersion || EMPTY,
                tone: latest ? latest.tone : undefined,
                note: latest ? latest.label + (latest.note ? '：' + latest.note : '') : '还没有发布记录',
              }),
              h(KpiCard, { key: 'stars', label: 'GitHub ★', value: fmt(kpi.stars), note: 'star 代表兴趣，不代表使用' }),
              h(KpiCard, { key: 'npm', label: 'npm 周下载', value: fmt(kpi.npmLastWeek), note: 'npm 是可选渠道' }),
            ]),
        noMetrics
          ? null
          : h('details', { key: 'matrix', className: 'pi-section', open: true }, [
              h('summary', { key: 'h', className: 'pi-section-head pi-versions-toggle' }, [
                h('span', { key: 'caret', className: 'pi-caret' }),
                h('div', { key: 't', className: 'pi-section-title' }, '版本 × 渠道'),
                h('span', { key: 'n', className: 'pi-chip' },
                  (project.channels && Array.isArray(project.channels.rows) ? project.channels.rows.length : 0) + ' 个版本'),
                h('div', { key: 's', className: 'pi-tiny' }, '四渠道（GitHub / Gitee / npm / 市场）是否指向同一版；矩阵只认最近一次快照。'),
              ]),
              h(ChannelTable, { key: 'table', project, onOpenDoc }),
              historyErrors.length
                ? h('div', { key: 'errs', className: 'pi-tiny', style: { marginTop: 6, color: 'var(--pi-amber)' } }, '最近一次采集有失败项：' + historyErrors.join('；'))
                : null,
            ]),
        noMetrics
          ? null
          : h(IntegrityBlock, { key: 'integrity', project }),
        noMetrics
          ? null
          : h('div', { key: 'mixed', className: 'pi-tiny', style: { marginTop: -4 } },
              project.history && project.history.foreignRows > 0
                ? '这份历史里还有 ' + project.history.foreignRows + ' 条旧格式快照（来自已退役的 tools/bin/product-metrics.mjs），面板优先取新格式行。'
                : null),
        noMetrics
          ? null
          : h('div', { key: 'grid', className: 'pi-grid' }, [
              h('div', { key: 'trend' }, [
                h('div', { key: 'h', className: 'pi-section-title', style: { marginBottom: 6 } }, '累计取件趋势'),
                h(AreaChart, { key: 'chart', points: project.trend || [] }),
              ]),
              h('div', { key: 'flow' }, [
                h('div', { key: 'h', className: 'pi-section-title', style: { marginBottom: 6 } }, '流程健康度'),
        h(FlowHealth, { key: 'fh', project, onOpenDoc }),
              ]),
            ]),
        h('footer', { key: 'foot', className: 'pi-foot' },
          '指标只在本机：采集写 ' + (project.name) + '/metrics/history.jsonl，面板不联网、不上报' + (collect && collect.at ? '；每天 ' + collect.at + ' 自动采一次' : '')),
      ]);
    }

    /**
     * 接入向导：列出工作区里有 package.json、但还没接进面板的项目，
     * 并给出"缺哪一份、点一下补上"。
     */
    function CandidatesSection({ candidates, busy, onboard }) {
      const list = Array.isArray(candidates) ? candidates : [];
      const [error, setError] = useState(null);
      if (!list.length) {
        // 常显：没有候选时也留一块，免得人以为这个功能没了
        return h('section', { className: 'pi-project' }, [
          h('header', { key: 'head', className: 'pi-project-head' }, [
            h('div', { key: 't', className: 'pi-project-name' }, '可接入的项目'),
            h('div', { key: 'sp', className: 'pi-spacer' }),
          ]),
          h('div', { key: 'e', className: 'pi-tiny', style: { margin: '10px 18px 0' } }, '没有待接入的项目 —— 工作区里新加的项目会自动出现在这里'),
        ]);
      }
      const run = (name, what) => {
        setError(null);
        Promise.resolve()
          .then(() => onboard(name, what))
          .catch((err) => setError(String((err && err.message) || err)));
      };
      return h('section', { className: 'pi-project' }, [
        h('header', { key: 'head', className: 'pi-project-head' }, [
          h('div', { key: 't', className: 'pi-project-name' }, '可接入的项目'),
          h('span', { key: 'n', className: 'pi-chip' }, list.length + ' 个'),
          h('div', { key: 'sp', className: 'pi-spacer' }),
          h('span', { key: 'd', className: 'pi-tiny' }, '建 flow.json 后两个页签都能看见它；建 project.json 后开始采指标'),
        ]),
        error ? h('div', { key: 'e', className: 'pi-warn', style: { margin: '10px 18px 0' } }, '接入失败：' + error) : null,
        ...list.map((candidate) => {
          const missing = Array.isArray(candidate.missing) ? candidate.missing : [];
          return h('div', { key: candidate.name, className: 'pi-section' }, h('div', {
            style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' },
          }, [
            h('span', { key: 'n', className: 'pi-project-name' }, candidate.name),
            candidate.github ? h('span', { key: 'g', className: 'pi-tiny' }, candidate.github) : null,
            candidate.version ? h('span', { key: 'v', className: 'pi-chip' }, candidate.version) : null,
            h('span', { key: 'sp', className: 'pi-spacer' }),
            missing.includes('flow')
              ? h('button', { key: 'f', className: 'pi-btn', disabled: busy, onClick: () => run(candidate.name, 'flow') }, '建 flow.json')
              : null,
            missing.includes('metrics')
              ? h('button', { key: 'm', className: 'pi-btn', disabled: busy, onClick: () => run(candidate.name, 'metrics') }, '建 project.json')
              : null,
          ]));
        }),
      ]);
    }

    /* ------------------------------------------------------------ 撞限额横幅 */
    // 平时不出现；只有后端 state.advice 说撞了限额 / token 失效才渲染。
    function fallbackCopy(text) {
      try {
        if (typeof document === 'undefined' || !document.body) return false;
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
        document.body.removeChild(area);
        return Boolean(ok);
      } catch (error) {
        return false;
      }
    }

    function copyTextToClipboard(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return Promise.resolve(navigator.clipboard.writeText(text)).then(() => true, () => fallbackCopy(text));
        }
      } catch (error) {
        /* 掉到兜底 */
      }
      return Promise.resolve(fallbackCopy(text));
    }

    function QuotaBanner({ advice }) {
      const kind = advice && advice.kind === 'token' ? 'token' : 'quota';
      const [copied, setCopied] = useState('');
      const [showHow, setShowHow] = useState(false);
      const prompt = kind === 'token' ? TOKEN_PROMPT : QUOTA_PROMPT;
      const title = kind === 'token'
        ? 'GitHub token 用不了了（HTTP 401）'
        : 'GitHub 匿名额度用完了' + (advice && advice.reset ? '（约 ' + advice.reset + ' 自动恢复）' : '');
      const body = kind === 'token'
        ? '这一轮的 GitHub 数字保留的是旧快照，其他渠道照常。换一个 token 覆盖 GITHUB_TOKEN，或者把它删掉、退回匿名。'
        : '这一轮的 GitHub 数字保留的是旧快照，其他渠道照常。想彻底摆脱：配一个可选的只读 token（配额 60 → 5000 次/小时）。';
      const steps = kind === 'token'
        ? [
            '1. 新建一个只读 token：https://github.com/settings/personal-access-tokens/new （Repository access 选 Public repositories，Permissions 留空）',
            '2. PowerShell 里跑：setx GITHUB_TOKEN "github_pat_..."（换成新 token）',
            '3. 完全退出 DSH 再重开。想回退匿名：删掉 GITHUB_TOKEN 环境变量后重启。',
          ]
        : [
            '1. 打开 https://github.com/settings/personal-access-tokens/new 建一个 fine-grained token（Repository access 选 Public repositories，Permissions 留空）',
            '2. PowerShell 里跑：setx GITHUB_TOKEN "github_pat_..."（换成你的 token）',
            '3. 完全退出 DSH 再重开。',
          ];
      return h('div', { className: 'pi-quota' }, [
        h('div', { key: 't', className: 'pi-quota-title' }, title),
        h('div', { key: 'b', className: 'pi-quota-body' }, body),
        h('div', { key: 'a', className: 'pi-quota-actions' }, [
          h('button', {
            key: 'copy',
            className: 'pi-btn',
            onClick: () => {
              copyTextToClipboard(prompt).then((ok) => setCopied(ok ? '已复制，粘进对话框发给模型' : '复制失败，请点「怎么配」照着做'));
            },
          }, copied || '复制给模型处理'),
          h('button', {
            key: 'how',
            className: 'pi-btn' + (showHow ? ' pi-btn-on' : ''),
            'aria-expanded': showHow,
            onClick: () => setShowHow((value) => !value),
          }, showHow ? '收起做法' : '怎么配'),
        ]),
        showHow ? h('div', { key: 's', className: 'pi-quota-steps' }, steps.map((line, index) =>
          h('div', { key: 'l' + index }, line))) : null,
      ]);
    }

    /* ------------------------------------------------------------ 文档预览 */
    // 与 src/discover.mjs 的 RELEASE_DOCS 对齐：快照里只有「有没有这份」，这里映射成文件名。
    const RELEASE_FILES = [
      { key: 'proposal', file: '01-变更说明.md' },
      { key: 'design', file: '02-设计与决策.md' },
      { key: 'verify', file: '03-测试与验收.md' },
      { key: 'release', file: '04-发布记录.md' },
      { key: 'retro', file: '05-复盘.md' },
    ];

    function requestDoc(name, file) {
      return fetch(DOC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, file }),
      }).then((res) => res.json().then((data) => {
        if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
        if (!data || data.ok === false) throw new Error((data && data.error) || '读取文档失败');
        return data;
      }, () => { throw new Error('HTTP ' + res.status); }));
    }

    /* ------------------------------------------------------------ Markdown 阅读模式 */
    // 文档是本地可信文件，但仍然先转义再拼 HTML。只做 README / docs/product 里真的用到的语法。
    function mdEscape(text) {
      return String(text == null ? '' : text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function mdInline(text) {
      const codes = [];
      let out = String(text).replace(/`([^`]+)`/g, (m, c) => {
        codes.push('<code>' + c + '</code>');
        return '\u0000' + (codes.length - 1) + '\u0000';
      });
      out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
        if (!/^https?:\/\//i.test(href)) return label;
        return '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      });
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
      out = out.replace(/\u0000(\d+)\u0000/g, (m, i) => codes[Number(i)] || '');
      return out;
    }
    function mdToHtml(source) {
      const lines = String(source == null ? '' : source).replace(/\r\n?/g, '\n').split('\n');
      const html = [];
      const blank = (s) => /^\s*$/.test(s);
      const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
      const isTableStart = (idx) => idx + 1 < lines.length && lines[idx].indexOf('|') >= 0 &&
        /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(lines[idx + 1]);
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        if (blank(line)) { i += 1; continue; }
        if (/^\s*```/.test(line)) {
          const lang = line.trim().slice(3).trim();
          const buf = [];
          i += 1;
          while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i += 1; }
          if (i < lines.length) i += 1;
          html.push('<pre class="pi-md-code"><code' + (lang ? ' data-lang="' + mdEscape(lang) + '"' : '') + '>' +
            mdEscape(buf.join('\n')) + '</code></pre>');
          continue;
        }
        const head = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
        if (head) {
          const level = head[1].length;
          html.push('<h' + level + '>' + mdInline(mdEscape(head[2])) + '</h' + level + '>');
          i += 1;
          continue;
        }
        if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { html.push('<hr>'); i += 1; continue; }
        if (isTableStart(i)) {
          const split = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
          const headCells = split(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].indexOf('|') >= 0 && !blank(lines[i])) { rows.push(split(lines[i])); i += 1; }
          html.push('<div class="pi-md-tablewrap"><table class="pi-md-table"><thead><tr>' +
            headCells.map((c) => '<th>' + mdInline(mdEscape(c)) + '</th>').join('') + '</tr></thead><tbody>' +
            rows.map((r) => '<tr>' + r.map((c) => '<td>' + mdInline(mdEscape(c)) + '</td>').join('') + '</tr>').join('') +
            '</tbody></table></div>');
          continue;
        }
        if (/^\s{0,3}>\s?/.test(line)) {
          const buf = [];
          while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i += 1; }
          html.push('<blockquote>' + mdInline(mdEscape(buf.join(' '))) + '</blockquote>');
          continue;
        }
        if (listRe.test(line)) {
          const ordered = /^\s*\d/.test(line);
          const items = [];
          while (i < lines.length) {
            const m = lines[i].match(listRe);
            if (!m || (/^\s*\d/.test(lines[i]) !== ordered)) break;
            let text = m[3];
            i += 1;
            while (i < lines.length && !blank(lines[i]) && !listRe.test(lines[i]) &&
              !/^\s{0,3}#{1,6}\s/.test(lines[i]) && !/^\s*```/.test(lines[i])) {
              text += ' ' + lines[i].trim();
              i += 1;
            }
            items.push('<li>' + mdInline(mdEscape(text)) + '</li>');
          }
          const tagName = ordered ? 'ol' : 'ul';
          html.push('<' + tagName + '>' + items.join('') + '</' + tagName + '>');
          continue;
        }
        const buf = [];
        while (i < lines.length && !blank(lines[i]) && !/^\s*```/.test(lines[i]) && !/^\s{0,3}#{1,6}\s/.test(lines[i]) &&
          !/^\s{0,3}>\s?/.test(lines[i]) && !listRe.test(lines[i]) && !isTableStart(i) &&
          !/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(lines[i])) {
          buf.push(lines[i].trim());
          i += 1;
        }
        if (!buf.length) { i += 1; continue; }
        html.push('<p>' + mdInline(mdEscape(buf.join(' '))) + '</p>');
      }
      return html.join('');
    }

    function DocModal({ view, onClose, onPick }) {
      const [mode, setMode] = useState('read');
      if (!view) return null;
      return h('div', {
        className: 'pi-doc-mask',
        role: 'presentation',
        onClick: (event) => { if (event.target === event.currentTarget) onClose(); },
      }, h('div', { className: 'pi-doc-modal', role: 'dialog', 'aria-label': '文档预览' }, [
        h('div', { key: 'h', className: 'pi-doc-head' }, [
          h('div', { key: 't', className: 'pi-doc-title' }, view.title),
          h('div', { key: 'mode', className: 'pi-doc-mode' }, [
            h('button', { key: 'read', type: 'button', className: 'pi-btn' + (mode === 'read' ? ' pi-btn-on' : ''), 'aria-pressed': mode === 'read', onClick: () => setMode('read') }, '阅读'),
            h('button', { key: 'raw', type: 'button', className: 'pi-btn' + (mode === 'raw' ? ' pi-btn-on' : ''), 'aria-pressed': mode === 'raw', onClick: () => setMode('raw') }, '源码'),
          ]),
          h('button', { key: 'x', type: 'button', className: 'pi-btn', onClick: onClose }, '关闭'),
        ]),
        view.files.length > 1
          ? h('div', { key: 'tabs', className: 'pi-doc-tabs' }, view.files.map((file) => h('button', {
              key: file, type: 'button',
              className: 'pi-btn' + (file === view.file ? ' pi-btn-on' : ''),
              onClick: () => onPick(file),
            }, file.split('/').pop())))
          : null,
        view.loading ? h('div', { key: 'l', className: 'pi-tiny' }, '读取中…') : null,
        view.error ? h('div', { key: 'e', className: 'pi-err' }, view.error) : null,
        view.text != null
          ? (mode === 'read'
              ? h('div', { key: 'c', className: 'pi-doc-body pi-doc-md', dangerouslySetInnerHTML: { __html: mdToHtml(view.text) } })
              : h('pre', { key: 'c', className: 'pi-doc-body' }, view.text))
          : null,
      ]));
    }

    function pluginInfoCard(onOpen) {
      var repo = 'https://github.com/' + PLUGIN_INFO.github;
      var row = function (key, label, value, href, title) {
        return h('a', {
          key: key, className: 'pi-info-row', href: href, target: '_blank', rel: 'noreferrer', title: title || '',
        }, [
          h('span', { key: 'l', className: 'pi-info-label' }, label),
          h('span', { key: 'v', className: 'pi-info-value' }, value),
        ]);
      };
      return h('div', { key: 'plugininfo', className: 'pi-info' }, [
        h('div', { key: 'h', className: 'pi-info-head' }, [
          h('span', { key: 't', className: 'pi-info-title' }, '插件信息'),
          h('a', { key: 's', className: 'pi-info-slogan', href: repo, target: '_blank', rel: 'noreferrer' }, PLUGIN_INFO.slogan),
        ]),
        row('name', '插件', PLUGIN_INFO.name + ' (v' + PLUGIN_INFO.version + ')', repo + '#readme', '到 GitHub 看这个插件'),
        row('gh', 'GitHub', PLUGIN_INFO.github, repo, PLUGIN_INFO.github),
        h('button', {
          key: 'set', type: 'button', className: 'pi-info-row pi-info-btn',
          onClick: function () { if (typeof onOpen === 'function') onOpen(PLUGIN_INFO.name); },
        }, [
          h('span', { key: 'l', className: 'pi-info-label' }, '插件设置'),
          h('span', { key: 'v', className: 'pi-info-value' }, '打开插件设置'),
        ]),
      ]);
    }

    function PageInner(props) {
      const t = props && typeof props.t === 'function' ? props.t : (key) => key;
      const { state, error, loading, busy, reload, refresh, onboard } = useInsightData();
      ensureStyles();

      const projects = state && Array.isArray(state.projects) ? state.projects : [];
      const candidates = state && Array.isArray(state.candidates) ? state.candidates : [];
      const advice = state && state.advice ? state.advice : null;
      // 候选默认收起：按钮在标题栏里，点开才展开，按钮上直接标出有几个
      const [candsOpen, setCandsOpen] = useState(false);
      const [docView, setDocView] = useState(null);

      const loadDoc = useCallback((name, file) => {
        setDocView((prev) => (prev ? { ...prev, file, loading: true, error: null, text: null } : prev));
        requestDoc(name, file).then((data) => {
          setDocView((prev) => (prev && prev.name === name && prev.file === file
            ? { ...prev, text: data.content, loading: false } : prev));
        }).catch((err) => {
          setDocView((prev) => (prev && prev.name === name && prev.file === file
            ? { ...prev, error: String((err && err.message) || err), loading: false, text: null } : prev));
        });
      }, []);

      const openReleaseDocs = useCallback((project, release) => {
        const files = RELEASE_FILES
          .filter((doc) => release && release.files && release.files[doc.key])
          .map((doc) => 'releases/' + release.version + '/' + doc.file);
        if (!files.length) return;
        setDocView({
          name: project.name,
          title: project.name + ' · ' + release.version + ' 文档',
          files,
          file: files[0],
          text: null,
          error: null,
          loading: true,
        });
        loadDoc(project.name, files[0]);
      }, [loadDoc]);

      return h('div', { className: 'pi-root' }, h('div', { className: 'pi-wrap' }, [
        h('header', { key: 'head', className: 'pi-head' }, [
          h('div', { key: 'titles' }, [
            h('h1', { key: 't', className: 'pi-title' }, t('title')),
            h('div', { key: 's', className: 'pi-sub' }, t('subtitle')),
          ]),
          h('div', { key: 'actions', className: 'pi-head-actions' }, [
            state && state.collect && state.collect.running ? h('span', { key: 'run', className: 'pi-tiny' }, '正在采集…') : null,
            state ? h('span', { key: 'gen', className: 'pi-tiny' }, '快照 ' + (clockOf(state.generatedAt) || '') +
              (state.collect && state.collect.nextAt ? ' · 下次 ' + (state.collect.nextAt ? clockOf(state.collect.nextAt) : '') : '')) : null,
            h('button', { key: 'refresh', className: 'pi-btn', disabled: busy, onClick: refresh }, busy ? '采集中…' : '立即采集'),
            h('button', {
              key: 'cands',
              className: 'pi-btn' + (candsOpen ? ' pi-btn-on' : ''),
              onClick: () => setCandsOpen((value) => !value),
              'aria-expanded': candsOpen,
            }, (candsOpen ? '收起接入' : '可接入的项目') + '（' + candidates.length + '）'),
            h('button', { key: 'reload', className: 'pi-btn', disabled: loading, onClick: reload }, loading ? '加载中…' : '刷新视图'),
          ]),
        ]),
        advice ? h(QuotaBanner, { key: 'quota', advice }) : null,
        error ? h('div', { key: 'err', className: 'pi-err' }, String(error).startsWith('采集有失败')
          ? error
          : '读取本地视图失败：' + error + '（点「刷新视图」重试；已缓存的数据仍在）') : null,
        state && state.collect && state.collect.lastError
          ? h('div', { key: 'lerr', className: 'pi-warn' }, '上次自动采集失败：' + state.collect.lastError)
          : null,
        state && state.collect && Array.isArray(state.collect.lastResults)
          ? (() => {
              const bad = state.collect.lastResults.filter((item) => item && item.ok !== true && item.skipped !== true);
              if (!bad.length) return null;
              const detail = bad.slice(0, 3).map((item) => item.name + (item.errors && item.errors.length ? '（' + item.errors[0] + '）' : '')).join('；');
              return h('div', { key: 'lres', className: 'pi-warn' },
                '上次采集 ' + bad.length + ' 个项目没成功：' + detail + (bad.length > 3 ? ' 等' : ''));
            })()
          : null,
        !state && loading ? h('div', { key: 'load', className: 'pi-loading' }, '正在读本机的产品指标…') : null,
        candsOpen ? h(CandidatesSection, { key: 'cands', candidates, busy, onboard }) : null,
        state && !projects.length && !candidates.length
          ? h('div', { key: 'none', className: 'pi-empty' }, [
              h('div', { key: 'a' }, t('emptyTitle')),
              h('div', { key: 'b', className: 'pi-tiny', style: { marginTop: 6 } }, t('emptyBody')),
            ])
          : null,
        ...projects.map((project, index) => h(ProjectCard, { key: project.name, project, collect: state && state.collect, t, defaultOpen: index === 0, onOpenDoc: openReleaseDocs })),
        state && state.collect && state.collect.at
          ? h('div', { key: 'foot', className: 'pi-tiny', style: { marginTop: 4 } },
              '采集锚点 ' + state.collect.at + '（本地时间）；停机超过 20 小时会在启动后补采一次。')
          : null,
        h('div', { key: 'quota-note', className: 'pi-tiny', style: { marginTop: 4 } },
          'GitHub 匿名限额 60/小时；配置了只读 token（GITHUB_TOKEN）为 5000 次/小时。'),
        pluginInfoCard(props && props.openSettings),
        docView ? h(DocModal, {
          key: 'doc',
          view: docView,
          onClose: () => setDocView(null),
          onPick: (file) => loadDoc(docView.name, file),
        }) : null,
      ]));
    }

    /* ------------------------------------------------------------------ 注册 */
    const DICT = {
      zh: {
        title: '产品洞察',
        subtitle: '版本 × 渠道一致性 · 累计取件趋势 · 产品流程健康度（只读本机文件）',
        emptyTitle: '还没有可看的项目',
        emptyBody: '在某个工作区里建 metrics/<项目>/history.jsonl 或 <项目>/docs/product/flow.json，再点刷新。',
      },
      en: {
        title: 'Product Insight',
        subtitle: 'Release channels in sync · downloads trend · product-flow health (local files only)',
        emptyTitle: 'No project to show yet',
        emptyBody: 'Create metrics/<project>/history.jsonl or <project>/docs/product/flow.json in a workspace, then refresh.',
      },
    };

    function apply(ctx) {
      if (!ctx) return;
      try {
        if (typeof ctx.locale === 'object' && typeof ctx.locale.register === 'function') {
          ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-product-insight: dictionaries');
        }
      } catch (error) {
        /* 字典失败不拖垮页面（页面自带中文兜底） */
      }
      const t = (() => {
        try {
          return typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => key;
        } catch (error) {
          return (key) => key;
        }
      })();

      const openSettings = (name) => {
        try {
          const nav = typeof ctx.get === 'function' ? ctx.get('pluginNavigation') : null;
          if (nav && typeof nav.openBundle === 'function') { nav.openBundle(name); return true; }
        } catch (error) { /* 门面不给这个服务时静默 */ }
        return false;
      };
      const Page = (props) => h(PageInner, Object.assign({}, props, { openSettings }));
      const slot = (name, register) => {
        if (!ctx.slots || typeof ctx.slots.inject !== 'function') return;
        ctx.slots.inject(name, register);
      };

      slot('main', () => ctx.slots.register({ name: 'main', key: PLUGIN_ID, locale: NS }, Page));
      slot('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: PLUGIN_ID, order: 21, label: () => t('title'), locale: NS },
        (props) => h(InsightIcon, { size: typeof props?.size === 'number' ? props.size : undefined }),
      ));
    }

    module.exports = {
      name: PLUGIN_ID,
      inject: ['slots', 'locale'],
      apply,
    };
    return module.exports;
  },
});
