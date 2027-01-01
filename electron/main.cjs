const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const nativeBuilder = require('./nativeBuilder.cjs');
const autoUpdater = require('./autoUpdater.cjs');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

let serverPort = 0;

function writeBackendLog(line) {
  const entry = `[${new Date().toISOString()}] ${line}`;
  try {
    console.log(entry);
    fs.appendFileSync(path.join(app.getPath('userData'), 'tfc-backend.log'), entry + '\n', 'utf-8');
  } catch {
    // Ignore logging failures
  }
}

function getAppsRoot() {
  const dir = path.join(app.getPath('userData'), 'tfc-apps');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getIndexFile() {
  return path.join(getAppsRoot(), 'apps.json');
}

function readAppsIndex() {
  const indexPath = getIndexFile();
  if (!fs.existsSync(indexPath)) return [];
  try {
    return JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
  } catch {
    return [];
  }
}

function writeAppsIndex(list) {
  fs.writeFileSync(getIndexFile(), JSON.stringify(list, null, 2), 'utf-8');
}

function safeJoin(base, relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(base, normalized);
  const baseWithSep = path.resolve(base) + path.sep;
  if (resolved !== path.resolve(base) && !resolved.startsWith(baseWithSep)) {
    throw new Error("Chemin invalide hors du dossier de l'application");
  }
  return resolved;
}

function writeAppFiles(appId, metadata, serializedFiles) {
  const appDir = path.join(getAppsRoot(), appId);
  fs.mkdirSync(appDir, { recursive: true });

  // Store each update in a fresh folder to prevent Windows EBUSY locks on active windows.
  const filesDir = fs.mkdtempSync(path.join(appDir, 'files-'));
  try {
    for (const file of serializedFiles) {
      const target = safeJoin(filesDir, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(file.base64, 'base64'));
    }

    const savedMetadata = {
      ...metadata,
      storageDir: path.basename(filesDir),
    };
    fs.writeFileSync(
      path.join(appDir, 'metadata.json'),
      JSON.stringify(savedMetadata, null, 2),
      'utf-8'
    );

    const activeDirectory = savedMetadata.storageDir;
    const cleanup = setTimeout(() => {
      try {
        for (const name of fs.readdirSync(appDir)) {
          if ((name === 'files' || name.startsWith('files-')) && name !== activeDirectory) {
            try {
              fs.rmSync(path.join(appDir, name), {
                recursive: true,
                force: true,
                maxRetries: 12,
                retryDelay: 500,
              });
            } catch {
              // Keep older folder if Windows still holds a handle
            }
          }
        }
      } catch {
        // Best-effort cleanup
      }
    }, 30000);
    cleanup.unref?.();

    return savedMetadata;
  } catch (error) {
    try {
      fs.rmSync(filesDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {}
    throw error;
  }
}

function getAppMetadata(appId) {
  const indexed = readAppsIndex().find((item) => item.id === appId);
  if (indexed) return indexed;
  const metadataPath = path.join(getAppsRoot(), appId, 'metadata.json');
  if (!fs.existsSync(metadataPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
  } catch {
    return null;
  }
}

function readAppFilesForExport(appId) {
  const metadata = getAppMetadata(appId);
  const filesDir = path.join(getAppsRoot(), appId, metadata?.storageDir || 'files');
  if (!fs.existsSync(filesDir)) return [];
  const entries = [];
  const walk = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(fullPath);
      } else if (item.isFile()) {
        const relPath = path.relative(filesDir, fullPath).split(path.sep).join('/');
        const data = fs.readFileSync(fullPath);
        entries.push({
          path: relPath,
          mimeType: MIME_MAP[path.extname(fullPath).toLowerCase()] || 'application/octet-stream',
          size: data.length,
          base64: data.toString('base64'),
        });
      }
    }
  };
  walk(filesDir);
  return entries;
}

function shouldProxyRequest(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/api' ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/trpc/')
  );
}

function proxyApiRequest(req, res, apiBaseUrl) {
  let targetBase;
  try {
    targetBase = new URL(apiBaseUrl);
  } catch {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'URL Backend / Proxy invalide dans Team Fr Compilator.' }));
    return;
  }

  const targetUrl = new URL(req.url || '/', targetBase);
  const transport = targetUrl.protocol === 'https:' ? https : http;

  const forwardHeaders = { ...req.headers };
  forwardHeaders.host = targetUrl.host;
  forwardHeaders.origin = targetUrl.origin;
  forwardHeaders.referer = targetUrl.origin + '/';
  delete forwardHeaders['accept-encoding'];

  const proxyReq = transport.request(
    targetUrl,
    {
      method: req.method,
      headers: forwardHeaders,
    },
    (proxyRes) => {
      const headers = { ...proxyRes.headers };
      if (Array.isArray(headers['set-cookie'])) {
        headers['set-cookie'] = headers['set-cookie'].map((cookie) =>
          cookie
            .replace(/;\s*Domain=[^;]+/gi, '')
            .replace(/;\s*Secure/gi, '')
            .replace(/;\s*SameSite=None/gi, '; SameSite=Lax')
        );
      }
      headers['access-control-allow-origin'] = req.headers.origin || '*';
      headers['access-control-allow-credentials'] = 'true';
      res.writeHead(proxyRes.statusCode || 200, headers);
      proxyRes.pipe(res);
    }
  );

  req.on('error', (err) => {
    if (!proxyReq.destroyed) proxyReq.destroy(err);
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    res.end(JSON.stringify({ error: `Erreur proxy backend: ${err.message}` }));
  });

  req.pipe(proxyReq);
}

function startLocalAppServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(reqUrl.pathname);
        const hostname = String(req.headers.host || '').split(':')[0].toLowerCase();

        if (pathname === '/api/health' && (!hostname.endsWith('.localhost') || !getAppMetadata(hostname.slice(0, -'.localhost'.length))?.apiBaseUrl)) {
          const payload = JSON.stringify({
            ok: true,
            status: 'healthy',
            service: 'team-fr-compilator',
            port: serverPort,
            host: hostname,
          });
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(payload);
          return;
        }

        if (!hostname.endsWith('.localhost')) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const appId = hostname.slice(0, -'.localhost'.length);
        if (!/^[a-z0-9-]+$/.test(appId)) {
          res.writeHead(400);
          res.end('Invalid app id');
          return;
        }
        const metadata = getAppMetadata(appId);
        if (!metadata) {
          res.writeHead(404);
          res.end('App not found');
          return;
        }

        // Server-side reverse proxy for /api/* when apiBaseUrl is configured
        if (shouldProxyRequest(pathname)) {
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'Access-Control-Allow-Origin': req.headers.origin || '*',
              'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
              'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || 'Content-Type, Authorization',
              'Access-Control-Allow-Credentials': 'true',
            });
            res.end();
            return;
          }
          if (metadata.apiBaseUrl) {
            proxyApiRequest(req, res, metadata.apiBaseUrl);
          } else {
            writeBackendLog(`503 unconfigured API call: ${req.method} ${pathname} (app=${appId})`);
            res.writeHead(503, {
              'Content-Type': 'application/json; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
            });
            res.end(
              JSON.stringify({
                error: "Backend non configuré pour cette application. Renseignez l'URL dans Secrets & API.",
              })
            );
          }
          return;
        }

        const requestedPath = pathname.replace(/^\/+/, '');
        const rel = requestedPath || metadata.entryPoint || 'index.html';
        const filesDir = path.join(getAppsRoot(), appId, metadata.storageDir || 'files');
        let target = safeJoin(filesDir, rel);

        if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
          const idxCandidate = safeJoin(filesDir, path.posix.join(rel, 'index.html'));
          if (fs.existsSync(idxCandidate)) {
            target = idxCandidate;
          } else {
            const hasFileExt = /\.[a-z0-9]{1,8}$/i.test(path.posix.basename(rel));
            const spFallback = path.join(filesDir, 'index.html');
            if (!hasFileExt && fs.existsSync(spFallback)) {
              target = spFallback;
            } else {
              writeBackendLog(`404 File not found: ${pathname} (app=${appId})`);
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end('File not found');
              return;
            }
          }
        }

        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        fs.createReadStream(target).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      serverPort = typeof addr === 'object' && addr ? addr.port : 0;
      writeBackendLog(`Local runtime server started on http://127.0.0.1:${serverPort}`);
      resolve(serverPort);
    });
  });
}

function getDistPath() {
  const packagedDist = app.isPackaged
    ? path.join(process.resourcesPath, 'app', 'dist')
    : path.join(__dirname, '..', 'dist');

  if (app.isPackaged) {
    try {
      const liveRoot = autoUpdater.getLiveRootDir();
      const liveDist = path.join(liveRoot, 'live-dist');
      const manifestPath = path.join(liveRoot, 'live-manifest.json');
      if (fs.existsSync(path.join(liveDist, 'index.html')) && fs.existsSync(manifestPath)) {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        if (
          manifest?.version &&
          autoUpdater.compareSemver(manifest.version, app.getVersion()) >= 0
        ) {
          if (manifest.pendingUpdate) {
            manifest.pendingUpdate = false;
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
          }
          writeBackendLog(`Using local live-dist update (${manifest.version} @ ${manifest.builtAt})`);
          return liveDist;
        }
      }
    } catch {
      // Fall back cleanly to packaged dist
    }
  }

  return packagedDist;
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 400,
    minHeight: 640,
    backgroundColor: '#090d16',
    title: 'Team Fr Compilator',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const distPath = getDistPath();
  win.loadFile(path.join(distPath, 'index.html'));

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  return win;
}

app.whenReady().then(async () => {
  await startLocalAppServer();

  ipcMain.handle('tfc:listApps', () => {
    return readAppsIndex().sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  });

  ipcMain.handle('tfc:saveApp', (_evt, metadata, files) => {
    const savedMetadata = writeAppFiles(metadata.id, metadata, files);
    const list = readAppsIndex().filter((a) => a.id !== metadata.id);
    list.unshift(savedMetadata);
    writeAppsIndex(list);
    return savedMetadata;
  });

  ipcMain.handle('tfc:replaceAppFiles', (_evt, appId, metadata, files) => {
    const savedMetadata = writeAppFiles(appId, metadata, files);
    const list = readAppsIndex().map((a) => (a.id === appId ? savedMetadata : a));
    writeAppsIndex(list);
    return savedMetadata;
  });

  ipcMain.handle('tfc:updateAppConfig', (_evt, appId, updatedMetadata, configScriptBase64) => {
    const appDir = path.join(getAppsRoot(), appId);
    const current = getAppMetadata(appId);
    if (!current) {
      throw new Error('Application introuvable sur le disque.');
    }
    const merged = {
      ...current,
      ...updatedMetadata,
      storageDir: current.storageDir,
    };
    const filesDir = path.join(appDir, merged.storageDir || 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(
      path.join(filesDir, 'tfc-config.js'),
      Buffer.from(configScriptBase64, 'base64')
    );
    fs.writeFileSync(
      path.join(appDir, 'metadata.json'),
      JSON.stringify(merged, null, 2),
      'utf-8'
    );
    const list = readAppsIndex().map((a) => (a.id === appId ? merged : a));
    writeAppsIndex(list);
    return merged;
  });

  ipcMain.handle('tfc:deleteApp', (_evt, appId) => {
    const appDir = path.join(getAppsRoot(), appId);
    if (fs.existsSync(appDir)) {
      fs.rmSync(appDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
    const list = readAppsIndex().filter((a) => a.id !== appId);
    writeAppsIndex(list);
  });

  ipcMain.handle('tfc:verifyApp', (_evt, appId) => {
    const appDir = path.join(getAppsRoot(), appId);
    const metaPath = path.join(appDir, 'metadata.json');
    if (!fs.existsSync(metaPath)) {
      return { ok: false, fileCount: 0, entryFound: false, error: 'Métadonnées JSON absentes.' };
    }
    const metadata = getAppMetadata(appId) || JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    const entryPath = safeJoin(
      path.join(appDir, metadata.storageDir || 'files'),
      metadata.entryPoint || 'index.html'
    );
    const entryFound = fs.existsSync(entryPath);
    return {
      ok: entryFound,
      app: metadata,
      fileCount: metadata.fileCount || 0,
      entryFound,
      error: entryFound ? undefined : `Point d'entrée ${metadata.entryPoint} introuvable.`,
    };
  });

  ipcMain.handle('tfc:getLaunchUrl', (_evt, appId) => {
    return `http://${encodeURIComponent(appId)}.localhost:${serverPort}/`;
  });

  ipcMain.handle('tfc:openExternalApp', (evt, rawUrl, appName) => {
    let target;
    try {
      target = new URL(rawUrl);
    } catch {
      throw new Error('Adresse du site invalide.');
    }
    if (target.protocol !== 'https:') {
      throw new Error('Les applications connectées doivent utiliser une adresse HTTPS.');
    }

    const owner = BrowserWindow.fromWebContents(evt.sender);
    const siteWindow = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 400,
      minHeight: 640,
      title: String(appName || target.hostname).slice(0, 80),
      parent: owner || undefined,
      autoHideMenuBar: true,
      backgroundColor: '#090d16',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    siteWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://')) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    void siteWindow.loadURL(target.href);
  });

  ipcMain.handle('tfc:getStoragePath', () => getAppsRoot());

  ipcMain.handle('tfc:exportAppFiles', (_evt, appId) => readAppFilesForExport(appId));

  ipcMain.handle('tfc:checkToolchain', (_evt, target) => {
    const projectRoot = app.isPackaged ? undefined : path.join(__dirname, '..');
    return nativeBuilder.checkToolchain(target, projectRoot);
  });

  ipcMain.handle('tfc:installMissingTools', (evt, target) => {
    const projectRoot = app.isPackaged ? undefined : path.join(__dirname, '..');
    const sender = evt.sender;
    return nativeBuilder.installMissingTools(target, projectRoot, (line) => {
      if (!sender.isDestroyed()) sender.send('tfc:buildLog', line);
    });
  });

  ipcMain.handle('tfc:buildNativeTarget', async (evt, { target, appMeta, configScriptText }) => {
    const projectRoot = app.isPackaged ? undefined : path.join(__dirname, '..');
    const files = readAppFilesForExport(appMeta.id);
    if (files.length === 0) {
      throw new Error("Aucun fichier compilé n'est disponible pour cette application.");
    }
    const sender = evt.sender;
    const onLog = (line) => {
      writeBackendLog(`[native-${target}] ${line}`);
      if (!sender.isDestroyed()) sender.send('tfc:buildLog', line);
    };
    if (target === 'exe') {
      return nativeBuilder.buildExe({ appMeta, files, configScriptText, projectRoot, onLog });
    }
    return nativeBuilder.buildApk({ appMeta, files, configScriptText, projectRoot, onLog });
  });

  ipcMain.handle('tfc:openExportItem', (_evt, targetPath) => {
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath);
    } else {
      void shell.openPath(nativeBuilder.getExportsDir());
    }
  });

  ipcMain.handle('tfc:getAppVersionInfo', () => {
    return autoUpdater.getEffectiveVersionInfo(app);
  });

  ipcMain.handle('tfc:runStartupUpdateCheck', (evt, options) => {
    const sender = evt.sender;
    return autoUpdater.checkAndInstallDeltaUpdate(app, {
      downloadIfAvailable: options?.downloadIfAvailable !== false,
      onStatus: (status) => {
        if (!sender.isDestroyed()) sender.send('tfc:updateStatus', status);
      },
    });
  });

  ipcMain.handle('tfc:reloadFromDist', (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (win) {
      const distPath = getDistPath();
      void win.loadFile(path.join(distPath, 'index.html'), {
        query: { tfc_updated: '1' },
      });
    }
  });

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
