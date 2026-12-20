import React from 'react';
import {
  Cpu,
  Globe,
  Gamepad2,
  Layers,
  Rocket,
  Sparkles,
  Terminal,
  Code2,
} from 'lucide-react';
import type { PresetIconKey } from '../types/app';

interface AppIconProps {
  name: string;
  iconDataUrl?: string;
  preset?: { icon: PresetIconKey; gradient: string };
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_MAP = {
  sm: 'w-9 h-9 rounded-xl',
  md: 'w-12 h-12 rounded-2xl',
  lg: 'w-16 h-16 rounded-2xl',
  xl: 'w-20 h-20 rounded-3xl',
};

const ICON_SIZE_MAP = {
  sm: 18,
  md: 22,
  lg: 30,
  xl: 36,
};

function renderPresetGlyph(key: PresetIconKey, size: number) {
  switch (key) {
    case 'rocket':
      return <Rocket size={size} className="text-white" />;
    case 'code':
      return <Code2 size={size} className="text-white" />;
    case 'gamepad':
      return <Gamepad2 size={size} className="text-white" />;
    case 'globe':
      return <Globe size={size} className="text-white" />;
    case 'cpu':
      return <Cpu size={size} className="text-white" />;
    case 'layers':
      return <Layers size={size} className="text-white" />;
    case 'sparkles':
      return <Sparkles size={size} className="text-white" />;
    case 'terminal':
      return <Terminal size={size} className="text-white" />;
    default:
      return <Rocket size={size} className="text-white" />;
  }
}

export const AppIcon: React.FC<AppIconProps> = ({
  name,
  iconDataUrl,
  preset,
  size = 'md',
  className = '',
}) => {
  const boxClass = SIZE_MAP[size];
  const glyphSize = ICON_SIZE_MAP[size];

  if (preset) {
    return (
      <div
        className={`${boxClass} bg-gradient-to-br ${preset.gradient} flex items-center justify-center shrink-0 shadow-lg shadow-black/30 ring-1 ring-white/15 ${className}`}
      >
        {renderPresetGlyph(preset.icon, glyphSize)}
      </div>
    );
  }

  if (iconDataUrl) {
    return (
      <img
        src={iconDataUrl}
        alt={`Icône de ${name}`}
        className={`${boxClass} object-cover shrink-0 bg-slate-800 shadow-lg shadow-black/30 ring-1 ring-white/15 ${className}`}
      />
    );
  }

  return (
    <div
      className={`${boxClass} bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center shrink-0 font-bold text-white shadow-lg ring-1 ring-white/15 ${className}`}
    >
      {(name.trim()[0] || 'A').toUpperCase()}
    </div>
  );
};
