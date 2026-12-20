import type { PresetIconKey } from '../types/app';

export interface IconPresetOption {
  id: PresetIconKey;
  label: string;
  gradient: string;
  from: string;
  to: string;
}

export const ICON_PRESETS: IconPresetOption[] = [
  {
    id: 'rocket',
    label: 'Fusée',
    gradient: 'from-indigo-500 via-blue-500 to-cyan-400',
    from: '#6366f1',
    to: '#22d3ee',
  },
  {
    id: 'code',
    label: 'Code',
    gradient: 'from-violet-600 via-purple-500 to-fuchsia-500',
    from: '#7c3aed',
    to: '#d946ef',
  },
  {
    id: 'gamepad',
    label: 'Jeu',
    gradient: 'from-emerald-500 via-teal-500 to-cyan-500',
    from: '#10b981',
    to: '#06b6d4',
  },
  {
    id: 'globe',
    label: 'Web',
    gradient: 'from-sky-500 via-blue-600 to-indigo-600',
    from: '#0ea5e9',
    to: '#4f46e5',
  },
  {
    id: 'cpu',
    label: 'Moteur',
    gradient: 'from-amber-500 via-orange-500 to-rose-500',
    from: '#f59e0b',
    to: '#f43f5e',
  },
  {
    id: 'layers',
    label: 'Pack',
    gradient: 'from-rose-500 via-pink-500 to-purple-600',
    from: '#f43f5e',
    to: '#9333ea',
  },
  {
    id: 'sparkles',
    label: 'IA / Studio',
    gradient: 'from-teal-400 via-emerald-500 to-lime-500',
    from: '#2dd4bf',
    to: '#84cc16',
  },
  {
    id: 'terminal',
    label: 'Terminal',
    gradient: 'from-slate-600 via-zinc-700 to-slate-900',
    from: '#475569',
    to: '#0f172a',
  },
];

export function generatePresetIconDataUrl(
  appName: string,
  preset: IconPresetOption
): string {
  const initial = (appName.trim()[0] || 'A').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="128" y2="128" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="${preset.from}"/>
        <stop offset="100%" stop-color="${preset.to}"/>
      </linearGradient>
    </defs>
    <rect width="128" height="128" rx="30" fill="url(#g)"/>
    <text x="64" y="80" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="56" font-weight="700" fill="#ffffff">${initial}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export async function fileToResizedIconDataUrl(file: File): Promise<string> {
  if (file.type === 'image/svg+xml') {
    const text = await file.text();
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Impossible de lire l’image sélectionnée.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format d’image invalide.'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        const x = (size - w) / 2;
        const y = (size - h) / 2;
        ctx.drawImage(img, x, y, w, h);
        resolve(canvas.toDataURL('image/png', 0.92));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

export function formatDateFr(iso: string): string {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
