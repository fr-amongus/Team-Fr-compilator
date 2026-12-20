// Helper to read app files from Electron disk or IndexedDB for export

const DB_NAME = 'tfc-compilator-db';
const DB_VERSION = 1;
const FILES_STORE = 'files';

interface StoredFileRecord {
  key: string;
  appId: string;
  path: string;
  mimeType: string;
  size: number;
  content: ArrayBuffer;
}

export interface ExportFileEntry {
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
      if (!db.objectStoreNames.contains('apps')) {
        db.createObjectStore('apps', { keyPath: 'id' });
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

export async function idbGetAppFiles(appId: string): Promise<ExportFileEntry[]> {
  if (window.tfcElectron?.exportAppFiles) {
    const files = await window.tfcElectron.exportAppFiles(appId);
    return files.map((file) => {
      const binary = atob(file.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return {
        path: file.path,
        mimeType: file.mimeType,
        size: file.size,
        content: bytes.buffer,
      };
    });
  }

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
