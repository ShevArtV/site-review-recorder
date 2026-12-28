/*
 * Site Review Recorder — bootstrap. Include once on every page:
 *   <script src="/review-recorder/review.js" defer></script>
 * Optional data-position: bottom-right (default) | bottom-left | top-right | top-left.
 * Does nothing (no DOM, no requests) unless the visitor entered review mode
 * via ?review=<key>. ?review=off leaves review mode.
 */
(function () {
  'use strict';
  if (window.__reviewRecorder) return;
  // An embedded page is not a page of its own: no second panel, no extra timeline entry.
  if (window.top !== window.self) return;

  const COOKIE = 'rr_key';
  const script = document.currentScript;
  const base = script ? script.src.replace(/[^/]*(\?.*)?$/, '') : '/';

  function readCookie() {
    const m = document.cookie.match(new RegExp('(?:^|; )' + COOKIE + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function writeCookie(value, maxAge) {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = COOKIE + '=' + encodeURIComponent(value) + '; path=/; max-age=' + maxAge + '; SameSite=Lax' + secure;
  }

  function stripParam() {
    const url = new URL(location.href);
    url.searchParams.delete('review');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  function load(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = base + src;
      el.onload = resolve;
      el.onerror = reject;
      document.head.appendChild(el);
    });
  }

  const api = window.__reviewRecorder = {
    base,
    endpoint: base + 'upload.php',
    position: (script && script.dataset.position) || 'bottom-right',
    key: '',
    load,
    exit() {
      writeCookie('', 0);
      api.key = '';
    },
    expired() {
      api.exit();
    },
  };

  async function start() {
    const param = new URLSearchParams(location.search).get('review');
    if (param === 'off') {
      api.exit();
      stripParam();
      return;
    }
    if (param) {
      const body = new FormData();
      body.append('action', 'check');
      body.append('key', param);
      const res = await fetch(api.endpoint, { method: 'POST', body, credentials: 'same-origin' }).catch(() => null);
      if (!res || !res.ok) return;
      writeCookie(param, 30 * 86400);
      stripParam();
    }
    api.key = readCookie();
    if (!api.key) return;
    await load('uploader.js');
    await load('widget.js');
    window.ReviewRecorderWidget.mount('page');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
