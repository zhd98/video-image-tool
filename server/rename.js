import fs from 'node:fs';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { scanFolder, IMAGE_EXTS, VIDEO_EXTS } from './scan.js';
import { applyTemplate, sanitizeName, sanitizeExt, escapeRegExp } from './naming.js';
import { getEnginesState, getSharpModule } from './engines.js';
import { getCpuThreads } from './performance.js';
import { probeVideo } from './video.js';
import {
  DATA_DIR,
  caseInsensitiveFs,
  errorMessage,
  isDirectory,
  logOperation,
  parallelMap,
  randomToken,
  readJsonSafe,
  statSafe,
  todayStamp,
  writeJsonAtomic,
} from './util.js';

const UNDO_FILE = path.join(DATA_DIR, 'rename-undo.json');

async function extractMediaMeta(absPath, ext, needMedia, needMtime) {
  const out = { mtime_date: '', width: null, height: null, codec: '' };
  if (needMtime) {
    const st = await statSafe(absPath);
    if (st && st.mtime) out.mtime_date = todayStamp(st.mtime);
  }
  if (!needMedia) return out;
  const lower = String(ext || '').toLowerCase();
  if (IMAGE_EXTS.includes(lower)) {
    const sharp = getSharpModule();
    if (sharp) {
      try {
        const meta = await sharp(absPath, { failOn: 'none' }).metadata();
        out.width = meta.width || null;
        out.height = meta.height || null;
        out.codec = meta.format || lower;
      } catch {
        /* ignore */
      }
    }
  } else if (VIDEO_EXTS.includes(lower)) {
    try {
      const state = getEnginesState();
      if (state && state.engines && (state.engines.ffprobe.available || state.engines.ffmpeg.available)) {
        const info = await probeVideo(absPath, state.engines, null);
        out.width = info.width || null;
        out.height = info.height || null;
        out.codec = info.videoCodec || '';
      }
    } catch {
      /* ignore */
    }
  }
  return out;
}

function intIn(v, min, max, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function normalizeRenameOptions(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const options = {
    folder: typeof input.folder === 'string' ? input.folder.trim() : '',
    recursive: input.recursive !== false,
    kind: ['all', 'image', 'video', 'custom'].includes(input.kind) ? input.kind : 'all',
    customExts: typeof input.customExts === 'string' ? input.customExts.slice(0, 500) : '',
    template:
      typeof input.template === 'string' && input.template.trim()
        ? input.template.trim().slice(0, 200)
        : '{name}',
    prefix: typeof input.prefix === 'string' ? input.prefix.slice(0, 100) : '',
    suffix: typeof input.suffix === 'string' ? input.suffix.slice(0, 100) : '',
    find: typeof input.find === 'string' ? input.find.slice(0, 200) : '',
    replace: typeof input.replace === 'string' ? input.replace.slice(0, 200) : '',
    useRegex: !!input.useRegex,
    ignoreCase: !!input.ignoreCase,
    caseMode: ['none', 'lower', 'upper'].includes(input.caseMode) ? input.caseMode : 'none',
    newExt: sanitizeExt(typeof input.newExt === 'string' ? input.newExt : ''),
    startIndex: intIn(input.startIndex, 0, 1000000, 1),
    step: intIn(input.step, 1, 100000, 1),
  };

  if (!options.folder) return { ok: false, error: '请选择要重命名的文件夹' };

  if (options.kind === 'custom') {
    const list = parseCustomExts(options.customExts);
    if (!list.length) return { ok: false, error: '请填写自定义后缀（例如 jpg, png 或 jpg png）' };
  }

  if (options.useRegex && options.find !== '') {
    try {
      new RegExp(options.find, `g${options.ignoreCase ? 'i' : ''}`);
    } catch (err) {
      return { ok: false, error: `正则表达式无效：${errorMessage(err)}` };
    }
  }

  return { ok: true, options };
}

export function parseCustomExts(text) {
  return [
    ...new Set(
      String(text || '')
        .split(/[,\s;，;]+/)
        .map((s) => s.trim().replace(/^\.+/, '').toLowerCase())
        .filter(Boolean)
    ),
  ];
}

export function renameExtensionsFor(options) {
  if (options.kind === 'image') return IMAGE_EXTS;
  if (options.kind === 'video') return VIDEO_EXTS;
  if (options.kind === 'custom') return parseCustomExts(options.customExts);
  return null;
}

function nameKey(p) {
  return caseInsensitiveFs ? p.toLowerCase() : p;
}

export async function buildRenamePlan(options) {
  const folder = path.resolve(options.folder);
  if (!(await isDirectory(folder))) {
    return { ok: false, error: '文件夹不存在或无权限访问' };
  }

  const exts = renameExtensionsFor(options);
  let scan;
  try {
    scan = await scanFolder({
      folder,
      recursive: options.recursive,
      extensions: exts,
      minSizeKb: 0,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }

  const files = scan.files;
  const items = [];
  const sourceKeys = new Set(files.map((f) => nameKey(f.absPath)));
  const changedSourceKeys = new Set();

  const needMedia = /\{(width|height|res|codec)\}/i.test(options.template);
  const needMtime = /\{(mtime_date|exif_date)\}/i.test(options.template);

  const metaList =
    needMedia || needMtime
      ? await parallelMap(files, Math.min(24, getCpuThreads()), (f) => {
          const oldName = path.basename(f.absPath);
          const dotIdx = oldName.lastIndexOf('.');
          const origExt = dotIdx > 0 ? oldName.slice(dotIdx + 1) : '';
          return extractMediaMeta(f.absPath, origExt, needMedia, needMtime);
        })
      : [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const srcDir = path.dirname(f.absPath);
    const oldName = path.basename(f.absPath);
    const dotIdx = oldName.lastIndexOf('.');
    const origExt = dotIdx > 0 ? oldName.slice(dotIdx + 1) : '';
    const baseName = dotIdx > 0 ? oldName.slice(0, dotIdx) : oldName;

    const meta = metaList[i] || {};

    const ctx = {
      name: baseName,
      ext: origExt,
      index: options.startIndex + options.step * i,
      date: todayStamp(),
      mtime_date: meta.mtime_date || '',
      width: meta.width || null,
      height: meta.height || null,
      codec: meta.codec || '',
      parent: path.basename(srcDir),
    };

    let body = applyTemplate(options.template, ctx);
    if (options.find !== '') {
      if (options.useRegex) {
        try {
          const re = new RegExp(options.find, `g${options.ignoreCase ? 'i' : ''}`);
          body = body.replace(re, options.replace);
        } catch (err) {
          return { ok: false, error: `正则替换失败：${errorMessage(err)}` };
        }
      } else if (options.ignoreCase) {
        const re = new RegExp(escapeRegExp(options.find), 'gi');
        body = body.replace(re, () => options.replace);
      } else {
        body = body.split(options.find).join(options.replace);
      }
    }
    if (options.caseMode === 'lower') body = body.toLowerCase();
    else if (options.caseMode === 'upper') body = body.toUpperCase();

    const fullBase = sanitizeName(`${options.prefix}${body}${options.suffix}`);
    const finalExt = options.newExt !== '' ? sanitizeExt(options.newExt) : origExt;
    const newName = finalExt ? `${fullBase}.${finalExt}` : fullBase;
    const destPath = path.join(srcDir, newName);

    const relDir = f.relPath.includes('/') ? f.relPath.slice(0, f.relPath.lastIndexOf('/')) : '';
    const newRelPath = relDir ? `${relDir}/${newName}` : newName;

    const status = newName === oldName ? 'unchanged' : 'ok';
    const item = {
      index: i,
      relPath: f.relPath,
      newRelPath,
      oldName,
      newName,
      srcPath: f.absPath,
      destPath,
      status,
      reason: '',
      size: f.size,
    };
    items.push(item);
    if (status === 'ok') changedSourceKeys.add(nameKey(f.absPath));
  }

  const targetGroups = new Map();
  for (const item of items) {
    if (item.status !== 'ok') continue;
    const key = nameKey(item.destPath);
    if (!targetGroups.has(key)) targetGroups.set(key, []);
    targetGroups.get(key).push(item);
  }
  for (const group of targetGroups.values()) {
    if (group.length > 1) {
      for (const it of group) {
        it.status = 'conflict';
        it.reason = '多个文件生成了相同名称';
      }
    }
  }

  for (const item of items) {
    if (item.status !== 'ok') continue;
    if (fs.existsSync(item.destPath)) {
      const destKey = nameKey(item.destPath);
      if (!changedSourceKeys.has(destKey)) {
        item.status = 'conflict';
        item.reason = '目标文件已存在（且不属于本次重命名对象）';
      }
    }
  }

  const counts = {
    total: items.length,
    changed: items.filter((i) => i.status === 'ok').length,
    unchanged: items.filter((i) => i.status === 'unchanged').length,
    conflicts: items.filter((i) => i.status === 'conflict').length,
    errors: items.filter((i) => i.status === 'error').length,
  };

  return {
    ok: true,
    folder,
    recursive: options.recursive,
    counts,
    items,
  };
}

export async function applyRename(options) {
  const plan = await buildRenamePlan(options);
  if (!plan.ok) return { ok: false, status: 400, error: plan.error };
  if (plan.counts.conflicts > 0 || plan.counts.errors > 0) {
    return {
      ok: false,
      status: 409,
      error: `存在 ${plan.counts.conflicts} 个冲突，无法执行。请调整规则后重新预览`,
      plan,
    };
  }
  const changed = plan.items.filter((i) => i.status === 'ok');
  if (!changed.length) {
    return { ok: false, status: 400, error: '没有需要重命名的文件' };
  }

  const token = randomToken(4);
  const staged = [];

  for (let j = 0; j < changed.length; j++) {
    const item = changed[j];
    const temp = path.join(path.dirname(item.srcPath), `.ffw-ren-${token}-${j}`);
    try {
      await fsp.rename(item.srcPath, temp);
      item.staged = temp;
      staged.push(item);
    } catch (err) {
      for (const s of staged) {
        try {
          await fsp.rename(s.staged, s.srcPath);
        } catch {
          /* best effort rollback */
        }
        delete s.staged;
      }
      return {
        ok: false,
        status: 500,
        error: `重命名失败（已回滚）：${item.relPath}：${errorMessage(err)}`,
      };
    }
  }

  const renamed = [];
  const undoPairs = [];
  const failed = [];
  for (const item of staged) {
    try {
      await fsp.rename(item.staged, item.destPath);
      delete item.staged;
      renamed.push({ oldRel: item.relPath, newRel: item.newRelPath });
      undoPairs.push({ from: item.srcPath, to: item.destPath });
      logOperation({ action: 'rename', from: item.srcPath, to: item.destPath });
    } catch (err) {
      try {
        await fsp.rename(item.staged, item.srcPath);
      } catch {
        /* best effort restore */
      }
      delete item.staged;
      failed.push({ oldRel: item.relPath, newRel: item.newRelPath, error: errorMessage(err) });
    }
  }

  if (undoPairs.length > 0) {
    await writeJsonAtomic(UNDO_FILE, {
      time: Date.now(),
      folder: plan.folder,
      count: undoPairs.length,
      pairs: undoPairs,
    }).catch(() => {});
  }

  return {
    ok: true,
    total: changed.length,
    renamedCount: renamed.length,
    failedCount: failed.length,
    renamed: renamed.slice(0, 500),
    renamedTruncated: renamed.length > 500,
    failed,
    canUndo: undoPairs.length > 0,
  };
}

export async function getLastRenameUndo() {
  const data = await readJsonSafe(UNDO_FILE, null);
  if (!data || !Array.isArray(data.pairs) || !data.pairs.length) return null;
  return { time: data.time, folder: data.folder, count: data.pairs.length };
}

export async function undoLastRename() {
  const data = await readJsonSafe(UNDO_FILE, null);
  if (!data || !Array.isArray(data.pairs) || !data.pairs.length) {
    return { ok: false, status: 400, error: '没有可撤销的重命名记录' };
  }

  const pairs = data.pairs;
  const missing = [];
  for (const p of pairs) {
    if (!fs.existsSync(p.to)) missing.push(path.basename(p.to));
  }
  if (missing.length) {
    return {
      ok: false,
      status: 409,
      error: `无法撤销：有 ${missing.length} 个文件已不存在或被移动（如 ${missing.slice(0, 3).join(', ')}）`,
    };
  }

  const token = randomToken(4);
  const staged = [];
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    const tmp = path.join(path.dirname(p.to), `.ffw-undo-${token}-${i}`);
    try {
      await fsp.rename(p.to, tmp);
      staged.push({ ...p, tmp });
    } catch (err) {
      for (const s of staged) {
        await fsp.rename(s.tmp, s.to).catch(() => {});
      }
      return { ok: false, status: 500, error: `撤销失败（已回滚）：${errorMessage(err)}` };
    }
  }

  let restored = 0;
  const failed = [];
  for (const s of staged) {
    try {
      await fsp.rename(s.tmp, s.from);
      restored++;
      logOperation({ action: 'rename-undo', from: s.to, to: s.from });
    } catch (err) {
      await fsp.rename(s.tmp, s.to).catch(() => {});
      failed.push({ file: path.basename(s.to), error: errorMessage(err) });
    }
  }

  await fsp.rm(UNDO_FILE, { force: true }).catch(() => {});
  return { ok: true, restored, failedCount: failed.length, failed };
}
