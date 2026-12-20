window.__ModuleLoader__.load({
  id: 'dsh-whale',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;

    const CSS = `
.wh-root{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.55}
.wh-root *{box-sizing:border-box}
.wh-root button,.wh-root input,.wh-root textarea,.wh-root select{font:inherit}
.wh-root input,.wh-root textarea,.wh-root select{color:inherit}
.wh-top{display:flex;align-items:center;gap:12px;padding:16px 24px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.wh-brand{display:flex;align-items:center;gap:12px;min-width:0}
.wh-title{display:flex;align-items:center;gap:8px;margin:0;font-size:20px;line-height:1.25;font-weight:650;letter-spacing:-.2px}
.wh-beta{font-size:10px;font-weight:500;line-height:1;padding:4px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.wh-sub{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.wh-top-right{margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.wh-status{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wh-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none}
.wh-dot.on{background:var(--dsw-alias-brand-primary)}
.wh-dot.wait{background:var(--dsw-alias-state-warn-primary)}
.wh-btn{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:7px 11px;cursor:pointer;white-space:nowrap;transition:opacity .12s ease;font-family:inherit;font-size:13px;line-height:1.35}
.wh-btn:hover:not(:disabled){opacity:.82}
.wh-root .wh-btn:disabled{opacity:1;cursor:not-allowed;background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.wh-btn:focus-visible,.wh-input:focus-visible,.wh-textarea:focus-visible,.wh-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.wh-root .wh-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-bg-base));font-weight:600}
.wh-root .wh-btn-danger{color:var(--dsw-alias-state-error-primary)}
.wh-root .wh-btn-small{padding:5px 10px;font-size:12px;border-radius:7px}
.wh-errorbar{display:flex;align-items:center;gap:10px;padding:9px 20px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,var(--dsw-alias-bg-layer-1));border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,var(--dsw-alias-border-l1));color:var(--dsw-alias-state-error-primary);font-size:12px}
.wh-errorbar span{flex:1;min-width:0}.wh-errorbar button{flex:none}
.wh-body{flex:1;min-height:0;display:flex}
.wh-left{flex:1 1 55%;min-width:280px;min-height:0;display:flex;flex-direction:column}
.wh-right{flex:0 1 44%;min-width:320px;max-width:660px;min-height:0;display:flex;flex-direction:column;border-left:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 68%,var(--dsw-alias-bg-base))}
.wh-chat-scroll{flex:1;min-height:0;overflow-y:auto;padding:22px 28px;display:flex;flex-direction:column;gap:14px}
.wh-empty{margin:auto;max-width:470px;text-align:center;padding:24px 10px;color:var(--dsw-alias-label-secondary)}
.wh-empty-mark{width:72px;height:72px;border-radius:22px;display:flex;align-items:center;justify-content:center;margin:0 auto 16px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,var(--dsw-alias-bg-layer-1));border:1px solid var(--dsw-alias-border-l1)}
.wh-empty h2{margin:0 0 8px;color:var(--dsw-alias-label-primary);font-size:19px;font-weight:650;letter-spacing:-.1px}
.wh-empty p{margin:5px 0;font-size:13px}
.wh-empty-points{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:16px}
.wh-empty-points span{font-size:11px;padding:4px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1)}
.wh-msg{max-width:88%;white-space:pre-wrap;overflow-wrap:anywhere}
.wh-msg-user{align-self:flex-end;max-width:82%;padding:10px 14px;border-radius:16px 16px 4px 16px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}
.wh-msg-whale{display:flex;align-items:flex-start;gap:9px;align-self:flex-start}
.wh-avatar{flex:none;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;margin-top:2px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,var(--dsw-alias-bg-layer-1));border:1px solid var(--dsw-alias-border-l1)}
.wh-msg-whale>div:last-child{padding:10px 14px;border-radius:4px 16px 16px 16px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1)}
.wh-notice{align-self:flex-start;font-size:12px;color:var(--dsw-alias-label-secondary);padding:6px 10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent);white-space:pre-wrap;overflow-wrap:anywhere;max-width:92%}
.wh-notice.is-error{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.wh-composer{flex:none;padding:14px 22px 16px;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:8px}
.wh-input{width:100%;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);border-radius:8px;padding:7px 10px;font-size:12px}
.wh-input::placeholder,.wh-textarea::placeholder{color:var(--dsw-alias-label-secondary);opacity:.8}
.wh-textarea{width:100%;min-height:78px;max-height:210px;resize:vertical;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);border-radius:12px;padding:11px 13px;line-height:1.6}
.wh-path-hint{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wh-composer-foot{display:flex;align-items:center;gap:12px}
.wh-composer-hint{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-secondary)}
.wh-attach-row{display:flex;flex-wrap:wrap;gap:8px}
.wh-attach{position:relative;width:64px;height:64px;flex:none;border-radius:9px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base)}
.wh-attach img{width:100%;height:100%;object-fit:cover;display:block}
.wh-attach-remove{position:absolute;top:2px;right:2px;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.62);color:#fff;font-size:12px;line-height:18px;cursor:pointer}
.wh-attach-remove:hover{background:rgba(0,0,0,.8)}
.wh-right-head{flex:none;padding:18px 20px 12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wh-right-head h2{margin:0;font-size:15px;font-weight:650}
.wh-count{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary);padding:2px 7px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.wh-count.wait{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent)}
.wh-count.run{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent)}
.wh-task-scroll{flex:1;min-height:0;overflow-y:auto;padding:0 16px 22px;display:flex;flex-direction:column;gap:10px}
.wh-side-empty{margin:22px auto;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px;max-width:270px;padding:20px}
.wh-card{flex:none;display:flex;flex-direction:column;gap:8px;padding:14px;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.wh-card.is-live{border-color:color-mix(in srgb,var(--dsw-alias-label-primary) 24%,var(--dsw-alias-border-l1))}
.wh-card-head{display:flex;align-items:center;gap:8px}
.wh-pill{display:inline-flex;align-items:center;gap:5px;font-size:11px;line-height:1.4;font-weight:600;padding:3px 8px;border-radius:999px;border:1px solid transparent;white-space:nowrap}
.wh-pill-queued,.wh-pill-cancelled{color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent);border-color:var(--dsw-alias-border-l1)}
.wh-pill-running{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);border-color:var(--dsw-alias-border-l2)}
.wh-pill-running .wh-dot{background:var(--dsw-alias-label-primary);animation:wh-pulse 1.4s ease-in-out infinite}
.wh-pill-wait{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 16%,var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent)}
.wh-pill-wait .wh-dot{background:var(--dsw-alias-state-warn-primary)}
.wh-pill-done{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 16%,var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent)}
.wh-pill-done .wh-dot{background:var(--dsw-alias-state-success-primary)}
.wh-pill-failed{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 16%,var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent)}
.wh-pill-failed .wh-dot{background:var(--dsw-alias-state-error-primary)}
@keyframes wh-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.wh-time{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.wh-card-title{margin:0;font-size:14px;line-height:1.45;font-weight:600;overflow-wrap:anywhere}
.wh-card-prompt{font-size:12px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
.wh-card-note{font-size:12px;color:var(--dsw-alias-label-secondary)}
.wh-meta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary);min-width:0}
.wh-meta code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px}
.wh-ellipsis{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wh-report{font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base)}
.wh-error-text{font-size:12px;color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;overflow-wrap:anywhere}
.wh-details{font-size:12px}
.wh-details summary{cursor:pointer;color:var(--dsw-alias-label-secondary);font-size:11px;padding:2px 0}
.wh-details[open] summary{margin-bottom:6px}
.wh-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:2px}
.wh-spacer{flex:1}
.wh-settings{flex:1;min-height:0;overflow-y:auto;padding:16px 16px 28px;display:flex;flex-direction:column;gap:12px}
.wh-set-card{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.wh-set-title{margin:0;font-size:14px;line-height:1.4;font-weight:650}
.wh-set-desc{margin:0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.wh-field{display:flex;flex-direction:column;gap:5px}
.wh-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.wh-select{width:100%;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);border-radius:8px;padding:8px 10px;font-size:12px;line-height:1.4}
.wh-save-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wh-note-ok{font-size:11px;color:var(--dsw-alias-state-success-primary)}
.wh-note-err{font-size:11px;color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;overflow-wrap:anywhere}
.wh-qq-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.wh-qq-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none}
.wh-qq-dot.connected{background:var(--dsw-alias-state-success-primary)}
.wh-qq-dot.wait{background:var(--dsw-alias-state-warn-primary)}
.wh-qr{background:#fff;padding:10px;border-radius:12px;width:max-content;max-width:100%;align-self:center;border:1px solid var(--dsw-alias-border-l1)}
.wh-qr img{display:block;width:200px;height:200px}
.wh-link{color:var(--dsw-alias-label-primary);font-size:12px;text-decoration:underline;cursor:pointer;background:none;border:0;padding:0}
.wh-code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);word-break:break-all}
@media (max-width:900px){.wh-top{padding:13px 16px}.wh-sub{display:none}.wh-body{flex-direction:column}.wh-right{flex:1;min-width:0;max-width:none;border-left:0;border-top:1px solid var(--dsw-alias-border-l1)}.wh-left{min-height:0}.wh-chat-scroll{padding:16px}.wh-composer{padding:11px 14px}.wh-composer-hint{display:none}}
`;
    const ADVISOR_CSS = `
.wh-adv-menu{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit;font-size:13px;text-align:left}
.wh-adv-menu:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.wh-adv-menu:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.wh-adv-state{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
[data-model-menu]:has(.wh-adv-pane){width:min(360px,calc(100vw - 24px))!important;max-width:min(360px,calc(100vw - 24px))!important;max-height:min(520px,calc(100dvh - 96px))!important}
.wh-adv-pane,.wh-adv-pane *{box-sizing:border-box}
.wh-adv-pane{width:100%;max-width:100%;min-width:0;align-self:stretch;display:flex;flex-direction:column;gap:10px;padding:10px 8px 12px;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.wh-adv-pane h3{margin:0;font-size:14px;font-weight:650}
.wh-adv-pane p{margin:0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.wh-adv-pane .wh-field{min-width:0}
.wh-adv-pane .wh-select{width:100%;min-width:0;max-width:100%}
.wh-adv-pane .wh-btn,.wh-adv-pane .wh-select{font:inherit;font-size:12px}
.wh-adv-pane .wh-save-row .wh-btn{white-space:normal;text-align:center}
`;

    // Module-local advisor cache shared by the model-menu option and its pane.
    const advisorCache = new Map();
    const advisorListeners = new Set();
    function emitAdvisor(sessionId) {
      for (const listener of advisorListeners) listener(sessionId);
    }
    function setAdvisorCache(sessionId, value) {
      advisorCache.set(sessionId, value);
      emitAdvisor(sessionId);
    }

    // Brand mark shown inside the Whale panel and as the chat avatar. It is
    // drawn as an <img> data URI so it cannot be affected by page CSS.
    const WHALE_BODY_PATH = 'M4.5 20.5c0-4.5 4-7.7 10.1-7.7 4.4 0 8 1.3 10.7 4 1.7-.2 3.3-1 4.6-2.5l1.6-1.8c.4 2.8-.4 5.5-2.4 7.5 1.3.3 2.6.9 3.8 1.8-2.7.9-5.1.8-7.2-.1-1.8 3.6-5.8 5.7-10.6 5.7C8.8 27.4 4.5 25.1 4.5 20.5Z';
    const WHALE_TAIL_PATH = 'M24.9 14.8c1.7-.2 3.3-1 4.6-2.5l1.6-1.8c.4 2.8-.4 5.5-2.4 7.5 1.3.3 2.6.9 3.8 1.8-2.7.9-5.1.8-7.2-.1l-1.8-2.6.1-1.2Z';
    const WHALE_FIN_PATH = 'M13.7 11.5c-.6-1.7.1-3.2 1.7-4.1.1 1.2.9 1.9 2.2 2.1-.5 1.5-1.8 2.5-3.3 2.7Z';
    const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36" fill="none">
<defs>
<linearGradient id="b" x1="5" y1="12" x2="31" y2="28" gradientUnits="userSpaceOnUse"><stop stop-color="#69B9FF"/><stop offset="1" stop-color="#324DE2"/></linearGradient>
<linearGradient id="t" x1="24" y1="12" x2="34" y2="23" gradientUnits="userSpaceOnUse"><stop stop-color="#45E7A4"/><stop offset="1" stop-color="#05909D"/></linearGradient>
</defs>
<path fill="url(#b)" d="${WHALE_BODY_PATH}"/>
<path fill="url(#t)" d="${WHALE_TAIL_PATH}"/>
<path fill="#69B9FF" d="${WHALE_FIN_PATH}"/>
<circle cx="10.3" cy="19.2" r="1.15" fill="#ffffff"/>
</svg>`;
    const MARK_SRC = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(MARK_SVG)}`;

    function Mark({ size = 24 }) {
      return h('img', {
        src: MARK_SRC, width: size, height: size, alt: '', 'aria-hidden': true,
        draggable: false,
        style: { display: 'block', flex: 'none', width: `${size}px`, height: `${size}px` },
      });
    }

    async function api(action, data) {
      const res = await fetch(`/whale/api/${action}`, {
        credentials: 'same-origin',
        ...(data !== undefined ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(data),
        } : {}),
      });
      let value;
      try { value = await res.json(); } catch { throw new Error(`Whale 服务返回了无效响应（HTTP ${res.status}）`); }
      if (!res.ok) throw new Error(value?.error || `Whale 请求失败（HTTP ${res.status}）`);
      return value;
    }

    /** Read one pasted image as bare base64 (no data-URL prefix). */
    function readImageBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? '');
          const comma = result.indexOf(',');
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error('无法读取图片内容。'));
        reader.readAsDataURL(file);
      });
    }

    const STATUS = {
      queued: ['排队中', 'queued'],
      starting: ['启动中', 'running'],
  running: ['执行中', 'running'],
  reviewing: ['独立复核中', 'wait'],
  awaiting_acceptance: ['等待验收', 'wait'],
      done: ['已完成', 'done'],
      failed: ['失败', 'failed'],
      cancelled: ['已取消', 'cancelled'],
    };
    const STATUS_LABEL = Object.fromEntries(Object.entries(STATUS).map(([key, value]) => [key, value[0]]));

    function timeLabel(ms) {
      if (!ms) return '';
      try {
        return new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
      } catch { return ''; }
    }

    function EmptyChat() {
      return h('div', { className: 'wh-empty' },
        h('div', { className: 'wh-empty-mark' }, h(Mark, { size: 46 })),
        h('h2', null, '把事交给 Whale'),
        h('p', null, '说清目标，Whale 会先理解需求，再建立独立 DSH 会话在后台执行，完成后把结论带回来。'),
        h('div', { className: 'wh-empty-points' },
          h('span', null, '一个入口'),
          h('span', null, '自动理解'),
          h('span', null, '独立会话'),
          h('span', null, '结果可查')));
    }

    function Message({ item }) {
      if (item.role === 'user') return h('div', { className: 'wh-msg-user' }, item.text);
      if (item.kind === 'notice') return h('div', { className: 'wh-notice' }, item.text);
      if (item.kind === 'error') return h('div', { className: 'wh-notice is-error' }, item.text);
      return h('div', { className: 'wh-msg-whale' },
        h('div', { className: 'wh-avatar' }, h(Mark, { size: 19 })),
        h('div', { className: 'wh-msg' }, item.text));
    }

    function TaskCard({ task, onAction, busy }) {
      const [label, tone] = STATUS[task.status] || [task.status, 'queued'];
      const running = task.status === 'running' || task.status === 'starting';
      const disabled = busy !== null;
      const act = (action) => onAction(action, { id: task.id }, `${task.id}:${action}`);
      return h('article', { className: `wh-card${running ? ' is-live' : ''}`, 'aria-label': `事项：${task.title}` },
        h('div', { className: 'wh-card-head' },
          h('span', { className: `wh-pill wh-pill-${tone}` }, h('span', { className: 'wh-dot' }), task.cancelRequested && running ? '正在取消…' : label),
          task.space ? h('span', { className: 'wh-count', title: task.space.goal ?? '' }, `事项 ${task.space.name}`) : null,
          task.attempts > 0 ? h('span', { className: 'wh-count' }, `第 ${task.attempts + 1} 次尝试`) : null,
          h('span', { className: 'wh-time' }, timeLabel(task.updatedAt))),
        h('h3', { className: 'wh-card-title' }, task.title),
        task.status === 'running' || task.status === 'starting' || task.status === 'queued'
          ? h('div', { className: 'wh-card-prompt' }, task.prompt)
          : null,
        task.status === 'running'
          ? h('div', { className: 'wh-card-note' }, '独立会话正在执行。若遇到权限审批，请到 DSH 左侧会话列表打开同名「Whale · …」会话处理；Whale 不会绕过审批。')
          : null,
        task.summary && (task.status === 'awaiting_acceptance' || task.status === 'done')
          ? task.status === 'awaiting_acceptance'
        ? h('div', { className: 'wh-report', tabIndex: 0, 'aria-label': '任务结果' }, task.summary)
        : h('details', { className: 'wh-details' }, h('summary', null, '查看结果'), h('div', { className: 'wh-report' }, task.summary))
          : null,
        task.error ? h('div', { className: 'wh-error-text' }, task.error) : null,
        h('div', { className: 'wh-meta' },
          h('span', { className: 'wh-ellipsis', title: task.workdir }, `目录 ${task.workdir}`),
          task.sessionId ? h('code', { className: 'wh-ellipsis', title: task.sessionId }, `会话 ${task.sessionId.slice(0, 8)}…`) : null),
        task.status === 'awaiting_acceptance'
          ? h('div', { className: 'wh-actions' },
              h('button', { type: 'button', className: 'wh-btn wh-btn-primary wh-btn-small', disabled, onClick: () => act('accept') }, busy === `${task.id}:accept` ? '正在验收…' : '验收通过'),
              h('button', { type: 'button', className: 'wh-btn wh-btn-small wh-btn-danger', disabled, onClick: () => act('cancel') }, '不验收，取消'))
          : null,
        task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'reviewing'
          ? h('div', { className: 'wh-actions' },
              h('button', { type: 'button', className: 'wh-btn wh-btn-small wh-btn-danger', disabled, onClick: () => act('cancel') }, busy === `${task.id}:cancel` ? '正在取消…' : task.status === 'running' ? '取消任务' : '移出队列'))
          : null,
        task.status === 'failed' || task.status === 'cancelled'
          ? h('div', { className: 'wh-actions' },
              h('button', { type: 'button', className: 'wh-btn wh-btn-small', disabled, onClick: () => act('retry') }, busy === `${task.id}:retry` ? '正在重新排队…' : '重试'))
          : null);
    }

    function routeKey(route) {
      return route && route.provider && route.model ? `${route.provider}||${route.model}` : 'default';
    }

    function findCatalogModel(route, catalog) {
      if (!route) return null;
      for (const group of catalog?.groups ?? []) {
        if (group.id !== route.provider) continue;
        const model = group.models.find((item) => item.id === route.model);
        if (model) return model;
      }
      return null;
    }

    function routeFromKey(value, catalog) {
      if (!value || value === 'default') return null;
      const index = value.indexOf('||');
      if (index < 0) return null;
      const route = { provider: value.slice(0, index), model: value.slice(index + 2) };
      const defaultEffort = findCatalogModel(route, catalog)?.reasoning?.defaultEffort;
      return defaultEffort ? { ...route, reasoningEffort: defaultEffort } : route;
    }

    function withEffort(route, effort) {
      if (!route) return null;
      const { reasoningEffort, ...base } = route;
      return effort && effort !== 'default' ? { ...base, reasoningEffort: effort } : base;
    }

    function routeName(route, catalog) {
      if (!route) return '跟随 DSH 默认';
      for (const group of catalog?.groups ?? []) {
        for (const model of group.models) {
          if (group.id === route.provider && model.id === route.model) return `${group.name || group.id} · ${model.name || model.id}`;
        }
      }
      return `${route.provider} · ${route.model}（当前不可用）`;
    }

    function ModelSelect({ value, catalog, disabled, onChange, label, emptyLabel = '跟随 DSH 默认' }) {
      const currentKey = routeKey(value);
      const available = catalog?.groups?.flatMap((group) => group.models.map((model) => `${group.id}||${model.id}`)) ?? [];
      const missing = currentKey !== 'default' && !available.includes(currentKey);
      const defaultLabel = catalog?.defaultModel ? `${catalog.defaultModel.provider} · ${catalog.defaultModel.model}` : '';
      return h('select', {
        className: 'wh-select', value: currentKey, disabled,
        'aria-label': label, onChange: (event) => onChange(event.target.value),
      },
      h('option', { value: 'default' }, `${emptyLabel}${emptyLabel === '跟随 DSH 默认' && defaultLabel ? `（${defaultLabel}）` : ''}`),
      missing ? h('option', { value: currentKey }, `${value.provider} · ${value.model}（当前不可用）`) : null,
      ...(catalog?.groups ?? []).map((group) => h('optgroup', { key: group.id, label: group.name || group.id },
        ...group.models.map((model) => h('option', { key: `${group.id}||${model.id}`, value: `${group.id}||${model.id}` }, model.name || model.id)))));
    }

    function ReasoningSelect({ route, catalog, disabled, onChange, label }) {
      const model = findCatalogModel(route, catalog);
      const reasoning = model?.reasoning;
      const efforts = reasoning?.efforts ?? [];
      const usable = Boolean(model) && efforts.length > 0;
      const current = route?.reasoningEffort ?? reasoning?.defaultEffort ?? 'default';
      const unavailable = Boolean(route?.reasoningEffort) && !efforts.some((effort) => effort.id === route.reasoningEffort);
      return h('select', {
        className: 'wh-select', value: usable ? current : 'default', disabled: disabled || !usable,
        'aria-label': label, title: usable ? undefined : model ? '当前模型未提供推理强度选项' : '跟随所选模型默认；先选择明确模型后才能设置推理强度',
        onChange: (event) => onChange(event.target.value),
      },
      !usable ? h('option', { value: 'default' }, model ? '该模型未提供推理强度选项' : '跟随所选模型默认') : null,
      usable && reasoning?.defaultEffort === undefined ? h('option', { value: 'default' }, '模型默认') : null,
      usable && unavailable ? h('option', { value: current }, `${current}（当前不可用）`) : null,
      ...(usable ? efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id)) : []));
    }

    function SettingsPanel({ defaultWorkspace }) {
      const [data, setData] = useState(null);
      const [qq, setQq] = useState(null);
      const [busy, setBusy] = useState(null);
      const [loadError, setLoadError] = useState(null);
      const [actionError, setActionError] = useState(null);
      const [note, setNote] = useState(null);
      const mounted = useRef(true);

      useEffect(() => {
        mounted.current = true;
        let timer;
        (async () => {
          try {
            const [settings, qqState] = await Promise.all([api('settings'), api('qq-state')]);
            if (!mounted.current) return;
            setData(settings); setQq(qqState); setLoadError(null);
          } catch (error) {
            if (mounted.current) setLoadError(error?.message ? String(error.message) : String(error));
          }
        })();
        async function pollQq() {
          try {
            const next = await api('qq-state');
            if (mounted.current) setQq(next);
          } catch {}
          if (mounted.current) timer = setTimeout(pollQq, 1500);
        }
        timer = setTimeout(pollQq, 1500);
        return () => { mounted.current = false; clearTimeout(timer); };
      }, []);

      async function saveRoute(field, route, message) {
        setBusy(field); setActionError(null); setNote(null);
        try {
          const next = await api('save-settings', { [field]: route });
          setData((previous) => previous ? { ...previous, assistantModel: next.settings.assistantModel, taskModel: next.settings.taskModel } : previous);
          setNote(message);
        } catch (error) { setActionError(error?.message ? String(error.message) : String(error)); }
        finally { setBusy(null); }
      }

      async function saveModel(field, key) {
        await saveRoute(field, routeFromKey(key, data.catalog), field === 'assistantModel' ? '助手模型已保存，下一条消息使用新模型。' : '任务模型已保存，之后新建的任务使用新模型。');
      }

      async function saveEffort(field, effort) {
        const route = data[field];
        if (!route) return;
        await saveRoute(field, withEffort(route, effort), field === 'assistantModel' ? '助手推理强度已保存，下一条消息生效。' : '任务推理强度已保存，之后新建的任务生效。');
      }

      async function qqAction(action) {
        setBusy(action); setActionError(null); setNote(null);
        try {
          // POST so the Host treats it as an action; a bodyless call would be a GET.
          const next = await api(action, {});
          setQq(next);
          if (action === 'qq-disconnect') setNote('QQ 机器人已解绑。');
          if (action === 'qq-connect' || action === 'qq-refresh') setNote('已请求新的绑定二维码，请用手机 QQ 扫码。');
        } catch (error) { setActionError(error?.message ? String(error.message) : String(error)); }
        finally { setBusy(null); }
      }

      const phaseLabels = { idle: '未绑定', starting: '正在生成二维码…', waiting: '等待扫码', bound: '已绑定', error: '绑定失败' };
      const connLabels = { idle: '未连接', connecting: '连接中', connected: '已连接', resuming: '重连中', disconnected: '未连接' };

      if (!data) {
        return h('div', { className: 'wh-settings' },
          h('div', { className: 'wh-side-empty' }, loadError ? `设置读取失败：${loadError}` : '正在读取 Whale 设置…'));
      }

      return h('div', { className: 'wh-settings', 'aria-label': 'Whale 设置' },
        actionError ? h('div', { className: 'wh-card' }, h('div', { className: 'wh-note-err', role: 'alert' }, actionError)) : null,
        note ? h('div', { className: 'wh-card' }, h('div', { className: 'wh-note-ok' }, note)) : null,
        h('section', { className: 'wh-set-card' },
          h('h3', { className: 'wh-set-title' }, '模型'),
          h('p', { className: 'wh-set-desc' }, 'Whale 助手负责理解你的需求、回答简单问题并整理任务简报；任务模型用于新派发的独立执行会话。修改后立即保存。'),
          h('div', { className: 'wh-field' },
            h('label', { className: 'wh-label' }, 'Whale 助手模型'),
            h(ModelSelect, {
              value: data.assistantModel, catalog: data.catalog, label: 'Whale 助手模型',
              disabled: busy !== null, onChange: (value) => void saveModel('assistantModel', value),
            }),
            h('label', { className: 'wh-label' }, 'Whale 助手推理强度'),
            h(ReasoningSelect, {
              route: data.assistantModel, catalog: data.catalog, label: 'Whale 助手推理强度',
              disabled: busy !== null, onChange: (value) => void saveEffort('assistantModel', value),
            }),
            h('div', { className: 'wh-path-hint', title: routeName(data.assistantModel, data.catalog) }, `当前：${routeName(data.assistantModel, data.catalog)}`)),
          h('div', { className: 'wh-field' },
            h('label', { className: 'wh-label' }, '任务模型'),
            h(ModelSelect, {
              value: data.taskModel, catalog: data.catalog, label: '任务模型',
              disabled: busy !== null, onChange: (value) => void saveModel('taskModel', value),
            }),
            h('label', { className: 'wh-label' }, '任务推理强度'),
            h(ReasoningSelect, {
              route: data.taskModel, catalog: data.catalog, label: '任务推理强度',
              disabled: busy !== null, onChange: (value) => void saveEffort('taskModel', value),
            }),
            h('div', { className: 'wh-path-hint', title: routeName(data.taskModel, data.catalog) }, `当前：${routeName(data.taskModel, data.catalog)}`))),
        h('section', { className: 'wh-set-card' },
          h('h3', { className: 'wh-set-title' }, 'QQ 远程协作'),
          h('p', { className: 'wh-set-desc' }, '用手机 QQ 扫码创建并绑定 Whale 专用机器人；绑定后，仅创建者本人私聊可发消息指挥 Whale。QQ 发来的任务会进入 Whale 队列，完成后结论会回传私聊。'),
          h('div', { className: 'wh-qq-bar' },
            h('span', { className: `wh-qq-dot${qq?.phase === 'bound' && qq?.connection === 'connected' ? ' connected' : qq?.phase === 'bound' ? ' wait' : ''}` }),
            h('span', null, qq ? `QQ 机器人：${phaseLabels[qq.phase] || qq.phase}` : 'QQ 状态读取中…'),
            qq?.phase === 'bound' ? h('span', { className: 'wh-count' }, connLabels[qq.connection] || qq.connection) : null,
            qq?.appId ? h('span', { className: 'wh-code' }, `AppID ${qq.appId}`) : null),
          qq?.error ? h('div', { className: 'wh-note-err', role: 'alert' }, qq.error) : null,
          qq?.phase === 'waiting' && qq?.qrSvg
            ? h('div', { className: 'wh-field' },
                h('div', { className: 'wh-qr' }, h('img', {
                  src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qq.qrSvg)}`,
                  alt: 'QQ 机器人绑定二维码',
                })),
                h('div', { className: 'wh-set-desc' }, '请用手机 QQ 扫码并按提示创建机器人。二维码过期后可点「重新生成」。'),
                qq.qrUrl ? h('button', { type: 'button', className: 'wh-link', onClick: () => window.open(qq.qrUrl, '_blank', 'noopener') }, '在浏览器中打开绑定链接') : null,
                h('div', { className: 'wh-save-row' },
                  h('button', { type: 'button', className: 'wh-btn wh-btn-small', disabled: busy !== null, onClick: () => void qqAction('qq-refresh') }, '重新生成二维码'),
                  h('button', { type: 'button', className: 'wh-btn wh-btn-small', disabled: busy !== null, onClick: () => void qqAction('qq-disconnect') }, '取消')))
            : null,
          qq?.phase === 'bound'
            ? h('div', { className: 'wh-save-row' },
                h('span', { className: 'wh-set-desc' }, qq.ownerLinked ? '创建者私聊已关联，可直接在 QQ 私聊里发需求。' : '绑定未包含创建者私聊标识，远程指挥暂不可用。'),
                h('button', { type: 'button', className: 'wh-btn wh-btn-small wh-btn-danger', disabled: busy !== null, onClick: () => void qqAction('qq-disconnect') }, busy === 'qq-disconnect' ? '正在解绑…' : '解绑 QQ'))
            : qq?.phase === 'waiting' ? null
              : h('div', { className: 'wh-save-row' },
                  h('button', { type: 'button', className: 'wh-btn wh-btn-small wh-btn-primary', disabled: busy !== null || qq?.phase === 'starting', onClick: () => void qqAction('qq-connect') },
                    busy === 'qq-connect' ? '正在生成二维码…' : qq?.phase === 'error' ? '重新生成绑定二维码' : '用 QQ 扫码绑定'))),
        h('section', { className: 'wh-set-card' },
          h('h3', { className: 'wh-set-title' }, '工作区'),
          h('div', { className: 'wh-set-desc' }, '默认工作目录'),
          h('div', { className: 'wh-code' }, defaultWorkspace)));
    }

    function useAdvisorConfig(sessionId) {
      const [cfg, setCfg] = useState(sessionId ? advisorCache.get(sessionId) || null : null);
      useEffect(() => {
        if (!sessionId) return undefined;
        let cancelled = false;
        const listener = (changed) => {
          if (changed === sessionId && !cancelled) setCfg(advisorCache.get(sessionId) || null);
        };
        advisorListeners.add(listener);
        const cached = advisorCache.get(sessionId);
        if (cached) setCfg(cached);
        void (async () => {
          try {
            const next = await api('advisor-get', { sessionId });
            if (!cancelled) { advisorCache.set(sessionId, next); setCfg(next); }
          } catch {}
        })();
        return () => { cancelled = true; advisorListeners.delete(listener); };
      }, [sessionId]);
      return cfg;
    }

    function AdvisorMenuItem(props) {
      const cfg = useAdvisorConfig(props.sessionId);
      const state = !cfg ? '读取中…' : cfg.mode === 'off' ? '关闭' : cfg.mode === 'on-demand' ? '按需调用' : `每 ${cfg.everySteps} 步审阅`;
      const open = () => {
        if (typeof props.openPane === 'function') props.openPane({ key: 'whale-advisor', title: 'Whale 顾问' });
      };
      return h('button', {
        type: 'button', role: 'menuitem', className: 'wh-adv-menu', onClick: open,
        title: '为当前对话设置 Whale 顾问',
      },
      h(Mark, { size: 16 }),
      h('span', null, 'Whale 顾问'),
      h('span', { className: 'wh-adv-state' }, state));
    }

    function AdvisorPane(props) {
      const sessionId = props.sessionId;
      const saved = useAdvisorConfig(sessionId);
      const [draft, setDraft] = useState(null);
      const [defaultOn, setDefaultOn] = useState(Boolean(saved?.defaults?.enabled));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const [ok, setOk] = useState(null);
      const touched = useRef(false);

      useEffect(() => {
        if (saved && !touched.current) {
          setDraft({
            mode: saved.mode, model: saved.model,
            everySteps: saved.everySteps, finalReview: saved.finalReview === true,
          });
          setDefaultOn(Boolean(saved.defaults?.enabled));
        }
      }, [saved]);

      if (!saved || !draft) {
        return h('div', { className: 'wh-adv-pane', role: 'group', 'aria-label': 'Whale 顾问设置' },
          h('h3', null, 'Whale 顾问'),
          h('p', null, saved ? '正在读取当前设置…' : '正在读取 Whale 顾问设置…'));
      }

      const catalog = saved.catalog;
      const locked = Boolean(props.locked) || busy;
      const update = (patch) => { touched.current = true; setOk(null); setError(null); setDraft((value) => ({ ...value, ...patch })); };
      const reviewText = (last) => {
        if (!last) return '还没有审阅记录。';
        const when = new Date(last.at).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
        const kind = last.final ? '交付审阅' : '审阅';
        if (last.outcome === 'no-concerns') return `最近${kind}：${when} · 没有发现需要补充的问题`;
        if (last.outcome === 'advice') return `最近${kind}：${when} · 有建议（约 ${last.chars ?? 0} 字，最长保留 2000 字）`;
        return `最近${kind}：${when} · 失败（${last.error ?? '未知原因'}）`;
      };

      async function save() {
        setBusy(true); setError(null); setOk(null);
        try {
          if (draft.mode !== 'off' && !draft.model) throw new Error('请先选择一个顾问模型。');
          const every = Math.max(1, Math.min(1000, Math.trunc(Number(draft.everySteps)) || 5));
          const result = await api('advisor-set', {
            sessionId, mode: draft.mode, model: draft.mode === 'off' ? draft.model : draft.model, everySteps: every,
            finalReview: draft.finalReview === true,
          });
          // When new conversations are set to use this setup, saving must
          // refresh the defaults too: edits made after ticking the box (for
          // example a new review interval) otherwise only reach this session
          // and every new conversation keeps the old values.
          const defaults = defaultOn
            ? await api('advisor-defaults-set', {
                enabled: true, mode: result.mode, everySteps: result.everySteps,
                model: result.model, finalReview: result.finalReview === true,
              })
            : saved.defaults;
          const merged = { ...saved, ...result, catalog, ...(defaults ? { defaults } : {}) };
          setAdvisorCache(sessionId, merged);
          touched.current = false;
            setDraft({
              mode: merged.mode, model: merged.model,
              everySteps: merged.everySteps, finalReview: merged.finalReview === true,
            });
          setOk('已保存，当前对话生效。');
        } catch (err) {
          setError(err?.message ? String(err.message) : String(err));
        } finally { setBusy(false); }
      }

      return h('div', { className: 'wh-adv-pane', role: 'group', 'aria-label': 'Whale 顾问设置' },
        h('h3', null, 'Whale 顾问'),
        h('p', null, '让另一个模型审阅当前对话并给主模型建议。顾问只给建议，不执行工具、不改文件。'),
        h('div', { className: 'wh-field' },
          h('label', { className: 'wh-label', htmlFor: 'wh-advisor-mode' }, '顾问模式'),
          h('select', {
            id: 'wh-advisor-mode', className: 'wh-select', value: draft.mode, disabled: locked,
            onChange: (event) => update({ mode: event.target.value }),
          },
          h('option', { value: 'off' }, '关闭'),
          h('option', { value: 'on-demand' }, '主模型按需调用'),
          h('option', { value: 'periodic' }, '定期审阅')),
          h('p', null, draft.mode === 'off'
            ? '关闭顾问，仅使用当前对话模型。'
            : draft.mode === 'on-demand'
              ? '主模型认为需要时，调用 whale_consult_advisor 请顾问审阅当前工作并返回建议。'
              : '主模型每完成若干步，系统自动请顾问审阅一轮；交付前再审阅一次（建议会在这轮结束后补充为一条标注消息）。会额外消耗顾问模型的用量并增加等待时间。')),
        h('div', { className: 'wh-field' },
          h('label', { className: 'wh-label' }, '最近审阅'),
          h('p', null, reviewText(saved.lastReview)),
          h('label', { className: 'wh-label' },
            h('input', {
              type: 'checkbox', checked: defaultOn, disabled: locked,
              onChange: async (event) => {
                const next = event.target.checked;
                setDefaultOn(next);
                try {
                  await api('advisor-defaults-set', {
                    enabled: next, mode: draft.mode,
                    everySteps: Math.max(1, Math.min(1000, Math.trunc(Number(draft.everySteps)) || 5)),
                    model: draft.model, finalReview: draft.finalReview === true,
                  });
                  setOk(next ? '已设为新会话默认（当前设置）。' : '已关闭新会话默认。');
                } catch (err) { setError(err?.message ? String(err.message) : String(err)); }
              },
            }),
            ' 新会话默认使用这套顾问设置')),
        h('div', { className: 'wh-field' },
          h('label', { className: 'wh-label' }, '顾问模型'),
          h(ModelSelect, {
            value: draft.model, catalog, label: '顾问模型', disabled: locked,
            emptyLabel: '请选择顾问模型',
            onChange: (value) => update({ model: routeFromKey(value, catalog) }),
          }),
          h('label', { className: 'wh-label' }, '顾问推理强度'),
          h(ReasoningSelect, {
            route: draft.model, catalog, label: '顾问推理强度', disabled: locked,
            onChange: (value) => update({ model: withEffort(draft.model, value) }),
          }),
          h('p', null, draft.model ? `当前：${routeName(draft.model, catalog)}` : '请选择可用的顾问模型，建议选推理能力更强的。')),
        draft.mode === 'periodic' ? h('div', null,
          h('div', { className: 'wh-field' },
            h('label', { className: 'wh-label', htmlFor: 'wh-advisor-every' }, '每隔多少步审阅一次'),
            h('input', {
              id: 'wh-advisor-every', className: 'wh-input', type: 'number', min: 1, max: 1000, step: 1,
              value: draft.everySteps, disabled: locked,
              onChange: (event) => update({ everySteps: Number(event.target.value) }),
            }),
            h('p', null, '主模型每回复一次算一步；同一回复中调用多个工具也算一步。')),
          h('div', { className: 'wh-field' },
            h('label', { className: 'wh-label' },
              h('input', {
                type: 'checkbox', checked: draft.finalReview === true, disabled: locked,
                onChange: (event) => update({ finalReview: event.target.checked }),
              }),
              ' 每轮结束时追加交付审阅（默认关）'),
            h('p', null, '开启后每轮结束再请顾问看一次最终回复；只有挑出问题才补一条带标记的消息，没意见不显示，也不会拦住交付。仅定期审阅模式可用。'))) : null,
        error ? h('div', { className: 'wh-note-err', role: 'alert' }, error) : null,
        ok ? h('div', { className: 'wh-note-ok' }, ok) : null,
        h('div', { className: 'wh-save-row' },
          h('button', { type: 'button', className: 'wh-btn wh-btn-primary wh-btn-small', disabled: locked, onClick: () => void save() }, busy ? '正在保存…' : '保存顾问设置'),
          h('button', { type: 'button', className: 'wh-btn wh-btn-small', disabled: busy, onClick: () => { if (typeof props.dismiss === 'function') props.dismiss(); } }, '返回')));
    }

    function WhalePage() {
      const [snapshot, setSnapshot] = useState(null);
      const [view, setView] = useState('tasks');
      const [text, setText] = useState('');
      const [workdir, setWorkdir] = useState('');
      const [busy, setBusy] = useState(null);
      const [loadError, setLoadError] = useState(null);
      const [actionError, setActionError] = useState(null);
      const [attachments, setAttachments] = useState([]);
      const scrollRef = useRef(null);

      useEffect(() => {
        let cancelled = false;
        let timer;
        async function load() {
          try {
            const next = await api('state');
            if (!cancelled) { setSnapshot(next); setLoadError(null); }
          } catch (error) {
            if (!cancelled) setLoadError(error?.message ? String(error.message) : String(error));
          } finally {
            if (!cancelled) timer = setTimeout(load, 1500);
          }
        }
        void load();
        return () => { cancelled = true; clearTimeout(timer); };
      }, []);

      const lastFeedId = snapshot?.feed?.length ? snapshot.feed[snapshot.feed.length - 1].id : null;
      useEffect(() => {
        const element = scrollRef.current;
        if (element) element.scrollTop = element.scrollHeight;
      }, [lastFeedId]);

      async function runAction(action, payload, key) {
        if (busy !== null) return false;
        setBusy(key);
        setActionError(null);
        try {
          const next = await api(action, payload);
          if (next && Array.isArray(next.feed) && Array.isArray(next.tasks)) setSnapshot(next);
          else setSnapshot(await api('state'));
          return true;
        } catch (error) {
          setActionError(error?.message ? String(error.message) : String(error));
          return false;
        } finally {
          setBusy(null);
        }
      }

      async function submit(event) {
        if (event) event.preventDefault();
        if (busy !== null) return;
        if (!text.trim() && attachments.length === 0) {
          setActionError('请先写下要完成的任务。');
          return;
        }
        setBusy('submit'); setActionError(null);
        let submitted = false;
        try {
          const images = [];
          for (const item of attachments) {
            const data = await readImageBase64(item.file);
            const uploaded = await api('upload-image', { mediaType: item.mediaType, name: item.name, data });
            images.push({ id: uploaded.id, name: item.name });
          }
          await api('submit', { text, workdir, images });
          submitted = true;
          setText('');
          for (const item of attachments) URL.revokeObjectURL(item.preview);
          setAttachments([]);
          const next = await api('state');
          setSnapshot(next);
        } catch (error) {
          const message = error?.message ? String(error.message) : String(error);
          setActionError(submitted ? `任务已提交，但状态刷新失败：${message}。页面会自动重试刷新，请不要重复提交。` : message);
        } finally { setBusy(null); }
      }

      function addImages(fileList) {
        const files = Array.from(fileList ?? []).filter((file) => file && file.size > 0);
        if (!files.length) return;
        const accepted = [];
        let problem = null;
        for (const file of files) {
          if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
            problem = '只支持 PNG、JPEG、WebP、GIF 图片。';
            continue;
          }
          if (file.size > 10 * 1024 * 1024) {
            problem = `图片「${file.name || '截图'}」超过 10 MB，未添加。`;
            continue;
          }
          accepted.push({
            file,
            name: file.name || '截图',
            mediaType: file.type,
            preview: URL.createObjectURL(file),
          });
        }
        if (!accepted.length) { if (problem) setActionError(problem); return; }
        const room = 4 - attachments.length;
        if (room <= 0) { setActionError('一次最多附带 4 张图片。'); return; }
        if (accepted.length > room) problem = '一次最多附带 4 张图片，多余的已忽略。';
        setActionError(problem);
        setAttachments([...attachments, ...accepted.slice(0, room)]);
      }

      function removeImage(index) {
        const target = attachments[index];
        if (target?.preview) URL.revokeObjectURL(target.preview);
        setAttachments(attachments.filter((_, position) => position !== index));
      }

      function onComposerPaste(event) {
        const files = event.clipboardData?.files;
        if (files && files.length) {
          event.preventDefault();
          addImages(files);
        }
      }

      function onComposerKeyDown(event) {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void submit();
        }
      }

      const tasks = snapshot?.tasks ?? [];
      const running = tasks.filter((task) => ['queued', 'starting', 'running'].includes(task.status)).length;
      const waiting = tasks.filter((task) => task.status === 'awaiting_acceptance').length;
      const failed = tasks.filter((task) => task.status === 'failed').length;
      const statusText = !snapshot ? '正在连接…'
        : snapshot.paused ? '队列已暂停'
          : running > 0 ? `正在推进 ${running} 项`
            : waiting > 0 ? `${waiting} 项等待验收` : '空闲';
      const statusDot = snapshot && !snapshot.paused && running > 0 ? 'on' : snapshot && waiting > 0 ? 'wait' : '';
      const error = actionError || loadError;

      return h('section', { className: 'wh-root', 'aria-label': 'Whale 任务管家' },
        h('header', { className: 'wh-top' },
          h('div', { className: 'wh-brand' },
            h(Mark, { size: 34 }),
            h('div', null,
              h('h1', { className: 'wh-title' }, 'Whale', h('span', { className: 'wh-beta' }, 'MVP')),
              h('div', { className: 'wh-sub' }, '一个入口，多件事自动推进'))),
          h('div', { className: 'wh-top-right' },
            h('div', { className: 'wh-status', title: snapshot ? `最多并行 ${snapshot.maxParallel} 项` : '' },
              h('span', { className: `wh-dot ${statusDot}` }), statusText),
            snapshot && view === 'tasks' ? h('button', {
              type: 'button', className: 'wh-btn wh-btn-small', disabled: busy !== null,
              onClick: () => void runAction(snapshot.paused ? 'resume' : 'pause', {}, 'queue-toggle'),
            }, busy === 'queue-toggle' ? '处理中…' : snapshot.paused ? '继续队列' : '暂停队列') : null,
            snapshot ? h('button', {
              type: 'button', className: `wh-btn wh-btn-small${view === 'settings' ? ' wh-btn-primary' : ''}`,
              'aria-pressed': view === 'settings',
              onClick: () => { setActionError(null); setView(view === 'settings' ? 'tasks' : 'settings'); },
            }, view === 'settings' ? '返回事项' : '设置') : null)),
        error ? h('div', { className: 'wh-errorbar', role: 'alert' },
          h('span', null, error),
          h('button', { type: 'button', className: 'wh-btn wh-btn-small', onClick: () => { setActionError(null); setLoadError(null); } }, '关闭')) : null,
        h('div', { className: 'wh-body' },
          h('main', { className: 'wh-left', 'aria-label': '与 Whale 对话' },
            h('div', { className: 'wh-chat-scroll', ref: scrollRef, 'aria-live': 'polite' },
              !snapshot ? h('div', { className: 'wh-empty' }, '正在读取 Whale 状态…')
                : snapshot.feed.length === 0 ? h(EmptyChat)
                  : snapshot.feed.map((item) => h(Message, { key: item.id, item }))),
            h('form', {
              className: 'wh-composer', onSubmit: submit,
              onDragOver: (event) => {
                if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault();
              },
              onDrop: (event) => {
                const files = event.dataTransfer?.files;
                if (files && files.length) { event.preventDefault(); addImages(files); }
              },
            },
              h('input', {
                className: 'wh-input', type: 'text', value: workdir, disabled: busy !== null,
                placeholder: '执行目录（可选，留空使用 Whale 工作区）',
                'aria-label': '执行目录（可选）',
                onChange: (event) => setWorkdir(event.target.value),
              }),
              snapshot ? h('div', { className: 'wh-path-hint', title: snapshot.defaultWorkspace }, `默认工作区：${snapshot.defaultWorkspace}`) : null,
              attachments.length
                ? h('div', { className: 'wh-attach-row', 'aria-label': '已附带的图片' },
                    attachments.map((item, index) => h('div', { key: `${index}-${item.name}`, className: 'wh-attach' },
                      h('img', { src: item.preview, alt: item.name, title: item.name }),
                      h('button', {
                        type: 'button', className: 'wh-attach-remove', disabled: busy !== null,
                        title: '移除图片', 'aria-label': `移除图片 ${item.name}`,
                        onClick: () => removeImage(index),
                      }, '×'))))
                : null,
              h('textarea', {
                className: 'wh-textarea', rows: 3, value: text, disabled: busy !== null,
                placeholder: '例如：把这份季度资料整理成一页中文汇报并保存成 Markdown 文件……（可直接粘贴截图）',
                'aria-label': '任务说明',
                onChange: (event) => setText(event.target.value),
                onKeyDown: onComposerKeyDown,
                onPaste: onComposerPaste,
              }),
              h('div', { className: 'wh-composer-foot' },
                h('div', { className: 'wh-composer-hint' }, `Ctrl + Enter 派发 · 可粘贴或拖入截图（最多 4 张，单张 ≤10 MB）· Whale 助手先理解需求，复杂工作交给独立 DSH 会话${snapshot ? ` · 最多并行 ${snapshot.maxParallel} 项` : ''}`),
                h('button', { type: 'submit', className: 'wh-btn wh-btn-primary', disabled: busy !== null || !snapshot || (!text.trim() && attachments.length === 0) },
                  busy === 'submit' ? 'Whale 正在理解…' : '交给 Whale')))),
          view === 'settings'
            ? h('aside', { className: 'wh-right', 'aria-label': 'Whale 设置' },
                h('div', { className: 'wh-right-head' }, h('h2', null, '设置')),
                h(SettingsPanel, { defaultWorkspace: snapshot?.defaultWorkspace ?? 'D:\\DSH\\2026\\Whale' }))
            : h('aside', { className: 'wh-right', 'aria-label': '我的事项' },
                h('div', { className: 'wh-right-head' },
                  h('h2', null, '我的事项'),
                  running > 0 ? h('span', { className: 'wh-count run' }, `进行中 ${running}`) : null,
                  waiting > 0 ? h('span', { className: 'wh-count wait' }, `待验收 ${waiting}`) : null,
                  failed > 0 ? h('span', { className: 'wh-count' }, `失败 ${failed}`) : null),
                h('div', { className: 'wh-task-scroll', 'aria-live': 'polite' },
                  !snapshot ? null
                    : tasks.length === 0 ? h('div', { className: 'wh-side-empty' }, '还没有事项。在左侧说清目标并点击「交给 Whale」，进度和交付结果会出现在这里。')
                      : tasks.map((task) => h(TaskCard, {
                          key: task.id, task, busy,
                          onAction: (action, payload, key) => void runAction(action, payload, key),
                        }))))));
    }

    // Sidebar entries use the host's currentColor icons. This mark follows the
    // same ink as its siblings in light and dark themes; the eye is a real hole
    // (mask) so it also works over the sidebar's translucent background.
    function WhaleNavIcon({ size = 18 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': true, focusable: 'false',
        fill: 'none', style: { display: 'block', flex: 'none' },
      },
      h('mask', { id: 'whale-nav-eye', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 36, height: 36 },
        h('rect', { width: 36, height: 36, fill: '#fff' }),
        h('circle', { cx: 10.3, cy: 19.2, r: 1.15, fill: '#000' })),
      h('g', { mask: 'url(#whale-nav-eye)', fill: 'currentColor' },
        h('path', { d: WHALE_BODY_PATH }),
        h('path', { d: WHALE_FIN_PATH })));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style');
          style.dataset.dshWhale = 'true';
          style.textContent = CSS + ADVISOR_CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'whale: styles');
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'whale' }, WhalePage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'whale', order: 18, label: 'Whale',
        }, WhaleNavIcon));
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options', id: 'whale-advisor', order: 20, label: 'Whale 顾问',
        }, AdvisorMenuItem));
        ctx.slots.inject('conversation.input.model.pane', () => ctx.slots.register({
          name: 'conversation.input.model.pane', key: 'whale-advisor',
        }, AdvisorPane));
      },
    };
  },
});
