import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');
const pkgPath = path.join(rootDir, 'package.json');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('Erreur : dist/index.html introuvable. Lancez "npm run build" d’abord.');
  process.exit(1);
}

fs.mkdirSync(releaseDir, { recursive: true });
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));

const zip = new JSZip();
function addDir(dir, prefix = '') {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    const rel = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      addDir(full, rel);
    } else if (item.isFile()) {
      zip.file(rel, fs.readFileSync(full));
    }
  }
}
addDir(distDir);

const zipBuffer = await zip.generateAsync({
  type: 'nodebuffer',
  compression: 'DEFLATE',
  compressionOptions: { level: 9 },
});

const distZipPath = path.join(releaseDir, 'tfc-dist.zip');
fs.writeFileSync(distZipPath, zipBuffer);

const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
const updateFeed = {
  version: pkg.version,
  minCoreVersion: pkg.tfcMinCoreVersion || pkg.version,
  builtAt: new Date().toISOString(),
  distZipName: 'tfc-dist.zip',
  sha256,
  size: zipBuffer.length,
};

const feedPath = path.join(releaseDir, 'tfc-update.json');
fs.writeFileSync(feedPath, JSON.stringify(updateFeed, null, 2), 'utf-8');

console.log(
  `Delta pack généré : release/tfc-dist.zip (${(zipBuffer.length / 1024).toFixed(1)} Ko, sha256=${sha256.slice(0, 12)}…) + release/tfc-update.json (v${pkg.version})`
);
