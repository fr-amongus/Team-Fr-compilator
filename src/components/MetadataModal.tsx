import React, { useEffect, useState } from 'react';
import { Check, Copy, FileJson, X } from 'lucide-react';
import type { InstalledAppMetadata } from '../types/app';

interface MetadataModalProps {
  app: InstalledAppMetadata;
  onClose: () => void;
}

export const MetadataModal: React.FC<MetadataModalProps> = ({ app, onClose }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const displayJson = JSON.stringify(
    {
      ...app,
      iconDataUrl:
        app.iconDataUrl.length > 96
          ? `${app.iconDataUrl.slice(0, 64)}… (${app.iconDataUrl.length} chars)`
          : app.iconDataUrl,
    },
    null,
    2
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(app, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0e1525] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <FileJson size={18} className="text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">
              Métadonnées JSON — {app.name}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-5">
          <pre className="overflow-x-auto rounded-xl border border-white/10 bg-[#070b13] p-4 font-mono text-xs leading-relaxed text-cyan-200">
            {displayJson}
          </pre>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
            {copied ? 'Copié !' : 'Copier JSON complet'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
          >
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
};
