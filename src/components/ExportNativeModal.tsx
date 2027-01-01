import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderOpen,
  KeyRound,
  Loader2,
  Monitor,
  Package,
  RefreshCw,
  Smartphone,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { InstalledAppMetadata } from '../types/app';
import type {
  NativeBuildResult,
  ToolchainCheckResult,
} from '../services/storage/appStorage';
import { idbGetAppFiles } from '../services/storage/appExportHelper';
import { buildRuntimeConfigScript } from '../services/compiler/runtimeConfigBuilder';
import { AppIcon } from './AppIcon';
import { formatBytes } from '../utils/iconHelpers';

interface ExportNativeModalProps {
  app: InstalledAppMetadata;
  onClose: () => void;
}

type ExportTarget = 'exe' | 'apk';

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const ExportNativeModal: React.FC<ExportNativeModalProps> = ({ app, onClose }) => {
  const [target, setTarget] = useState<ExportTarget>('exe');
  const [toolchain, setToolchain] = useState<ToolchainCheckResult | null>(null);
  const [checkingTools, setCheckingTools] = useState(true);
  const [hasLocalBuilder, setHasLocalBuilder] = useState(false);

  const [installingTools, setInstallingTools] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [buildResult, setBuildResult] = useState<NativeBuildResult | null>(null);
  const [zipFallbackName, setZipFallbackName] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);

  const refreshToolchain = useCallback(async (fmt: ExportTarget) => {
    setCheckingTools(true);
    setFatalError(null);
    try {
      if (window.tfcElectron?.checkToolchain) {
        const res = await window.tfcElectron.checkToolchain(fmt);
        setToolchain(res);
        setHasLocalBuilder(true);
        return;
      }

      const resp = await fetch(`/api/native/check?target=${fmt}`);
      if (resp.ok && resp.headers.get('content-type')?.includes('application/json')) {
        const data = (await resp.json()) as ToolchainCheckResult;
        setToolchain(data);
        setHasLocalBuilder(true);
        return;
      }
      setToolchain(null);
      setHasLocalBuilder(false);
    } catch {
      setToolchain(null);
      setHasLocalBuilder(false);
    } finally {
      setCheckingTools(false);
    }
  }, []);

  useEffect(() => {
    setBuildResult(null);
    setZipFallbackName(null);
    setFatalError(null);
    setLogs([]);
    void refreshToolchain(target);
  }, [target, refreshToolchain]);

  useEffect(() => {
    if (!window.tfcElectron?.onBuildLog) return;
    return window.tfcElectron.onBuildLog((line) => {
      setLogs((prev) => [...prev.slice(-120), line]);
    });
  }, []);

  useEffect(() => {
    const busyNow = exporting || installingTools;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyNow) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exporting, installingTools, onClose]);

  const handleInstallTools = async () => {
    setInstallingTools(true);
    setFatalError(null);
    setLogs((prev) => [...prev, `Vérification et installation des outils ${target.toUpperCase()}…`]);
    try {
      if (window.tfcElectron?.installMissingTools) {
        const updated = await window.tfcElectron.installMissingTools(target);
        setToolchain(updated);
      } else {
        const resp = await fetch('/api/native/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target }),
        });
        const data = (await resp.json()) as ToolchainCheckResult & {
          logs?: string[];
          error?: string;
        };
        if (!resp.ok || data.error) {
          throw new Error(data.error || 'Échec installation des outils.');
        }
        if (data.logs?.length) {
          setLogs((prev) => [...prev, ...data.logs!]);
        }
        setToolchain(data);
      }
    } catch (err) {
      setFatalError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingTools(false);
    }
  };

  const handleCompile = async () => {
    setExporting(true);
    setFatalError(null);
    setBuildResult(null);
    setZipFallbackName(null);
    setLogs([`Préparation de la compilation ${target.toUpperCase()} pour "${app.name}"…`]);

    const configScriptText = buildRuntimeConfigScript({
      apiBaseUrl: app.apiBaseUrl,
      envVars: app.envVars,
    });

    try {
      if (hasLocalBuilder && window.tfcElectron?.buildNativeTarget) {
        const res = await window.tfcElectron.buildNativeTarget({
          target,
          appMeta: app,
          configScriptText,
        });
        setBuildResult(res);
        await refreshToolchain(target);
        return;
      }

      if (hasLocalBuilder) {
        const rawFiles = await idbGetAppFiles(app.id);
        const serialized = rawFiles.map((f) => ({
          path: f.path,
          mimeType: f.mimeType,
          size: f.size,
          base64: bufferToBase64(f.content),
        }));
        const resp = await fetch('/api/native/build', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            target,
            appMeta: app,
            files: serialized,
            configScriptText,
          }),
        });
        const data = (await resp.json()) as NativeBuildResult & { error?: string };
        if (!resp.ok || data.error) {
          throw new Error(data.error || 'Échec de la compilation native.');
        }
        if (data.logs?.length) {
          setLogs((prev) => [...prev, ...data.logs!]);
        }
        setBuildResult(data);
        if (data.downloadUrl) {
          const a = document.createElement('a');
          a.href = data.downloadUrl;
          a.download = data.fileName;
          a.click();
        }
        await refreshToolchain(target);
        return;
      }

      // Pure remote/mobile web fallback -> downloadable project archive
      const blob =
        target === 'exe'
          ? await (await import('../services/export/exeExporter')).generateExePackage(app)
          : await (await import('../services/export/apkExporter')).generateApkPackage(app);

      const url = URL.createObjectURL(blob);
      const fileName = `${app.name.replace(/[^a-zA-Z0-9_-]/g, '_')}-${target === 'exe' ? 'windows' : 'android'}-build.zip`;
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setZipFallbackName(fileName);
    } catch (err) {
      setFatalError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const envCount = Object.keys(app.envVars ?? {}).length;
  const busy = exporting || installingTools;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0d1424] shadow-2xl sm:rounded-3xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-400/25">
              <Package size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                Compilateur natif (.EXE / .APK)
              </h2>
              <p className="text-xs text-slate-400">
                Vérifie les outils, installe ce qui manque si besoin et compile directement.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
          {/* App Summary */}
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-900/60 p-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <AppIcon
                name={app.name}
                iconDataUrl={app.iconDataUrl}
                preset={app.iconPreset}
                size="md"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">{app.name}</p>
                <p className="text-xs text-slate-400">
                  {app.fileCount} fichiers • {formatBytes(app.totalBytes)} • {app.sourceType}
                </p>
              </div>
            </div>
            {(app.apiBaseUrl || envCount > 0) && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/25 bg-amber-500/10 px-2.5 py-1 text-[10px] font-semibold text-amber-200">
                <KeyRound size={11} />
                Config incluse
              </span>
            )}
          </div>

          {/* Target Selector */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => setTarget('exe')}
              className={`flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition ${
                target === 'exe'
                  ? 'border-indigo-400/50 bg-indigo-500/15 ring-1 ring-indigo-500/40'
                  : 'border-white/10 bg-slate-900/60 hover:border-white/20'
              }`}
            >
              <Monitor
                size={22}
                className={target === 'exe' ? 'text-indigo-300' : 'text-slate-400'}
              />
              <div>
                <div className="text-sm font-bold text-white">.EXE Windows</div>
                <div className="mt-0.5 text-xs text-slate-400">
                  Exécutable autonome portable (sans terminal)
                </div>
              </div>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => setTarget('apk')}
              className={`flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition ${
                target === 'apk'
                  ? 'border-cyan-400/50 bg-cyan-500/15 ring-1 ring-cyan-500/40'
                  : 'border-white/10 bg-slate-900/60 hover:border-white/20'
              }`}
            >
              <Smartphone
                size={22}
                className={target === 'apk' ? 'text-cyan-300' : 'text-slate-400'}
              />
              <div>
                <div className="text-sm font-bold text-white">.APK Android</div>
                <div className="mt-0.5 text-xs text-slate-400">
                  Package Android installable (Capacitor + SDK)
                </div>
              </div>
            </button>
          </div>

          {/* Toolchain Diagnostic Box */}
          <div className="space-y-2.5 rounded-2xl border border-white/10 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-slate-200 uppercase">
                <Wrench size={14} className="text-cyan-400" />
                État des outils requis
              </div>
              {hasLocalBuilder && (
                <button
                  type="button"
                  disabled={busy || checkingTools}
                  onClick={() => void refreshToolchain(target)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-400 hover:bg-white/5 hover:text-white"
                >
                  <RefreshCw size={12} className={checkingTools ? 'animate-spin' : ''} />
                  Actualiser
                </button>
              )}
            </div>

            {checkingTools ? (
              <div className="flex items-center gap-2 py-2 text-xs text-slate-400">
                <Loader2 size={14} className="animate-spin text-indigo-400" />
                Vérification des versions installées et des dernières versions…
              </div>
            ) : !hasLocalBuilder ? (
              <div className="rounded-xl border border-amber-500/25 bg-amber-950/25 p-3 text-xs text-amber-200">
                Mode navigateur distant : la compilation directe sur ce PC nécessite d’ouvrir l’application Windows{' '}
                <strong>Team Fr Compilator.exe</strong> (ou le serveur local). Un projet ZIP prêt-à-compiler sera généré.
              </div>
            ) : toolchain ? (
              <div className="space-y-2">
                {toolchain.tools.map((tool) => (
                  <div
                    key={tool.id}
                    className={`flex items-start justify-between gap-3 rounded-xl border p-3 text-xs ${
                      tool.status === 'installed'
                        ? 'border-emerald-500/25 bg-emerald-950/20 text-emerald-100'
                        : 'border-amber-500/30 bg-amber-950/25 text-amber-100'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      {tool.status === 'installed' ? (
                        <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-400" />
                      )}
                      <div>
                        <div className="font-semibold">{tool.name}</div>
                        <div className="mt-0.5 text-[11px] opacity-80">{tool.description}</div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[10px]">
                      <div className={tool.status === 'installed' ? 'text-emerald-300' : 'text-amber-300'}>
                        {tool.installedVersion || 'Manquant'}
                      </div>
                      <div className="text-slate-400">Dernière : {tool.latestVersion}</div>
                    </div>
                  </div>
                ))}

                {!toolchain.allReady ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <span>
                      Il manque {toolchain.missingTools.length} outil(s) ({toolchain.missingTools.map((m) => m.name).join(', ')}). Ils seront installés automatiquement.
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleInstallTools}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      {installingTools ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Download size={13} />
                      )}
                      Installer maintenant
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    ✓ Tout est bon : tous les outils requis sont déjà installés. Dossier de sortie :{' '}
                    <code className="text-emerald-100">{toolchain.exportsDir}</code>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* Live Build Logs */}
          {logs.length > 0 && (
            <div className="rounded-2xl border border-white/10 bg-[#060911] p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <Terminal size={13} className="text-cyan-400" />
                Journal de compilation
              </div>
              <pre className="max-h-40 overflow-y-auto font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap">
                {logs.join('\n')}
              </pre>
            </div>
          )}

          {fatalError && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/35 bg-rose-950/35 p-3.5 text-xs text-rose-200">
              <AlertTriangle size={16} className="mt-0.5 shrink-0 text-rose-400" />
              <div>
                <div className="font-semibold">Erreur de compilation</div>
                <div className="mt-1 whitespace-pre-wrap">{fatalError}</div>
              </div>
            </div>
          )}

          {buildResult && (
            <div className="space-y-2 rounded-2xl border border-emerald-500/35 bg-emerald-950/25 p-4 text-xs text-emerald-200">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                <CheckCircle2 size={18} />
                Compilation réussie : {buildResult.fileName} ({formatBytes(buildResult.size)})
              </div>
              <div>
                Enregistré dans :{' '}
                <code className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-emerald-100">
                  {buildResult.outputPath}
                </code>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {window.tfcElectron?.openExportItem && (
                  <button
                    type="button"
                    onClick={() => void window.tfcElectron?.openExportItem?.(buildResult.outputPath)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <FolderOpen size={14} />
                    Ouvrir dans l’explorateur
                  </button>
                )}
                {buildResult.downloadUrl && (
                  <a
                    href={buildResult.downloadUrl}
                    download={buildResult.fileName}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Download size={14} />
                    Télécharger {buildResult.fileName}
                  </a>
                )}
              </div>
            </div>
          )}

          {zipFallbackName && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4 text-xs text-emerald-200">
              Archive de projet générée : <code>{zipFallbackName}</code>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-white/10 bg-[#0a101d] px-5 py-4">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-slate-800/80 px-4 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-700 disabled:opacity-40"
          >
            {buildResult || zipFallbackName ? 'Fermer' : 'Annuler'}
          </button>

          <button
            type="button"
            disabled={busy || checkingTools}
            onClick={() => void handleCompile()}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-emerald-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {exporting ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Package size={15} />
            )}
            {exporting
              ? `Compilation .${target.toUpperCase()} en cours…`
              : `Compiler en .${target.toUpperCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
};
