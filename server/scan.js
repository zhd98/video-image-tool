import path from 'node:path';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { isWindows, isMac, statSafe } from './util.js';

export const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'avif'];
export const VIDEO_EXTS = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'ts', 'flv', 'wmv', 'mpg', 'mpeg', '3gp'];

export const FORMAT_TO_EXTS = {
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  webp: ['webp'],
  avif: ['avif'],
};

export const EXT_TO_FORMAT = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  avif: 'avif',
};

export function formatFromExt(ext) {
  return EXT_TO_FORMAT[String(ext || '').replace(/^\./, '').toLowerCase()] || null;
}

export function canonicalExt(format) {
  return format === 'jpeg' ? 'jpg' : format;
}

export function extsForFormats(formats) {
  const out = [];
  for (const f of formats) {
    const exts = FORMAT_TO_EXTS[f];
    if (exts) out.push(...exts);
  }
  return [...new Set(out)];
}

function pathIsInside(child, parent) {
  const c = process.platform === 'linux' ? child : child.toLowerCase();
  const p = process.platform === 'linux' ? parent : parent.toLowerCase();
  return c === p || c.startsWith(p + path.sep);
}

function isExcludedPath(fullPath, excludeKeys) {
  if (!excludeKeys.length) return false;
  const fullKey = isWindows || isMac ? fullPath.toLowerCase() : fullPath;
  for (const ex of excludeKeys) {
    if (fullKey === ex) return true;
    if (fullKey.startsWith(ex + path.sep)) return true;
  }
  return false;
}

/**
 * Recursively scan a folder for files.
 * @param {object} opts
 * @param {string} opts.folder absolute folder path
 * @param {boolean} [opts.recursive=true]
 * @param {string[]|null} opts.extensions lowercase extensions without dot; null = all files
 * @param {number} [opts.minSizeKb=0]
 * @param {string[]} [opts.excludePaths]
 */
export async function scanFolder(opts) {
  const root = path.resolve(opts.folder);
  const recursive = opts.recursive !== false;
  const extensions = opts.extensions == null ? null : new Set(opts.extensions.map((e) => String(e).toLowerCase().replace(/^\./, '')));
  const minBytes = Math.max(0, Number(opts.minSizeKb) || 0) * 1024;
  const excludes = (opts.excludePaths || []).filter(Boolean).map((p) => path.resolve(p));
  const excludeKeys = excludes.map((p) => (isWindows || isMac ? p.toLowerCase() : p));

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const files = [];
  let totalSize = 0;
  let unreadable = 0;

  if (isExcludedPath(root, excludeKeys)) {
    return { folder: root, files, totalSize, count: 0 };
  }

  async function walk(dir, relParts) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (relParts.length === 0) {
        throw new Error(`无法读取文件夹：${err.message}`);
      }
      unreadable++;
      return;
    }
    for (const ent of entries) {
      const name = ent.name;
      if (ent.isSymbolicLink()) continue;
      if (name.includes('.ffw-')) continue;
      const full = path.join(dir, name);
      if (ent.isDirectory()) {
        if (!recursive) continue;
        if (name === 'node_modules' || name === '.git') continue;
        if (isExcludedPath(full, excludeKeys)) continue;
        await walk(full, [...relParts, name]);
      } else if (ent.isFile()) {
        let ext = '';
        if (extensions !== null) {
          const idx = name.lastIndexOf('.');
          ext = idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
          if (!extensions.has(ext)) continue;
        } else if (name.includes('.')) {
          ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
        }
        const st = await statSafe(full);
        if (!st || !st.isFile()) continue;
        if (st.size < minBytes) continue;
        files.push({
          relPath: [...relParts, name].join('/'),
          absPath: full,
          size: st.size,
          ext,
        });
        totalSize += st.size;
      }
    }
  }

  await walk(root, []);
  files.sort((a, b) => collator.compare(a.relPath, b.relPath));
  return { folder: root, files, totalSize, count: files.length, unreadable };
}

export async function listDirectory(rawPath) {
  const home = os.homedir();
  const roots = await getRoots();
  const requested = typeof rawPath === 'string' ? rawPath.trim() : '';
  let target = requested ? path.resolve(requested) : home;
  let error = null;
  let fallback = false;

  let st = await statSafe(target);
  if (!st || !st.isDirectory()) {
    error = st ? '该路径不是文件夹' : '文件夹不存在或无权限访问';
    fallback = true;
    target = home;
    st = await statSafe(target);
  }

  let dirs = [];
  if (st && st.isDirectory()) {
    try {
      const entries = await fsp.readdir(target, { withFileTypes: true });
      dirs = entries
        .filter((e) => e.isDirectory() && !e.isSymbolicLink())
        .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    } catch (err) {
      error = `无法读取文件夹内容：${err.message}`;
    }
  }

  const parentDir = path.dirname(target);
  const parent = parentDir !== target ? parentDir : null;

  return {
    path: target,
    parent,
    dirs,
    home,
    roots,
    error,
    fallback,
    platform: process.platform,
  };
}

async function getRoots() {
  if (!isWindows) return [{ name: '/', path: '/' }];
  const out = [];
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    try {
      await fsp.access(root);
      out.push({ name: `${letter}:`, path: root });
    } catch {
      /* skip */
    }
  }
  return out;
}

export function buildExcludePaths(opts, sourceFolder) {
  const list = [];
  const source = path.resolve(sourceFolder);
  if (opts.outputMode === 'folder' && opts.outputDir) {
    const outDir = path.resolve(opts.outputDir);
    if (!pathIsInside(source, outDir)) list.push(outDir);
  }
  if (opts.recycleDirAbs) {
    const rec = path.resolve(opts.recycleDirAbs);
    if (!pathIsInside(source, rec)) list.push(rec);
  }
  if (opts.dataDirAbs) {
    const data = path.resolve(opts.dataDirAbs);
    if (!pathIsInside(source, data)) list.push(data);
  }
  return list;
}
