/* Team Fr Compilator - Service Worker Virtual Runtime */
const DB_NAME = 'tfc-compilator-db';
const DB_VERSION = 1;
const FILES_STORE = 'files';
const RUNTIME_PREFIX = '/tfc-runtime/';
const clientAppMap = new Map();
let lastActiveAppId = null;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('apps')) {
        db.createObjectStore('apps', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const store = db.createObjectStore(FILES_STORE, { keyPath: 'key' });
        store.createIndex('byAppId', 'appId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getStoredFile(appId, relPath) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILES_STORE, 'readonly');
    const store = tx.objectStore(FILES_STORE);
    const cleanPath = decodeURIComponent(relPath).replace(/^\/+/, '');
    const key = cleanPath === '' ? `${appId}/index.html` : `${appId}/${cleanPath}`;
    const req = store.get(key);
    req.onsuccess = () => {
      if (req.result) {
        resolve(req.result);
        return;
      }
      const fallbackKey = `${appId}/${cleanPath.replace(/\/+$/, '')}/index.html`;
      const fallbackReq = store.get(fallbackKey);
      fallbackReq.onsuccess = () => resolve(fallbackReq.result || null);
      fallbackReq.onerror = () => reject(fallbackReq.error);
    };
    req.onerror = () => reject(req.error);
  });
}

async function getAppMetadata(appId) {
  const db = await openDb();
  return new Promise((resolve) => {
    const tx = db.transaction('apps', 'readonly');
    const req = tx.objectStore('apps').get(appId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

function extractRuntimeTarget(pathname) {
  const idx = pathname.indexOf(RUNTIME_PREFIX);
  if (idx === -1) return null;
  const afterPrefix = pathname.slice(idx + RUNTIME_PREFIX.length);
  const slashIdx = afterPrefix.indexOf('/');
  const appId = slashIdx === -1 ? afterPrefix : afterPrefix.slice(0, slashIdx);
  const relPath = slashIdx === -1 ? 'index.html' : afterPrefix.slice(slashIdx + 1) || 'index.html';
  return appId ? { appId, relPath } : null;
}

function isApiPath(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/api' ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/trpc/')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'TFC_BIND_CLIENT' && event.data.appId) {
    lastActiveAppId = event.data.appId;
    if (event.source && event.source.id) {
      clientAppMap.set(event.source.id, event.data.appId);
    }
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  let target = extractRuntimeTarget(url.pathname);
  let fromSubrequest = false;

  if (target) {
    lastActiveAppId = target.appId;
    if (event.resultingClientId) {
      clientAppMap.set(event.resultingClientId, target.appId);
    }
    if (event.clientId) {
      clientAppMap.set(event.clientId, target.appId);
    }
  }

  if (!target && event.clientId && clientAppMap.has(event.clientId)) {
    target = {
      appId: clientAppMap.get(event.clientId),
      relPath: url.pathname.replace(/^\/+/, ''),
    };
    fromSubrequest = true;
  }

  if (!target && event.request.referrer) {
    try {
      const refUrl = new URL(event.request.referrer);
      const refTarget = extractRuntimeTarget(refUrl.pathname);
      if (refTarget) {
        target = {
          appId: refTarget.appId,
          relPath: url.pathname.replace(/^\/+/, ''),
        };
        fromSubrequest = true;
        lastActiveAppId = refTarget.appId;
        if (event.clientId) {
          clientAppMap.set(event.clientId, refTarget.appId);
        }
      }
    } catch {
      // Ignore invalid referrer
    }
  }

  // Fallback for subrequests after SW wakeup when history.replaceState normalized pathname to '/'
  if (!target && lastActiveAppId && isApiPath(url.pathname)) {
    target = {
      appId: lastActiveAppId,
      relPath: url.pathname.replace(/^\/+/, ''),
    };
    fromSubrequest = true;
  }

  if (!target) return;

  event.respondWith(
    (async () => {
      try {
        const cleanReqPath = '/' + target.relPath.replace(/^\/+/, '');
        if (cleanReqPath === '/api/health') {
          const meta = await getAppMetadata(target.appId);
          if (!meta || !meta.apiBaseUrl) {
            return new Response(
              JSON.stringify({
                ok: true,
                status: 'healthy',
                service: 'team-fr-compilator-sw',
                appId: target.appId,
              }),
              {
                status: 200,
                headers: {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Cache-Control': 'no-store',
                },
              }
            );
          }
        }

        if (isApiPath(cleanReqPath)) {
          return new Response(
            JSON.stringify({
              error:
                "Backend non configuré pour cette application. Renseignez l'URL dans Secrets & API.",
            }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            }
          );
        }

        let record = await getStoredFile(target.appId, target.relPath);
        const hasExt = /\.[a-z0-9]{1,8}$/i.test(target.relPath.split('/').pop() || '');

        // SPA navigation fallback only when file has no extension
        if (!record && !fromSubrequest && !hasExt) {
          record = await getStoredFile(target.appId, 'index.html');
        }

        if (!record) {
          if (fromSubrequest && hasExt) {
            const netRes = await fetch(event.request).catch(() => null);
            if (netRes && netRes.ok) return netRes;
          }
          return new Response(
            `<!doctype html><html><body style="background:#090d16;color:#e2e8f0;font-family:sans-serif;padding:24px;"><h2>Fichier introuvable</h2><p>Chemin : <code>${target.relPath}</code></p></body></html>`,
            {
              status: 404,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }
          );
        }

        const headers = new Headers();
        headers.set('Content-Type', record.mimeType || 'application/octet-stream');
        headers.set('Cache-Control', 'no-store');
        return new Response(record.content, { status: 200, headers });
      } catch (err) {
        return new Response(`Erreur Service Worker: ${String(err)}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })()
  );
});
