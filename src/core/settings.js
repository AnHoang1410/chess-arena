/**
 * Persistent settings manager backed by localStorage.
 * Automatically honors prefers-color-scheme and (pointer: coarse) and (hover: none).
 */

const STORAGE_KEY = 'chess_arena_settings_v1';
export const HASH_OPTIONS = [16, 32, 64, 128, 256, 512, 1024];

const coarseQuery = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(pointer: coarse) and (hover: none)')
  : null;

export function detectMobileByMedia() {
  return Boolean(coarseQuery && coarseQuery.matches);
}

export function resolveEffectiveLayout(layoutMode) {
  if (layoutMode === 'mobile') return 'mobile';
  if (layoutMode === 'pc') return 'pc';
  return detectMobileByMedia() ? 'mobile' : 'pc';
}

export function detectSystemTheme() {
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

export function getSafeDefaults() {
  const isMobile = detectMobileByMedia();
  const cores = Math.max(1, Number(navigator.hardwareConcurrency) || 2);
  const coi = Boolean(globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined');
  return {
    theme: detectSystemTheme(),
    themeUserSet: false,
    layoutMode: 'auto', // 'auto' | 'pc' | 'mobile'
    soundEnabled: true,
    ai: {
      engineId: '',
      nnueFileName: '',
      playerColor: 'white', // 'white' | 'black' | 'random'
      threads: coi ? Math.max(1, cores - 1) : 1,
      hash: isMobile ? 32 : 128,
      multiPV: 1,
      showEngineLines: false,
      skillLevel: 10,
      limitStrength: false,
      elo: 1600,
      searchLimitMode: 'movetime', // 'movetime' | 'depth'
      moveTimeSec: 1.5,
      depth: 12,
    },
  };
}

export function loadSettings() {
  const defaults = getSafeDefaults();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const merged = {
      ...defaults,
      ...parsed,
      ai: {
        ...defaults.ai,
        ...(parsed.ai || {}),
      },
    };
    if (!merged.themeUserSet) {
      merged.theme = detectSystemTheme();
    }
    return merged;
  } catch {
    return defaults;
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function applyThemeAndLayout(settings) {
  const theme = settings.theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  const effective = resolveEffectiveLayout(settings.layoutMode);
  document.documentElement.setAttribute('data-layout-mode', effective);
  return effective;
}

export function watchAutoLayoutChange(callback) {
  if (!coarseQuery) return () => {};
  const handler = () => callback(detectMobileByMedia());
  if (coarseQuery.addEventListener) {
    coarseQuery.addEventListener('change', handler);
    return () => coarseQuery.removeEventListener('change', handler);
  }
  coarseQuery.addListener?.(handler);
  return () => coarseQuery.removeListener?.(handler);
}
