import JSZip from 'jszip';
import type { InstalledAppMetadata, StoredFileEntry } from '../../types/app';
import { getMimeType } from '../compiler/mimeTypes';
import { normalizePath } from '../compiler/inputLoader';
import { buildRuntimeConfigScript, injectConfigScriptTag } from '../compiler/runtimeConfigBuilder';
import { idbGetAppFiles } from './appExportHelper';
import {
  listInstalledApps,
  replaceInstalledAppFiles,
  saveRestoredApp,
} from './appStorage';

export interface TfcBackupManifest {
  format: 'tfc-backup';
  version: 1;
  exportedAt: string;
  appCount: number;
  apps: InstalledAppMetadata[];
}

export interface BackupImportResult {
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  appNames: string[];
}

function stringToArrayBuffer(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

/**
 * Exports all (or a subset of) installed apps + metadata + secrets into a portable `.tfc-backup.zip`.
 */
export async function exportBackupArchive(targetApps?: InstalledAppMetadata[]): Promise<{
  blob: Blob;
  fileName: string;
  appCount: number;
  totalBytes: number;
}> {
  const apps = targetApps ?? (await listInstalledApps());
  if (apps.length === 0) {
    throw new Error('Aucune application installée à exporter.');
  }

  const zip = new JSZip();
  const manifest: TfcBackupManifest = {
    format: 'tfc-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    appCount: apps.length,
    apps,
  };

  zip.file('tfc-backup.json', JSON.stringify(manifest, null, 2));

  let totalBytes = 0;
  for (const app of apps) {
    const files = await idbGetAppFiles(app.id);
    for (const file of files) {
      const cleanRel = normalizePath(file.path);
      if (!cleanRel) continue;
      zip.file(`apps/${app.id}/${cleanRel}`, file.content);
      totalBytes += file.size;
    }
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const dateTag = new Date().toISOString().slice(0, 10);
  const slug =
    apps.length === 1
      ? apps[0].name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'app'
      : 'all-apps';

  return {
    blob,
    fileName: `team-fr-compilator-${slug}-${dateTag}.tfc-backup.zip`,
    appCount: apps.length,
    totalBytes,
  };
}

/**
 * Imports applications, metadata, icons, secrets and compiled files from a `.tfc-backup.zip`.
 */
export async function importBackupArchive(
  file: File,
  conflictMode: 'overwrite' | 'skip' = 'overwrite'
): Promise<BackupImportResult> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const manifestEntry = zip.file('tfc-backup.json');
  if (!manifestEntry) {
    throw new Error(
      'Ce fichier ZIP ne contient pas de manifeste tfc-backup.json valide.'
    );
  }

  let parsed: TfcBackupManifest;
  try {
    parsed = JSON.parse(await manifestEntry.async('string')) as TfcBackupManifest;
  } catch {
    throw new Error('Le fichier tfc-backup.json est corrompu ou illisible.');
  }

  if (parsed.format !== 'tfc-backup' || !Array.isArray(parsed.apps)) {
    throw new Error('Format de sauvegarde Team Fr Compilator non reconnu.');
  }

  const existingApps = await listInstalledApps();
  const existingById = new Map(existingApps.map((a) => [a.id, a]));

  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  const appNames: string[] = [];

  for (const rawMeta of parsed.apps) {
    if (!rawMeta || !rawMeta.id || !rawMeta.name) continue;
    const prefix = `apps/${rawMeta.id}/`;
    const fileEntries: StoredFileEntry[] = [];

    const matchingEntries: Array<{ rel: string; entry: JSZip.JSZipObject }> = [];
    zip.forEach((relativePath, zipEntry) => {
      if (zipEntry.dir) return;
      const norm = normalizePath(relativePath);
      if (norm.startsWith(prefix)) {
        const rel = norm.slice(prefix.length);
        if (rel) matchingEntries.push({ rel, entry: zipEntry });
      }
    });

    for (const item of matchingEntries) {
      const content = await item.entry.async('arraybuffer');
      fileEntries.push({
        path: item.rel,
        mimeType: getMimeType(item.rel),
        size: content.byteLength,
        content,
      });
    }

    // Ensure tfc-config.js matches restored metadata & entryPoint includes tfc-config.js
    const configText = buildRuntimeConfigScript({
      apiBaseUrl: rawMeta.apiBaseUrl,
      envVars: rawMeta.envVars,
    });
    const configBuf = stringToArrayBuffer(configText);
    const configIdx = fileEntries.findIndex((f) => f.path === 'tfc-config.js');
    const configRecord: StoredFileEntry = {
      path: 'tfc-config.js',
      mimeType: 'application/javascript; charset=utf-8',
      size: configBuf.byteLength,
      content: configBuf,
    };
    if (configIdx >= 0) fileEntries[configIdx] = configRecord;
    else fileEntries.push(configRecord);

    const entryNorm = normalizePath(rawMeta.entryPoint || 'index.html');
    const htmlIdx = fileEntries.findIndex((f) => f.path === entryNorm);
    if (htmlIdx >= 0) {
      const htmlText = new TextDecoder('utf-8').decode(fileEntries[htmlIdx].content);
      const patched = injectConfigScriptTag(htmlText);
      const patchedBuf = stringToArrayBuffer(patched);
      fileEntries[htmlIdx] = {
        ...fileEntries[htmlIdx],
        size: patchedBuf.byteLength,
        content: patchedBuf,
      };
    }

    const totalBytes = fileEntries.reduce((acc, f) => acc + f.size, 0);
    const normalizedMeta: InstalledAppMetadata = {
      ...rawMeta,
      fileCount: fileEntries.length,
      totalBytes,
      updatedAt: new Date().toISOString(),
    };

    const existing = existingById.get(rawMeta.id);
    if (existing) {
      if (conflictMode === 'skip') {
        skippedCount += 1;
        continue;
      }
      await replaceInstalledAppFiles({
        existingApp: normalizedMeta,
        originName: normalizedMeta.sourceOriginName,
        compiled: {
          ok: true,
          suggestedName: normalizedMeta.name,
          sourceType: normalizedMeta.sourceType,
          entryPoint: normalizedMeta.entryPoint || 'index.html',
          files: fileEntries,
          compilerNotes: normalizedMeta.compilerNotes ?? [],
          warnings: normalizedMeta.warnings ?? [],
          dependencies: normalizedMeta.dependencies,
          detectedEnvKeys: normalizedMeta.detectedEnvKeys ?? [],
          prefilledEnvVars: normalizedMeta.envVars ?? {},
          usesApiRoutes: Boolean(normalizedMeta.usesApiRoutes),
        },
        externalUrl: normalizedMeta.externalUrl,
        apiBaseUrl: normalizedMeta.apiBaseUrl,
        envVars: normalizedMeta.envVars,
      });
      updatedCount += 1;
      appNames.push(normalizedMeta.name);
    } else {
      await saveRestoredApp(normalizedMeta, fileEntries);
      importedCount += 1;
      appNames.push(normalizedMeta.name);
    }
  }

  return {
    importedCount,
    updatedCount,
    skippedCount,
    appNames,
  };
}
