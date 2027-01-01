const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const http = require('http');
const { spawn, execFile } = require('child_process');

const DEFAULT_LATEST_VERSIONS = {
  nodejs: '22.x LTS',
  electron: '45.7.0',
  'electron-builder': '26.18.0',
  'png-to-ico': '3.0.2',
  '@capacitor/core': '9.2.0',
  '@capacitor/cli': '9.2.0',
  '@capacitor/android': '9.2.0',
  javaJdk: '21',
  androidSdk: 'API 35 (Build-Tools 35.0.0)',
};

const ANDROID_CMDLINE_TOOLS_URL =
  'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip';

function getCacheRoot() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dir = path.join(localAppData, 'TeamFrCompilator');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getBuildCacheDir() {
  const dir = path.join(getCacheRoot(), 'build-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getExportsDir() {
  const docs = path.join(os.homedir(), 'Documents', 'Team Fr Compilator Exports');
  fs.mkdirSync(docs, { recursive: true });
  return docs;
}

function sanitizeSlug(name) {
  return (
    String(name || 'app')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'tfc-app'
  );
}

function sanitizeFileName(name) {
  return (
    String(name || 'App')
      .replace(/[<>:"/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'TeamFrApp'
  );
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    const useCmdWrapper = Boolean(options.shell) && process.platform === 'win32';
    let spawnCmd = command;
    let spawnArgs = args;
    let spawnOpts = {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      shell: false,
      windowsHide: true,
    };

    if (useCmdWrapper) {
      const quoteArg = (a) => (/[\s"&|<>^()]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a));
      const cmdLine = `${quoteArg(command)} ${args.map(quoteArg).join(' ')}`.trim();
      spawnCmd = 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', `"${cmdLine}"`];
      spawnOpts.windowsVerbatimArguments = true;
    }

    const child = spawn(spawnCmd, spawnArgs, spawnOpts);

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (options.onLog) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) options.onLog(line.trim());
        }
      }
    });

    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (options.onLog) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) options.onLog(line.trim());
        }
      }
    });

    if (options.stdinInput) {
      try {
        child.stdin?.write(options.stdinInput);
        child.stdin?.end();
      } catch {
        // Ignore stdin errors
      }
    }

    child.on('error', (err) => {
      resolve({ code: 1, stdout, stderr: `${stderr}\n${err.message}` });
    });

    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function execQuick(cmd, args = [], timeout = 4000) {
  return new Promise((resolve) => {
    const useCmd = process.platform === 'win32';
    const bin = useCmd ? 'cmd.exe' : cmd;
    const finalArgs = useCmd ? ['/c', cmd, ...args] : args;
    execFile(bin, finalArgs, { timeout, windowsHide: true, shell: false }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      });
    });
  });
}

function fetchNpmLatestVersion(pkgName) {
  return new Promise((resolve) => {
    const url = `https://registry.npmjs.org/${encodeURIComponent(pkgName)}/latest`;
    const req = https.get(url, { timeout: 2500 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(DEFAULT_LATEST_VERSIONS[pkgName] || null);
        return;
      }
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed.version || DEFAULT_LATEST_VERSIONS[pkgName] || null);
        } catch {
          resolve(DEFAULT_LATEST_VERSIONS[pkgName] || null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(DEFAULT_LATEST_VERSIONS[pkgName] || null);
    });
    req.on('error', () => {
      resolve(DEFAULT_LATEST_VERSIONS[pkgName] || null);
    });
  });
}

async function getLatestVersions() {
  const [electronVer, builderVer, capCliVer, capAndroidVer] = await Promise.all([
    fetchNpmLatestVersion('electron'),
    fetchNpmLatestVersion('electron-builder'),
    fetchNpmLatestVersion('@capacitor/cli'),
    fetchNpmLatestVersion('@capacitor/android'),
  ]);
  return {
    ...DEFAULT_LATEST_VERSIONS,
    electron: electronVer || DEFAULT_LATEST_VERSIONS.electron,
    'electron-builder': builderVer || DEFAULT_LATEST_VERSIONS['electron-builder'],
    '@capacitor/cli': capCliVer || DEFAULT_LATEST_VERSIONS['@capacitor/cli'],
    '@capacitor/android': capAndroidVer || DEFAULT_LATEST_VERSIONS['@capacitor/android'],
  };
}

function readInstalledPkgVersion(pkgName, projectRoot) {
  const candidates = [
    path.join(getBuildCacheDir(), 'node_modules', pkgName, 'package.json'),
    projectRoot ? path.join(projectRoot, 'node_modules', pkgName, 'package.json') : '',
  ].filter(Boolean);

  for (const pkgPath of candidates) {
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        const pkgDir = path.dirname(pkgPath);
        const nodeModulesDir = pkgName.startsWith('@')
          ? path.dirname(path.dirname(pkgDir))
          : path.dirname(pkgDir);
        return { version: parsed.version, dir: path.dirname(nodeModulesDir) };
      } catch {
        // Continue
      }
    }
  }
  return null;
}

function findAndroidSdk() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(localAppData, 'Android', 'Sdk'),
  ].filter(Boolean);

  for (const sdkPath of candidates) {
    if (!fs.existsSync(sdkPath)) continue;
    const platformsDir = path.join(sdkPath, 'platforms');
    const buildToolsDir = path.join(sdkPath, 'build-tools');
    const hasPlatform =
      fs.existsSync(platformsDir) && fs.readdirSync(platformsDir).length > 0;
    const hasBuildTools =
      fs.existsSync(buildToolsDir) && fs.readdirSync(buildToolsDir).length > 0;
    const cmdlineSdk = path.join(sdkPath, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat');
    if (hasPlatform && hasBuildTools) {
      return {
        found: true,
        sdkPath,
        platforms: fs.readdirSync(platformsDir),
        buildTools: fs.readdirSync(buildToolsDir),
        hasSdkManager: fs.existsSync(cmdlineSdk),
      };
    }
  }
  return {
    found: false,
    sdkPath: path.join(localAppData, 'Android', 'Sdk'),
    platforms: [],
    buildTools: [],
    hasSdkManager: false,
  };
}

function findJavaHome() {
  if (process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, 'bin', 'javac.exe'))) {
    return process.env.JAVA_HOME;
  }
  const searchRoots = [
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Microsoft',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Android\\Android Studio\\jbr',
  ];
  for (const root of searchRoots) {
    if (!fs.existsSync(root)) continue;
    if (fs.existsSync(path.join(root, 'bin', 'javac.exe'))) return root;
    try {
      for (const sub of fs.readdirSync(root)) {
        const candidate = path.join(root, sub);
        if (fs.existsSync(path.join(candidate, 'bin', 'javac.exe'))) return candidate;
      }
    } catch {}
  }
  return null;
}

async function checkToolchain(target, projectRoot) {
  const latest = await getLatestVersions();
  const items = [];

  const nodeRes = await execQuick('node', ['-v']);
  const nodeOk = nodeRes.ok && /^v\d+/.test(nodeRes.stdout);
  const nodeMajor = nodeOk ? parseInt(nodeRes.stdout.slice(1).split('.')[0], 10) : 0;

  items.push({
    id: 'nodejs',
    name: 'Node.js + npm',
    status: nodeOk && nodeMajor >= 18 ? 'installed' : 'missing',
    installedVersion: nodeOk ? nodeRes.stdout : null,
    latestVersion: latest.nodejs,
    canAutoInstall: true,
    description:
      nodeOk && nodeMajor >= 18
        ? 'Prêt pour piloter les compilateurs.'
        : 'Requis (v18+). Peut être installé automatiquement via winget.',
  });

  if (target === 'exe') {
    const elec = readInstalledPkgVersion('electron', projectRoot);
    const builder = readInstalledPkgVersion('electron-builder', projectRoot);
    const exeReady = Boolean(elec && builder);

    items.push({
      id: 'electron-builder',
      name: 'Electron + electron-builder',
      status: exeReady ? 'installed' : 'missing',
      installedVersion: exeReady ? `${elec.version} / ${builder.version}` : null,
      latestVersion: `${latest.electron} / ${latest['electron-builder']}`,
      canAutoInstall: nodeOk,
      description: exeReady
        ? 'Moteur de génération .EXE autonome disponible.'
        : 'Pack d’empaquetage Windows manquant (installable en 1 clic dans le cache local).',
    });
  } else {
    const javacRes = await execQuick('javac', ['-version']);
    const javacLine = javacRes.stdout || javacRes.stderr;
    const jdkMatch = javacLine.match(/(\d+)\.\d+/);
    const jdkMajor = jdkMatch ? parseInt(jdkMatch[1], 10) : 0;
    const jdkOk = javacRes.ok && jdkMajor >= 17;

    items.push({
      id: 'java-jdk',
      name: 'Java JDK (17+)',
      status: jdkOk ? 'installed' : 'missing',
      installedVersion: jdkMatch ? `JDK ${jdkMatch[0]}` : null,
      latestVersion: `JDK ${latest.javaJdk}`,
      canAutoInstall: true,
      description: jdkOk
        ? 'Compilateur Java prêt pour Gradle Android.'
        : 'JDK 17+ requis pour compiler un APK (installable automatiquement via winget).',
    });

    const sdk = findAndroidSdk();
    items.push({
      id: 'android-sdk',
      name: 'Android SDK (Platform + Build-Tools)',
      status: sdk.found ? 'installed' : 'missing',
      installedVersion: sdk.found ? `${sdk.platforms[0]} / ${sdk.buildTools[0]}` : null,
      latestVersion: latest.androidSdk,
      canAutoInstall: true,
      description: sdk.found
        ? `SDK détecté (${sdk.sdkPath}).`
        : 'SDK Android absent. Peut être téléchargé et configuré automatiquement (Google Command-Line Tools).',
    });

    const capCli = readInstalledPkgVersion('@capacitor/cli', projectRoot);
    const capAnd = readInstalledPkgVersion('@capacitor/android', projectRoot);
    const capReady = Boolean(capCli && capAnd);

    items.push({
      id: 'capacitor',
      name: 'Capacitor Android',
      status: capReady ? 'installed' : 'missing',
      installedVersion: capReady ? capAnd.version : null,
      latestVersion: latest['@capacitor/android'],
      canAutoInstall: nodeOk,
      description: capReady
        ? 'Bridge Android prêt.'
        : 'Outils Capacitor Android manquants (installables en 1 clic).',
    });
  }

  const missingTools = items.filter((t) => t.status !== 'installed');
  return {
    target,
    allReady: missingTools.length === 0,
    tools: items,
    missingTools,
    exportsDir: getExportsDir(),
    latestVersions: latest,
  };
}

function downloadFile(url, destPath, onLog) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    const getUrl = (currentUrl) => {
      const client = currentUrl.startsWith('https:') ? https : http;
      client
        .get(currentUrl, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            getUrl(res.headers.location);
            return;
          }
          if (res.statusCode !== 200) {
            file.close();
            reject(new Error(`Échec téléchargement (${res.statusCode}) : ${currentUrl}`));
            return;
          }
          const total = parseInt(res.headers['content-length'] || '0', 10);
          let received = 0;
          let lastPct = -1;
          res.on('data', (chunk) => {
            received += chunk.length;
            if (total > 0 && onLog) {
              const pct = Math.floor((received / total) * 100);
              if (pct >= lastPct + 15) {
                lastPct = pct;
                onLog(`Téléchargement Android SDK : ${pct}% (${(received / 1048576).toFixed(1)} Mo)`);
              }
            }
          });
          res.pipe(file);
          file.on('finish', () => {
            file.close();
            resolve();
          });
        })
        .on('error', (err) => {
          file.close();
          reject(err);
        });
    };
    getUrl(url);
  });
}

async function ensureBuildCachePackages(pkgs, onLog) {
  const cacheDir = getBuildCacheDir();
  const pkgJsonPath = path.join(cacheDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    fs.writeFileSync(
      pkgJsonPath,
      JSON.stringify({ name: 'tfc-build-cache', version: '1.0.0', private: true }, null, 2),
      'utf-8'
    );
  }
  onLog(`Installation dans le cache local : ${pkgs.join(', ')}…`);
  const res = await runProcess(
    'npm',
    ['install', '--no-audit', '--no-fund', ...pkgs],
    { cwd: cacheDir, shell: true, onLog }
  );
  if (res.code !== 0) {
    throw new Error(`Échec npm install (${pkgs.join(', ')}) : ${res.stderr || res.stdout}`);
  }
}

async function installMissingTools(target, projectRoot, onLog = () => {}) {
  const check = await checkToolchain(target, projectRoot);
  if (check.allReady) {
    onLog('Tous les outils requis sont déjà installés.');
    return check;
  }

  for (const tool of check.missingTools) {
    if (tool.id === 'nodejs') {
      onLog('Installation automatique de Node.js LTS via winget…');
      const r = await runProcess(
        'winget',
        ['install', '-e', '--id', 'OpenJS.NodeJS.LTS', '--accept-package-agreements', '--accept-source-agreements'],
        { shell: true, onLog }
      );
      if (r.code !== 0) {
        throw new Error('Impossible d’installer Node.js automatiquement. Installez Node.js LTS depuis https://nodejs.org');
      }
    }

    if (tool.id === 'electron-builder') {
      await ensureBuildCachePackages(
        ['electron@latest', 'electron-builder@latest', 'png-to-ico@latest'],
        onLog
      );
    }

    if (tool.id === 'java-jdk') {
      onLog('Installation automatique de Microsoft OpenJDK 21 via winget…');
      const r = await runProcess(
        'winget',
        ['install', '-e', '--id', 'Microsoft.OpenJDK.21', '--accept-package-agreements', '--accept-source-agreements'],
        { shell: true, onLog }
      );
      if (r.code !== 0) {
        throw new Error('Impossible d’installer JDK 21 via winget. Installez Microsoft OpenJDK 17/21.');
      }
    }

    if (tool.id === 'android-sdk') {
      const sdk = findAndroidSdk();
      const sdkDir = sdk.sdkPath;
      const cmdRoot = path.join(sdkDir, 'cmdline-tools');
      const latestDir = path.join(cmdRoot, 'latest');
      fs.mkdirSync(cmdRoot, { recursive: true });

      const zipPath = path.join(getCacheRoot(), 'android-cmdline-tools.zip');
      onLog('Téléchargement des Android Command-Line Tools officiels (Google)…');
      await downloadFile(ANDROID_CMDLINE_TOOLS_URL, zipPath, onLog);

      onLog('Extraction des outils Android SDK…');
      const tempExtract = path.join(getCacheRoot(), 'cmdline-extract');
      fs.rmSync(tempExtract, { recursive: true, force: true });
      const unzipRes = await runProcess(
        'powershell',
        ['-NoProfile', '-Command', `Expand-Archive -Path "${zipPath}" -DestinationPath "${tempExtract}" -Force`],
        { onLog }
      );
      if (unzipRes.code !== 0) {
        throw new Error('Échec extraction Android Command-Line Tools.');
      }

      const extractedSub = path.join(tempExtract, 'cmdline-tools');
      fs.rmSync(latestDir, { recursive: true, force: true });
      fs.renameSync(fs.existsSync(extractedSub) ? extractedSub : tempExtract, latestDir);

      const sdkManager = path.join(latestDir, 'bin', 'sdkmanager.bat');
      const javaHome = findJavaHome();
      const envExtra = {
        ANDROID_HOME: sdkDir,
        ANDROID_SDK_ROOT: sdkDir,
        ...(javaHome ? { JAVA_HOME: javaHome } : {}),
      };

      onLog('Acceptation des licences Android SDK…');
      await runProcess(sdkManager, [`--sdk_root=${sdkDir}`, '--licenses'], {
        shell: true,
        env: envExtra,
        stdinInput: 'y\n'.repeat(25),
        onLog,
      });

      onLog('Installation de platform-tools, Android 35 et build-tools 35.0.0…');
      const installSdkRes = await runProcess(
        sdkManager,
        [`--sdk_root=${sdkDir}`, 'platform-tools', 'platforms;android-35', 'build-tools;35.0.0'],
        { shell: true, env: envExtra, onLog }
      );
      if (installSdkRes.code !== 0) {
        throw new Error('Échec installation des composants Android SDK.');
      }
    }

    if (tool.id === 'capacitor') {
      await ensureBuildCachePackages(
        ['@capacitor/core@latest', '@capacitor/cli@latest', '@capacitor/android@latest'],
        onLog
      );
    }
  }

  return checkToolchain(target, projectRoot);
}

function buildStandaloneElectronMain(appMeta) {
  const safeName = JSON.stringify(appMeta.name);
  const safeExternalUrl = JSON.stringify(appMeta.externalUrl || '');
  const safeApiBase = JSON.stringify(appMeta.apiBaseUrl || '');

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
  '.htm': 'text/html; charset=utf-8',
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
  return pathname.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/auth/') || pathname.startsWith('/trpc/');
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
    resHeaders['access-control-allow-origin'] = req.headers.origin || '*';
    resHeaders['access-control-allow-credentials'] = 'true';
    res.writeHead(proxyRes.statusCode || 200, resHeaders);
    proxyRes.pipe(res);
  });
  req.on('error', (err) => {
    if (!proxyReq.destroyed) proxyReq.destroy(err);
  });
  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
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
          if (fs.existsSync(idx)) {
            target = idx;
          } else {
            const hasExt = /\\.[a-z0-9]{1,8}$/i.test(path.posix.basename(rel));
            if (!hasExt) {
              target = path.join(APP_DIR, 'index.html');
            } else {
              res.writeHead(404);
              res.end('File not found');
              return;
            }
          }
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

function linkOrCopyNodeModules(targetProjectDir, sourceNodeModulesDir) {
  const targetNodeModules = path.join(targetProjectDir, 'node_modules');
  if (fs.existsSync(targetNodeModules)) return;
  try {
    fs.symlinkSync(sourceNodeModulesDir, targetNodeModules, 'junction');
  } catch {
    fs.cpSync(sourceNodeModulesDir, targetNodeModules, { recursive: true });
  }
}

function fetchRemoteBuffer(url, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 6) {
      reject(new Error(`Trop de redirections : ${url}`));
      return;
    }
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(
      url,
      {
        timeout: 12000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, url).href;
          res.resume();
          fetchRemoteBuffer(nextUrl, depth + 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} pour ${url}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ buffer: Buffer.concat(chunks), finalUrl: url, contentType: String(res.headers['content-type'] || '') }));
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout pour ${url}`));
    });
    req.on('error', reject);
  });
}

function collectWebFiles(dir, predicate, out = []) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (item.name === 'tfc-vendor') continue;
      collectWebFiles(full, predicate, out);
    } else if (item.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

async function bundleOfflineEsmShDeps(webDir, onLog = () => {}) {
  const htmlFiles = collectWebFiles(webDir, (p) => /\.html?$/i.test(p));
  if (htmlFiles.length === 0) return;

  const jsFiles = collectWebFiles(webDir, (p) => /\.(js|mjs)$/i.test(p));
  const localJsCombined = jsFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');

  const esmDir = path.join(webDir, 'tfc-vendor', 'esm');
  const urlToLocalFile = new Map();
  const pendingUrls = new Map();
  let seq = 0;

  const isCacheableEsmUrl = (u) => u.startsWith('https://esm.sh/');

  const cacheModuleRecursive = async (rawUrl) => {
    if (urlToLocalFile.has(rawUrl)) return urlToLocalFile.get(rawUrl);
    if (pendingUrls.has(rawUrl)) return pendingUrls.get(rawUrl);
    if (seq >= 300) throw new Error('Limite de cache offline atteinte (300 modules).');

    const promise = (async () => {
      const { buffer, finalUrl, contentType } = await fetchRemoteBuffer(rawUrl);
      if (urlToLocalFile.has(rawUrl)) return urlToLocalFile.get(rawUrl);

      const isCss = contentType.includes('text/css') || /\.css(\?|$)/i.test(finalUrl);
      const fileName = `m${seq++}${isCss ? '.css' : '.mjs'}`;
      urlToLocalFile.set(rawUrl, fileName);
      if (finalUrl !== rawUrl && !urlToLocalFile.has(finalUrl)) {
        urlToLocalFile.set(finalUrl, fileName);
      }

      fs.mkdirSync(esmDir, { recursive: true });
      if (isCss) {
        fs.writeFileSync(path.join(esmDir, fileName), buffer);
        return fileName;
      }

      let code = buffer.toString('utf-8').replace(/\/\/# sourceMappingURL=.*$/gm, '');
      const specRefs = [];
      const collectSpec = (spec) => {
        if (
          spec.startsWith('/') ||
          spec.startsWith('./') ||
          spec.startsWith('../') ||
          spec.startsWith('https://esm.sh/')
        ) {
          specRefs.push(spec);
        }
      };

      const esmFromRegex = /((?:import|export)\s+[\s\S]*?\sfrom\s*["'])([^"']+)(["'])/g;
      const esmSideRegex = /(import\s*["'])([^"']+)(["'])/g;
      const dynImportRegex = /(import\s*\(\s*["'])([^"']+)(["']\s*\))/g;

      let m;
      while ((m = esmFromRegex.exec(code)) !== null) collectSpec(m[2]);
      while ((m = esmSideRegex.exec(code)) !== null) collectSpec(m[2]);
      while ((m = dynImportRegex.exec(code)) !== null) collectSpec(m[2]);

      const resolvedChildMap = new Map();
      for (const spec of new Set(specRefs)) {
        try {
          const absUrl = new URL(spec, finalUrl).href;
          if (!isCacheableEsmUrl(absUrl)) continue;
          const childFile = await cacheModuleRecursive(absUrl);
          resolvedChildMap.set(spec, `./${childFile}`);
        } catch {
          // Leave fallback external URL if single child fails
        }
      }

      const replaceSpec = (full, prefix, spec, suffix) => {
        const local = resolvedChildMap.get(spec);
        return local ? `${prefix}${local}${suffix}` : full;
      };
      code = code
        .replace(esmFromRegex, replaceSpec)
        .replace(esmSideRegex, replaceSpec)
        .replace(dynImportRegex, replaceSpec);

      fs.writeFileSync(path.join(esmDir, fileName), code, 'utf-8');
      return fileName;
    })();

    pendingUrls.set(rawUrl, promise);
    try {
      return await promise;
    } finally {
      pendingUrls.delete(rawUrl);
    }
  };

  let tailwindCached = false;
  let cachedImportCount = 0;

  for (const htmlPath of htmlFiles) {
    let html = fs.readFileSync(htmlPath, 'utf-8');
    let changed = false;
    const relDir = path.dirname(path.relative(webDir, htmlPath)).replace(/\\/g, '/');
    const depth = relDir === '.' || relDir === '' ? 0 : relDir.split('/').length;
    const toRootPrefix = depth > 0 ? '../'.repeat(depth) : './';

    // 1. Cache <script type="importmap">
    const importMapRegex = /<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/gi;
    const matches = Array.from(html.matchAll(importMapRegex));
    for (const match of matches) {
      try {
        const parsed = JSON.parse(match[1]);
        if (!parsed || typeof parsed.imports !== 'object') continue;
        const nextImports = { ...parsed.imports };

        // Also resolve statically used subpaths matching trailing-slash prefix mappings
        for (const [key, val] of Object.entries(parsed.imports)) {
          if (key.endsWith('/') && typeof val === 'string' && isCacheableEsmUrl(val)) {
            const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const subRegex = new RegExp(`["'](${escaped}[a-zA-Z0-9_./-]+)["']`, 'g');
            let subMatch;
            while ((subMatch = subRegex.exec(localJsCombined)) !== null) {
              const fullPkg = subMatch[1];
              if (!nextImports[fullPkg]) {
                nextImports[fullPkg] = val + fullPkg.slice(key.length);
              }
            }
          }
        }

        for (const [pkgKey, targetUrl] of Object.entries(nextImports)) {
          if (pkgKey.endsWith('/') || typeof targetUrl !== 'string' || !isCacheableEsmUrl(targetUrl)) {
            continue;
          }
          try {
            const localFile = await cacheModuleRecursive(targetUrl);
            nextImports[pkgKey] = `${toRootPrefix}tfc-vendor/esm/${localFile}`;
            cachedImportCount++;
          } catch (err) {
            onLog(`Avertissement cache offline (${pkgKey}) : ${err.message}`);
          }
        }

        const rebuiltTag = `<script type="importmap">${JSON.stringify({ imports: nextImports })}</script>`;
        html = html.replace(match[0], rebuiltTag);
        changed = true;
      } catch {
        // Ignore malformed importmap
      }
    }

    // 2. Cache esm.sh external CSS stylesheets
    const cssRegex = /<link\b[^>]*href=["'](https:\/\/esm\.sh\/[^"']+)["'][^>]*>/gi;
    for (const m of Array.from(html.matchAll(cssRegex))) {
      try {
        const localFile = await cacheModuleRecursive(m[1]);
        html = html.replace(m[1], `${toRootPrefix}tfc-vendor/esm/${localFile}`);
        changed = true;
      } catch {
        // Non-fatal
      }
    }

    // 3. Cache Tailwind browser runtime if referenced
    const twUrl = 'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4';
    if (html.includes(twUrl)) {
      const twDest = path.join(webDir, 'tfc-vendor', 'tailwind-browser.js');
      if (!tailwindCached) {
        try {
          const { buffer } = await fetchRemoteBuffer(twUrl);
          fs.mkdirSync(path.dirname(twDest), { recursive: true });
          fs.writeFileSync(twDest, buffer);
          tailwindCached = true;
        } catch (err) {
          onLog(`Avertissement cache Tailwind offline : ${err.message}`);
        }
      }
      if (tailwindCached && fs.existsSync(twDest)) {
        html = html.split(twUrl).join(`${toRootPrefix}tfc-vendor/tailwind-browser.js`);
        changed = true;
      }
    }

    if (changed) {
      fs.writeFileSync(htmlPath, html, 'utf-8');
    }
  }

  if (urlToLocalFile.size > 0 || tailwindCached) {
    onLog(
      `Cache hors ligne prêt : ${urlToLocalFile.size} module(s) esm.sh${tailwindCached ? ' + Tailwind' : ''} embarqué(s) (${cachedImportCount} entrée(s) importmap).`
    );
  }
}

async function prepareIconIco(appMeta, destIcoPath, projectRoot, toolRoot) {
  const dataUrl = String(appMeta.iconDataUrl || '');
  if (dataUrl.startsWith('data:image/png;base64,')) {
    try {
      const pngBuf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
      const pngToIcoMod = require(path.join(toolRoot, 'node_modules', 'png-to-ico'));
      const pngToIco = pngToIcoMod.default || pngToIcoMod;
      const icoBuf = await pngToIco(pngBuf);
      fs.writeFileSync(destIcoPath, icoBuf);
      return true;
    } catch {
      // Fallback below
    }
  }
  const fallbackIco = path.join(__dirname, '..', 'build-resources', 'icon.ico');
  if (fs.existsSync(fallbackIco)) {
    fs.writeFileSync(destIcoPath, fs.readFileSync(fallbackIco));
    return true;
  }
  return false;
}

async function buildExe({ appMeta, files, configScriptText, projectRoot, onLog = () => {} }) {
  onLog(`Démarrage de la compilation .EXE pour "${appMeta.name}"…`);
  let check = await checkToolchain('exe', projectRoot);

  if (!check.allReady) {
    onLog('Outils manquants détectés — installation automatique en cours…');
    check = await installMissingTools('exe', projectRoot, onLog);
    if (!check.allReady) {
      throw new Error('Les outils requis pour compiler en .EXE ne sont pas prêts.');
    }
  }

  const elecInfo = readInstalledPkgVersion('electron', projectRoot);
  const builderInfo = readInstalledPkgVersion('electron-builder', projectRoot);
  const toolRoot = elecInfo?.dir || getBuildCacheDir();

  const slug = sanitizeSlug(appMeta.name);
  const safeFileBase = sanitizeFileName(appMeta.name);
  const stageDir = path.join(getCacheRoot(), 'builds', `${slug}-exe`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stageDir, 'app-files'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'electron'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'build-resources'), { recursive: true });

  onLog(`Copie de ${files.length} fichier(s) de l'application…`);
  for (const file of files) {
    const cleanRel = String(file.path).replace(/\\/g, '/').replace(/^\/+/, '');
    const dest = path.join(stageDir, 'app-files', cleanRel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(file.base64, 'base64'));
  }
  if (configScriptText) {
    fs.writeFileSync(path.join(stageDir, 'app-files', 'tfc-config.js'), configScriptText, 'utf-8');
  }

  if (!appMeta.externalUrl) {
    await bundleOfflineEsmShDeps(path.join(stageDir, 'app-files'), onLog);
  }

  fs.writeFileSync(
    path.join(stageDir, 'electron', 'main.cjs'),
    buildStandaloneElectronMain(appMeta),
    'utf-8'
  );

  const iconPath = path.join(stageDir, 'build-resources', 'icon.ico');
  const hasIcon = await prepareIconIco(appMeta, iconPath, projectRoot, toolRoot);

  const pkg = {
    name: `tfc-${slug}`,
    version: '1.0.0',
    description: `${appMeta.name} — compilé par Team Fr Compilator`,
    main: 'electron/main.cjs',
    build: {
      appId: `com.teamfr.${slug.replace(/[^a-z0-9]/g, '').slice(0, 20) || 'app'}`,
      productName: safeFileBase,
      directories: { output: 'out' },
      files: ['electron/**/*', 'app-files/**/*'],
      win: {
        target: [{ target: 'portable', arch: ['x64'] }],
        ...(hasIcon ? { icon: 'build-resources/icon.ico' } : {}),
      },
      portable: {
        artifactName: `${safeFileBase}.exe`,
      },
    },
    devDependencies: {
      electron: elecInfo.version,
      'electron-builder': builderInfo.version,
    },
  };
  fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf-8');
  linkOrCopyNodeModules(stageDir, path.join(toolRoot, 'node_modules'));

  const builderCli = path.join(toolRoot, 'node_modules', 'electron-builder', 'cli.js');
  const builderCmd = path.join(toolRoot, 'node_modules', '.bin', 'electron-builder.cmd');
  onLog(`Empaquetage portable .EXE (Electron ${elecInfo.version}, electron-builder ${builderInfo.version})…`);
  const res = fs.existsSync(builderCli)
    ? await runProcess('node', [builderCli, '--win', 'portable', '--x64'], { cwd: stageDir, onLog })
    : await runProcess(builderCmd, ['--win', 'portable', '--x64'], { cwd: stageDir, shell: true, onLog });

  if (res.code !== 0) {
    throw new Error(`Échec electron-builder : ${res.stderr || res.stdout}`);
  }

  const builtExe = path.join(stageDir, 'out', `${safeFileBase}.exe`);
  if (!fs.existsSync(builtExe)) {
    throw new Error(`Fichier .exe généré introuvable dans ${path.join(stageDir, 'out')}`);
  }

  const exportsDir = getExportsDir();
  const finalExePath = path.join(exportsDir, `${safeFileBase}.exe`);
  fs.copyFileSync(builtExe, finalExePath);

  // Clean up temporary stage directory so no strange leftover files appear
  fs.rmSync(stageDir, { recursive: true, force: true });

  const stat = fs.statSync(finalExePath);
  onLog(`Succès ! Fichier créé : ${finalExePath}`);
  return {
    ok: true,
    outputPath: finalExePath,
    exportsDir,
    fileName: `${safeFileBase}.exe`,
    size: stat.size,
  };
}

async function buildApk({ appMeta, files, configScriptText, projectRoot, onLog = () => {} }) {
  onLog(`Démarrage de la compilation .APK pour "${appMeta.name}"…`);
  let check = await checkToolchain('apk', projectRoot);

  if (!check.allReady) {
    onLog('Outils manquants détectés — installation automatique en cours…');
    check = await installMissingTools('apk', projectRoot, onLog);
    if (!check.allReady) {
      throw new Error('Les outils requis pour compiler en .APK ne sont pas prêts.');
    }
  }

  const capInfo = readInstalledPkgVersion('@capacitor/android', projectRoot);
  const toolRoot = capInfo?.dir || getBuildCacheDir();
  const sdk = findAndroidSdk();
  const javaHome = findJavaHome();

  const slug = sanitizeSlug(appMeta.name);
  const safeFileBase = sanitizeFileName(appMeta.name);
  const stageDir = path.join(getCacheRoot(), 'builds', `${slug}-apk`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stageDir, 'www'), { recursive: true });

  onLog(`Copie de ${files.length} fichier(s) web…`);
  for (const file of files) {
    const cleanRel = String(file.path).replace(/\\/g, '/').replace(/^\/+/, '');
    const dest = path.join(stageDir, 'www', cleanRel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(file.base64, 'base64'));
  }
  if (configScriptText) {
    fs.writeFileSync(path.join(stageDir, 'www', 'tfc-config.js'), configScriptText, 'utf-8');
  }

  if (!appMeta.externalUrl) {
    await bundleOfflineEsmShDeps(path.join(stageDir, 'www'), onLog);
  }

  fs.writeFileSync(
    path.join(stageDir, 'package.json'),
    JSON.stringify(
      {
        name: `tfc-${slug}`,
        version: '1.0.0',
        private: true,
        dependencies: { '@capacitor/core': capInfo.version },
        devDependencies: { '@capacitor/cli': capInfo.version, '@capacitor/android': capInfo.version },
      },
      null,
      2
    ),
    'utf-8'
  );

  fs.writeFileSync(
    path.join(stageDir, 'capacitor.config.json'),
    JSON.stringify(
      {
        appId: `com.teamfr.${slug.replace(/[^a-z0-9]/g, '').slice(0, 20) || 'app'}`,
        appName: appMeta.name,
        webDir: 'www',
        server: appMeta.externalUrl
          ? { url: appMeta.externalUrl, cleartext: false }
          : { androidScheme: 'https' },
      },
      null,
      2
    ),
    'utf-8'
  );

  linkOrCopyNodeModules(stageDir, path.join(toolRoot, 'node_modules'));

  const envExtra = {
    ANDROID_HOME: sdk.sdkPath,
    ANDROID_SDK_ROOT: sdk.sdkPath,
    ...(javaHome ? { JAVA_HOME: javaHome } : {}),
  };

  const capCli = path.join(toolRoot, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
  const capBin = path.join(toolRoot, 'node_modules', '.bin', 'cap.cmd');
  const runCap = (capArgs) =>
    fs.existsSync(capCli)
      ? runProcess('node', [capCli, ...capArgs], { cwd: stageDir, env: envExtra, onLog })
      : runProcess(capBin, capArgs, { cwd: stageDir, shell: true, env: envExtra, onLog });

  onLog(`Création du projet Android (Capacitor ${capInfo.version})…`);
  const addRes = await runCap(['add', 'android']);
  if (addRes.code !== 0) {
    throw new Error(`Échec cap add android : ${addRes.stderr || addRes.stdout}`);
  }

  // Apply custom PNG icon to Android mipmap folders if available
  const iconDataUrl = String(appMeta.iconDataUrl || '');
  if (iconDataUrl.startsWith('data:image/png;base64,')) {
    try {
      const pngBuf = Buffer.from(iconDataUrl.slice('data:image/png;base64,'.length), 'base64');
      const resDir = path.join(stageDir, 'android', 'app', 'src', 'main', 'res');
      for (const density of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
        const mipDir = path.join(resDir, density);
        if (!fs.existsSync(mipDir)) continue;
        for (const iconFile of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
          const iconTarget = path.join(mipDir, iconFile);
          if (fs.existsSync(iconTarget)) {
            fs.writeFileSync(iconTarget, pngBuf);
          }
        }
      }
      onLog('Icône personnalisée appliquée au projet Android.');
    } catch {
      // Non-fatal: keep default Capacitor launcher icon
    }
  }

  onLog('Synchronisation des fichiers web avec Android…');
  const syncRes = await runCap(['sync', 'android']);
  if (syncRes.code !== 0) {
    throw new Error(`Échec cap sync android : ${syncRes.stderr || syncRes.stdout}`);
  }

  onLog('Compilation Gradle → APK…');
  const gradlew = path.join(stageDir, 'android', 'gradlew.bat');
  const gradleRes = await runProcess(gradlew, ['assembleDebug'], {
    cwd: path.join(stageDir, 'android'),
    shell: true,
    env: envExtra,
    onLog,
  });
  if (gradleRes.code !== 0) {
    throw new Error(`Échec Gradle : ${gradleRes.stderr || gradleRes.stdout}`);
  }

  const builtApk = path.join(
    stageDir,
    'android',
    'app',
    'build',
    'outputs',
    'apk',
    'debug',
    'app-debug.apk'
  );
  if (!fs.existsSync(builtApk)) {
    throw new Error('APK généré introuvable après compilation Gradle.');
  }

  const exportsDir = getExportsDir();
  const finalApkPath = path.join(exportsDir, `${safeFileBase}.apk`);
  fs.copyFileSync(builtApk, finalApkPath);
  fs.rmSync(stageDir, { recursive: true, force: true });

  const stat = fs.statSync(finalApkPath);
  onLog(`Succès ! APK créé : ${finalApkPath}`);
  return {
    ok: true,
    outputPath: finalApkPath,
    exportsDir,
    fileName: `${safeFileBase}.apk`,
    size: stat.size,
  };
}

module.exports = {
  checkToolchain,
  installMissingTools,
  buildExe,
  buildApk,
  getExportsDir,
};
