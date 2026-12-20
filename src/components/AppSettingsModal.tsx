import React, { useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Eye,
  EyeOff,
  Globe2,
  KeyRound,
  Loader2,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { InstalledAppMetadata } from '../types/app';
import { updateAppRuntimeConfig } from '../services/storage/appStorage';
import { AppIcon } from './AppIcon';

interface AppSettingsModalProps {
  app: InstalledAppMetadata;
  onClose: () => void;
  onSaved: (updated: InstalledAppMetadata) => void;
}

interface EnvRow {
  id: string;
  key: string;
  value: string;
}

function buildInitialRows(app: InstalledAppMetadata): EnvRow[] {
  const keys = new Set<string>([
    ...(app.detectedEnvKeys ?? []),
    ...Object.keys(app.envVars ?? {}),
  ]);
  return Array.from(keys)
    .sort()
    .map((key, idx) => ({
      id: `${idx}-${key}`,
      key,
      value: app.envVars?.[key] ?? '',
    }));
}

export const AppSettingsModal: React.FC<AppSettingsModalProps> = ({
  app,
  onClose,
  onSaved,
}) => {
  const [apiBaseUrl, setApiBaseUrl] = useState(app.apiBaseUrl ?? '');
  const [rows, setRows] = useState<EnvRow[]>(() => buildInitialRows(app));
  const [showValues, setShowValues] = useState(false);
  const [pasteMode, setPasteMode] = useState(false);
  const [rawDotEnv, setRawDotEnv] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAddRow = () => {
    setRows((prev) => [
      ...prev,
      { id: `${Date.now()}-${Math.random()}`, key: '', value: '' },
    ]);
  };

  const handleImportDotEnv = () => {
    const imported: Record<string, string> = {};
    for (const rawLine of rawDotEnv.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim().replace(/^export\s+/, '');
      let v = line.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      if (k) imported[k] = v;
    }

    setRows((prev) => {
      const map = new Map<string, string>();
      for (const r of prev) {
        if (r.key.trim()) map.set(r.key.trim(), r.value);
      }
      for (const [k, v] of Object.entries(imported)) {
        map.set(k, v);
      }
      return Array.from(map.entries()).map(([key, value], idx) => ({
        id: `${Date.now()}-${idx}-${key}`,
        key,
        value,
      }));
    });
    setRawDotEnv('');
    setPasteMode(false);
  };

  const handleSave = async () => {
    setError(null);
    const cleanApi = apiBaseUrl.trim();
    if (cleanApi) {
      try {
        const parsed = new URL(cleanApi);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('Utilisez une adresse commençant par https:// ou http://');
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'URL du serveur Backend invalide (ex. https://mon-app.replit.app).'
        );
        return;
      }
    }

    const envVars: Record<string, string> = {};
    for (const r of rows) {
      const k = r.key.trim();
      if (k) envVars[k] = r.value;
    }

    setSaving(true);
    try {
      const updated = await updateAppRuntimeConfig(app, {
        apiBaseUrl: cleanApi || undefined,
        envVars,
      });
      onSaved(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible d’enregistrer les Secrets et la configuration API.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0d1424] shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-300 ring-1 ring-amber-400/25">
              <KeyRound size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-white sm:text-lg">
                Secrets &amp; API Backend
              </h2>
              <p className="text-xs text-slate-400">
                Activez la météo, les infos et les comptes pour vos projets Replit.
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
          {/* App summary */}
          <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-slate-900/60 p-3.5">
            <AppIcon
              name={app.name}
              iconDataUrl={app.iconDataUrl}
              preset={app.iconPreset}
              size="md"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{app.name}</p>
              <p className="text-xs text-slate-400">
                Appliqué instantanément sans perdre vos fichiers ni votre icône
              </p>
            </div>
          </div>

          {/* Backend / API Proxy URL */}
          <div className="space-y-2 rounded-2xl border border-cyan-500/20 bg-cyan-950/15 p-4">
            <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-cyan-200 uppercase">
              <Globe2 size={14} className="text-cyan-400" />
              URL du serveur Backend / Proxy /api (Replit)
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              Si votre app appelle <code className="text-cyan-300">/api/weather</code>,{' '}
              <code className="text-cyan-300">/api/news</code> ou{' '}
              <code className="text-cyan-300">/api/login</code>, indiquez l’adresse HTTPS de votre serveur Replit publié. Team Fr Compilator redirigera automatiquement les appels sans blocage CORS sur Windows.
            </p>
            <input
              type="url"
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="https://mon-projet-replit.replit.app"
              className="w-full rounded-xl border border-white/10 bg-slate-900/90 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500"
            />
          </div>

          {/* Secrets / .env Variables */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
                  Variables Secrets / .env ({rows.length})
                </h3>
                <p className="text-[11px] text-slate-500">
                  Injectées au démarrage dans <code className="text-slate-300">import.meta.env</code> et{' '}
                  <code className="text-slate-300">process.env</code>.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowValues((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-slate-800/80 px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  {showValues ? <EyeOff size={13} /> : <Eye size={13} />}
                  {showValues ? 'Masquer' : 'Afficher'}
                </button>
                <button
                  type="button"
                  onClick={() => setPasteMode((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-slate-800/80 px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  <ClipboardPaste size={13} />
                  Coller .env
                </button>
                <button
                  type="button"
                  onClick={handleAddRow}
                  className="inline-flex items-center gap-1 rounded-xl bg-indigo-600/80 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500"
                >
                  <Plus size={13} />
                  Ajouter
                </button>
              </div>
            </div>

            {pasteMode && (
              <div className="space-y-2 rounded-2xl border border-indigo-400/25 bg-slate-900/80 p-3">
                <textarea
                  rows={4}
                  value={rawDotEnv}
                  onChange={(e) => setRawDotEnv(e.target.value)}
                  placeholder={'VITE_WEATHER_KEY=abc123\nVITE_SUPABASE_URL=https://...'}
                  className="w-full rounded-xl border border-white/10 bg-[#070b13] p-2.5 font-mono text-xs text-cyan-200 placeholder-slate-600 outline-none focus:border-indigo-500"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPasteMode(false)}
                    className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:bg-white/5"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    onClick={handleImportDotEnv}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                  >
                    <CheckCircle2 size={13} />
                    Importer ces clés
                  </button>
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 bg-slate-900/40 p-4 text-center text-xs text-slate-400">
                Aucune variable détectée automatiquement. Cliquez sur « Ajouter » ou « Coller .env » si cette app attend une clé API.
              </div>
            ) : (
              <div className="space-y-2">
                {rows.map((row) => (
                  <div key={row.id} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, key: e.target.value } : r
                          )
                        )
                      }
                      placeholder="NOM_CLE (ex. VITE_API_KEY)"
                      className="w-2/5 rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 font-mono text-xs text-cyan-200 placeholder-slate-600 outline-none focus:border-indigo-500"
                    />
                    <input
                      type={showValues ? 'text' : 'password'}
                      value={row.value}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, value: e.target.value } : r
                          )
                        )
                      }
                      placeholder="Valeur du secret…"
                      className="flex-1 rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 font-mono text-xs text-white placeholder-slate-600 outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setRows((prev) => prev.filter((r) => r.id !== row.id))
                      }
                      title="Supprimer cette variable"
                      className="rounded-xl p-2 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-950/40 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-white/10 bg-[#0a101d] px-5 py-4 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-slate-800/80 px-4 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-700"
          >
            Annuler
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-amber-500/20 hover:brightness-110 disabled:opacity-50"
          >
            {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
            Enregistrer la config
          </button>
        </div>
      </div>
    </div>
  );
};
