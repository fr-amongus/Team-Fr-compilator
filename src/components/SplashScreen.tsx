import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Code2,
  FolderSync,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import type { InstalledAppMetadata, VerificationResult } from '../types/app';
import { verifyInstalledApp } from '../services/storage/appStorage';
import { AppIcon } from './AppIcon';

interface SplashScreenProps {
  app: InstalledAppMetadata;
  onReady: () => void;
  onCancel: () => void;
  onRepairFiles: (app: InstalledAppMetadata) => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({
  app,
  onReady,
  onCancel,
  onRepairFiles,
}) => {
  const [progress, setProgress] = useState(12);
  const [stepLabel, setStepLabel] = useState('Lecture des métadonnées JSON…');
  const [verification, setVerification] = useState<VerificationResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    const minDurationMs = 1500;
    const start = performance.now();

    const pTimer1 = setTimeout(() => {
      if (!cancelled) {
        setProgress(48);
        setStepLabel('Vérification des fichiers locaux…');
      }
    }, 380);

    const pTimer2 = setTimeout(() => {
      if (!cancelled) {
        setProgress(82);
        setStepLabel('Préparation du moteur d’exécution…');
      }
    }, 920);

    (async () => {
      const result = await verifyInstalledApp(app.id);
      const elapsed = performance.now() - start;
      const remaining = Math.max(0, minDurationMs - elapsed);

      setTimeout(() => {
        if (cancelled) return;
        setProgress(100);
        setVerification(result);
        if (result.ok) {
          setStepLabel('Vérification terminée, lancement…');
          setTimeout(() => {
            if (!cancelled) onReady();
          }, 160);
        }
      }, remaining);
    })();

    return () => {
      cancelled = true;
      clearTimeout(pTimer1);
      clearTimeout(pTimer2);
    };
  }, [app.id, onReady]);

  const hasError = verification && !verification.ok;

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#070b13] px-6 text-slate-100">
      {/* Ambient radial glow */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute left-1/2 top-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-600/15 blur-[110px]" />
        <div className="absolute left-1/2 top-1/2 h-[260px] w-[260px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-500/10 blur-[80px]" />
      </div>

      <div className="relative flex w-full max-w-md flex-col items-center text-center">
        {/* Brand Badge */}
        <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-indigo-400/20 bg-indigo-500/10 px-4 py-1.5 text-xs font-semibold tracking-wider text-indigo-300 uppercase">
          <Code2 size={14} />
          Team Fr Compilator
        </div>

        {/* Animated Emblem + App Icon */}
        <div className="relative mb-6 flex items-center justify-center">
          <div className="animate-tfc-ring absolute -inset-4 rounded-[34px] border border-indigo-400/30 bg-gradient-to-br from-indigo-500/15 to-cyan-500/10" />
          <AppIcon
            name={app.name}
            iconDataUrl={app.iconDataUrl}
            preset={app.iconPreset}
            size="xl"
            className="relative ring-2 ring-white/20"
          />
        </div>

        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
          {app.name}
        </h1>
        <p className="mt-1.5 text-sm text-slate-400">
          Propulsé par <span className="font-medium text-slate-200">Team Fr Compilator</span>
        </p>

        {!hasError ? (
          <div className="mt-8 w-full space-y-3">
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800/90 ring-1 ring-white/5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-blue-500 to-cyan-400 transition-all duration-300 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>

            <div className="flex items-center justify-center gap-2 text-xs text-slate-300">
              {progress < 100 ? (
                <Loader2 size={14} className="animate-spin text-cyan-400" />
              ) : (
                <CheckCircle2 size={14} className="text-emerald-400" />
              )}
              <span>{stepLabel}</span>
            </div>

            <div className="mt-4 flex items-center justify-center gap-4 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck size={13} className="text-indigo-400" />
                {app.fileCount} fichier{app.fileCount > 1 ? 's' : ''}
              </span>
              <span>•</span>
              <span>Entrée : {app.entryPoint}</span>
            </div>
          </div>
        ) : (
          <div className="mt-8 w-full rounded-2xl border border-rose-500/30 bg-rose-950/30 p-5 text-left">
            <div className="flex items-start gap-3">
              <AlertTriangle size={20} className="mt-0.5 shrink-0 text-rose-400" />
              <div>
                <h2 className="text-sm font-semibold text-rose-200">
                  Échec de vérification des fichiers
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-rose-300/90">
                  {verification.error || 'Les fichiers de cette application sont introuvables.'}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <ArrowLeft size={14} />
                Accueil
              </button>
              <button
                type="button"
                onClick={() => onRepairFiles(app)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <FolderSync size={14} />
                Changer les fichiers
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
