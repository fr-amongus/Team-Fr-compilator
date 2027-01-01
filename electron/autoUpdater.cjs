const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const JSZip = require('jszip');

const DEFAULT_FEED_URL =
  'https://github.com/fr-amongus/Team-Fr-compilator/releases/latest/download/tfc-update.json';
const DEFAULT_RELEASE_PAGE =
  'https://github.com/fr-amongus/Team-Fr-compilator/releases/latest';
const DEFAULT_DOWNLOAD_BASE =
  'https://github.com/fr-amongus/Team-Fr-compilator/releases/latest/download/';

function compareSemver(a, b) {
  const pa = String(a || '0.0.0')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function getLiveRootDir() {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'TeamFrCompilator');
}

function getEffectiveVersionInfo(app) {
  const coreVersion = app.getVersion();
  const liveRoot = getLiveRootDir();
  const liveDist = path.join(liveRoot, 'live-dist');
  const manifestPath = path.join(liveRoot, 'live-manifest.json');

  if (
    app.isPackaged &&
    fs.existsSync(path.join(liveDist, 'index.html')) &&
    fs.existsSync(manifestPath)
  ) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      if (manifest?.version && compareSemver(manifest.version, coreVersion) >= 0) {
        return {
          version: manifest.version,
          coreVersion,
          source: 'live-dist',
        };
      }
    } catch {
      // Fallback cleanly
    }
  }

  return {
    version: coreVersion,
    coreVersion,
    source: app.isPackaged ? 'packaged' : 'dev',
  };
}

function fetchBufferWithProgress(url, { timeoutMs = 4000, onProgress } = {}, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 6) {
      reject(new Error('Trop de redirections réseau.'));
      return;
    }

    const client = url.startsWith('https:') ? https : http;
    const req = client.get(
      url,
      {
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'Team-Fr-Compilator-Updater',
          Accept: '*/*',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const next = new URL(res.headers.location, url).href;
          res.resume();
          fetchBufferWithProgress(next, { timeoutMs, onProgress }, depth + 1).then(
            resolve,
            reject
          );
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode}`);
          err.statusCode = res.statusCode;
          reject(err);
          return;
        }

        const totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let receivedBytes = 0;
        const chunks = [];

        res.on('data', (chunk) => {
          chunks.push(chunk);
          receivedBytes += chunk.length;
          if (onProgress) {
            onProgress(receivedBytes, totalBytes);
          }
        });

        res.on('end', () => {
          resolve(Buffer.concat(chunks));
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Délai réseau dépassé.'));
    });
    req.on('error', reject);
  });
}

async function applyDeltaZip(zipBuffer, remoteManifest) {
  const zip = await JSZip.loadAsync(zipBuffer);
  const liveRoot = getLiveRootDir();
  const stagingDir = path.join(liveRoot, 'live-dist-staging');
  const liveDistDir = path.join(liveRoot, 'live-dist');
  const manifestPath = path.join(liveRoot, 'live-manifest.json');

  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  const entries = [];
  zip.forEach((relPath, entry) => {
    if (!entry.dir) entries.push({ relPath, entry });
  });

  if (entries.length === 0) {
    throw new Error('Archive de mise à jour vide.');
  }

  for (const item of entries) {
    const cleanRel = item.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel === 'live-manifest.json') continue;
    const dest = path.resolve(stagingDir, cleanRel);
    if (!dest.startsWith(path.resolve(stagingDir) + path.sep)) {
      throw new Error('Chemin invalide dans la mise à jour.');
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = await item.entry.async('nodebuffer');
    fs.writeFileSync(dest, data);
  }

  if (!fs.existsSync(path.join(stagingDir, 'index.html'))) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw new Error('index.html manquant dans le paquet de mise à jour.');
  }

  fs.rmSync(liveDistDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  fs.renameSync(stagingDir, liveDistDir);

  const liveManifest = {
    version: remoteManifest.version,
    minCoreVersion: remoteManifest.minCoreVersion || remoteManifest.version,
    builtAt: remoteManifest.builtAt || new Date().toISOString(),
    installedAt: new Date().toISOString(),
    pendingUpdate: false,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(liveManifest, null, 2), 'utf-8');
}

async function checkAndInstallDeltaUpdate(
  app,
  { onStatus = () => {}, downloadIfAvailable = true } = {}
) {
  const versionInfo = getEffectiveVersionInfo(app);
  const currentVersion = versionInfo.version;

  onStatus({
    stage: 'checking',
    currentVersion,
    coreVersion: versionInfo.coreVersion,
    percent: 12,
    message: 'Recherche de mises à jour…',
  });

  let remote;
  try {
    const feedBuf = await fetchBufferWithProgress(DEFAULT_FEED_URL, {
      timeoutMs: 3200,
    });
    remote = JSON.parse(feedBuf.toString('utf-8'));
  } catch (err) {
    const result = {
      stage: 'offline',
      currentVersion,
      coreVersion: versionInfo.coreVersion,
      percent: 100,
      updated: false,
      message:
        err?.statusCode === 404
          ? `Version v${currentVersion} à jour.`
          : 'Démarrage rapide (hors ligne)…',
    };
    onStatus(result);
    return result;
  }

  if (!remote || !remote.version) {
    const result = {
      stage: 'up-to-date',
      currentVersion,
      coreVersion: versionInfo.coreVersion,
      percent: 100,
      updated: false,
      message: `Team Fr Compilator v${currentVersion} est à jour.`,
    };
    onStatus(result);
    return result;
  }

  if (compareSemver(remote.version, currentVersion) <= 0) {
    const result = {
      stage: 'up-to-date',
      currentVersion,
      latestVersion: remote.version,
      coreVersion: versionInfo.coreVersion,
      percent: 100,
      updated: false,
      message: `Team Fr Compilator v${currentVersion} est à jour.`,
    };
    onStatus(result);
    return result;
  }

  if (
    remote.minCoreVersion &&
    compareSemver(remote.minCoreVersion, versionInfo.coreVersion) > 0
  ) {
    const result = {
      stage: 'core-required',
      currentVersion,
      latestVersion: remote.version,
      coreVersion: versionInfo.coreVersion,
      downloadUrl: DEFAULT_RELEASE_PAGE,
      percent: 100,
      updated: false,
      message: `La version v${remote.version} nécessite le nouvel installeur Windows.`,
    };
    onStatus(result);
    return result;
  }

  if (!downloadIfAvailable) {
    const result = {
      stage: 'available',
      currentVersion,
      latestVersion: remote.version,
      coreVersion: versionInfo.coreVersion,
      percent: 25,
      updated: false,
      message: `Mise à jour v${remote.version} disponible.`,
    };
    onStatus(result);
    return result;
  }

  const zipName = remote.distZipName || 'tfc-dist.zip';
  const zipUrl = `${DEFAULT_DOWNLOAD_BASE}${encodeURIComponent(zipName)}`;

  onStatus({
    stage: 'downloading',
    currentVersion,
    latestVersion: remote.version,
    coreVersion: versionInfo.coreVersion,
    percent: 20,
    bytesReceived: 0,
    totalBytes: remote.size || 0,
    message: `Téléchargement de la mise à jour v${remote.version}…`,
  });

  try {
    const zipBuffer = await fetchBufferWithProgress(zipUrl, {
      timeoutMs: 25000,
      onProgress: (received, total) => {
        const expectedTotal = total || remote.size || 0;
        const ratio = expectedTotal > 0 ? Math.min(1, received / expectedTotal) : 0.5;
        const pct = Math.round(20 + ratio * 65);
        onStatus({
          stage: 'downloading',
          currentVersion,
          latestVersion: remote.version,
          coreVersion: versionInfo.coreVersion,
          percent: pct,
          bytesReceived: received,
          totalBytes: expectedTotal,
          message: `Téléchargement v${remote.version}…`,
        });
      },
    });

    if (remote.sha256) {
      const actualSha = crypto.createHash('sha256').update(zipBuffer).digest('hex');
      if (actualSha.toLowerCase() !== String(remote.sha256).toLowerCase()) {
        throw new Error('Empreinte SHA-256 invalide pour la mise à jour.');
      }
    }

    onStatus({
      stage: 'installing',
      currentVersion,
      latestVersion: remote.version,
      coreVersion: versionInfo.coreVersion,
      percent: 90,
      message: `Installation de la version v${remote.version}…`,
    });

    await applyDeltaZip(zipBuffer, remote);

    const result = {
      stage: 'ready-reload',
      currentVersion: remote.version,
      latestVersion: remote.version,
      coreVersion: versionInfo.coreVersion,
      percent: 100,
      updated: true,
      message: `Mise à jour v${remote.version} installée !`,
    };
    onStatus(result);
    return result;
  } catch (err) {
    const result = {
      stage: 'error',
      currentVersion,
      latestVersion: remote.version,
      coreVersion: versionInfo.coreVersion,
      percent: 100,
      updated: false,
      message: `Mise à jour ignorée (${err instanceof Error ? err.message : String(err)}).`,
    };
    onStatus(result);
    return result;
  }
}

module.exports = {
  compareSemver,
  getLiveRootDir,
  getEffectiveVersionInfo,
  checkAndInstallDeltaUpdate,
};
