import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_DIR = path.join(PROJECT_ROOT, 'web');
export const ENGINES_DIR = path.join(PROJECT_ROOT, 'engines');
export const CONFIG_DIR = path.join(PROJECT_ROOT, 'config');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'engines.json');
export const DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const LOG_DIR = path.join(DATA_DIR, 'logs');
export const DEFAULT_RECYCLE_DIR = path.join(DATA_DIR, 'recycle');
export const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');

export const isWindows = process.platform === 'win32';
export const isMac = process.platform === 'darwin';
export const isLinux = process.platform === 'linux';
export const caseInsensitiveFs = isWindows || isMac;

export function pathKey(p) {
  const resolved = path.resolve(p);
  return caseInsensitiveFs ? resolved.toLowerCase() : resolved;
}

export function samePath(a, b) {
  return pathKey(a) === pathKey(b);
}

export function randomToken(bytes = 5) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function todayStamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

export async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

export async function statSafe(p) {
  try {
    return await fsp.stat(p);
  } catch {
    return null;
  }
}

export async function isDirectory(p) {
  const st = await statSafe(p);
  return !!st && st.isDirectory();
}

export async function isFile(p) {
  const st = await statSafe(p);
  return !!st && st.isFile();
}

export async function readJsonSafe(p, fallback) {
  try {
    const text = await fsp.readFile(p, 'utf8');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export async function writeJsonAtomic(p, data) {
  await ensureDir(path.dirname(p));
  const tmp = `${p}.${randomToken()}.tmp`;
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, p);
}

export function uniquePath(candidate) {
  if (!fs.existsSync(candidate)) return candidate;
  const dir = path.dirname(candidate);
  const ext = path.extname(candidate);
  const base = path.basename(candidate, ext);
  for (let i = 1; i < 10000; i++) {
    const next = path.join(dir, `${base}-${i}${ext}`);
    if (!fs.existsSync(next)) return next;
  }
  return path.join(dir, `${base}-${randomToken(3)}${ext}`);
}

export function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = num;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

let logDirReady = false;

async function ensureLogDir() {
  if (!logDirReady) {
    logDirReady = true;
    await ensureDir(LOG_DIR).catch(() => {});
  }
}

const MAX_LOG_BYTES = 10 * 1024 * 1024;
let logWriteCount = 0;

async function rotateIfLarge(filePath) {
  logWriteCount++;
  if (logWriteCount % 200 !== 1) return;
  try {
    const st = await fsp.stat(filePath);
    if (st && st.size > MAX_LOG_BYTES) {
      await fsp.rm(`${filePath}.1`, { force: true }).catch(() => {});
      await fsp.rename(filePath, `${filePath}.1`).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

export function appendServerLog(line) {
  const text = `[${new Date().toISOString()}] ${line}\n`;
  const target = path.join(LOG_DIR, 'server.log');
  ensureLogDir()
    .then(() => rotateIfLarge(target))
    .then(() => fsp.appendFile(target, text, 'utf8'))
    .catch(() => {});
}

export function logOperation(obj) {
  const entry = { time: new Date().toISOString(), ...obj };
  const target = path.join(LOG_DIR, 'operations.log');
  ensureLogDir()
    .then(() => rotateIfLarge(target))
    .then(() => fsp.appendFile(target, JSON.stringify(entry) + '\n', 'utf8'))
    .catch(() => {});
}

export function errorMessage(err) {
  if (!err) return '未知错误';
  return typeof err === 'string' ? err : err.message || String(err);
}

export function tailText(text, maxLen = 300) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines.slice(-2).join(' | ');
  return last.length > maxLen ? last.slice(-maxLen) : last;
}

/**
 * Run an async mapper over `items` with bounded concurrency, preserving input order.
 */
export async function parallelMap(items, concurrency, fn) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const limit = Math.max(1, Math.min(list.length, Math.round(Number(concurrency) || 1)));
  const results = new Array(list.length);
  let next = 0;

  async function worker() {
    for (;;) {
      const idx = next++;
      if (idx >= list.length) return;
      results[idx] = await fn(list[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
