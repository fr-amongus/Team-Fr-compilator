export type AppSourceType =
  | 'static'
  | 'replit-static'
  | 'replit-compiled'
  | 'web-pack';

export type PresetIconKey =
  | 'rocket'
  | 'code'
  | 'gamepad'
  | 'globe'
  | 'cpu'
  | 'layers'
  | 'sparkles'
  | 'terminal';

export interface InstalledAppMetadata {
  id: string;
  name: string;
  iconDataUrl: string;
  iconPreset?: {
    icon: PresetIconKey;
    gradient: string;
  };
  entryPoint: string;
  /** Public HTTPS destination used when the app is a website connection. */
  externalUrl?: string;
  /** Optional backend server base URL (e.g. https://my-app.replit.app) for /api proxy. */
  apiBaseUrl?: string;
  /** Environment / Secret keys detected in the project source. */
  detectedEnvKeys?: string[];
  /** User-configured Secrets / environment variables injected into the app. */
  envVars?: Record<string, string>;
  /** Whether the project calls /api/* routes. */
  usesApiRoutes?: boolean;
  /** Internal Electron versioned folder name (e.g. files-abc123). */
  storageDir?: string;
  sourceType: AppSourceType;
  sourceOriginName: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
  compilerNotes: string[];
  warnings: string[];
  dependencies?: Record<string, string>;
}

export interface StoredFileEntry {
  path: string;
  mimeType: string;
  size: number;
  content: ArrayBuffer;
}

export interface RawInputFile {
  path: string;
  size: number;
  readArrayBuffer: () => Promise<ArrayBuffer>;
}

export interface LoadedInputBundle {
  originName: string;
  inputKind: 'folder' | 'zip';
  files: RawInputFile[];
}

export interface CompileAnalysisResult {
  ok: boolean;
  suggestedName: string;
  suggestedIconDataUrl?: string;
  sourceType: AppSourceType;
  entryPoint: string;
  files: StoredFileEntry[];
  compilerNotes: string[];
  warnings: string[];
  fatalError?: string;
  dependencies?: Record<string, string>;
  detectedEnvKeys: string[];
  prefilledEnvVars: Record<string, string>;
  usesApiRoutes: boolean;
}

export interface VerificationResult {
  ok: boolean;
  app?: InstalledAppMetadata;
  fileCount: number;
  entryFound: boolean;
  error?: string;
}

export interface StorageEnvironmentInfo {
  platform: 'windows-electron' | 'android-capacitor' | 'web-pwa';
  storageLabel: string;
  serviceWorkerReady: boolean;
  appCount: number;
  totalBytes: number;
}
