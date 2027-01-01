import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';

declare const __APP_VERSION__: string;

const GITHUB_RELEASES_API =
  'https://api.github.com/repos/fr-amongus/Team-Fr-compilator/releases?per_page=5';
const GITHUB_RELEASES_PAGE =
  'https://github.com/fr-amongus/Team-Fr-compilator/releases';

interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

interface GithubReleaseInfo {
  tag_name: string;
  name: string;
  body: string;
  published_at: string;
  html_url: string;
  assets: GithubReleaseAsset[];
}

interface LocalChangelogEntry {
  version: string;
  date: string;
  title: string;
  highlights: string[];
}

const LOCAL_CHANGELOG: LocalChangelogEntry[] = [
  {
    version: '1.2.1',
    date: 'Janvier 2027',
    title: 'Auto-Updater Discord au démarrage (Delta live-dist)',
    highlights: [
      'Écran de démarrage style Discord : vérifie les mises à jour au lancement, télécharge et installe le delta (~1 Mo) avec barre de progression, ou ouvre directement l’app si à jour / hors ligne.',
      'Générateur de paquets delta (`tfc-dist.zip` + `tfc-update.json` SHA-256) intégré au build pour des mises à jour rapides sans réinstaller le `.exe`.',
      'Bouton d’installation directe des mises à jour delta depuis la vue Changelog & GitHub.',
    ],
  },
  {
    version: '1.2.0',
    date: 'Décembre 2026',
    title: 'Productivité, Multi-pages, Cache Offline & Diagnostic Réseau',
    highlights: [
      'Glisser-déposer (Drag & Drop) direct de dossiers ou ZIP sur l’écran d’accueil et dans la fenêtre d’ajout.',
      'Import / Export portable `.tfc-backup.zip` (applications, métadonnées, icônes et Secrets entre PC / Windows / Android).',
      'Détection automatique des alias `tsconfig.json` (`paths` + `baseUrl`) et compilation multi-pages HTML (`login.html`, `about.html`, etc.).',
      'Cache hors ligne automatique des dépendances `esm.sh` et Tailwind lors de la génération `.EXE` et `.APK`.',
      'Diagnostic réseau en direct dans AppRunner (appels `fetch` / `XHR` 401/404/503 avec chemin et durée) et vue Changelog / MAJ GitHub intégrée.',
    ],
  },
  {
    version: '1.1.1',
    date: 'Décembre 2026',
    title: 'Correctifs de fiabilité & édition identité',
    highlights: [
      'Édition directe du nom et de l’icône depuis « Paramètres, Secrets & API » sans perdre les fichiers.',
      'Résolution CSS `@import` locaux et `url(...)`, validation des builds `dist/` incomplets, et support des icônes PNG personnalisées sur `.APK`.',
      'Support CORS preflight `OPTIONS` sur le proxy local et fermeture des modales via `Échap`.',
    ],
  },
  {
    version: '1.1.0',
    date: 'Décembre 2026',
    title: 'Secrets Replit, Proxy Backend & Export natif Windows/Android',
    highlights: [
      'Détection des fichiers `.env` / Secrets Replit, éditeur intégré et proxy reverse `/api/*` côté Windows.',
      'Générateur autonome `.EXE` et `.APK` avec vérification et installation automatique des outils.',
      'Updater local instantané et suite de vérification automatique anti-page-blanche.',
    ],
  },
];

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

interface ChangelogModalProps {
  currentVersion?: string;
  onClose: () => void;
}

export const ChangelogModal: React.FC<ChangelogModalProps> = ({
  currentVersion: propVersion,
  onClose,
}) => {
  const currentVersion =
    propVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.1');
  const [checking, setChecking] = useState(false);
  const [installingDelta, setInstallingDelta] = useState(false);
  const [deltaProgress, setDeltaProgress] = useState<string | null>(null);
  const [releases, setReleases] = useState<GithubReleaseInfo[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hasChecked, setHasChecked] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const checkGithub = async () => {
    setChecking(true);
    setFetchError(null);
    try {
      const resp = await fetch(GITHUB_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!resp.ok) {
        throw new Error(`Réponse GitHub HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as GithubReleaseInfo[];
      setReleases(Array.isArray(data) ? data : []);
      setHasChecked(true);
    } catch (err) {
      setFetchError(
        err instanceof Error
          ? err.message
          : 'Impossible de joindre GitHub (mode hors ligne ou limite API).'
      );
      setHasChecked(true);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void checkGithub();
  }, []);

  const latestRelease = releases[0];
  const hasNewerVersion = Boolean(
    latestRelease && compareSemver(latestRelease.tag_name, currentVersion) > 0
  );
  const hasDeltaAsset = Boolean(
    latestRelease?.assets?.some((a) => a.name === 'tfc-update.json')
  );
  const installerAsset = latestRelease?.assets?.find((a) =>
    /\.exe$/i.test(a.name)
  );

  const handleInstallDeltaNow = async () => {
    if (!window.tfcElectron?.runStartupUpdateCheck) return;
    setInstallingDelta(true);
    setDeltaProgress('Préparation de la mise à jour…');
    const unsub = window.tfcElectron.onUpdateStatus?.((st) => {
      setDeltaProgress(`${st.message} (${st.percent}%)`);
    });
    try {
      const res = await window.tfcElectron.runStartupUpdateCheck({
        downloadIfAvailable: true,
      });
      if (res.stage === 'ready-reload' && window.tfcElectron.reloadFromDist) {
        setDeltaProgress('Rechargement en cours…');
        await window.tfcElectron.reloadFromDist();
      } else {
        setDeltaProgress(res.message);
      }
    } catch (err) {
      setDeltaProgress(err instanceof Error ? err.message : 'Erreur lors de la mise à jour.');
    } finally {
      unsub?.();
      setInstallingDelta(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0d1424] shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-400/25">
              <History size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-white sm:text-lg">
                Mises à jour GitHub &amp; Changelog
              </h2>
              <p className="text-xs text-slate-400">
                Version installée :{' '}
                <strong className="text-cyan-300">v{currentVersion}</strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          {/* GitHub Live Check Banner */}
          <div className="rounded-2xl border border-white/10 bg-slate-900/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <GitBranch size={16} className="text-cyan-400" />
                <div>
                  <p className="text-xs font-semibold text-white">
                    Dépôt GitHub : fr-amongus/Team-Fr-compilator
                  </p>
                  <p className="text-[11px] text-slate-400">
                    {checking
                      ? 'Vérification des dernières releases…'
                      : fetchError
                        ? 'Hors ligne ou GitHub inaccessible'
                        : hasNewerVersion && latestRelease
                          ? `Nouvelle version disponible : ${latestRelease.tag_name}`
                          : latestRelease
                            ? `Votre version v${currentVersion} est à jour (GitHub : ${latestRelease.tag_name}).`
                            : 'Aucune release publiée trouvée.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={checking}
                  onClick={() => void checkGithub()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  {checking ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  Actualiser
                </button>
                <a
                  href={latestRelease?.html_url || GITHUB_RELEASES_PAGE}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/25 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  <ExternalLink size={13} />
                  GitHub
                </a>
              </div>
            </div>

            {hasChecked && fetchError && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                <WifiOff size={14} className="shrink-0" />
                <span>{fetchError} — Le journal des versions local reste consultable ci-dessous.</span>
              </div>
            )}

            {hasChecked && !fetchError && latestRelease && (
              <div
                className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  hasNewerVersion
                    ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200'
                    : 'border-white/10 bg-[#080d18] text-slate-300'
                }`}
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2
                    size={15}
                    className={hasNewerVersion ? 'text-emerald-400' : 'text-cyan-400'}
                  />
                  <span>
                    Dernière release en ligne :{' '}
                    <strong className="text-white">{latestRelease.tag_name}</strong>
                    {latestRelease.published_at
                      ? ` (${new Date(latestRelease.published_at).toLocaleDateString('fr-FR')})`
                      : ''}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {hasNewerVersion &&
                    hasDeltaAsset &&
                    Boolean(window.tfcElectron?.runStartupUpdateCheck) && (
                      <button
                        type="button"
                        disabled={installingDelta}
                        onClick={() => void handleInstallDeltaNow()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        {installingDelta ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Sparkles size={12} />
                        )}
                        Mettre à jour maintenant
                      </button>
                    )}
                  {installerAsset && (
                    <a
                      href={installerAsset.browser_download_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      <Download size={12} />
                      Télécharger {installerAsset.name}
                    </a>
                  )}
                </div>
                {deltaProgress && (
                  <p className="w-full pt-1 text-[11px] text-cyan-200">{deltaProgress}</p>
                )}
              </div>
            )}
          </div>

          {/* Local Structured Changelog */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
              Historique des versions
            </h3>
            {LOCAL_CHANGELOG.map((item) => {
              const isCurrent = item.version === currentVersion;
              return (
                <div
                  key={item.version}
                  className={`rounded-2xl border p-4 ${
                    isCurrent
                      ? 'border-indigo-400/35 bg-indigo-950/20'
                      : 'border-white/10 bg-slate-900/50'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/20 px-2.5 py-0.5 text-xs font-bold text-indigo-200">
                        <Sparkles size={12} />
                        v{item.version}
                      </span>
                      <span className="text-sm font-semibold text-white">{item.title}</span>
                    </div>
                    <span className="text-[11px] text-slate-400">{item.date}</span>
                  </div>
                  <ul className="mt-2.5 space-y-1.5 text-xs text-slate-300">
                    {item.highlights.map((line, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-end border-t border-white/10 bg-[#0a101d] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
};
