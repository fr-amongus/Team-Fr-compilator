import JSZip from 'jszip';
import type { InstalledAppMetadata } from '../../types/app';
import { buildRuntimeConfigScript } from '../compiler/runtimeConfigBuilder';

function buildExportedElectronMain(app: InstalledAppMetadata): string {
  const safeName = JSON.stringify(app.name);
  const safeExternalUrl = JSON.stringify(app.externalUrl || '');
  const safeApiBase = JSON.stringify(app.apiBaseUrl || '');

  return `const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

const APP_NAME = ${safeName};
const EXTERNAL_URL = ${safeExternalUrl};
const API_BASE_URL = ${safeApiBase};

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

let serverPort = 0;
const APP_DIR = path.join(__dirname, '..', 'app-files');

function shouldProxy(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/api' ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/trpc/')
  );
}

function proxyRequest(req, res) {
  let base;
  try {
    base = new URL(API_BASE_URL);
  } catch {
    res.writeHead(502);
    res.end('Invalid API_BASE_URL');
    return;
  }
  const targetUrl = new URL(req.url || '/', base);
  const transport = targetUrl.protocol === 'https:' ? https : http;
  const headers = { ...req.headers, host: targetUrl.host, origin: targetUrl.origin, referer: targetUrl.origin + '/' };
  delete headers['accept-encoding'];

  const proxyReq = transport.request(targetUrl, { method: req.method, headers }, (proxyRes) => {
    const resHeaders = { ...proxyRes.headers };
    if (Array.isArray(resHeaders['set-cookie'])) {
      resHeaders['set-cookie'] = resHeaders['set-cookie'].map((c) =>
        c.replace(/;\\s*Domain=[^;]+/gi, '').replace(/;\\s*Secure/gi, '').replace(/;\\s*SameSite=None/gi, '; SameSite=Lax')
      );
    }
    res.writeHead(proxyRes.statusCode || 200, resHeaders);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', (err) => {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  });
  req.pipe(proxyReq);
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(url.pathname);

        if (pathname === '/api/health' && !API_BASE_URL) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, status: 'healthy', app: APP_NAME, port: serverPort }));
          return;
        }

        if (shouldProxy(pathname)) {
          if (API_BASE_URL) {
            proxyRequest(req, res);
          } else {
            res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Backend non configuré' }));
          }
          return;
        }

        let rel = pathname.replace(/^\\/+/, '') || 'index.html';
        let target = path.resolve(APP_DIR, rel);
        if (!target.startsWith(path.resolve(APP_DIR) + path.sep) && target !== path.resolve(APP_DIR)) {
          res.writeHead(403);
          res.end();
          return;
        }
        if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
          const idx = path.join(target, 'index.html');
          target = fs.existsSync(idx) ? idx : path.join(APP_DIR, 'index.html');
        }
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(target).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    server.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve(serverPort);
    });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    backgroundColor: '#090d16',
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (EXTERNAL_URL) {
    void win.loadURL(EXTERNAL_URL);
  } else {
    void win.loadURL(\`http://127.0.0.1:\${serverPort}/index.html\`);
  }
}

app.whenReady().then(async () => {
  if (!EXTERNAL_URL) await startServer();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
`;
}

const electronPackageJson = (appName: string, appId: string) =>
  JSON.stringify(
    {
      name: appId.replace(/[^a-z0-9-]/g, '-').toLowerCase().slice(0, 30) || 'tfc-app',
      version: '1.0.0',
      description: `${appName} — compilé par Team Fr Compilator`,
      main: 'electron/main.cjs',
      scripts: {
        start: 'electron .',
        build: 'electron-builder --win --x64',
      },
      build: {
        appId: `com.teamfr.${appId.replace(/[^a-z0-9]/gi, '').slice(0, 20) || 'app'}`,
        productName: appName,
        directories: { output: 'release' },
        files: ['electron/**/*', 'app-files/**/*'],
        win: {
          target: [{ target: 'portable', arch: ['x64'] }],
        },
        portable: {
          artifactName: `${appName.replace(/[<>:"/\\|?*]+/g, ' ').trim() || 'TeamFrApp'}.exe`,
        },
      },
      devDependencies: {
        electron: '^45.7.0',
        'electron-builder': '^26.18.0',
      },
    },
    null,
    2
  );

const buildBat = (appName: string) => `@echo off
chcp 65001 > nul
echo ============================================
echo  Team Fr Compilator - Build .EXE Windows
echo  Application : ${appName}
echo ============================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo ERREUR: Node.js n'est pas installe. Telechargez-le sur https://nodejs.org
  pause
  exit /b 1
)

echo Installation des dependances Electron...
npm install
if errorlevel 1 ( echo ERREUR lors de npm install & pause & exit /b 1 )

echo.
echo Compilation en cours (electron-builder)...
npm run build
if errorlevel 1 ( echo ERREUR lors de electron-builder & pause & exit /b 1 )

echo.
echo ===========================================
echo  Succes ! Le fichier .exe est dans release\\
echo ===========================================
pause
`;

const readmeExe = (appName: string) => `# ${appName} — Build Windows (.EXE)
Compilé par **Team Fr Compilator**

## Prérequis
- **Node.js** v20+ (https://nodejs.org)

## Instructions
1. Décompressez ce .zip dans un dossier
2. Double-cliquez **build-exe.bat**
3. L'installeur \`.exe\` apparaîtra dans \`release/\`
`;

export async function generateExePackage(app: InstalledAppMetadata): Promise<Blob> {
  const { idbGetAppFiles } = await import('../storage/appExportHelper');
  const files = await idbGetAppFiles(app.id);
  if (files.length === 0) {
    throw new Error("Aucun fichier compilé n'est disponible pour cette application.");
  }

  const zip = new JSZip();
  const root = zip.folder('windows-build')!;

  const appFilesFolder = root.folder('app-files')!;
  for (const f of files) {
    appFilesFolder.file(f.path, new Uint8Array(f.content));
  }

  // Ensure up-to-date runtime Secrets & API proxy script is included
  appFilesFolder.file(
    'tfc-config.js',
    buildRuntimeConfigScript({ apiBaseUrl: app.apiBaseUrl, envVars: app.envVars })
  );

  const electronFolder = root.folder('electron')!;
  electronFolder.file('main.cjs', buildExportedElectronMain(app));

  root.file('package.json', electronPackageJson(app.name, app.id));
  root.file('build-exe.bat', buildBat(app.name));
  root.file('README.md', readmeExe(app.name));

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
