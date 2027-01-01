import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type {
  CompileAnalysisResult,
  InstalledAppMetadata,
  PresetIconKey,
  StorageEnvironmentInfo,
  StoredFileEntry,
  VerificationResult,
} from '../../types/app';
import { buildFallbackHtmlDocument } from '../compiler/fallbackHtmlBuilder';
import { normalizePath } from '../compiler/inputLoader';
import {
  buildRuntimeConfigScript,
  normalizeApiBaseUrl,
} from '../compiler/runtimeConfigBuilder';
import { ensureServiceWorkerControlling } from './swBridge';

const DB_NAME = 'tfc-compilator-db';
const DB_VERSION = 1;
const APPS_STORE = 'apps';
const FILES_STORE = 'files';
const LOCAL_META_KEY = 'tfc_apps_metadata_json';
const CAP_BASE_DIR = 'team-fr-compilator';

export interface ElectronSerializedFile {
  path: string;
  mimeType: string;
  size: number;
  base64: string;
}

export interface ToolchainItemStatus {
  id: string;
  name: string;
  status: 'installed' | 'missing';
  installedVersion: string | null;
  latestVersion: string;
  canAutoInstall: boolean;
  description: string;
}

export interface ToolchainCheckResult {
  target: 'exe' | 'apk';
  allReady: boolean;
  tools: ToolchainItemStatus[];
  missingTools: ToolchainItemStatus[];
  exportsDir: string;
  latestVersions: Record<string, string>;
}

export interface NativeBuildResult {
  ok: boolean;
  outputPath: string;
  exportsDir: string;
  fileName: string;
  size: number;
  logs?: string[];
  downloadUrl?: string;
}

export interface StartupUpdateStatus {
  stage:
    | 'checking'
    | 'up-to-date'
    | 'available'
    | 'downloading'
    | 'installing'
    | 'ready-reload'
    | 'core-required'
    | 'offline'
    | 'error';
  currentVersion: string;
  latestVersion?: string;
  coreVersion?: string;
  percent: number;
  bytesReceived?: number;
  totalBytes?: number;
  downloadUrl?: string;
  updated?: boolean;
  message: string;
}

export interface ElectronBridge {
  platform: string;
  listApps: () => Promise<InstalledAppMetadata[]>;
  saveApp: (
    metadata: InstalledAppMetadata,
    files: ElectronSerializedFile[]
  ) => Promise<InstalledAppMetadata>;
  replaceAppFiles: (
    appId: string,
    metadata: InstalledAppMetadata,
    files: ElectronSerializedFile[]
  ) => Promise<InstalledAppMetadata>;
  updateAppConfig?: (
    appId: string,
    metadata: InstalledAppMetadata,
    configScriptBase64: string
  ) => Promise<InstalledAppMetadata>;
  deleteApp: (appId: string) => Promise<void>;
  verifyApp: (appId: string) => Promise<VerificationResult>;
  getLaunchUrl: (appId: string, entryPoint: string) => Promise<string>;
  openExternalApp: (url: string, appName: string) => Promise<void>;
  getStoragePath: () => Promise<string>;
  exportAppFiles?: (appId: string) => Promise<ElectronSerializedFile[]>;
  checkToolchain?: (target: 'exe' | 'apk') => Promise<ToolchainCheckResult>;
  installMissingTools?: (target: 'exe' | 'apk') => Promise<ToolchainCheckResult>;
  buildNativeTarget?: (payload: {
    target: 'exe' | 'apk';
    appMeta: InstalledAppMetadata;
    configScriptText: string;
  }) => Promise<NativeBuildResult>;
  openExportItem?: (targetPath: string) => Promise<void>;
  getAppVersionInfo?: () => Promise<{
    version: string;
    coreVersion: string;
    source: string;
  }>;
  runStartupUpdateCheck?: (options?: {
    downloadIfAvailable?: boolean;
  }) => Promise<StartupUpdateStatus>;
  reloadFromDist?: () => Promise<void>;
  onUpdateStatus?: (callback: (status: StartupUpdateStatus) => void) => () => void;
  onBuildLog?: (callback: (line: string) => void) => () => void;
}

declare global {
  interface Window {
    tfcElectron?: ElectronBridge;
  }
}

interface StoredFileRecord {
  key: string;
  appId: string;
  path: string;
  mimeType: string;
  size: number;
  content: ArrayBuffer;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(APPS_STORE)) {
        db.createObjectStore(APPS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const filesStore = db.createObjectStore(FILES_STORE, { keyPath: 'key' });
        filesStore.createIndex('byAppId', 'appId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function textToArrayBuffer(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

function serializeFilesForIpc(files: StoredFileEntry[]): ElectronSerializedFile[] {
  return files.map((f) => ({
    path: normalizePath(f.path),
    mimeType: f.mimeType,
    size: f.size,
    base64: bufferToBase64(f.content),
  }));
}

function syncMetadataMirror(apps: InstalledAppMetadata[]): void {
  try {
    localStorage.setItem(LOCAL_META_KEY, JSON.stringify(apps, null, 2));
  } catch {
    // Ignore quota errors in mirror
  }
}

async function idbListApps(): Promise<InstalledAppMetadata[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(APPS_STORE, 'readonly');
    const req = tx.objectStore(APPS_STORE).getAll();
    req.onsuccess = () => {
      const list = (req.result as InstalledAppMetadata[]).sort(
        (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
      syncMetadataMirror(list);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbGetApp(appId: string): Promise<InstalledAppMetadata | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(APPS_STORE, 'readonly');
    const req = tx.objectStore(APPS_STORE).get(appId);
    req.onsuccess = () => resolve((req.result as InstalledAppMetadata) || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbDeleteAppFiles(db: IDBDatabase, appId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILES_STORE, 'readwrite');
    const store = tx.objectStore(FILES_STORE);
    const index = store.index('byAppId');
    const req = index.getAllKeys(IDBKeyRange.only(appId));
    req.onsuccess = () => {
      const keys = req.result;
      for (const k of keys) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbPutAppAndFiles(
  metadata: InstalledAppMetadata,
  files: StoredFileEntry[]
): Promise<void> {
  const db = await openDb();
  await idbDeleteAppFiles(db, metadata.id);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([APPS_STORE, FILES_STORE], 'readwrite');
    tx.objectStore(APPS_STORE).put(metadata);
    const filesStore = tx.objectStore(FILES_STORE);

    for (const file of files) {
      const cleanPath = normalizePath(file.path);
      const record: StoredFileRecord = {
        key: `${metadata.id}/${cleanPath}`,
        appId: metadata.id,
        path: cleanPath,
        mimeType: file.mimeType,
        size: file.size,
        content: file.content,
      };
      filesStore.put(record);
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  await idbListApps();
}

async function idbGetAppFiles(appId: string): Promise<StoredFileEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILES_STORE, 'readonly');
    const index = tx.objectStore(FILES_STORE).index('byAppId');
    const req = index.getAll(IDBKeyRange.only(appId));
    req.onsuccess = () => {
      const records = req.result as StoredFileRecord[];
      resolve(
        records.map((r) => ({
          path: r.path,
          mimeType: r.mimeType,
          size: r.size,
          content: r.content,
        }))
      );
    };
    req.onerror = () => reject(req.error);
  });
}

async function syncCapacitorFilesystem(
  apps: InstalledAppMetadata[],
  appId: string,
  files?: StoredFileEntry[]
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await Filesystem.writeFile({
      path: `${CAP_BASE_DIR}/apps.json`,
      data: JSON.stringify(apps, null, 2),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });

    if (files) {
      const appDir = `${CAP_BASE_DIR}/apps/${appId}`;
      try {
        await Filesystem.rmdir({
          path: appDir,
          directory: Directory.Data,
          recursive: true,
        });
      } catch {
        // Folder may not exist yet
      }

      for (const file of files) {
        await Filesystem.writeFile({
          path: `${appDir}/${normalizePath(file.path)}`,
          data: bufferToBase64(file.content),
          directory: Directory.Data,
          recursive: true,
        });
      }
    }
  } catch {
    // IndexedDB remains primary mirror if native FS permission fails
  }
}

export function createAppId(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${slug || 'app'}-${rand}`;
}

export async function listInstalledApps(): Promise<InstalledAppMetadata[]> {
  if (window.tfcElectron) {
    return window.tfcElectron.listApps();
  }
  return idbListApps();
}

export async function createInstalledApp(params: {
  name: string;
  iconDataUrl: string;
  iconPreset?: { icon: PresetIconKey; gradient: string };
  originName: string;
  compiled: CompileAnalysisResult;
  externalUrl?: string;
  apiBaseUrl?: string;
  envVars?: Record<string, string>;
}): Promise<InstalledAppMetadata> {
  const now = new Date().toISOString();
  const totalBytes = params.compiled.files.reduce((acc, f) => acc + f.size, 0);
  const cleanApi = normalizeApiBaseUrl(params.apiBaseUrl);

  const metadata: InstalledAppMetadata = {
    id: createAppId(params.name),
    name: params.name.trim(),
    iconDataUrl: params.iconDataUrl,
    iconPreset: params.iconPreset,
    entryPoint: params.compiled.entryPoint,
    externalUrl: params.externalUrl,
    apiBaseUrl: cleanApi || undefined,
    detectedEnvKeys: params.compiled.detectedEnvKeys,
    envVars: params.envVars ?? params.compiled.prefilledEnvVars,
    usesApiRoutes: params.compiled.usesApiRoutes,
    sourceType: params.compiled.sourceType,
    sourceOriginName: params.originName,
    fileCount: params.compiled.files.length,
    totalBytes,
    createdAt: now,
    updatedAt: now,
    compilerNotes: params.compiled.compilerNotes,
    warnings: params.compiled.warnings,
    dependencies: params.compiled.dependencies,
  };

  if (window.tfcElectron) {
    return window.tfcElectron.saveApp(metadata, serializeFilesForIpc(params.compiled.files));
  }

  await idbPutAppAndFiles(metadata, params.compiled.files);
  const allApps = await idbListApps();
  await syncCapacitorFilesystem(allApps, metadata.id, params.compiled.files);
  return metadata;
}

export async function saveRestoredApp(
  metadata: InstalledAppMetadata,
  files: StoredFileEntry[]
): Promise<InstalledAppMetadata> {
  if (window.tfcElectron) {
    return window.tfcElectron.saveApp(metadata, serializeFilesForIpc(files));
  }
  await idbPutAppAndFiles(metadata, files);
  const allApps = await idbListApps();
  await syncCapacitorFilesystem(allApps, metadata.id, files);
  return metadata;
}

export async function replaceInstalledAppFiles(params: {
  existingApp: InstalledAppMetadata;
  originName: string;
  compiled: CompileAnalysisResult;
  externalUrl?: string;
  apiBaseUrl?: string;
  envVars?: Record<string, string>;
}): Promise<InstalledAppMetadata> {
  const totalBytes = params.compiled.files.reduce((acc, f) => acc + f.size, 0);
  const cleanApi = normalizeApiBaseUrl(
    params.apiBaseUrl !== undefined ? params.apiBaseUrl : params.existingApp.apiBaseUrl
  );

  // Strictly preserve id, name, iconDataUrl, iconPreset, and createdAt
  const updated: InstalledAppMetadata = {
    ...params.existingApp,
    entryPoint: params.compiled.entryPoint,
    externalUrl: params.externalUrl,
    apiBaseUrl: cleanApi || undefined,
    detectedEnvKeys: params.compiled.detectedEnvKeys,
    envVars:
      params.envVars ??
      ({ ...(params.existingApp.envVars ?? {}), ...params.compiled.prefilledEnvVars }),
    usesApiRoutes: params.compiled.usesApiRoutes,
    sourceType: params.compiled.sourceType,
    sourceOriginName: params.originName,
    fileCount: params.compiled.files.length,
    totalBytes,
    updatedAt: new Date().toISOString(),
    compilerNotes: params.compiled.compilerNotes,
    warnings: params.compiled.warnings,
    dependencies: params.compiled.dependencies,
  };

  if (window.tfcElectron) {
    return window.tfcElectron.replaceAppFiles(
      updated.id,
      updated,
      serializeFilesForIpc(params.compiled.files)
    );
  }

  await idbPutAppAndFiles(updated, params.compiled.files);
  const allApps = await idbListApps();
  await syncCapacitorFilesystem(allApps, updated.id, params.compiled.files);
  return updated;
}

export async function updateAppRuntimeConfig(
  app: InstalledAppMetadata,
  params: {
    name?: string;
    iconDataUrl?: string;
    iconPreset?: { icon: PresetIconKey; gradient: string } | null;
    apiBaseUrl?: string;
    envVars: Record<string, string>;
  }
): Promise<InstalledAppMetadata> {
  const cleanApi = normalizeApiBaseUrl(params.apiBaseUrl);
  const cleanName = params.name?.trim();
  const cleanedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(params.envVars)) {
    const key = k.trim();
    if (key) cleanedEnv[key] = v;
  }

  const nextIconPreset =
    params.iconPreset === null
      ? undefined
      : params.iconPreset !== undefined
        ? params.iconPreset
        : app.iconPreset;

  const updated: InstalledAppMetadata = {
    ...app,
    ...(cleanName ? { name: cleanName } : {}),
    ...(params.iconDataUrl ? { iconDataUrl: params.iconDataUrl } : {}),
    iconPreset: nextIconPreset,
    apiBaseUrl: cleanApi || undefined,
    envVars: cleanedEnv,
    updatedAt: new Date().toISOString(),
  };

  const configJs = buildRuntimeConfigScript({
    apiBaseUrl: updated.apiBaseUrl,
    envVars: updated.envVars,
  });
  const configBuf = textToArrayBuffer(configJs);

  if (window.tfcElectron?.updateAppConfig) {
    return window.tfcElectron.updateAppConfig(
      updated.id,
      updated,
      bufferToBase64(configBuf)
    );
  }

  const configFileRecord: StoredFileRecord = {
    key: `${updated.id}/tfc-config.js`,
    appId: updated.id,
    path: 'tfc-config.js',
    mimeType: 'application/javascript; charset=utf-8',
    size: configBuf.byteLength,
    content: configBuf,
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([APPS_STORE, FILES_STORE], 'readwrite');
    tx.objectStore(APPS_STORE).put(updated);
    tx.objectStore(FILES_STORE).put(configFileRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const allApps = await idbListApps();
  if (Capacitor.isNativePlatform()) {
    try {
      await Filesystem.writeFile({
        path: `${CAP_BASE_DIR}/apps.json`,
        data: JSON.stringify(allApps, null, 2),
        directory: Directory.Data,
        encoding: Encoding.UTF8,
        recursive: true,
      });
      await Filesystem.writeFile({
        path: `${CAP_BASE_DIR}/apps/${updated.id}/tfc-config.js`,
        data: configJs,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
        recursive: true,
      });
    } catch {
      // Ignore native sync failures
    }
  }
  return updated;
}

export async function deleteInstalledApp(appId: string): Promise<void> {
  if (window.tfcElectron) {
    await window.tfcElectron.deleteApp(appId);
    return;
  }

  const db = await openDb();
  await idbDeleteAppFiles(db, appId);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(APPS_STORE, 'readwrite');
    tx.objectStore(APPS_STORE).delete(appId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const allApps = await idbListApps();
  if (Capacitor.isNativePlatform()) {
    try {
      await Filesystem.rmdir({
        path: `${CAP_BASE_DIR}/apps/${appId}`,
        directory: Directory.Data,
        recursive: true,
      });
      await syncCapacitorFilesystem(allApps, appId);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function verifyInstalledApp(appId: string): Promise<VerificationResult> {
  if (window.tfcElectron) {
    return window.tfcElectron.verifyApp(appId);
  }

  const app = await idbGetApp(appId);
  if (!app) {
    return {
      ok: false,
      fileCount: 0,
      entryFound: false,
      error: 'Métadonnées JSON introuvables pour cette application.',
    };
  }

  const files = await idbGetAppFiles(appId);
  if (files.length === 0) {
    return {
      ok: false,
      app,
      fileCount: 0,
      entryFound: false,
      error: 'Aucun fichier trouvé dans le stockage local.',
    };
  }

  const entryNorm = normalizePath(app.entryPoint || 'index.html');
  const hasEntry = files.some((f) => normalizePath(f.path) === entryNorm);
  if (!hasEntry) {
    return {
      ok: false,
      app,
      fileCount: files.length,
      entryFound: false,
      error: `Point d’entrée "${entryNorm}" manquant.`,
    };
  }

  return {
    ok: true,
    app,
    fileCount: files.length,
    entryFound: true,
  };
}

export interface LaunchTarget {
  mode: 'url' | 'srcdoc';
  url?: string;
  srcDoc?: string;
}

export async function resolveAppLaunchTarget(
  app: InstalledAppMetadata
): Promise<LaunchTarget> {
  if (window.tfcElectron) {
    const url = await window.tfcElectron.getLaunchUrl(app.id, app.entryPoint || 'index.html');
    return { mode: 'url', url };
  }

  const swReady = await ensureServiceWorkerControlling();
  if (swReady) {
    const entry = normalizePath(app.entryPoint || 'index.html');
    const urlPath =
      entry === 'index.html'
        ? `./tfc-runtime/${app.id}/`
        : `./tfc-runtime/${app.id}/${entry}`;
    const url = new URL(urlPath, window.location.href).href;
    return { mode: 'url', url };
  }

  const files = await idbGetAppFiles(app.id);
  const srcDoc = buildFallbackHtmlDocument(files, app.entryPoint || 'index.html');
  return { mode: 'srcdoc', srcDoc };
}

export async function getStorageEnvironmentInfo(): Promise<StorageEnvironmentInfo> {
  const apps = await listInstalledApps();
  const totalBytes = apps.reduce((sum, a) => sum + a.totalBytes, 0);

  if (window.tfcElectron) {
    const diskPath = await window.tfcElectron.getStoragePath();
    return {
      platform: 'windows-electron',
      storageLabel: diskPath,
      serviceWorkerReady: true,
      appCount: apps.length,
      totalBytes,
    };
  }

  if (Capacitor.isNativePlatform()) {
    return {
      platform: 'android-capacitor',
      storageLabel: 'Android Data + IndexedDB',
      serviceWorkerReady: await ensureServiceWorkerControlling(),
      appCount: apps.length,
      totalBytes,
    };
  }

  return {
    platform: 'web-pwa',
    storageLabel: 'Stockage local IndexedDB + JSON',
    serviceWorkerReady: await ensureServiceWorkerControlling(),
    appCount: apps.length,
    totalBytes,
  };
}
