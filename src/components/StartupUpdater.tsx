import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Code2, Download, ExternalLink, Sparkles } from 'lucide-react';
import type { StartupUpdateStatus } from '../services/storage/appStorage';

declare const __APP_VERSION__: string;

interface StartupUpdaterProps {
  onReady: (resolvedVersion: string) => void;
}

function formatSizeShort(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

export const StartupUpdater: React.FC<StartupUpdaterProps> = ({ onReady }) => {
  const defaultVersion =
    typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.1';
  const [status, setStatus] = useState<StartupUpdateStatus>({
    stage: 'checking',
    currentVersion: defaultVersion,
    percent: 15,
    message: 'Recherche de mises à jour…',
  });
  const finishedRef = useRef(false);

  const finish = (ver: string) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onReady(ver);
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('tfc_updated') === '1') {
      try {
        params.delete('tfc_updated');
        const nextUrl =
          window.location.pathname +
          (params.toString() ? `?${params.toString()}` : '') +
          window.location.hash;
        window.history.replaceState(null, '', nextUrl);
      } catch {
        // Ignore history errors
      }
      if (window.tfcElectron?.getAppVersionInfo) {
        void window.tfcElectron
          .getAppVersionInfo()
          .then((info) => finish(info.version || defaultVersion))
          .catch(() => finish(defaultVersion));
      } else {
        finish(defaultVersion);
      }
      return;
    }

    let cancelled = false;
    let timerId: number | undefined;
    const unsubscribe = window.tfcElectron?.onUpdateStatus?.((nextStatus) => {
      if (!cancelled) setStatus(nextStatus);
    });

    const runCheck = async () => {
      if (window.tfcElectron?.runStartupUpdateCheck) {
        try {
          const finalStatus = await window.tfcElectron.runStartupUpdateCheck({
            downloadIfAvailable: true,
          });
          if (cancelled) return;
          setStatus(finalStatus);

          if (finalStatus.stage === 'ready-reload' && window.tfcElectron.reloadFromDist) {
            timerId = window.setTimeout(() => {
              void window.tfcElectron?.reloadFromDist?.();
            }, 400);
            return;
          }

          if (finalStatus.stage === 'core-required') {
            return;
          }

          timerId = window.setTimeout(() => {
            finish(finalStatus.currentVersion || defaultVersion);
          }, 280);
          return;
        } catch {
          if (cancelled) return;
        }
      }

      // Non-Electron (Web / Android PWA) brief startup check animation
      setStatus({
        stage: 'up-to-date',
        currentVersion: defaultVersion,
        percent: 100,
        message: 'Initialisation de Team Fr Compilator…',
      });
      timerId = window.setTimeout(() => {
        finish(defaultVersion);
      }, 320);
    };

    void runCheck();

    return () => {
      cancelled = true;
      if (timerId) window.clearTimeout(timerId);
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isDownloading = status.stage === 'downloading';
  const isInstalling = status.stage === 'installing' || status.stage === 'ready-reload';
  const isDoneStage =
    status.stage === 'up-to-date' ||
    status.stage === 'offline' ||
    status.stage === 'ready-reload';

  const progressText =
    isDownloading && status.totalBytes
      ? `${formatSizeShort(status.bytesReceived)} / ${formatSizeShort(status.totalBytes)} (${status.percent}%)`
      : `${Math.max(8, Math.min(100, status.percent))}%`;

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#090d16] p-6 text-slate-100 select-none">
      {/* Background ambient glow */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute left-1/2 top-1/2 h-96 w-96 -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-600/20 blur-[130px]" />
      </div>

      <div className="relative flex w-full max-w-sm flex-col items-center rounded-3xl border border-white/10 bg-[#0e1525]/95 p-8 text-center shadow-2xl shadow-black/60 backdrop-blur-xl">
        {/* Animated Discord-style Emblem */}
        <div className="relative mb-5">
          {!isDoneStage && status.stage !== 'core-required' && (
            <div className="absolute -inset-2 animate-spin rounded-full border-2 border-indigo-500/25 border-t-cyan-400" />
          )}
          <div className="relative flex h-20 w-20 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 via-blue-600 to-cyan-500 shadow-lg shadow-indigo-500/30 ring-1 ring-white/25">
            {isDoneStage ? (
              <CheckCircle2 size={36} className="text-white" />
            ) : isDownloading ? (
              <Download size={34} className="animate-bounce text-white" />
            ) : (
              <Code2 size={36} className="text-white" />
            )}
          </div>
        </div>

        <h1 className="text-lg font-bold tracking-tight text-white">
          Team Fr Compilator
        </h1>
        <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-white/10 bg-slate-800/90 px-2.5 py-0.5 text-[11px] font-medium text-cyan-300">
          <Sparkles size={11} />
          v{status.latestVersion && (isDownloading || isInstalling) ? `${status.currentVersion} → ${status.latestVersion}` : status.currentVersion}
        </span>

        {/* Status Message */}
        <p className="mt-5 text-xs font-medium text-slate-300">{status.message}</p>

        {/* Progress Bar */}
        {status.stage !== 'core-required' && (
          <div className="mt-4 w-full space-y-1.5">
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-blue-500 to-cyan-400 transition-all duration-300"
                style={{ width: `${Math.max(10, Math.min(100, status.percent))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>{isDownloading ? 'Téléchargement' : isInstalling ? 'Installation' : 'Démarrage'}</span>
              <span className="font-mono">{progressText}</span>
            </div>
          </div>
        )}

        {/* Core Installer Update Required Prompt */}
        {status.stage === 'core-required' && (
          <div className="mt-5 flex w-full flex-col gap-2">
            {status.downloadUrl && (
              <a
                href={status.downloadUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-4 py-2.5 text-xs font-semibold text-white hover:brightness-110"
              >
                <ExternalLink size={14} />
                Télécharger la nouvelle version
              </a>
            )}
            <button
              type="button"
              onClick={() => finish(status.currentVersion)}
              className="w-full rounded-xl border border-white/10 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700"
            >
              Continuer avec v{status.currentVersion}
            </button>
          </div>
        )}

        {status.stage !== 'core-required' && status.stage !== 'ready-reload' && (
          <button
            type="button"
            onClick={() => finish(status.currentVersion)}
            className="mt-4 text-[11px] text-slate-500 transition hover:text-slate-300"
          >
            Passer
          </button>
        )}
      </div>
    </div>
  );
};
