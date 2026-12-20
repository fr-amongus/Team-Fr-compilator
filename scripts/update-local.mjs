import fs from 'fs';
import os from 'os';
import path from 'path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const pkgPath = path.join(rootDir, 'package.json');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('Erreur : dist/index.html introuvable. Lancez "npm run build" d’abord.');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const targetRoot = path.join(localAppData, 'TeamFrCompilator');
const liveDistDir = path.join(targetRoot, 'live-dist');
const stagingDir = path.join(targetRoot, 'live-dist-staging');

fs.rmSync(stagingDir, { recursive: true, force: true });
fs.cpSync(distDir, stagingDir, { recursive: true });

fs.rmSync(liveDistDir, { recursive: true, force: true });
fs.renameSync(stagingDir, liveDistDir);

const manifest = {
  version: pkg.version,
  builtAt: new Date().toISOString(),
  pendingUpdate: true,
};
fs.writeFileSync(
  path.join(targetRoot, 'live-manifest.json'),
  JSON.stringify(manifest, null, 2),
  'utf-8'
);

console.log(`Mise à jour locale prête dans ${liveDistDir} (v${pkg.version}).`);
console.log('Relancez Team Fr Compilator.exe pour appliquer instantanément sans recompiler.');
