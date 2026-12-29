import {
  CONFIG_FILE,
  DEFAULT_RECYCLE_DIR,
  readJsonSafe,
  writeJsonAtomic,
} from './util.js';

export const DEFAULT_CONFIG = {
  port: 4780,
  engines: {
    ffmpeg: '',
    ffprobe: '',
    magick: '',
    cwebp: '',
    pngquant: '',
    oxipng: '',
    cjpegli: '',
    cjxl: '',
    avifenc: '',
    gs: '',
  },
  recycleDir: '',
  autoShutdownOnClose: true,
  performance: {
    mode: 'auto',
    nightStart: '23:00',
    nightEnd: '07:00',
    dayCpuPct: 25,
    nightCpuPct: 100,
    dayConcurrency: 0,
    nightConcurrency: 0,
    dayThreads: 0,
    nightThreads: 0,
  },
  presets: [],
};

function cleanPathValue(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function cleanHhMm(v, fallback) {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^\d{1,2}:\d{2}$/.test(s) ? s : fallback;
}

function intIn(v, min, max, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const enginesIn = input.engines && typeof input.engines === 'object' ? input.engines : {};
  const engines = {};
  for (const key of Object.keys(DEFAULT_CONFIG.engines)) {
    engines[key] = cleanPathValue(enginesIn[key]);
  }
  const perfIn = input.performance && typeof input.performance === 'object' ? input.performance : {};
  const portNum = Number(input.port);
  return {
    port: Number.isInteger(portNum) && portNum > 0 && portNum < 65536 ? portNum : DEFAULT_CONFIG.port,
    engines,
    recycleDir: cleanPathValue(input.recycleDir),
    autoShutdownOnClose: input.autoShutdownOnClose !== false,
    performance: {
      mode: ['auto', 'low', 'normal', 'high'].includes(perfIn.mode)
        ? perfIn.mode
        : DEFAULT_CONFIG.performance.mode,
      nightStart: cleanHhMm(perfIn.nightStart, DEFAULT_CONFIG.performance.nightStart),
      nightEnd: cleanHhMm(perfIn.nightEnd, DEFAULT_CONFIG.performance.nightEnd),
      dayCpuPct: intIn(perfIn.dayCpuPct, 10, 100, DEFAULT_CONFIG.performance.dayCpuPct),
      nightCpuPct: intIn(perfIn.nightCpuPct, 10, 100, DEFAULT_CONFIG.performance.nightCpuPct),
      dayConcurrency: intIn(perfIn.dayConcurrency, 0, 128, DEFAULT_CONFIG.performance.dayConcurrency),
      nightConcurrency: intIn(perfIn.nightConcurrency, 0, 128, DEFAULT_CONFIG.performance.nightConcurrency),
      dayThreads: intIn(perfIn.dayThreads, 0, 128, DEFAULT_CONFIG.performance.dayThreads),
      nightThreads: intIn(perfIn.nightThreads, 0, 128, DEFAULT_CONFIG.performance.nightThreads),
    },
    presets: Array.isArray(input.presets)
      ? input.presets
          .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && typeof p.name === 'string')
          .slice(0, 50)
      : [],
  };
}

export async function loadConfig() {
  const raw = await readJsonSafe(CONFIG_FILE, null);
  if (!raw) {
    const cfg = normalizeConfig(null);
    await writeJsonAtomic(CONFIG_FILE, cfg).catch(() => {});
    return cfg;
  }
  return normalizeConfig(raw);
}

export async function saveConfig(cfg) {
  const clean = normalizeConfig(cfg);
  await writeJsonAtomic(CONFIG_FILE, clean);
  return clean;
}

export function getRecycleDir(cfg) {
  const v = cfg && cfg.recycleDir ? cfg.recycleDir.trim() : '';
  if (!v) return DEFAULT_RECYCLE_DIR;
  return v;
}
