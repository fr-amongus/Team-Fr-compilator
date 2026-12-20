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
