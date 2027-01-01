import React, { useMemo, useRef, useState } from 'react';
import {
  ArchiveRestore,
  Code2,
  Cpu,
  Download,
  FileJson,
  FolderSync,
  HardDrive,
  History,
  KeyRound,
  Laptop,
  Loader2,
  Package,
  Play,
  Plus,
  Search,
  Smartphone,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import type {
  InstalledAppMetadata,
  LoadedInputBundle,
  StorageEnvironmentInfo,
} from '../types/app';
import { loadFromDataTransfer } from '../services/compiler/inputLoader';
import { formatBytes, formatDateFr } from '../utils/iconHelpers';
import { AppIcon } from './AppIcon';

declare const __APP_VERSION__: string;

interface HomeViewProps {
  apps: InstalledAppMetadata[];
  envInfo: StorageEnvironmentInfo | null;
  appVersion?: string;
  bannerMessage?: { tone: 'success' | 'error'; text: string } | null;
  onDismissBanner?: () => void;
  onNewApp: () => void;
  onLaunchApp: (app: InstalledAppMetadata) => void;
  onChangeFiles: (app: InstalledAppMetadata) => void;
  onDeleteApp: (app: InstalledAppMetadata) => void;
  onInspectJson: (app: InstalledAppMetadata) => void;
  onExportNative: (app: InstalledAppMetadata) => void;
  onOpenSettings: (app: InstalledAppMetadata) => void;
  onDropBundle: (bundle: LoadedInputBundle) => void;
  onExportBackup: (singleApp?: InstalledAppMetadata) => Promise<void>;
  onImportBackupFile: (file: File) => Promise<void>;
  onOpenChangelog: () => void;
}

function getSourceBadge(app: InstalledAppMetadata) {
  if (app.externalUrl) {
    return { label: 'Connecté HTTPS', cls: 'border-emerald-400/25 bg-emerald-500/15 text-emerald-300' };
  }
  switch (app.sourceType) {
    case 'replit-compiled':
      return { label: 'Replit compilé', cls: 'border-cyan-400/25 bg-cyan-500/15 text-cyan-300' };
    case 'replit-static':
      return { label: 'Replit Web', cls: 'border-indigo-400/25 bg-indigo-500/15 text-indigo-300' };
    case 'web-pack':
      return { label: 'Pack Web', cls: 'border-emerald-400/25 bg-emerald-500/15 text-emerald-300' };
    default:
      return { label: 'App Locale', cls: 'border-slate-400/20 bg-slate-700/40 text-slate-300' };
  }
}

export const HomeView: React.FC<HomeViewProps> = ({
  apps,
  envInfo,
  appVersion: propAppVersion,
  bannerMessage,
  onDismissBanner,
  onNewApp,
  onLaunchApp,
  onChangeFiles,
  onDeleteApp,
  onInspectJson,
  onExportNative,
  onOpenSettings,
  onDropBundle,
  onExportBackup,
  onImportBackupFile,
  onOpenChangelog,
}) => {
  const [query, setQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const appVersion =
    propAppVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.1');

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter(
      (a) => a.name.toLowerCase().includes(q) || a.sourceOriginName.toLowerCase().includes(q)
    );
  }, [apps, query]);

  const platformBadge = useMemo(() => {
    if (!envInfo) return { icon: Laptop, text: 'Windows & Android' };
    if (envInfo.platform === 'windows-electron') return { icon: Laptop, text: 'Windows Desktop' };
    if (envInfo.platform === 'android-capacitor') return { icon: Smartphone, text: 'Android Native' };
    return { icon: Cpu, text: 'Windows • Android PWA' };
  }, [envInfo]);

  const PlatformIcon = platformBadge.icon;

  const handleDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!isDraggingOver) setIsDraggingOver(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDraggingOver(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    try {
      const result = await loadFromDataTransfer(e.dataTransfer);
      if (!result) return;
      if (result.kind === 'backup') {
        setBackupBusy(true);
        try {
          await onImportBackupFile(result.file);
        } finally {
          setBackupBusy(false);
        }
      } else {
        onDropBundle(result.bundle);
      }
    } catch {
      // Ignore invalid non-file drops
    }
  };

  return (
    <div
      className="min-h-screen bg-[#090d16] text-slate-100"
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={backupInputRef}
        type="file"
        accept=".zip,.tfc-backup.zip,application/zip"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBackupBusy(true);
          try {
            await onImportBackupFile(file);
          } finally {
            setBackupBusy(false);
          }
        }}
      />

      {isDraggingOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-indigo-950/70 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-cyan-400 bg-[#0d1424]/95 px-10 py-8 text-center shadow-2xl">
            <UploadCloud size={44} className="text-cyan-400" />
            <p className="text-lg font-bold text-white">
              Déposez un dossier, un .zip Replit ou une sauvegarde .tfc-backup.zip
            </p>
            <p className="text-xs text-slate-300">
              L’import ou la restauration démarre automatiquement.
            </p>
          </div>
        </div>
      )}

      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -left-24 -top-24 h-96 w-96 rounded-full bg-indigo-600/12 blur-[120px]" />
        <div className="absolute -right-24 top-1/3 h-80 w-80 rounded-full bg-cyan-500/10 blur-[120px]" />
      </div>

      <div className="relative mx-auto flex max-w-6xl flex-col px-4 pb-24 pt-6 sm:px-6 sm:pb-12 lg:px-8">
        {/* Top Bar */}
        <header className="flex flex-col gap-4 border-b border-white/10 pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 via-blue-600 to-cyan-500 shadow-lg shadow-indigo-500/25 ring-1 ring-white/20">
              <Code2 size={24} className="text-white" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                  Team Fr Compilator
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-slate-800/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                  <PlatformIcon size={12} className="text-cyan-400" />
                  {platformBadge.text}
                </span>
                <button
                  type="button"
                  onClick={onOpenChangelog}
                  title="Voir les nouveautés et vérifier les mises à jour GitHub"
                  className="inline-flex items-center gap-1 rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                >
                  <History size={11} />
                  v{appVersion}
                </button>
              </div>
              <p className="mt-0.5 text-xs text-slate-400 sm:text-sm">
                Compilez, stockez et lancez vos applications locales &amp; projets Replit.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => backupInputRef.current?.click()}
              title="Importer une sauvegarde portable (.tfc-backup.zip)"
              className="inline-flex items-center gap-1.5 rounded-2xl border border-white/10 bg-slate-800/80 px-3.5 py-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
            >
              {backupBusy ? (
                <Loader2 size={14} className="animate-spin text-cyan-400" />
              ) : (
                <ArchiveRestore size={14} className="text-cyan-400" />
              )}
              <span>Restaurer</span>
            </button>

            {apps.length > 0 && (
              <button
                type="button"
                disabled={backupBusy}
                onClick={async () => {
                  setBackupBusy(true);
                  try {
                    await onExportBackup();
                  } finally {
                    setBackupBusy(false);
                  }
                }}
                title="Exporter toutes les apps, icônes et Secrets en .tfc-backup.zip"
                className="inline-flex items-center gap-1.5 rounded-2xl border border-white/10 bg-slate-800/80 px-3.5 py-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                <Download size={14} className="text-emerald-400" />
                <span>Sauvegarder</span>
              </button>
            )}

            <button
              type="button"
              onClick={onNewApp}
              className="hidden items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:brightness-110 active:scale-[0.98] sm:inline-flex"
            >
              <Plus size={18} />
              Nouvelle application
            </button>
          </div>
        </header>

        {bannerMessage && (
          <div
            className={`mt-4 flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
              bannerMessage.tone === 'success'
                ? 'border-emerald-500/30 bg-emerald-950/35 text-emerald-200'
                : 'border-rose-500/30 bg-rose-950/35 text-rose-200'
            }`}
          >
            <span>{bannerMessage.text}</span>
            {onDismissBanner && (
              <button
                type="button"
                onClick={onDismissBanner}
                className="rounded-lg px-2 py-1 text-[11px] opacity-80 hover:bg-white/10 hover:opacity-100"
              >
                Fermer
              </button>
            )}
          </div>
        )}

        {/* Stats + Search */}
        <section className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-900/70 px-3 py-2 text-slate-200">
              <Sparkles size={14} className="text-indigo-400" />
              <strong className="font-semibold text-white">{apps.length}</strong>{' '}
              application{apps.length > 1 ? 's' : ''} installée{apps.length > 1 ? 's' : ''}
            </span>
            {envInfo && (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-900/70 px-3 py-2">
                <HardDrive size={14} className="text-cyan-400" />
                <span>{formatBytes(envInfo.totalBytes)} utilisés</span>
              </span>
            )}
          </div>

          {apps.length > 0 && (
            <div className="relative w-full sm:w-72">
              <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Rechercher une application…"
                className="w-full rounded-xl border border-white/10 bg-slate-900/80 py-2 pl-9 pr-3 text-sm text-white placeholder-slate-500 outline-none transition focus:border-indigo-500"
              />
            </div>
          )}
        </section>

        {/* Apps Grid or Empty State */}
        <section className="mt-6">
          {apps.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/15 bg-slate-900/40 px-6 py-16 text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-400/25">
                <Code2 size={32} />
              </div>
              <h2 className="text-lg font-bold text-white sm:text-xl">
                Aucune application installée
              </h2>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
                Ajoutez votre première application depuis un dossier local, un export{' '}
                <strong className="text-slate-200">Replit (.zip ou dossier)</strong> ou une URL HTTPS.
              </p>
              <button
                type="button"
                onClick={onNewApp}
                className="mt-6 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:brightness-110"
              >
                <Plus size={18} />
                Nouvelle application
              </button>
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
              Aucune application ne correspond à « {query} ».
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredApps.map((app) => {
                const badge = getSourceBadge(app);
                const confirmingDelete = confirmDeleteId === app.id;
                const missingSecretsCount = (app.detectedEnvKeys ?? []).filter(
                  (k) => !app.envVars?.[k]
                ).length;
                const needsApiHint =
                  !app.externalUrl &&
                  ((app.usesApiRoutes && !app.apiBaseUrl) || missingSecretsCount > 0);

                return (
                  <article
                    key={app.id}
                    className="group flex flex-col justify-between rounded-3xl border border-white/10 bg-[#0e1525]/90 p-5 shadow-xl shadow-black/25 transition hover:border-indigo-400/35 hover:bg-[#111a2e]"
                  >
                    <div>
                      <div className="flex items-start gap-3.5">
                        <AppIcon
                          name={app.name}
                          iconDataUrl={app.iconDataUrl}
                          preset={app.iconPreset}
                          size="lg"
                        />
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-base font-bold text-white">{app.name}</h3>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                              {badge.label}
                            </span>
                            {app.apiBaseUrl && (
                              <span className="inline-flex items-center rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                                Proxy API actif
                              </span>
                            )}
                            <span className="text-[11px] text-slate-400">
                              {app.fileCount} fichiers • {formatBytes(app.totalBytes)}
                            </span>
                          </div>
                          <p className="mt-1.5 truncate text-[11px] text-slate-500">
                            Mis à jour : {formatDateFr(app.updatedAt)}
                          </p>
                          {needsApiHint && (
                            <button
                              type="button"
                              onClick={() => onOpenSettings(app)}
                              className="mt-2 inline-flex items-center gap-1 rounded-lg border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/20"
                            >
                              <KeyRound size={11} />
                              Secrets / API à configurer
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Primary Actions */}
                    <div className="mt-5 space-y-2 border-t border-white/10 pt-4">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onLaunchApp(app)}
                          className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:brightness-110 active:scale-[0.98]"
                        >
                          <Play size={14} className="fill-current" />
                          Lancer
                        </button>

                        <button
                          type="button"
                          onClick={() => onChangeFiles(app)}
                          title="Changer les fichiers sans perdre le nom ni l'icône"
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-slate-800/90 px-3 py-2.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/40 hover:bg-slate-700"
                        >
                          <FolderSync size={14} className="text-cyan-400" />
                          <span>Changer</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onExportNative(app)}
                          title="Compiler en .exe / .apk"
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/15 px-3 py-2.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
                        >
                          <Package size={14} />
                          <span>.EXE</span>
                        </button>
                      </div>

                      {/* Secondary */}
                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center gap-1">
                          {!app.externalUrl && (
                            <button
                              type="button"
                              onClick={() => onOpenSettings(app)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-amber-300/90 transition hover:bg-amber-500/10 hover:text-amber-200"
                            >
                              <KeyRound size={13} />
                              Secrets &amp; API
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onInspectJson(app)}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-400 transition hover:bg-white/5 hover:text-slate-200"
                          >
                            <FileJson size={13} />
                            JSON
                          </button>
                          <button
                            type="button"
                            onClick={() => void onExportBackup(app)}
                            title="Exporter cette application en sauvegarde .tfc-backup.zip"
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-400 transition hover:bg-white/5 hover:text-emerald-300"
                          >
                            <Download size={13} />
                            Backup
                          </button>
                        </div>

                        {!confirmingDelete ? (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(app.id)}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-400"
                          >
                            <Trash2 size={13} />
                            Supprimer
                          </button>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg px-2 py-1 text-[11px] text-slate-400 hover:bg-white/5"
                            >
                              Annuler
                            </button>
                            <button
                              type="button"
                              onClick={() => { setConfirmDeleteId(null); onDeleteApp(app); }}
                              className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                            >
                              Confirmer
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Mobile FAB */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-[#090d16]/95 p-3 backdrop-blur-md sm:hidden">
        <button
          type="button"
          onClick={onNewApp}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 to-cyan-600 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 active:scale-[0.98]"
        >
          <Plus size={18} />
          Nouvelle application
        </button>
      </div>
    </div>
  );
};
