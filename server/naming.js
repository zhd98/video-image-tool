import { todayStamp } from './util.js';

export function padIndex(n, width) {
  return String(n).padStart(width, '0');
}

export function applyTemplate(template, ctx) {
  return String(template == null ? '' : template).replace(/\{([a-zA-Z_]+)(?::(\d+))?\}/g, (match, key, pad) => {
    const k = key.toLowerCase();
    if (k === 'index' || k === 'i' || k === 'n') {
      const value = ctx.index == null ? 1 : ctx.index;
      return pad ? padIndex(value, Math.max(1, Math.min(10, Number(pad)))) : String(value);
    }
    if (k === 'name') return ctx.name == null ? '' : String(ctx.name);
    if (k === 'ext') return ctx.ext == null ? '' : String(ctx.ext);
    if (k === 'date') return ctx.date || todayStamp();
    if (k === 'mtime_date' || k === 'exif_date') return ctx.mtime_date || ctx.date || todayStamp();
    if (k === 'width') return ctx.width ? String(ctx.width) : '';
    if (k === 'height') return ctx.height ? String(ctx.height) : '';
    if (k === 'res') return ctx.width && ctx.height ? `${ctx.width}x${ctx.height}` : '';
    if (k === 'codec') return ctx.codec ? String(ctx.codec) : '';
    if (k === 'parent') return ctx.parent == null ? '' : String(ctx.parent);
    return match;
  });
}

function truncateBytes(str, maxBytes) {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  let out = '';
  for (const ch of str) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break;
    out += ch;
  }
  return out;
}

export function sanitizeName(name, maxBytes = 200) {
  let s = String(name == null ? '' : name)
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[ \t]+/g, ' ')
    .trim();
  s = s.replace(/[. ]+$/g, '');
  s = truncateBytes(s, maxBytes);
  s = s.replace(/[. ]+$/g, '');
  if (!s) s = '_';
  if (process.platform === 'win32') {
    const base = s.split('.')[0].toUpperCase();
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(base)) s = `_${s}`;
  }
  return s;
}

export function sanitizeExt(ext) {
  return String(ext == null ? '' : ext)
    .replace(/^\.+/, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\s]/g, '');
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function tokensForFile(srcPath, index, relPath) {
  const baseName = pathBaseNoExt(srcPath);
  const ext = pathExtNoDot(srcPath);
  return {
    name: baseName,
    ext,
    index,
    date: todayStamp(),
    parent: parentFolderName(srcPath),
  };
}

function pathBaseNoExt(p) {
  const name = baseNameOf(p);
  const ext = pathExtNoDot(p);
  return ext ? name.slice(0, name.length - ext.length - 1) : name;
}

function pathExtNoDot(p) {
  const name = baseNameOf(p);
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return '';
  return name.slice(idx + 1);
}

function parentFolderName(p) {
  const dir = dirNameOf(p);
  return baseNameOf(dir) || dir;
}

function baseNameOf(p) {
  const normalized = String(p).replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : normalized;
}

function dirNameOf(p) {
  const normalized = String(p).replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx <= 0) return idx === 0 ? '/' : '';
  return normalized.slice(0, idx);
}
