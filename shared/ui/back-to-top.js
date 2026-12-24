(function () {
  if (window.navigationBackToTop) return;
  window.navigationBackToTop = true;

  function init() {
    const host = document.createElement('div');
    host.id = 'navigation-back-to-top';
    // Isolate the control from styles in proxied applications. Theme tokens are
    // inherited from the document so light/dark mode stays in sync automatically.
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host { position: fixed; right: max(20px, env(safe-area-inset-right));
        bottom: calc(88px + env(safe-area-inset-bottom)); z-index: 1000; }
      .wrap { position: relative; width: 44px; height: 44px; }
      .wrap:has(button[hidden]) { display: none; }
      .ring { position: absolute; inset: 0; width: 44px; height: 44px; transform: rotate(-90deg); pointer-events: none; }
      .ring circle { fill: none; stroke-width: 2.5; }
      .ring .track { stroke: var(--border-subtle, rgba(148,163,184,.18)); }
      .ring .bar { stroke: var(--accent, #5e9eff); stroke-linecap: round; stroke-dasharray: 113.1; stroke-dashoffset: 113.1; transition: stroke-dashoffset .12s linear; }
      button { position: relative; display: grid; place-items: center; width: 44px; height: 44px;
        padding: 0; border: 1px solid var(--border-strong, rgba(148,163,184,.25)); border-radius: 50%;
        background: var(--surface-2, #151c29); color: var(--text-primary, #eef2f9);
        box-shadow: 0 4px 16px rgba(0, 0, 0, .22); cursor: pointer;
        transition: transform .16s cubic-bezier(.2,.8,.2,1), box-shadow .16s ease, border-color .16s ease; }
      button[hidden] { display: none; }
      button:hover { transform: translateY(-2px); border-color: var(--accent, #5e9eff);
        box-shadow: 0 10px 26px rgba(0, 0, 0, .3); }
      button:focus-visible { outline: 2px solid var(--accent, #5e9eff); outline-offset: 3px; }
      @media (prefers-reduced-motion: reduce) {
        button, .ring .bar { transition: none; }
      }
    </style><div class="wrap"><svg class="ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle class="track" cx="22" cy="22" r="19"></circle>
        <circle class="bar" cx="22" cy="22" r="19"></circle>
      </svg><button type="button" aria-label="回到顶部" title="回到顶部" hidden>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 19V5M5 12l7-7 7 7"/>
        </svg></button></div>`;
    document.body.appendChild(host);
    const button = root.querySelector('button');
    const bar = root.querySelector('.ring .bar');
    const CIRC = 113.1;
    let current = null;
    let queued = false;
    const pageRoot = () => document.scrollingElement || document.documentElement;
    const threshold = (target) => Math.max(240, Math.min(480, (target.clientHeight || window.innerHeight) * 0.6));
    function eligible(target) {
      if (target === pageRoot()) return true;
      if (!(target instanceof HTMLElement) || !target.isConnected) return false;
      if (target.closest('[role="dialog"], dialog, [aria-modal="true"], .modal, textarea, [contenteditable]:not([contenteditable="false"])')) return false;
      return target.clientHeight >= 120 && /auto|scroll/.test(getComputedStyle(target).overflowY);
    }
    function progress(target) {
      const viewport = target === pageRoot() ? (window.innerHeight || target.clientHeight || 0) : target.clientHeight;
      const total = (target.scrollHeight || 0) - viewport;
      if (!(total > 0)) return 0;
      return Math.min(1, Math.max(0, (target.scrollTop || 0) / total));
    }
    function update() {
      queued = false;
      if (!current || !eligible(current) || current.scrollTop <= threshold(current)) current = pageRoot();
      button.hidden = current.scrollTop <= threshold(current);
      bar.style.strokeDashoffset = String(CIRC * (1 - (button.hidden ? 0 : Math.max(0.02, progress(current)))));
    }
    function schedule() {
      if (!queued) { queued = true; requestAnimationFrame(update); }
    }
    document.addEventListener('scroll', function (event) {
      const target = event.target === document ? pageRoot() : event.target;
      if (eligible(target)) { current = target; schedule(); }
    }, { capture: true, passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('pageshow', schedule);
    // SPA navigation and content replacement can remove the active scrolling region.
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    button.addEventListener('click', function () {
      if (!current || !eligible(current)) current = pageRoot();
      const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
      current.scrollTo({ top: 0, left: current.scrollLeft, behavior });
    });
    update();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
