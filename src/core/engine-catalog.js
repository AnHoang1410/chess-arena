/**
 * Client-side access to installed & available engines via local server API.
 */

let cachedPayload = null;

export async function fetchEnginesStatus() {
  const res = await fetch('/api/engines', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to fetch engines list (HTTP ${res.status}). Ensure local server is running.`);
  }
  const data = await res.json();
  cachedPayload = data;
  return data;
}

export function getCachedEngines() {
  return cachedPayload?.engines || [];
}

export function getEngineById(engineId, list = getCachedEngines()) {
  return list.find((e) => e.id === engineId) || null;
}

export function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function isCrossOriginIsolated() {
  return Boolean(globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined');
}

export function getDetectedThreads() {
  const n = Number(navigator.hardwareConcurrency);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export function getRecommendedEngineId(engines, isMobileLayout) {
  const installed = engines.filter((e) => e.installed);
  if (installed.length === 0) return '';
  const coi = isCrossOriginIsolated();
  const priority = isMobileLayout
    ? ['stockfish-19-lite-st', 'stockfish-19-lite-mt', 'fairy-stockfish-nnue', 'stockfish-19-full-st', 'stockfish-19-full-mt']
    : coi
      ? ['stockfish-19-full-mt', 'stockfish-19-lite-mt', 'stockfish-19-full-st', 'stockfish-19-lite-st', 'fairy-stockfish-nnue']
      : ['stockfish-19-full-st', 'stockfish-19-lite-st'];
  for (const id of priority) {
    const found = installed.find((e) => e.id === id);
    if (found && (!found.requiresCOI || coi)) return found.id;
  }
  return installed[0].id;
}
