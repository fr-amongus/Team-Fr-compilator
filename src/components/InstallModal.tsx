import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileArchive,
  FolderOpen,
  FolderSync,
  Globe2,
  ImagePlus,
  KeyRound,
  Loader2,
  PackageCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  CompileAnalysisResult,
  InstalledAppMetadata,
  LoadedInputBundle,
  PresetIconKey,
} from '../types/app';
import {
  loadFromDataTransfer,
  loadFromFileList,
  loadFromZipFile,
  pickFolderWithDirectoryPicker,
  supportsDirectoryPicker,
} from '../services/compiler/inputLoader';
import { analyzeAndCompileBundle } from '../services/compiler/replitCompiler';
import {
  createInstalledApp,
  replaceInstalledAppFiles,
} from '../services/storage/appStorage';
import {
  fileToResizedIconDataUrl,
  formatBytes,
  generatePresetIconDataUrl,
  ICON_PRESETS,
} from '../utils/iconHelpers';
import { AppIcon } from './AppIcon';

interface InstallModalProps {
  mode: 'create' | 'update-files';
  existingApp?: InstalledAppMetadata;
  initialBundle?: LoadedInputBundle | null;
  onClose: () => void;
  onSuccess: (app: InstalledAppMetadata) => void;
}

export const InstallModal: React.FC<InstallModalProps> = ({
  mode,
  existingApp,
  initialBundle,
  onClose,
  onSuccess,
}) => {
  const isUpdateMode = mode === 'update-files' && Boolean(existingApp);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const iconInputRef = useRef<HTMLInputElement>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [bundleOrigin, setBundleOrigin] = useState<string>('');
  const [loadedBundle, setLoadedBundle] = useState<LoadedInputBundle | null>(null);
  const [compiled, setCompiled] = useState<CompileAnalysisResult | null>(null);

  // Remote HTTPS connected site mode
  const [externalUrl, setExternalUrl] = useState<string | undefined>();
  const [showRemoteSite, setShowRemoteSite] = useState(false);
  const [remoteSiteUrl, setRemoteSiteUrl] = useState('');

  // Secrets & Backend Proxy options
  const [apiBaseUrl, setApiBaseUrl] = useState(existingApp?.apiBaseUrl ?? '');
  const [envVars, setEnvVars] = useState<Record<string, string>>(
    existingApp?.envVars ?? {}
  );
  const [showSecretsPanel, setShowSecretsPanel] = useState(false);

  // Create-mode fields
  const [appName, setAppName] = useState('');
  const [userEditedName, setUserEditedName] = useState(false);
  const [customIconUrl, setCustomIconUrl] = useState<string | undefined>(undefined);
  const [userEditedIcon, setUserEditedIcon] = useState(false);
  const [selectedPresetIdx, setSelectedPresetIdx] = useState<number>(0);

  const [isDragOver, setIsDragOver] = useState(false);

  const activePreset = ICON_PRESETS[selectedPresetIdx];

  useEffect(() => {
    if (initialBundle) {
      void handleLoadedBundle(initialBundle);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialBundle]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving && !isProcessing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isSaving, isProcessing, onClose]);

  const handleLoadedBundle = async (bundle: LoadedInputBundle, siteUrl?: string) => {
    setErrorMessage(null);
    setCompiled(null);
    setLoadedBundle(bundle);
    setExternalUrl(siteUrl);
    setIsProcessing(true);

    try {
      const result = await analyzeAndCompileBundle(bundle, {
        apiBaseUrl: apiBaseUrl.trim() || undefined,
        envVars: isUpdateMode ? envVars : undefined,
      });
      setBundleOrigin(bundle.originName);
      setCompiled(result);

      if (!result.ok) {
        setErrorMessage(
          result.fatalError || 'Impossible de compiler ou importer ce dossier.'
        );
      } else {
        setEnvVars((prev) =>
          isUpdateMode
            ? { ...result.prefilledEnvVars, ...prev }
            : { ...result.prefilledEnvVars }
        );
        if (result.detectedEnvKeys.length > 0 || result.usesApiRoutes) {
          setShowSecretsPanel(true);
        }
        if (!isUpdateMode) {
          if (!userEditedName) {
            setAppName(result.suggestedName || bundle.originName);
          }
          if (!userEditedIcon) {
            setCustomIconUrl(result.suggestedIconDataUrl);
          }
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Erreur lors de la lecture des fichiers.'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRemoteSite = async () => {
    setErrorMessage(null);
    let destination: URL;
    try {
      destination = new URL(remoteSiteUrl.trim());
      if (destination.protocol !== 'https:') {
        throw new Error(
          'Pour protéger votre connexion, utilisez une adresse commençant par https://.'
        );
      }
      if (!destination.hostname.includes('.')) {
        throw new Error(
          'Entrez l’adresse complète du site, par exemple https://mon-app.replit.app.'
        );
      }
      if (destination.username || destination.password) {
        throw new Error(
          'Ne mettez pas de nom d’utilisateur ni de mot de passe dans l’adresse.'
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Entrez une adresse web valide, par exemple https://mon-app.replit.app.'
      );
      return;
    }

    const safeDestination = JSON.stringify(destination.href).replace(/</g, '\\u003c');
    const safeDestinationAttribute = destination.href
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;');
    const html = `<!doctype html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="strict-origin-when-cross-origin"><title>${destination.hostname}</title></head>
<body><p>Ouverture de ${destination.hostname}…</p><script>window.location.replace(${safeDestination});</script><noscript><a href="${safeDestinationAttribute}">Ouvrir le site</a></noscript></body></html>`;
    const encoded = new TextEncoder().encode(html);
    const content = encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength
    ) as ArrayBuffer;

    const bundle: LoadedInputBundle = {
      originName: destination.hostname,
      inputKind: 'folder',
      files: [
        {
          path: 'index.html',
          size: encoded.byteLength,
          readArrayBuffer: async () => content,
        },
      ],
    };
    setShowRemoteSite(false);
    if (!isUpdateMode && !userEditedName) {
      setAppName(destination.hostname.replace(/^www\./, ''));
    }
    await handleLoadedBundle(bundle, destination.href);
  };

  const handlePickFolder = async () => {
    setErrorMessage(null);
    if (supportsDirectoryPicker()) {
      try {
        const bundle = await pickFolderWithDirectoryPicker();
        if (bundle) {
          await handleLoadedBundle(bundle);
          return;
        }
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
      }
    }
    folderInputRef.current?.click();
  };

  const handleFolderInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const bundle = loadFromFileList(files);
    e.target.value = '';
    await handleLoadedBundle(bundle);
  };

  const handleZipInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setIsProcessing(true);
    setErrorMessage(null);
    try {
      const bundle = await loadFromZipFile(file);
      await handleLoadedBundle(bundle);
    } catch (err) {
      setIsProcessing(false);
      setErrorMessage(
        err instanceof Error ? err.message : 'Archive ZIP invalide ou illisible.'
      );
    }
  };

  const handleIconFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const dataUrl = await fileToResizedIconDataUrl(file);
      setCustomIconUrl(dataUrl);
      setUserEditedIcon(true);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Impossible de charger cette image.'
      );
    }
  };

  const handleSave = async () => {
    if (!compiled || !compiled.ok) return;

    if (!isUpdateMode && !appName.trim()) {
      setErrorMessage('Veuillez saisir un nom pour votre application.');
      return;
    }

    const cleanApi = apiBaseUrl.trim();
    if (cleanApi) {
      try {
        const parsed = new URL(cleanApi);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('Utilisez une adresse commençant par https:// ou http://');
        }
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'URL Backend / Proxy invalide.'
        );
        return;
      }
    }

    setIsSaving(true);
    setErrorMessage(null);

    try {
      // Re-bake tfc-config.js with the user's final Secrets & API Base URL
      const finalCompiled = loadedBundle
        ? await analyzeAndCompileBundle(loadedBundle, {
            apiBaseUrl: cleanApi || undefined,
            envVars,
          })
        : compiled;

      if (!finalCompiled.ok) {
        throw new Error(finalCompiled.fatalError || 'Échec de préparation des fichiers.');
      }

      if (isUpdateMode && existingApp) {
        const updated = await replaceInstalledAppFiles({
          existingApp,
          originName: bundleOrigin || existingApp.sourceOriginName,
          compiled: finalCompiled,
          externalUrl,
          apiBaseUrl: cleanApi || undefined,
          envVars,
        });
        onSuccess(updated);
      } else {
        const cleanName = appName.trim();
        const iconDataUrl =
          customIconUrl || generatePresetIconDataUrl(cleanName, activePreset);
        const iconPreset: { icon: PresetIconKey; gradient: string } | undefined =
          customIconUrl
            ? undefined
            : { icon: activePreset.id, gradient: activePreset.gradient };

        const saved = await createInstalledApp({
          name: cleanName,
          iconDataUrl,
          iconPreset,
          originName: bundleOrigin || cleanName,
          compiled: finalCompiled,
          externalUrl,
          apiBaseUrl: cleanApi || undefined,
          envVars,
        });
        onSuccess(saved);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Erreur lors de l’enregistrement dans le stockage local.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const totalSize = compiled?.files.reduce((acc, f) => acc + f.size, 0) ?? 0;
  const detectedKeys = compiled?.detectedEnvKeys ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0d1424] shadow-2xl sm:rounded-3xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-400/25">
              {isUpdateMode ? <FolderSync size={20} /> : <PackageCheck size={20} />}
            </div>
            <div>
              <h2 className="text-base font-bold text-white sm:text-lg">
                {isUpdateMode ? 'Changer les fichiers' : 'Nouvelle application'}
              </h2>
              <p className="text-xs text-slate-400">
                {isUpdateMode
                  ? 'Remplacez le pack de fichiers tout en conservant le nom et l’icône.'
                  : 'Importez un dossier local, un ZIP Replit ou connectez un site HTTPS.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          {isUpdateMode && existingApp && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-indigo-500/25 bg-indigo-500/10 p-3.5">
              <div className="flex min-w-0 items-center gap-3">
                <AppIcon
                  name={existingApp.name}
                  iconDataUrl={existingApp.iconDataUrl}
                  preset={existingApp.iconPreset}
                  size="md"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-white">
                    {existingApp.name}
                  </p>
                  <p className="text-xs text-indigo-200/80">
                    Nom et photo de profil conservés automatiquement
                  </p>
                </div>
              </div>
              <span className="shrink-0 rounded-full bg-indigo-500/20 px-2.5 py-1 text-[11px] font-medium text-indigo-200">
                Mise à jour
              </span>
            </div>
          )}

          {/* Step 1: Source Selection */}
          <div
            className={`space-y-2.5 rounded-2xl transition ${
              isDragOver ? 'ring-2 ring-cyan-400 ring-offset-4 ring-offset-[#0d1424]' : ''
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setIsDragOver(false);
              if (isProcessing) return;
              try {
                const res = await loadFromDataTransfer(e.dataTransfer);
                if (res && res.kind === 'bundle') {
                  await handleLoadedBundle(res.bundle);
                } else if (res && res.kind === 'backup') {
                  setErrorMessage(
                    'Ce fichier est une sauvegarde .tfc-backup.zip : déposez-le directement sur l’écran d’accueil ou utilisez « Restaurer ».'
                  );
                }
              } catch (err) {
                setErrorMessage(
                  err instanceof Error ? err.message : 'Impossible de lire les éléments déposés.'
                );
              }
            }}
          >
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold tracking-wide text-slate-300 uppercase">
                1. Source de l’application
              </label>
              <span className="text-[11px] text-slate-500">
                Glisser-déposer dossier ou .zip accepté
              </span>
            </div>

            <div
              className={`grid grid-cols-1 gap-3 ${!isUpdateMode ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}
            >
              <button
                type="button"
                disabled={isProcessing}
                onClick={handlePickFolder}
                className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4 text-left transition hover:border-indigo-400/40 hover:bg-slate-800/80 disabled:opacity-50"
              >
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400 group-hover:bg-indigo-500/25">
                  <FolderOpen size={22} />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">Dossier local</div>
                  <div className="text-xs text-slate-400">Pack web, Replit</div>
                </div>
              </button>

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => zipInputRef.current?.click()}
                className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4 text-left transition hover:border-cyan-400/40 hover:bg-slate-800/80 disabled:opacity-50"
              >
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 group-hover:bg-cyan-500/25">
                  <FileArchive size={22} />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">Archive ZIP</div>
                  <div className="text-xs text-slate-400">Export Replit (.zip)</div>
                </div>
              </button>

              {!isUpdateMode && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => setShowRemoteSite((open) => !open)}
                  className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4 text-left transition hover:border-emerald-400/40 hover:bg-slate-800/80 disabled:opacity-50"
                >
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 group-hover:bg-emerald-500/25">
                    <Globe2 size={22} />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">Site HTTPS</div>
                    <div className="text-xs text-slate-400">App Replit publiée</div>
                  </div>
                </button>
              )}
            </div>

            {showRemoteSite && !isUpdateMode && (
              <div className="space-y-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-950/20 p-4">
                <label
                  htmlFor="tfc-remote-url"
                  className="block text-xs font-semibold text-emerald-200"
                >
                  Adresse HTTPS du site Replit publié (conserve API, comptes &amp; Secrets serveur)
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id="tfc-remote-url"
                    type="url"
                    value={remoteSiteUrl}
                    onChange={(e) => setRemoteSiteUrl(e.target.value)}
                    placeholder="https://mon-projet.replit.app"
                    className="flex-1 rounded-xl border border-white/10 bg-slate-900/90 px-3.5 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={handleRemoteSite}
                    className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    Connecter
                  </button>
                </div>
              </div>
            )}

            <input
              ref={folderInputRef}
              type="file"
              webkitdirectory=""
              multiple
              className="hidden"
              onChange={handleFolderInputChange}
            />
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              className="hidden"
              onChange={handleZipInputChange}
            />
            <input
              ref={iconInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleIconFileChange}
            />
          </div>

          {isProcessing && (
            <div className="flex items-center gap-3 rounded-2xl border border-indigo-400/20 bg-indigo-500/10 p-4 text-sm text-indigo-200">
              <Loader2 size={18} className="animate-spin text-indigo-400" />
              <span>Analyse et compilation des fichiers en cours…</span>
            </div>
          )}

          {errorMessage && (
            <div className="flex items-start gap-3 rounded-2xl border border-rose-500/30 bg-rose-950/35 p-4 text-sm text-rose-200">
              <AlertCircle size={18} className="mt-0.5 shrink-0 text-rose-400" />
              <div className="space-y-1">
                <p className="font-semibold">Impossible de préparer ce projet</p>
                <p className="text-xs leading-relaxed text-rose-200/90">{errorMessage}</p>
              </div>
            </div>
          )}

          {compiled && compiled.ok && (
            <div className="space-y-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-950/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
                  <CheckCircle2 size={17} />
                  <span>Prêt à enregistrer</span>
                </div>
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-200">
                  {compiled.files.length} fichier{compiled.files.length > 1 ? 's' : ''} •{' '}
                  {formatBytes(totalSize)}
                </span>
              </div>

              <ul className="space-y-1 text-xs text-slate-300">
                {compiled.compilerNotes.map((note, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <Sparkles size={13} className="mt-0.5 shrink-0 text-cyan-400" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>

              {compiled.warnings.length > 0 && (
                <div className="mt-2 space-y-1 rounded-xl border border-amber-500/25 bg-amber-950/30 p-3 text-xs text-amber-200">
                  {compiled.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Optional Secrets & Backend Proxy Panel (for Replit APIs / Secrets) */}
          {compiled?.ok && !externalUrl && (
            <div className="rounded-2xl border border-white/10 bg-slate-900/60">
              <button
                type="button"
                onClick={() => setShowSecretsPanel((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left"
              >
                <div className="flex items-center gap-2">
                  <KeyRound size={15} className="text-amber-400" />
                  <span className="text-xs font-semibold text-slate-200">
                    Secrets Replit &amp; Proxy Backend /api (optionnel)
                  </span>
                  {(detectedKeys.length > 0 || compiled.usesApiRoutes) && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      {detectedKeys.length > 0
                        ? `${detectedKeys.length} secret(s) détecté(s)`
                        : 'Routes /api détectées'}
                    </span>
                  )}
                </div>
                {showSecretsPanel ? (
                  <ChevronUp size={16} className="text-slate-400" />
                ) : (
                  <ChevronDown size={16} className="text-slate-400" />
                )}
              </button>

              {showSecretsPanel && (
                <div className="space-y-3 border-t border-white/10 px-4 py-3.5">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-300">
                      URL du serveur Backend / Proxy (ex. https://mon-app.replit.app)
                    </label>
                    <input
                      type="url"
                      value={apiBaseUrl}
                      onChange={(e) => setApiBaseUrl(e.target.value)}
                      placeholder="https://mon-projet.replit.app"
                      className="w-full rounded-xl border border-white/10 bg-[#080d18] px-3 py-2 text-xs text-white placeholder-slate-600 outline-none focus:border-cyan-500"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Permet à la météo, aux infos et à la connexion de fonctionner depuis les appels <code className="text-slate-300">/api/*</code>.
                    </p>
                  </div>

                  {detectedKeys.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-medium text-slate-300">
                        Variables Secrets détectées dans le code :
                      </div>
                      {detectedKeys.map((key) => (
                        <div key={key} className="flex items-center gap-2">
                          <span className="w-2/5 truncate rounded-lg bg-slate-800 px-2.5 py-1.5 font-mono text-[11px] text-cyan-200">
                            {key}
                          </span>
                          <input
                            type="text"
                            value={envVars[key] ?? ''}
                            onChange={(e) =>
                              setEnvVars((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            placeholder="Valeur du secret…"
                            className="flex-1 rounded-xl border border-white/10 bg-[#080d18] px-3 py-1.5 font-mono text-xs text-white placeholder-slate-600 outline-none focus:border-indigo-500"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Step 2: Name & Profile Icon */}
          {!isUpdateMode && (
            <div className="space-y-4 border-t border-white/10 pt-4">
              <label className="block text-xs font-semibold tracking-wide text-slate-300 uppercase">
                2. Identité de l’application
              </label>

              <div>
                <label
                  htmlFor="tfc-app-name"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  Nom de l’application
                </label>
                <input
                  id="tfc-app-name"
                  type="text"
                  value={appName}
                  onChange={(e) => {
                    setAppName(e.target.value);
                    setUserEditedName(e.target.value.trim().length > 0);
                  }}
                  placeholder="Ex. Mon App Replit, Calculateur Pro…"
                  className="w-full rounded-xl border border-white/10 bg-slate-900/90 px-4 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25"
                />
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    Photo de profil / Icône
                  </span>
                  {customIconUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomIconUrl(undefined);
                        setUserEditedIcon(true);
                      }}
                      className="text-xs text-slate-400 underline hover:text-slate-200"
                    >
                      Utiliser une icône prédéfinie
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <AppIcon
                    name={appName || 'App'}
                    iconDataUrl={customIconUrl}
                    preset={
                      customIconUrl
                        ? undefined
                        : { icon: activePreset.id, gradient: activePreset.gradient }
                    }
                    size="lg"
                  />

                  <div className="flex flex-1 flex-col gap-2.5">
                    <button
                      type="button"
                      onClick={() => iconInputRef.current?.click()}
                      className="inline-flex w-fit items-center gap-2 rounded-xl border border-white/10 bg-slate-800/90 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                    >
                      <ImagePlus size={15} className="text-cyan-400" />
                      Choisir une image locale (PNG, JPG, SVG…)
                    </button>

                    <div className="flex flex-wrap gap-2">
                      {ICON_PRESETS.map((preset, idx) => {
                        const isSelected = !customIconUrl && selectedPresetIdx === idx;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => {
                              setCustomIconUrl(undefined);
                              setUserEditedIcon(true);
                              setSelectedPresetIdx(idx);
                            }}
                            title={preset.label}
                            className={`rounded-xl p-0.5 transition ${
                              isSelected
                                ? 'ring-2 ring-cyan-400 ring-offset-2 ring-offset-[#0d1424]'
                                : 'opacity-75 hover:opacity-100'
                            }`}
                          >
                            <AppIcon
                              name={appName || preset.label}
                              preset={{ icon: preset.id, gradient: preset.gradient }}
                              size="sm"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-white/10 bg-[#0a101d] px-5 py-4 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-slate-800/80 px-4 py-2.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-700"
          >
            Annuler
          </button>

          <button
            type="button"
            disabled={!compiled?.ok || isSaving || isProcessing}
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isSaving ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Upload size={15} />
            )}
            {isUpdateMode ? 'Remplacer les fichiers' : 'Enregistrer l’application'}
          </button>
        </div>
      </div>
    </div>
  );
};
