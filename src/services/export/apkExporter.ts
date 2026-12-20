import JSZip from 'jszip';
import type { InstalledAppMetadata } from '../../types/app';
import { buildRuntimeConfigScript } from '../compiler/runtimeConfigBuilder';

const safeAppId = (id: string) =>
  `com.teamfr.${id.replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase() || 'app'}`;

const buildScript = (appName: string) => `@echo off
chcp 65001 > nul
setlocal
echo ============================================
echo  Team Fr Compilator - Build APK Android
echo  Application : ${appName}
echo ============================================
echo.

where node >nul 2>&1 || (echo ERREUR: Node.js est requis & pause & exit /b 1)
where java >nul 2>&1 || (echo ERREUR: JDK 17+ est requis & pause & exit /b 1)

echo Installation des outils Capacitor...
npm install
if errorlevel 1 (echo ERREUR lors de npm install & pause & exit /b 1)

if not exist android\\gradlew.bat (
  echo Creation du projet Android...
  call npx cap add android
  if errorlevel 1 (echo ERREUR lors de la creation du projet Android & pause & exit /b 1)
)

echo Synchronisation des fichiers...
call npx cap sync android
if errorlevel 1 (echo ERREUR pendant cap sync & pause & exit /b 1)

echo Compilation APK...
call android\\gradlew.bat -p android assembleDebug
if errorlevel 1 (echo ERREUR Gradle. Verifiez Android Studio, le SDK Android et JDK 17. & pause & exit /b 1)

if not exist release mkdir release
copy /Y android\\app\\build\\outputs\\apk\\debug\\app-debug.apk release\\${appName.replace(/[^a-zA-Z0-9_-]/g, '_')}.apk >nul
if errorlevel 1 (echo APK compile mais copie impossible. Regardez android\\app\\build\\outputs\\apk\\debug\\ & pause & exit /b 1)

echo.
echo APK cree dans release\\${appName.replace(/[^a-zA-Z0-9_-]/g, '_')}.apk
pause
`;

const readme = (appName: string) => `# ${appName} — Application Android

Ce dossier contient l'application web, ses Secrets/Proxy configurés et son projet Capacitor. Le script génère un vrai fichier APK de debug.

## Prérequis
- Windows 10/11
- Node.js 20 ou plus récent
- JDK 17
- Android Studio avec Android SDK installé
- Connexion Internet au premier build (téléchargement Gradle et dépendances)

## Build
1. Décompressez l'archive.
2. Lancez \`build-apk.bat\`.
3. Récupérez l'APK dans \`release/\`.
`;

export async function generateApkPackage(app: InstalledAppMetadata): Promise<Blob> {
  const { idbGetAppFiles } = await import('../storage/appExportHelper');
  const files = await idbGetAppFiles(app.id);
  if (files.length === 0) {
    throw new Error("Aucun fichier compilé n'est disponible pour cette application.");
  }

  const safeName = app.name.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'TFCApp';
  const zip = new JSZip();
  const root = zip.folder('android-build')!;
  const www = root.folder('www')!;

  for (const file of files) {
    www.file(file.path, new Uint8Array(file.content));
  }

  www.file(
    'tfc-config.js',
    buildRuntimeConfigScript({ apiBaseUrl: app.apiBaseUrl, envVars: app.envVars })
  );

  root.file(
    'package.json',
    JSON.stringify(
      {
        name: `tfc-${app.id.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}`,
        version: '1.0.0',
        private: true,
        scripts: { 'android:add': 'cap add android', 'android:sync': 'cap sync android' },
        dependencies: { '@capacitor/core': '^9.2.0' },
        devDependencies: { '@capacitor/cli': '^9.2.0', '@capacitor/android': '^9.2.0' },
      },
      null,
      2
    )
  );

  root.file(
    'capacitor.config.json',
    JSON.stringify(
      {
        appId: safeAppId(app.id),
        appName: app.name,
        webDir: 'www',
        server: app.externalUrl
          ? { url: app.externalUrl, cleartext: false }
          : { androidScheme: 'https' },
      },
      null,
      2
    )
  );

  root.file('build-apk.bat', buildScript(safeName));
  root.file('README.md', readme(app.name));

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
