import JSZip from 'jszip';
import type { LoadedInputBundle, RawInputFile } from '../../types/app';

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '__pycache__',
  '.cache',
  '.upm',
  '.pythonlibs',
  'venv',
  '.venv',
  '.next',
]);

const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

export function normalizePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
}

export function shouldIgnorePath(relPath: string): boolean {
  const normalized = normalizePath(relPath);
  if (!normalized) return true;
  const parts = normalized.split('/');
  const fileName = parts[parts.length - 1];
  if (IGNORED_FILES.has(fileName)) return true;
  return parts.some((segment) => IGNORED_SEGMENTS.has(segment));
}

export function stripCommonRootFolder(files: RawInputFile[]): {
  files: RawInputFile[];
  strippedRoot?: string;
} {
  if (files.length === 0) return { files };

  const splitPaths = files.map((f) => normalizePath(f.path).split('/'));
  const allNested = splitPaths.every((parts) => parts.length > 1);
  if (!allNested) {
    return {
      files: files.map((f) => ({ ...f, path: normalizePath(f.path) })),
    };
  }

  const firstSegment = splitPaths[0][0];
  const sameRoot = splitPaths.every((parts) => parts[0] === firstSegment);
  if (!sameRoot) {
    return {
      files: files.map((f) => ({ ...f, path: normalizePath(f.path) })),
    };
  }

  return {
    strippedRoot: firstSegment,
    files: files.map((f) => ({
      ...f,
      path: normalizePath(f.path).slice(firstSegment.length + 1),
    })),
  };
}

export function loadFromFileList(fileList: FileList | File[]): LoadedInputBundle {
  const arr = Array.from(fileList);
  const rawFiles: RawInputFile[] = [];

  for (const file of arr) {
    const rel = normalizePath(
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
    );
    if (shouldIgnorePath(rel)) continue;
    rawFiles.push({
      path: rel,
      size: file.size,
      readArrayBuffer: () => file.arrayBuffer(),
    });
  }

  const { files, strippedRoot } = stripCommonRootFolder(rawFiles);
  return {
    originName: strippedRoot || 'Dossier local',
    inputKind: 'folder',
    files,
  };
}

export async function loadFromZipFile(zipFile: File): Promise<LoadedInputBundle> {
  const buffer = await zipFile.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);
  const rawFiles: RawInputFile[] = [];

  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    const norm = normalizePath(relativePath);
    if (shouldIgnorePath(norm)) return;
    rawFiles.push({
      path: norm,
      size: 0,
      readArrayBuffer: () => entry.async('arraybuffer'),
    });
  });

  const { files, strippedRoot } = stripCommonRootFolder(rawFiles);
  const cleanZipName = zipFile.name.replace(/\.zip$/i, '');

  return {
    originName: strippedRoot || cleanZipName || 'Archive Replit',
    inputKind: 'zip',
    files,
  };
}

interface DirectoryPickerHandle {
  name: string;
  entries(): AsyncIterable<[string, DirectoryPickerHandle | FilePickerHandle]>;
  kind: 'directory';
}

interface FilePickerHandle {
  name: string;
  kind: 'file';
  getFile(): Promise<File>;
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export async function pickFolderWithDirectoryPicker(): Promise<LoadedInputBundle | null> {
  const showDirectoryPicker = (
    window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<DirectoryPickerHandle>;
    }
  ).showDirectoryPicker;

  if (!showDirectoryPicker) return null;

  const rootHandle = await showDirectoryPicker({ mode: 'read' });
  const rawFiles: RawInputFile[] = [];

  async function walk(dir: DirectoryPickerHandle, prefix: string) {
    for await (const [name, handle] of dir.entries()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (shouldIgnorePath(rel)) continue;
      if (handle.kind === 'directory') {
        await walk(handle, rel);
      } else {
        const file = await handle.getFile();
        rawFiles.push({
          path: normalizePath(rel),
          size: file.size,
          readArrayBuffer: () => file.arrayBuffer(),
        });
      }
    }
  }

  await walk(rootHandle, '');

  return {
    originName: rootHandle.name || 'Dossier local',
    inputKind: 'folder',
    files: rawFiles,
  };
}

interface WebkitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: WebkitFileSystemEntry[]) => void, error?: (err: unknown) => void) => void;
  };
}

async function readAllDirectoryEntries(entry: WebkitFileSystemEntry): Promise<WebkitFileSystemEntry[]> {
  if (!entry.createReader) return [];
  const reader = entry.createReader();
  const collected: WebkitFileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<WebkitFileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    collected.push(...batch);
  }
  return collected;
}

export async function isBackupZipFile(file: File): Promise<boolean> {
  if (/\.tfc-backup\.zip$/i.test(file.name)) return true;
  if (!/\.zip$/i.test(file.name)) return false;
  try {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    return Boolean(zip.file('tfc-backup.json'));
  } catch {
    return false;
  }
}

export async function loadFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<{ kind: 'bundle'; bundle: LoadedInputBundle } | { kind: 'backup'; file: File } | null> {
  const droppedFiles = Array.from(dataTransfer.files || []);
  const items = Array.from(dataTransfer.items || []);

  // Single ZIP or Backup ZIP
  if (droppedFiles.length === 1 && /\.zip$/i.test(droppedFiles[0].name)) {
    const file = droppedFiles[0];
    if (await isBackupZipFile(file)) {
      return { kind: 'backup', file };
    }
    return { kind: 'bundle', bundle: await loadFromZipFile(file) };
  }

  // Try directory traversal via webkitGetAsEntry for dropped folders
  const entries: WebkitFileSystemEntry[] = items
    .map(
      (item) =>
        (
          item as unknown as {
            webkitGetAsEntry?: () => WebkitFileSystemEntry | null;
          }
        ).webkitGetAsEntry?.() ?? null
    )
    .filter((e): e is WebkitFileSystemEntry => Boolean(e));

  if (entries.length > 0 && entries.some((e) => e.isDirectory)) {
    const rawFiles: RawInputFile[] = [];

    const walk = async (entry: WebkitFileSystemEntry, prefix: string) => {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (shouldIgnorePath(rel)) return;
      if (entry.isFile && entry.file) {
        const file = await new Promise<File>((resolve, reject) => {
          entry.file!(resolve, reject);
        });
        rawFiles.push({
          path: normalizePath(rel),
          size: file.size,
          readArrayBuffer: () => file.arrayBuffer(),
        });
      } else if (entry.isDirectory) {
        const children = await readAllDirectoryEntries(entry);
        for (const child of children) {
          await walk(child, rel);
        }
      }
    };

    for (const rootEntry of entries) {
      await walk(rootEntry, '');
    }

    const { files, strippedRoot } = stripCommonRootFolder(rawFiles);
    const originName =
      strippedRoot || (entries.length === 1 ? entries[0].name : 'Dossier déposé');
    return {
      kind: 'bundle',
      bundle: {
        originName,
        inputKind: 'folder',
        files,
      },
    };
  }

  if (droppedFiles.length > 0) {
    return {
      kind: 'bundle',
      bundle: loadFromFileList(droppedFiles),
    };
  }

  return null;
}
