import type { Theme } from '../context.ts';

export type SkyMode = 'light-day' | 'dark';
export function resolveSkyMode(dark: boolean, override: SkyMode | null = null): SkyMode {
  return override ?? (dark ? 'dark' : 'light-day');
}
export function nextOverride(previousDark: boolean, dark: boolean, override: SkyMode | null) {
  return previousDark === dark && override !== resolveSkyMode(dark) ? override : null;
}
export const edgeColors = {
  dark: { delegate: '#c4b5fd', execute: '#82d8ff', mention: '#ffcf8a' },
  'light-day': { delegate: '#7c3aed', execute: '#0284c7', mention: '#d97706' },
};
export type LinkKind = keyof typeof edgeColors.dark;
export const palettes = {
  mist: {
    dark: {
      sky0: '#101b36',
      sky1: '#080c17',
      sky2: '#04060d',
      nebA: '#4a8afc',
      nebB: '#725eeb',
      ring: 'rgba(154,190,255,0.15)',
      ringSub: 'rgba(154,190,255,0.085)',
      ringTilt: 'rgba(114,94,235,0.09)',
      tick: 'rgba(186,210,255,0.20)',
      starTint: '#dbeafe',
      isLightSky: false,
    },
    'light-day': {
      accent: '#1a62d6',
      sky0: '#f9fbff',
      sky1: '#edf3fc',
      sky2: '#dfe9f7',
      nebA: '#3b82f6',
      nebB: '#6366f1',
      ring: 'rgba(26,98,214,0.16)',
      ringSub: 'rgba(26,98,214,0.09)',
      ringTilt: 'rgba(99,102,241,0.10)',
      tick: 'rgba(30,58,138,0.20)',
      starTint: '#64748b',
      isLightSky: true,
    },
  },
  warm: {
    dark: {
      sky0: '#211921',
      sky1: '#0f0c11',
      sky2: '#080609',
      nebA: '#e0984a',
      nebB: '#845492',
      ring: 'rgba(242,206,156,0.16)',
      ringSub: 'rgba(242,206,156,0.09)',
      ringTilt: 'rgba(168,108,184,0.10)',
      tick: 'rgba(246,216,174,0.22)',
      starTint: '#ffefd6',
      isLightSky: false,
    },
    'light-day': {
      accent: '#9c5a21',
      sky0: '#fdfbf7',
      sky1: '#f5efe4',
      sky2: '#eae0ce',
      nebA: '#d97706',
      nebB: '#9333ea',
      ring: 'rgba(156,90,33,0.17)',
      ringSub: 'rgba(156,90,33,0.095)',
      ringTilt: 'rgba(138,86,152,0.11)',
      tick: 'rgba(120,72,28,0.22)',
      starTint: '#92400e',
      isLightSky: true,
    },
  },
  astral: {
    dark: {
      sky0: '#131836',
      sky1: '#070914',
      sky2: '#03040a',
      nebA: '#7a82ff',
      nebB: '#38bdf8',
      ring: 'rgba(176,186,255,0.16)',
      ringSub: 'rgba(176,186,255,0.09)',
      ringTilt: 'rgba(56,189,248,0.10)',
      tick: 'rgba(196,204,255,0.22)',
      starTint: '#e5e9ff',
      isLightSky: false,
    },
    'light-day': {
      accent: '#4c57d4',
      sky0: '#fcfcff',
      sky1: '#f0f2fc',
      sky2: '#e2e6f7',
      nebA: '#4c57d4',
      nebB: '#0ea5e9',
      ring: 'rgba(76,87,212,0.16)',
      ringSub: 'rgba(76,87,212,0.09)',
      ringTilt: 'rgba(14,165,233,0.11)',
      tick: 'rgba(55,48,163,0.20)',
      starTint: '#6366f1',
      isLightSky: true,
    },
  },
} satisfies Record<Theme, Record<SkyMode, object>>;
export const LIGHT_STAR_SPECTRA = {
  astral: ['#4f46e5', '#0284c7', '#7c3aed', '#0d9488', '#d97706', '#db2777', '#2563eb'],
  mist: ['#2563eb', '#0284c7', '#6366f1', '#0891b2', '#d97706', '#e11d48', '#7c3aed'],
  warm: ['#d97706', '#b45309', '#be185d', '#7c3aed', '#0f766e', '#2563eb', '#ea580c'],
};

export function rgba(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
}
