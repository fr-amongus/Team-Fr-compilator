export function normalizeApiBaseUrl(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

/**
 * Generates `tfc-config.js`, loaded in `<head>` of every compiled/installed app.
 * - Exposes runtime Secrets (`window.__TFC_ENV__`, `window.__TFC_META_ENV__`, `process.env`)
 * - Normalizes `/tfc-runtime/<appId>/` pathname to `/` with `<base>` so SPA routers match `/`
 * - Rewrites relative `/api/...` calls to `apiBaseUrl` when not handled by Electron's Node proxy
 */
export function buildRuntimeConfigScript(params: {
  apiBaseUrl?: string;
  envVars?: Record<string, string>;
}): string {
  const cleanApi = normalizeApiBaseUrl(params.apiBaseUrl);
  const envObj = params.envVars ?? {};

  const safeEnvJson = JSON.stringify(envObj).replace(/</g, '\\u003c');
  const safeApiJson = JSON.stringify(cleanApi).replace(/</g, '\\u003c');

  return `/* Team Fr Compilator - Runtime Secrets, SPA Base & API Proxy */
(function () {
  var env = ${safeEnvJson};
  var apiBase = ${safeApiJson};

  window.__TFC_ENV__ = Object.assign({}, window.__TFC_ENV__ || {}, env);
  window.__TFC_META_ENV__ = Object.assign(
    { PROD: true, DEV: false, MODE: 'production', SSR: false, BASE_URL: './' },
    window.__TFC_ENV__
  );
  window.process = window.process || {};
  window.process.env = Object.assign({ NODE_ENV: 'production' }, window.process.env || {}, env);

  // Normalize /tfc-runtime/<appId>/... pathname to '/' so BrowserRouter / wouter match root routes
  try {
    var path = window.location.pathname || '';
    var rtIdx = path.indexOf('/tfc-runtime/');
    if (rtIdx !== -1 && window.history && window.history.replaceState) {
      var after = path.slice(rtIdx + '/tfc-runtime/'.length);
      var slash = after.indexOf('/');
      var appId = slash === -1 ? after : after.slice(0, slash);
      if (appId) {
        var baseHref = window.location.origin + path.slice(0, rtIdx) + '/tfc-runtime/' + appId + '/';
        if (!document.querySelector('base')) {
          var baseEl = document.createElement('base');
          baseEl.href = baseHref;
          document.head.insertBefore(baseEl, document.head.firstChild);
        }
        var subRoute = slash === -1 ? '/' : '/' + after.slice(slash + 1);
        if (subRoute === '/index.html') subRoute = '/';
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage({ type: 'TFC_BIND_CLIENT', appId: appId });
        }
        window.history.replaceState(window.history.state, '', subRoute + window.location.search + window.location.hash);
      }
    }
  } catch (_) {}

  if (!apiBase) return;

  var isElectronOrigin =
    typeof window.location !== 'undefined' &&
    window.location.hostname &&
    window.location.hostname.endsWith('.localhost');

  if (isElectronOrigin) {
    window.__TFC_NATIVE_PROXY__ = true;
    return;
  }

  function shouldProxyPath(rawUrl) {
    if (typeof rawUrl !== 'string') return false;
    if (
      rawUrl.startsWith('http://') ||
      rawUrl.startsWith('https://') ||
      rawUrl.startsWith('data:') ||
      rawUrl.startsWith('blob:')
    ) {
      return false;
    }
    return (
      rawUrl.startsWith('/api/') ||
      rawUrl === '/api' ||
      rawUrl.startsWith('/auth/') ||
      rawUrl.startsWith('/trpc/')
    );
  }

  function rewriteUrl(rawUrl) {
    if (!shouldProxyPath(rawUrl)) return rawUrl;
    return apiBase + rawUrl;
  }

  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      if (typeof input === 'string') {
        var nextUrl = rewriteUrl(input);
        if (nextUrl !== input) {
          init = Object.assign({ credentials: 'include' }, init || {});
        }
        return origFetch(nextUrl, init);
      }
      if (input && typeof input === 'object' && typeof input.url === 'string') {
        try {
          var parsed = new URL(input.url, window.location.href);
          if (parsed.origin === window.location.origin && shouldProxyPath(parsed.pathname)) {
            var target = apiBase + parsed.pathname + parsed.search;
            var cloned = new Request(target, input);
            return origFetch(cloned, init);
          }
        } catch (_) {}
      }
      return origFetch(input, init);
    };
  }

  if (typeof window.XMLHttpRequest === 'function') {
    var origOpen = window.XMLHttpRequest.prototype.open;
    window.XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') {
        args[1] = rewriteUrl(url);
      }
      return origOpen.apply(this, args);
    };
  }
})();
`;
}

export function injectConfigScriptTag(html: string): string {
  if (html.includes('tfc-config.js')) return html;
  const tag = '<script src="./tfc-config.js"></script>';
  if (html.includes('data-tfc-bridge')) {
    return html.replace('</script>', `</script>\n${tag}`);
  }
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`);
  }
  return `${tag}\n${html}`;
}
