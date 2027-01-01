import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  FolderSync,
  Globe2,
  KeyRound,
  Maximize2,
  Monitor,
  Package,
  RotateCw,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import type { InstalledAppMetadata } from '../types/app';
import { resolveAppLaunchTarget, type LaunchTarget } from '../services/storage/appStorage';
import { AppIcon } from './AppIcon';

interface RuntimeLogEntry {
  id: number;
  kind: 'runtime' | 'network';
  level: string;
  message: string;
  stack?: string;
  method?: string;
  url?: string;
  status?: number;
  durationMs?: number;
}

interface AppRunnerProps {
  app: InstalledAppMetadata;
  onExit: () => void;
  onChangeFiles: (app: InstalledAppMetadata) => void;
  onExportNative: (app: InstalledAppMetadata) => void;
  onOpenSettings: (app: InstalledAppMetadata) => void;
}

export const AppRunner: React.FC<AppRunnerProps> = ({
  app,
  onExit,
  onChangeFiles,
  onExportNative,
  onOpenSettings,
}) => {
  const [target, setTarget] = useState<LaunchTarget | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [viewportMode, setViewportMode] = useState<'full' | 'mobile'>('full');
  const [logs, setLogs] = useState<RuntimeLogEntry[]>([]);
  const [showConsole, setShowConsole] = useState(false);
  const [consoleDismissed, setConsoleDismissed] = useState(false);
  const [externalOpenError, setExternalOpenError] = useState<string | null>(null);

  const legacySiteUrl = (() => {
    if (app.externalUrl || app.fileCount !== 1 || app.sourceType === 'replit-compiled') {
      return undefined;
    }
    try {
      const url = new URL(`https://${app.sourceOriginName}`);
      return url.hostname === app.sourceOriginName.toLowerCase() ? url.href : undefined;
    } catch {
      return undefined;
    }
  })();
  const externalAppUrl = app.externalUrl || legacySiteUrl;

  useEffect(() => {
    if (externalAppUrl) return;
    let active = true;
    setTarget(null);
    setLogs([]);
    setShowConsole(false);
    setConsoleDismissed(false);
    resolveAppLaunchTarget(app).then((resolved) => {
      if (active) setTarget(resolved);
    });
    return () => {
      active = false;
    };
  }, [app, reloadKey, externalAppUrl]);

  useEffect(() => {
    if (!externalAppUrl || !window.tfcElectron) return;
    window.tfcElectron.openExternalApp(externalAppUrl, app.name).catch((error) => {
      setExternalOpenError(
        error instanceof Error ? error.message : 'Impossible d’ouvrir le site.'
      );
    });
  }, [app.id, externalAppUrl, app.name]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | {
            source?: string;
            kind?: 'runtime' | 'network';
            level?: string;
            message?: string;
            stack?: string;
            method?: string;
            url?: string;
            status?: number;
            durationMs?: number;
          }
        | undefined;
      if (!data || data.source !== 'tfc-app-runtime' || !data.message) return;
      const kind = data.kind === 'network' ? 'network' : 'runtime';
      setLogs((prev) => [
        ...prev.slice(-79),
        {
          id: Date.now() + Math.random(),
          kind,
          level: data.level || 'error',
          message: data.message!,
          stack: data.stack,
          method: data.method,
          url: data.url,
          status: data.status,
          durationMs: data.durationMs,
        },
      ]);
      // Only auto-open console on JS runtime crashes or severe 5xx/0 backend outages
      if (
        !consoleDismissed &&
        (kind === 'runtime' || (data.status !== undefined && (data.status >= 500 || data.status === 0)))
      ) {
        setShowConsole(true);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [consoleDismissed]);

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#060911] text-slate-100">
      {/* Top Runner Control Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#0b1120]/95 px-3 backdrop-blur-md sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 active:scale-95"
          >
            <ArrowLeft size={15} />
            <span className="hidden sm:inline">Accueil</span>
          </button>

          <div className="flex min-w-0 items-center gap-2.5 pl-1">
            <AppIcon
              name={app.name}
              iconDataUrl={app.iconDataUrl}
              preset={app.iconPreset}
              size="sm"
            />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-white">{app.name}</h2>
              <p className="truncate text-[11px] text-slate-400">
                Team Fr Compilator • {externalAppUrl ? 'Connecté HTTPS' : app.entryPoint}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {!externalAppUrl && (
            <div className="hidden items-center rounded-xl border border-white/10 bg-slate-900/90 p-0.5 md:flex">
              <button
                type="button"
                onClick={() => setViewportMode('full')}
                title="Plein écran"
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs transition ${
                  viewportMode === 'full'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Monitor size={14} />
                <span>Desktop</span>
              </button>
              <button
                type="button"
                onClick={() => setViewportMode('mobile')}
                title="Aperçu mobile Android"
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs transition ${
                  viewportMode === 'mobile'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Smartphone size={14} />
                <span>Mobile</span>
              </button>
            </div>
          )}

          {!externalAppUrl && (
            <button
              type="button"
              onClick={() => setShowConsole((v) => !v)}
              title="Console et erreurs d'exécution"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                logs.length > 0
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                  : 'border-white/10 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Terminal size={14} />
              <span className="hidden sm:inline">Console</span>
              {logs.length > 0 && (
                <span className="rounded-full bg-rose-500 px-1.5 py-0.2 text-[10px] font-bold text-white">
                  {logs.length}
                </span>
              )}
            </button>
          )}

          {!externalAppUrl && (
            <button
              type="button"
              onClick={() => onOpenSettings(app)}
              title="Configurer les Secrets & Proxy API"
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/25 bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/25"
            >
              <KeyRound size={14} />
              <span className="hidden lg:inline">Secrets &amp; API</span>
            </button>
          )}

          {!externalAppUrl && (
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              title="Recharger l'application"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              <RotateCw size={14} />
              <span className="hidden sm:inline">Recharger</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onExportNative(app)}
            title="Compiler en .exe ou .apk"
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <Package size={14} />
            <span className="hidden lg:inline">.EXE / .APK</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeFiles(app)}
            title="Changer les fichiers"
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/25 bg-indigo-500/15 px-2.5 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
          >
            <FolderSync size={14} />
            <span className="hidden sm:inline">Changer les fichiers</span>
          </button>
        </div>
      </header>

      {/* Embedded App Viewport */}
      <main className="relative flex flex-1 items-center justify-center overflow-hidden bg-[#05080f]">
        {externalAppUrl ? (
          <div className="mx-4 flex max-w-xl flex-col items-center gap-4 rounded-3xl border border-white/10 bg-[#0d1424] p-8 text-center shadow-2xl sm:mx-auto">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-300">
              <Globe2 size={26} />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-white">
                {app.name} s’ouvre dans sa fenêtre
              </h3>
              <p className="mt-2 text-sm leading-6 text-slate-300">
                Ce site utilise son serveur et ses Secrets en ligne. Il s’ouvre directement dans une fenêtre dédiée pour conserver la connexion, la météo et toutes ses API.
              </p>
            </div>
            {externalOpenError && (
              <p className="text-sm text-rose-300">{externalOpenError}</p>
            )}
            <button
              type="button"
              onClick={() => {
                if (window.tfcElectron) {
                  void window.tfcElectron
                    .openExternalApp(externalAppUrl, app.name)
                    .catch((error) =>
                      setExternalOpenError(
                        error instanceof Error
                          ? error.message
                          : 'Impossible d’ouvrir le site.'
                      )
                    );
                } else {
                  window.open(externalAppUrl, '_blank', 'noopener,noreferrer');
                }
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500"
            >
              <ExternalLink size={16} />
              Ouvrir {app.name}
            </button>
          </div>
        ) : !target ? (
          <div className="flex flex-col items-center gap-2 text-sm text-slate-400">
            <Maximize2 size={22} className="animate-pulse text-indigo-400" />
            <span>Chargement de la fenêtre d’exécution…</span>
          </div>
        ) : (
          <div
            className={
              viewportMode === 'mobile'
                ? 'my-4 h-[min(844px,calc(100%-2rem))] w-[min(390px,calc(100%-2rem))] overflow-hidden rounded-[32px] border-4 border-slate-700 bg-white shadow-2xl shadow-black/70'
                : 'h-full w-full bg-white'
            }
          >
            <iframe
              key={`${app.id}-${reloadKey}-${target.mode}-${app.updatedAt}`}
              title={app.name}
              src={target.mode === 'url' ? target.url : undefined}
              srcDoc={target.mode === 'srcdoc' ? target.srcDoc : undefined}
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
              className="h-full w-full border-0 bg-white"
            />
          </div>
        )}

        {/* Runtime & Network Diagnostic Drawer */}
        {showConsole && (
          <div className="absolute inset-x-0 bottom-0 z-20 flex max-h-72 flex-col border-t border-white/15 bg-[#0b1120]/95 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <AlertTriangle
                  size={14}
                  className={logs.length > 0 ? 'text-rose-400' : 'text-emerald-400'}
                />
                <span>
                  Diagnostic ({logs.filter((l) => l.kind === 'runtime').length} JS •{' '}
                  {logs.filter((l) => l.kind === 'network').length} Réseau / API)
                </span>
              </div>
              <div className="flex items-center gap-2">
                {logs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-white/10"
                  >
                    Vider
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onChangeFiles(app)}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600/80 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                >
                  <FolderSync size={12} />
                  Recompiler / Changer les fichiers
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowConsole(false);
                    setConsoleDismissed(true);
                  }}
                  className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto p-3 font-mono text-xs">
              {logs.length === 0 ? (
                <p className="text-slate-400">
                  Aucune erreur JS ni erreur HTTP (&ge; 400) détectée. Les appels <code className="text-slate-300">fetch</code> / <code className="text-slate-300">XHR</code> en échec apparaîtront ici en temps réel avec leur code statut et chemin exact.
                </p>
              ) : (
                logs.map((entry) => {
                  const isNet = entry.kind === 'network';
                  const isWarn = entry.level === 'warn';
                  return (
                    <div
                      key={entry.id}
                      className={`rounded-lg border p-2.5 ${
                        isNet && isWarn
                          ? 'border-amber-500/30 bg-amber-950/35 text-amber-200'
                          : 'border-rose-500/25 bg-rose-950/40 text-rose-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                              isNet
                                ? isWarn
                                  ? 'bg-amber-500/25 text-amber-200'
                                  : 'bg-rose-500/30 text-rose-100'
                                : 'bg-rose-500/25 text-rose-200'
                            }`}
                          >
                            {isNet ? `HTTP ${entry.status ?? 'ERR'}` : 'JS'}
                          </span>
                          <span className="break-all">{entry.message}</span>
                        </div>
                        {typeof entry.durationMs === 'number' && (
                          <span className="text-[10px] opacity-70">{entry.durationMs} ms</span>
                        )}
                      </div>
                      {entry.stack && (
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-[10px] opacity-80">
                          {entry.stack}
                        </pre>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
