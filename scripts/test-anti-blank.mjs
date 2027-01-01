import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { _electron as electron } from 'playwright-core';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const LOGS_DIR = path.join(ROOT_DIR, 'logs');
const REPORT_PATH = path.join(LOGS_DIR, 'anti-blank-report.txt');
const HOME_SHOT_PATH = path.join(LOGS_DIR, 'screenshot-exe-home.png');
const APP_SHOT_PATH = path.join(LOGS_DIR, 'screenshot-exe-app.png');
const REACT_APP_SHOT_PATH = path.join(LOGS_DIR, 'screenshot-exe-react-app.png');
const EXECUTABLE_PATH = path.join(
  ROOT_DIR,
  'release',
  'win-unpacked',
  'Team Fr Compilator.exe'
);
const SAMPLE_ZIP_PATH = path.join(LOGS_DIR, 'test-replit-app.zip');
const REACT_ZIP_PATH = path.join(LOGS_DIR, 'test-replit-react-app.zip');

fs.mkdirSync(LOGS_DIR, { recursive: true });

function analyzePngUniformity(pngBuffer) {
  const sig = '89504e470d0a1a0a';
  if (pngBuffer.subarray(0, 8).toString('hex') !== sig) {
    return { valid: false, reason: 'Invalid PNG signature' };
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset < pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = pngBuffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!width || !height || bitDepth !== 8) {
    return { valid: true, width, height, skippedPixelCheck: true };
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const prevRow = Buffer.alloc(stride);
  const currRow = Buffer.alloc(stride);

  let nonWhitePixels = 0;
  let sampledPixels = 0;
  const uniqueColors = new Set();

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i];
      const a = i >= channels ? currRow[i - channels] : 0;
      const b = prevRow[i];
      const c = i >= channels ? prevRow[i - channels] : 0;

      let recon = x;
      if (filter === 1) recon = (x + a) & 0xff;
      else if (filter === 2) recon = (x + b) & 0xff;
      else if (filter === 3) recon = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        recon = (x + pr) & 0xff;
      }
      currRow[i] = recon;
    }

    if (y % 4 === 0) {
      for (let x = 0; x < width; x += 4) {
        const idx = x * channels;
        const r = currRow[idx];
        const g = channels >= 3 ? currRow[idx + 1] : r;
        const b = channels >= 3 ? currRow[idx + 2] : r;
        sampledPixels++;
        if (r < 245 || g < 245 || b < 245) nonWhitePixels++;
        if (uniqueColors.size < 32) {
          uniqueColors.add(`${r >> 4},${g >> 4},${b >> 4}`);
        }
      }
    }
    currRow.copy(prevRow);
  }

  return {
    valid: true,
    width,
    height,
    sampledPixels,
    nonWhiteRatio: sampledPixels ? nonWhitePixels / sampledPixels : 0,
    colorBuckets: uniqueColors.size,
    isBlankWhite: sampledPixels > 0 && nonWhitePixels / sampledPixels < 0.02,
    isUniformColor: uniqueColors.size <= 1,
  };
}

async function createSampleReplitZip() {
  const zip = new JSZip();
  zip.file('anti-blank-demo/.replit', 'modules = ["nodejs-20"]');
  zip.file(
    'anti-blank-demo/package.json',
    JSON.stringify({ name: 'anti-blank-demo', version: '1.0.0' }, null, 2)
  );
  zip.file(
    'anti-blank-demo/index.html',
    `<!doctype html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <title>Test Anti Page Blanche</title>
  <link rel="stylesheet" href="/src/index.css" />
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.ts"></script>
</body>
</html>`
  );
  zip.file(
    'anti-blank-demo/src/index.css',
    `body { margin: 0; font-family: system-ui, sans-serif; background: #0b132b; color: #f8fafc; display: grid; place-items: center; min-height: 100vh; }
.box { background: #1c2541; border: 1px solid #3a506b; border-radius: 16px; padding: 28px; text-align: center; }`
  );
  zip.file(
    'anti-blank-demo/src/main.ts',
    `const root = document.getElementById('root');
if (root) {
  root.innerHTML = '<div class="box"><h1>App Replit Compilée OK</h1><p id="api-status">Vérification API…</p></div>';
}
fetch('/api/health')
  .then((r) => r.json().then((d) => ({ status: r.status, data: d })))
  .then((res) => {
    const el = document.getElementById('api-status');
    if (el) el.textContent = 'API Health HTTP ' + res.status + ' : ' + JSON.stringify(res.data);
  })
  .catch((err) => {
    const el = document.getElementById('api-status');
    if (el) el.textContent = 'API Error: ' + err.message;
  });`
  );

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(SAMPLE_ZIP_PATH, buf);
}

async function createReactFullstackReplitZip() {
  // Realistic Replit Fullstack Template structure: client/index.html + client/src/* + server/index.ts + Tailwind CSS
  const zip = new JSZip();
  zip.file('fullstack-replit/.replit', 'modules = ["nodejs-20", "web"]');
  zip.file(
    'fullstack-replit/package.json',
    JSON.stringify(
      {
        name: 'fullstack-replit-demo',
        version: '1.0.0',
        dependencies: {
          react: '^18.3.1',
          'react-dom': '^18.3.1',
          'lucide-react': '^0.468.0',
          express: '^4.21.0',
        },
        devDependencies: {
          vite: '^5.4.0',
          tailwindcss: '^3.4.0',
        },
      },
      null,
      2
    )
  );
  zip.file(
    'fullstack-replit/tsconfig.json',
    JSON.stringify(
      {
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '@ui/*': ['./client/src/components/*'],
          },
        },
      },
      null,
      2
    )
  );
  zip.file(
    'fullstack-replit/client/about.html',
    `<!doctype html><html lang="fr"><head><meta charset="UTF-8" /><title>À propos</title></head><body style="background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:24px"><h1 id="about-title">Page About Multi-HTML OK</h1><a href="./index.html">Retour</a></body></html>`
  );
  zip.file(
    'fullstack-replit/server/index.ts',
    `import express from 'express'; const app = express(); app.listen(5000);`
  );
  zip.file(
    'fullstack-replit/client/index.html',
    `<!doctype html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <title>Replit React Fullstack</title>
  <link rel="stylesheet" href="/src/index.css" />
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>`
  );
  zip.file(
    'fullstack-replit/client/src/index.css',
    `@tailwind base;
@tailwind components;
@tailwind utilities;
@layer base {
  body { @apply bg-slate-950 text-slate-50; margin: 0; }
}`
  );
  zip.file('fullstack-replit/client/src/note.txt', 'RawImportOK');
  zip.file(
    'fullstack-replit/client/src/components/Badge.tsx',
    `import React from 'react';
import { Sparkles } from 'lucide-react';
export function Badge({ label }: { label: string }) {
  return <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-cyan-500/20 text-cyan-300"><Sparkles size={14} />{label}</span>;
}`
  );
  zip.file(
    'fullstack-replit/client/src/App.tsx',
    `import React, { useEffect, useState } from 'react';
import { Badge } from '@ui/Badge';
import rawNote from './note.txt?raw';

export default function App() {
  const [clicks, setClicks] = useState(0);
  const [apiJsonMsg, setApiJsonMsg] = useState('...');
  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => setApiJsonMsg(d.ok ? 'API-200-OK' : 'ERR'))
      .catch((e) => setApiJsonMsg('ERR:' + e.message));
  }, []);
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white p-6">
      <div id="react-card" className="rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center space-y-4">
        <Badge label="Replit React TSX OK" />
        <h1 className="text-xl font-bold">Émulation Replit Fullstack</h1>
        <p id="route-info">Route : {window.location.pathname} | {rawNote} | {apiJsonMsg}</p>
        <button id="react-btn" onClick={() => setClicks((c) => c + 1)} className="px-4 py-2 rounded-xl bg-indigo-600 text-white font-semibold">
          Compteur : {clicks}
        </button>
      </div>
    </div>
  );
}`
  );
  zip.file(
    'fullstack-replit/client/src/main.tsx',
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);`
  );

  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(REACT_ZIP_PATH, buf);
}

async function run() {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const httpErrorResponses = [];
  const backendLogs = [];

  let electronApp = null;
  let healthResult = { checked: false, status: 0, body: '' };
  let homeDomCheck = null;
  let appDomCheck = null;
  let reactDomCheck = null;
  let homeShotAnalysis = null;
  let appShotAnalysis = null;
  let reactShotAnalysis = null;
  let failureReasons = [];

  const writeReport = (ok) => {
    const lines = [
      '====================================================================',
      `TEAM FR COMPILATOR - RAPPORT ANTI-PAGE-BLANCHE : ${ok ? 'OK' : 'ÉCHEC'}`,
      `Date : ${new Date().toISOString()}`,
      `Exécutable : ${EXECUTABLE_PATH}`,
      '====================================================================',
      '',
      '--- RÉSUMÉ ---',
      `Statut global : ${ok ? 'OK' : 'ÉCHEC'}`,
      ...(failureReasons.length
        ? ['Causes probables :', ...failureReasons.map((r) => `  - ${r}`)]
        : ['Aucune anomalie détectée.']),
      '',
      '--- VÉRIFICATION DOM & CAPTURES ---',
      `Accueil DOM : ${JSON.stringify(homeDomCheck)}`,
      `Accueil PNG : ${JSON.stringify(homeShotAnalysis)}`,
      `App TS DOM : ${JSON.stringify(appDomCheck)}`,
      `App TS PNG : ${JSON.stringify(appShotAnalysis)}`,
      `App React Fullstack DOM : ${JSON.stringify(reactDomCheck)}`,
      `App React Fullstack PNG : ${JSON.stringify(reactShotAnalysis)}`,
      `Backend /api/health : ${JSON.stringify(healthResult)}`,
      '',
      `--- CONSOLE ERRORS (${consoleErrors.length}) ---`,
      ...(consoleErrors.length ? consoleErrors : ['(aucune)']),
      '',
      `--- PAGE ERRORS (${pageErrors.length}) ---`,
      ...(pageErrors.length ? pageErrors : ['(aucune)']),
      '',
      `--- REQUEST FAILED (${failedRequests.length}) ---`,
      ...(failedRequests.length ? failedRequests : ['(aucune)']),
      '',
      `--- RÉPONSES HTTP >= 400 (${httpErrorResponses.length}) ---`,
      ...(httpErrorResponses.length ? httpErrorResponses : ['(aucune)']),
      '',
      `--- LOGS BACKEND ELECTRON (${backendLogs.length}) ---`,
      ...(backendLogs.length ? backendLogs.slice(-60) : ['(aucun log stdout/stderr)']),
      '',
    ];
    fs.writeFileSync(REPORT_PATH, lines.join('\n'), 'utf-8');
    console.log(lines.join('\n'));
  };

  try {
    if (!fs.existsSync(EXECUTABLE_PATH)) {
      failureReasons.push(`Exécutable introuvable : ${EXECUTABLE_PATH}`);
      writeReport(false);
      process.exit(1);
    }

    await createSampleReplitZip();
    await createReactFullstackReplitZip();

    const testUserDataDir = path.join(LOGS_DIR, 'test-userdata');
    fs.rmSync(testUserDataDir, { recursive: true, force: true });
    fs.mkdirSync(testUserDataDir, { recursive: true });

    electronApp = await electron.launch({
      executablePath: EXECUTABLE_PATH,
      args: [`--user-data-dir=${testUserDataDir}`],
      timeout: 30000,
    });

    const proc = electronApp.process();
    proc.stdout?.on('data', (chunk) => backendLogs.push(`[stdout] ${chunk.toString().trim()}`));
    proc.stderr?.on('data', (chunk) => backendLogs.push(`[stderr] ${chunk.toString().trim()}`));

    const page = await electronApp.firstWindow({ timeout: 30000 });
    await page.waitForLoadState('domcontentloaded', { timeout: 30000 });
    await page.waitForSelector('#root > *', { timeout: 30000 });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.stack || err.message || String(err));
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`${req.method()} ${req.url()} -> ${req.failure()?.errorText || 'FAILED'}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        httpErrorResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    // Wait for Discord-style startup updater screen to finish and reveal HomeView
    await page
      .getByRole('button', { name: /Nouvelle application/i })
      .first()
      .waitFor({ state: 'visible', timeout: 12000 });
    await page.waitForTimeout(400);

    // 1. Check main window home screen
    homeDomCheck = await page.evaluate(() => {
      const root = document.getElementById('root');
      const text = (document.body?.innerText || '').trim();
      const rect = root?.getBoundingClientRect();
      return {
        hasRootChildren: Boolean(root && root.children.length > 0),
        textLength: text.length,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
      };
    });

    const homePng = await page.screenshot({ path: HOME_SHOT_PATH });
    homeShotAnalysis = analyzePngUniformity(homePng);

    if (!homeDomCheck.hasRootChildren || homeDomCheck.textLength === 0) {
      failureReasons.push('Fenêtre principale vide (#root vide ou texte absent).');
    }
    if (homeShotAnalysis.isBlankWhite || homeShotAnalysis.isUniformColor) {
      failureReasons.push('Capture écran accueil uniformément blanche ou monochrome.');
    }

    // 2. Import and test App 1 (TS + /api/health)
    await page.getByRole('button', { name: /Nouvelle application/i }).first().click();
    await page.locator('input[type="file"][accept*="application/x-zip-compressed"]').setInputFiles(SAMPLE_ZIP_PATH);
    await page.getByText(/Prêt à enregistrer/i).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: /Enregistrer l’application/i }).click();

    await page
      .locator('article', { hasText: 'Test Anti Page Blanche' })
      .getByRole('button', { name: /Lancer/i })
      .click();
    const iframeEl = page.locator('iframe');
    await iframeEl.waitFor({ state: 'visible', timeout: 15000 });
    const frame = page.frameLocator('iframe');
    await frame.locator('.box').waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(800);

    const appIframeSrc = await iframeEl.getAttribute('src');
    if (appIframeSrc) {
      try {
        const parsed = new URL(appIframeSrc);
        const resp = await fetch(`http://127.0.0.1:${parsed.port}/api/health`);
        const bodyText = await resp.text();
        healthResult = { checked: true, status: resp.status, body: bodyText.slice(0, 200) };
      } catch (err) {
        healthResult = { checked: true, status: 0, body: String(err) };
      }
    }

    appDomCheck = await frame.locator('body').evaluate((body) => {
      const root = body.querySelector('#root');
      const text = (body.innerText || '').trim();
      const apiEl = body.querySelector('#api-status');
      return {
        hasContent: Boolean(root && root.children.length > 0 && text.length > 0),
        apiStatusText: apiEl ? apiEl.textContent : '',
        textPreview: text.slice(0, 140),
      };
    });

    const appPng = await page.screenshot({ path: APP_SHOT_PATH });
    appShotAnalysis = analyzePngUniformity(appPng);

    if (!appDomCheck.hasContent) {
      failureReasons.push("L'iframe de l'app TS est vide (page blanche).");
    }
    if (!appDomCheck.apiStatusText?.includes('API Health HTTP 200')) {
      failureReasons.push(
        `L'app TS n'a pas reçu HTTP 200 sur /api/health (reçu: "${appDomCheck.apiStatusText}").`
      );
    }

    // Return home
    await page.getByRole('button', { name: /Accueil/i }).click();

    // 3. Import and test App 2 (Real Replit Fullstack: client/index.html + TSX + @/ alias + lucide-react + Tailwind)
    await page.getByRole('button', { name: /Nouvelle application/i }).first().click();
    await page.locator('input[type="file"][accept*="application/x-zip-compressed"]').setInputFiles(REACT_ZIP_PATH);
    await page.getByText(/Prêt à enregistrer/i).waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: /Enregistrer l’application/i }).click();

    await page
      .locator('article', { hasText: 'Replit React Fullstack' })
      .getByRole('button', { name: /Lancer/i })
      .click();
    await iframeEl.waitFor({ state: 'visible', timeout: 15000 });

    // Wait up to 8s for React ESM + Tailwind to mount or error
    try {
      await frame.locator('#react-card').waitFor({ state: 'visible', timeout: 8000 });
      await frame.locator('#react-btn').click();
    } catch {
      // Capture state even if React failed to mount
    }
    await page.waitForTimeout(1000);

    reactDomCheck = await frame.locator('body').evaluate((body) => {
      const root = body.querySelector('#root');
      const text = (body.innerText || '').trim();
      return {
        hasContent: Boolean(root && root.children.length > 0 && text.length > 0),
        textPreview: text.slice(0, 240),
      };
    });

    const reactPng = await page.screenshot({ path: REACT_APP_SHOT_PATH });
    reactShotAnalysis = analyzePngUniformity(reactPng);

    if (
      !reactDomCheck.hasContent ||
      !reactDomCheck.textPreview.includes('Compteur : 1') ||
      !reactDomCheck.textPreview.includes('RawImportOK') ||
      !reactDomCheck.textPreview.includes('API-200-OK')
    ) {
      failureReasons.push(
        `App React Fullstack Replit non fonctionnelle ou blanche : ${JSON.stringify(reactDomCheck)}`
      );
    }
    if (reactShotAnalysis.isBlankWhite || reactShotAnalysis.isUniformColor) {
      failureReasons.push("La capture de l'app React Fullstack est blanche ou monochrome.");
    }

    // 4. Verify Native Compiler Modal (.EXE / .APK toolchain check & latest versions)
    await page.getByRole('button', { name: /\.EXE \/ \.APK/i }).click();
    await page.getByText(/Compilateur natif/i).waitFor({ timeout: 5000 });
    await page.getByText(/Node\.js \+ npm/i).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: /\.APK Android/i }).click();
    await page.getByText(/Java JDK \(17\+\)/i).waitFor({ timeout: 10000 });
    await page.getByText(/Android SDK/i).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: /Annuler/i }).click();

    // 5. Verify Multi-page HTML (about.html) inside the running Chromium frame & Home Changelog/Backup controls
    const aboutCheck = await frame.locator('body').evaluate(async () => {
      const resp = await fetch('./about.html');
      const text = await resp.text();
      return { status: resp.status, ok: text.includes('Page About Multi-HTML OK') };
    });
    if (aboutCheck.status !== 200 || !aboutCheck.ok) {
      failureReasons.push(
        `Page multi-HTML about.html non servie correctement (${JSON.stringify(aboutCheck)}).`
      );
    }

    await page.getByRole('button', { name: /Accueil/i }).click();
    await page.getByRole('button', { name: /Sauvegarder/i }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /^v\d+\.\d+\.\d+/i }).click();
    await page.getByText(/Mises à jour GitHub & Changelog/i).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');

    const backendLogFile = path.join(testUserDataDir, 'tfc-backend.log');
    if (fs.existsSync(backendLogFile)) {
      const fileLines = fs.readFileSync(backendLogFile, 'utf-8').split(/\r?\n/).filter(Boolean);
      backendLogs.push(...fileLines);
    }

    if (!healthResult.checked || healthResult.status !== 200) {
      failureReasons.push(
        `Backend /api/health n'a pas renvoyé 200 (reçu: ${healthResult.status} - ${healthResult.body}).`
      );
    }
    if (consoleErrors.length > 0) {
      failureReasons.push(`${consoleErrors.length} erreur(s) console.error détectée(s).`);
    }
    if (pageErrors.length > 0) {
      failureReasons.push(`${pageErrors.length} exception(s) JS non gérée(s).`);
    }
    if (failedRequests.length > 0 || httpErrorResponses.length > 0) {
      failureReasons.push('Requêtes réseau en échec ou HTTP >= 400 détectées.');
    }

    const ok = failureReasons.length === 0;
    writeReport(ok);
    await electronApp.close();
    process.exit(ok ? 0 : 1);
  } catch (err) {
    failureReasons.push(`Exception critique test: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    writeReport(false);
    if (electronApp) {
      try {
        await electronApp.close();
      } catch {}
    }
    process.exit(1);
  }
}

run();
