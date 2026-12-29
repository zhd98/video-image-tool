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
  },
  recycleDir: '',
};

function cleanPathValue(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const enginesIn = input.engines && typeof input.engines === 'object' ? input.engines : {};
  const engines = {};
  for (const key of Object.keys(DEFAULT_CONFIG.engines)) {
    engines[key] = cleanPathValue(enginesIn[key]);
  }
  const portNum = Number(input.port);
  return {
    port: Number.isInteger(portNum) && portNum > 0 && portNum < 65536 ? portNum : DEFAULT_CONFIG.port,
    engines,
    recycleDir: cleanPathValue(input.recycleDir),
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
