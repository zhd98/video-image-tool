import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import fsp from 'node:fs/promises';
import {
  DATA_DIR,
  JOBS_FILE,
  appendServerLog,
  errorMessage,
  logOperation,
  pathKey,
  randomToken,
  readJsonSafe,
  samePath,
  statSafe,
  todayStamp,
  uniquePath,
  writeJsonAtomic,
  isDirectory,
} from './util.js';
import { getEnginesState } from './engines.js';
import { getRecycleDir } from './config.js';
import { getEffectivePolicy, applyProcessPriority } from './performance.js';
import { normalizeImageOptions, compressImage } from './image.js';
import {
  normalizeVideoOptions,
  compressVideo,
  probeVideo,
  VIDEO_ENCODERS,
  VIDEO_EXTS,
} from './video.js';
import { normalizeAudioOptions, compressAudio, AUDIO_FORMATS } from './audio.js';
import { normalizeDocOptions, compressDocument } from './docs.js';
import {
  scanFolder,
  buildExcludePaths,
  formatFromExt,
  canonicalExt,
  getDiskFreeBytes,
} from './scan.js';
import { applyTemplate, sanitizeName } from './naming.js';

export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(50);

const jobs = new Map();
const queue = [];
let currentJob = null;
let runtimeConfig = null;

export function setJobsConfig(cfg) {
  runtimeConfig = cfg;
}

function cancelledError() {
  const err = new Error('已取消');
  err.cancelled = true;
  return err;
}

function serializeItem(item) {
  return {
    index: item.index,
    relPath: item.relPath,
    name: path.basename(item.srcPath),
    outPath: item.outPath || null,
    status: item.status,
    before: item.before || 0,
    after: item.after || 0,
    progress: Math.round((item.progress || 0) * 100) / 100,
    error: item.error || null,
    ms: item.ms || null,
  };
}

function serializeSummary(job) {
  const activeItems = job.runningItems ? [...job.runningItems.values()] : [];
  const canRetry =
    (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') &&
    job.items.some((it) => it.status === 'failed' || it.status === 'pending' || it.status === 'cancelled');
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    paused: !!job.paused,
    title: job.title,
    folder: job.folder,
    total: job.total,
    done: job.done,
    succeeded: job.succeeded,
    skipped: job.skipped || 0,
    failed: job.failed,
    current: activeItems[0] || (job.current ? { index: job.current.index, name: job.current.name, progress: job.current.progress || 0 } : null),
    activeItems,
    progress: Math.round((job.progress || 0) * 1000) / 1000,
    bytesBefore: job.succeeded > 0 ? job.succeededBytesBefore || 0 : job.bytesBefore || 0,
    totalBytesBefore: job.bytesBefore || 0,
    succeededBytesBefore: job.succeededBytesBefore || 0,
    bytesAfter: job.bytesAfter,
    backend: job.backendLabel || null,
    encoder: job.encoderLabel || null,
    options: job.options || {},
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error || null,
    persisted: !!job.persisted,
    canRetry,
  };
}

export function listSummaries() {
  return [...jobs.values()]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 200)
    .map(serializeSummary);
}

export function getJobDetail(id) {
  const job = jobs.get(id);
  if (!job) return null;
  const MAX = 2000;
  return {
    ...serializeSummary(job),
    items: job.items.slice(0, MAX).map(serializeItem),
    itemsTotal: job.items.length,
    itemsTruncated: job.items.length > MAX,
  };
}

function emitJobsList() {
  jobEvents.emit('jobs', listSummaries());
}

function emitJob(job, immediate = false) {
  if (immediate) {
    if (job._emitTimer) {
      clearTimeout(job._emitTimer);
      job._emitTimer = null;
    }
    jobEvents.emit('job', serializeSummary(job));
    return;
  }
  if (job._emitTimer) return;
  job._emitTimer = setTimeout(() => {
    job._emitTimer = null;
    jobEvents.emit('job', serializeSummary(job));
  }, 200);
  if (job._emitTimer && typeof job._emitTimer.unref === 'function') job._emitTimer.unref();
}

function emitItem(job, item) {
  if (!job._pendingItems) job._pendingItems = new Map();
  job._pendingItems.set(item.index, serializeItem(item));
  if (job._itemTimer) return;
  job._itemTimer = setTimeout(() => {
    job._itemTimer = null;
    if (!job._pendingItems || !job._pendingItems.size) return;
    const batch = [...job._pendingItems.values()];
    job._pendingItems.clear();
    if (batch.length === 1) {
      jobEvents.emit('item', { jobId: job.id, type: job.type, item: batch[0] });
    } else {
      jobEvents.emit('items', { jobId: job.id, type: job.type, items: batch });
    }
  }, 100);
  if (job._itemTimer && typeof job._itemTimer.unref === 'function') job._itemTimer.unref();
}

let saveTimer = null;

function saveHistory() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const list = [...jobs.values()].slice(-100).map(serializeSummary);
    writeJsonAtomic(JOBS_FILE, list).catch((err) => {
      appendServerLog(`保存任务历史失败：${errorMessage(err)}`);
    });
  }, 300);
  if (saveTimer && typeof saveTimer.unref === 'function') saveTimer.unref();
}

const JOB_ITEMS_DIR = path.join(DATA_DIR, 'jobs');

async function saveJobItems(job) {
  if (!job || !job.items || !job.items.length) return;
  try {
    await fsp.mkdir(JOB_ITEMS_DIR, { recursive: true });
    const file = path.join(JOB_ITEMS_DIR, `${job.id}.json`);
    const payload = {
      id: job.id,
      backendId: job.backendId || null,
      encoderId: job.encoderId || null,
      recycleDir: job.recycleDir || null,
      items: job.items.map((it) => ({
        index: it.index,
        relPath: it.relPath,
        srcPath: it.srcPath,
        outPath: it.outPath || null,
        status: it.status === 'running' ? 'pending' : it.status,
        before: it.before || 0,
        after: it.after || 0,
        error: it.error || null,
        ms: it.ms || null,
      })),
    };
    await writeJsonAtomic(file, payload);
  } catch {
    /* ignore */
  }
}

export async function initializeJobs() {
  const raw = await readJsonSafe(JOBS_FILE, []);
  if (!Array.isArray(raw)) return;
  for (const s of raw) {
    if (!s || !s.id) continue;
    const wasActive = s.status === 'queued' || s.status === 'running' || s.status === 'paused';
    const savedDetail = await readJsonSafe(path.join(JOB_ITEMS_DIR, `${s.id}.json`), null);
    const items = Array.isArray(savedDetail && savedDetail.items)
      ? savedDetail.items.map((it) => ({
          index: it.index,
          relPath: it.relPath,
          srcPath: it.srcPath,
          outPath: it.outPath || null,
          status: it.status === 'running' ? 'pending' : it.status || 'pending',
          before: Number(it.before) || 0,
          after: Number(it.after) || 0,
          progress: it.status === 'done' ? 1 : 0,
          error: it.error || null,
          startedAt: null,
          ms: it.ms || null,
        }))
      : [];
    const job = {
      id: s.id,
      type: ['image', 'video', 'audio', 'doc'].includes(s.type) ? s.type : 'image',
      title: s.title || s.folder || '',
      folder: s.folder || '',
      options: s.options && typeof s.options === 'object' ? s.options : {},
      status: wasActive ? 'failed' : s.status || 'failed',
      paused: false,
      total: Number(s.total) || items.length,
      done: Number(s.done) || 0,
      succeeded: Number(s.succeeded) || 0,
      skipped: Number(s.skipped) || 0,
      failed: Number(s.failed) || 0,
      bytesBefore: Number(s.totalBytesBefore ?? s.bytesBefore) || 0,
      succeededBytesBefore: Number(s.succeededBytesBefore) || 0,
      bytesAfter: Number(s.bytesAfter) || 0,
      current: null,
      runningItems: new Map(),
      progress: Number(s.progress) || 0,
      items,
      claims: new Set(),
      children: new Set(),
      cancelled: false,
      createdAt: s.createdAt || Date.now(),
      startedAt: s.startedAt || null,
      finishedAt: s.finishedAt || Date.now(),
      error: wasActive ? '服务重启导致任务中断（可点击“重试/继续未完成”恢复）' : s.error || null,
      backendId: (savedDetail && savedDetail.backendId) || null,
      backendLabel: s.backend || null,
      encoderId: (savedDetail && savedDetail.encoderId) || null,
      encoderLabel: s.encoder || null,
      recycleDir: (savedDetail && savedDetail.recycleDir) || null,
      persisted: items.length === 0,
    };
    jobs.set(job.id, job);
  }
}

export function shutdownJobs() {
  for (const job of jobs.values()) {
    if (job.status === 'running' || job.status === 'queued') {
      job.cancelled = true;
      for (const child of job.children) {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
      job.status = 'failed';
      job.error = '服务关闭，任务中断';
      job.finishedAt = Date.now();
    }
  }
  try {
    fs.mkdirSync(path.dirname(JOBS_FILE), { recursive: true });
    fs.writeFileSync(
      JOBS_FILE,
      JSON.stringify([...jobs.values()].slice(-100).map(serializeSummary), null, 2),
      'utf8'
    );
    fs.mkdirSync(JOB_ITEMS_DIR, { recursive: true });
    for (const job of jobs.values()) {
      if (job.items && job.items.length && (job.status === 'failed' || job.status === 'cancelled')) {
        fs.writeFileSync(
          path.join(JOB_ITEMS_DIR, `${job.id}.json`),
          JSON.stringify(
            {
              id: job.id,
              backendId: job.backendId || null,
              encoderId: job.encoderId || null,
              recycleDir: job.recycleDir || null,
              items: job.items.map((it) => ({
                index: it.index,
                relPath: it.relPath,
                srcPath: it.srcPath,
                outPath: it.outPath || null,
                status: it.status === 'running' ? 'pending' : it.status,
                before: it.before || 0,
                after: it.after || 0,
                error: it.error || null,
                ms: it.ms || null,
              })),
            },
            null,
            2
          ),
          'utf8'
        );
      }
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------ path helpers ------------------------------ */

function makeTempPath(finalPath, kind = 'tmp', extOverride = null) {
  const dir = path.dirname(finalPath);
  const ext = extOverride != null ? extOverride : path.extname(finalPath);
  const base = path.basename(finalPath, path.extname(finalPath)).replace(/^\.+/, '').slice(-70);
  return path.join(dir, `.${base}.ffw-${kind}-${randomToken(4)}${ext}`);
}

function claim(job, p) {
  const key = pathKey(p);
  if (job.claims.has(key)) return false;
  job.claims.add(key);
  return true;
}

function resolveAvailable(job, candidate) {
  const dir = path.dirname(candidate);
  const ext = path.extname(candidate);
  const base = path.basename(candidate, ext);
  let next = candidate;
  let i = 1;
  while (fs.existsSync(next) || job.claims.has(pathKey(next))) {
    next = path.join(dir, `${base}-${i}${ext}`);
    i++;
  }
  job.claims.add(pathKey(next));
  return next;
}

function computeImageFinalPath(job, item, targetFormat) {
  const opts = job.options;
  const srcExt = path.extname(item.srcPath).slice(1).toLowerCase();
  const srcBase = path.basename(item.srcPath, path.extname(item.srcPath));
  const srcDir = path.dirname(item.srcPath);

  if (opts.outputMode === 'inplace') {
    const srcFmt = formatFromExt(srcExt);
    if (targetFormat === srcFmt) {
      job.claims.add(pathKey(item.srcPath));
      return { finalPath: item.srcPath, targetExt: srcExt };
    }
    const outExt = canonicalExt(targetFormat);
    const candidate = resolveAvailable(job, path.join(srcDir, `${srcBase}.${outExt}`));
    return { finalPath: candidate, targetExt: outExt };
  }

  const relDirPosix =
    item.relPath.includes('/') ? item.relPath.slice(0, item.relPath.lastIndexOf('/')) : '';
  const relDirFs = relDirPosix ? relDirPosix.split('/').join(path.sep) : '';
  const ctx = {
    name: srcBase,
    ext: srcExt,
    index: item.index + 1,
    date: todayStamp(),
    parent: path.basename(srcDir),
  };
  let base = sanitizeName(applyTemplate(opts.template, ctx));
  if (!base || base === '_') base = sanitizeName(srcBase);
  const outExt = opts.format === 'keep' ? srcExt : canonicalExt(targetFormat);
  const finalPath = path.join(opts.outputDir, relDirFs, `${base}.${outExt}`);
  if (!claim(job, finalPath)) {
    throw new Error(`输出文件名冲突：${path.basename(finalPath)}（同一任务中有多个文件生成相同名称）`);
  }
  return { finalPath, targetExt: outExt };
}

function computeVideoFinalPath(job, item) {
  const opts = job.options;
  const outExt = opts.container || 'mp4';
  const srcExt = path.extname(item.srcPath).slice(1).toLowerCase();
  const srcBase = path.basename(item.srcPath, path.extname(item.srcPath));
  const srcDir = path.dirname(item.srcPath);

  if (opts.outputMode === 'inplace') {
    if (srcExt === outExt) {
      job.claims.add(pathKey(item.srcPath));
      return { finalPath: item.srcPath, outExt };
    }
    const candidate = resolveAvailable(job, path.join(srcDir, `${srcBase}.${outExt}`));
    return { finalPath: candidate, outExt };
  }

  const relDirPosix =
    item.relPath.includes('/') ? item.relPath.slice(0, item.relPath.lastIndexOf('/')) : '';
  const relDirFs = relDirPosix ? relDirPosix.split('/').join(path.sep) : '';
  const ctx = {
    name: srcBase,
    ext: srcExt,
    index: item.index + 1,
    date: todayStamp(),
    parent: path.basename(srcDir),
  };
  let base = sanitizeName(applyTemplate(opts.template, ctx));
  if (!base || base === '_') base = sanitizeName(srcBase);
  const finalPath = path.join(opts.outputDir, relDirFs, `${base}.${outExt}`);
  if (!claim(job, finalPath)) {
    throw new Error(`输出文件名冲突：${path.basename(finalPath)}（同一任务中有多个文件生成相同名称）`);
  }
  return { finalPath, outExt };
}

async function moveToRecycle(job, srcPath, relPath) {
  const destBase = path.join(job.recycleDir, job.id, ...relPath.split('/'));
  let dest = destBase;
  if (fs.existsSync(dest)) dest = uniquePath(dest);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fsp.rename(srcPath, dest);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      await fsp.copyFile(srcPath, dest);
      await fsp.unlink(srcPath);
    } else {
      throw err;
    }
  }
  logOperation({ action: 'recycle', job: job.id, src: srcPath, dest });
  return dest;
}

async function finalizeFile(job, { srcPath, finalPath, tempPath, relPath }) {
  const opts = job.options;
  const deleteOriginal = opts.outputMode === 'inplace' ? true : !!opts.deleteOriginal;
  const recycle = !!opts.recycle;
  await fsp.mkdir(path.dirname(finalPath), { recursive: true });
  const same = samePath(srcPath, finalPath);

  let deleted = false;
  let recycled = false;

  if (same) {
    if (recycle && deleteOriginal) {
      const movedDest = await moveToRecycle(job, srcPath, relPath);
      try {
        await fsp.rename(tempPath, finalPath);
      } catch (err) {
        try {
          await fsp.rename(movedDest, srcPath);
        } catch {
          /* keep in recycle if restore fails */
        }
        throw err;
      }
      deleted = true;
      recycled = true;
    } else {
      const aside = makeTempPath(finalPath, 'old');
      await fsp.rename(srcPath, aside);
      try {
        await fsp.rename(tempPath, finalPath);
      } catch (err) {
        try {
          await fsp.rename(aside, srcPath);
        } catch {
          /* best effort */
        }
        throw err;
      }
      try {
        await fsp.rm(aside, { force: true });
      } catch (err) {
        logOperation({ action: 'cleanup-warning', job: job.id, file: aside, error: errorMessage(err) });
      }
      deleted = true;
    }
  } else {
    await fsp.rename(tempPath, finalPath);
    if (deleteOriginal) {
      if (recycle) {
        await moveToRecycle(job, srcPath, relPath);
        recycled = true;
      } else {
        await fsp.rm(srcPath, { force: false });
      }
      deleted = true;
    }
  }
  return { deleted, recycled };
}

function recomputeProgress(job) {
  if (!job.total) {
    job.progress = job.status === 'done' ? 1 : 0;
    return;
  }
  let activeSum = 0;
  if (job.runningItems && job.runningItems.size > 0) {
    for (const cur of job.runningItems.values()) {
      activeSum += Math.max(0, Math.min(1, Number(cur.progress) || 0));
    }
  } else if (job.current && job.current.progress) {
    activeSum = job.current.progress;
  }
  job.progress = Math.max(0, Math.min(1, (job.done + activeSum) / job.total));
}

/* ------------------------------ job creation ------------------------------ */

async function validateFolder(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { ok: false, error: '请选择源文件夹' };
  const abs = path.resolve(value);
  if (!(await isDirectory(abs))) return { ok: false, error: '源文件夹不存在或无权限访问' };
  return { ok: true, path: abs };
}

async function validateOutputDir(rawValue, folder) {
  const value = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!value) return { ok: false, error: '请选择输出文件夹' };
  const abs = path.resolve(value);
  if (samePath(abs, folder)) {
    return { ok: false, error: '输出文件夹不能与源文件夹相同，请使用“原地覆盖”模式或更换输出文件夹' };
  }
  const st = await statSafe(abs);
  if (st && !st.isDirectory()) return { ok: false, error: '输出路径已存在但不是文件夹' };
  return { ok: true, path: abs };
}

function computeAudioFinalPath(job, item, targetExt) {
  const opts = job.options;
  const srcExt = path.extname(item.srcPath).slice(1).toLowerCase();
  const srcBase = path.basename(item.srcPath, path.extname(item.srcPath));
  const srcDir = path.dirname(item.srcPath);

  if (opts.outputMode === 'inplace') {
    if (srcExt === targetExt) {
      job.claims.add(pathKey(item.srcPath));
      return { finalPath: item.srcPath, outExt: targetExt };
    }
    const candidate = resolveAvailable(job, path.join(srcDir, `${srcBase}.${targetExt}`));
    return { finalPath: candidate, outExt: targetExt };
  }

  const relDirPosix =
    item.relPath.includes('/') ? item.relPath.slice(0, item.relPath.lastIndexOf('/')) : '';
  const relDirFs = relDirPosix ? relDirPosix.split('/').join(path.sep) : '';
  const ctx = {
    name: srcBase,
    ext: srcExt,
    index: item.index + 1,
    date: todayStamp(),
    parent: path.basename(srcDir),
  };
  let base = sanitizeName(applyTemplate(opts.template, ctx));
  if (!base || base === '_') base = sanitizeName(srcBase);
  const finalPath = path.join(opts.outputDir, relDirFs, `${base}.${targetExt}`);
  if (!claim(job, finalPath)) {
    throw new Error(`输出文件名冲突：${path.basename(finalPath)}`);
  }
  return { finalPath, outExt: targetExt };
}

function computeDocFinalPath(job, item) {
  const opts = job.options;
  const srcExt = path.extname(item.srcPath).slice(1).toLowerCase();
  const srcBase = path.basename(item.srcPath, path.extname(item.srcPath));
  const srcDir = path.dirname(item.srcPath);

  if (opts.outputMode === 'inplace') {
    job.claims.add(pathKey(item.srcPath));
    return { finalPath: item.srcPath, outExt: srcExt };
  }

  const relDirPosix =
    item.relPath.includes('/') ? item.relPath.slice(0, item.relPath.lastIndexOf('/')) : '';
  const relDirFs = relDirPosix ? relDirPosix.split('/').join(path.sep) : '';
  const ctx = {
    name: srcBase,
    ext: srcExt,
    index: item.index + 1,
    date: todayStamp(),
    parent: path.basename(srcDir),
  };
  let base = sanitizeName(applyTemplate(opts.template, ctx));
  if (!base || base === '_') base = sanitizeName(srcBase);
  const finalPath = path.join(opts.outputDir, relDirFs, `${base}.${srcExt}`);
  if (!claim(job, finalPath)) {
    throw new Error(`输出文件名冲突：${path.basename(finalPath)}`);
  }
  return { finalPath, outExt: srcExt };
}

function newJob(type, folder, options, extra) {
  const prefix = type === 'video' ? 'vid' : type === 'audio' ? 'aud' : type === 'doc' ? 'doc' : 'img';
  return {
    id: `${prefix}-${Date.now().toString(36)}-${randomToken(2)}`,
    type,
    title: folder,
    folder,
    options,
    status: 'queued',
    paused: false,
    total: 0,
    done: 0,
    succeeded: 0,
    skipped: 0,
    failed: 0,
    bytesBefore: 0,
    succeededBytesBefore: 0,
    bytesAfter: 0,
    current: null,
    runningItems: new Map(),
    progress: 0,
    items: [],
    children: new Set(),
    cancelled: false,
    claims: new Set(),
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    error: null,
    ...extra,
  };
}

function buildItems(scanFiles) {
  return scanFiles.map((f, i) => ({
    index: i,
    relPath: f.relPath,
    srcPath: f.absPath,
    outPath: null,
    status: 'pending',
    before: f.size,
    after: 0,
    progress: 0,
    error: null,
    startedAt: null,
    ms: null,
  }));
}

async function buildScanFromExplicitFiles(rawFiles, allowedExts, minSizeKb = 0) {
  const extSet = new Set((allowedExts || []).map((e) => String(e).toLowerCase().replace(/^\./, '')));
  const minBytes = Math.max(0, Number(minSizeKb) || 0) * 1024;
  const seen = new Set();
  const files = [];
  let totalSize = 0;

  for (const rawPath of rawFiles) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const abs = path.resolve(rawPath.trim());
    const key = pathKey(abs);
    if (seen.has(key)) continue;
    seen.add(key);
    const st = await statSafe(abs);
    if (!st || !st.isFile()) continue;
    if (st.size < minBytes) continue;
    const ext = path.extname(abs).slice(1).toLowerCase();
    if (extSet.size > 0 && !extSet.has(ext)) continue;
    files.push({
      relPath: path.basename(abs),
      absPath: abs,
      size: st.size,
      ext,
    });
    totalSize += st.size;
  }
  const baseFolder = files.length ? path.dirname(files[0].absPath) : '';
  return { folder: baseFolder, files, totalSize, count: files.length };
}

export async function createImageJob(raw, config) {
  if (config) runtimeConfig = config;
  const enginesState = getEnginesState();
  const norm = normalizeImageOptions(raw, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const options = norm.options;
  const explicitFiles = Array.isArray(raw && raw.files) ? raw.files.filter((x) => typeof x === 'string' && x.trim()) : [];
  let folder = '';
  let scan;

  if (explicitFiles.length > 0) {
    scan = await buildScanFromExplicitFiles(explicitFiles, norm.scanExts, options.minSizeKb);
    if (!scan.count) {
      return { ok: false, error: '所选文件中没有匹配当前格式/大小条件的图片' };
    }
    folder = scan.folder;
    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }
  } else {
    const folderRes = await validateFolder(raw && raw.folder);
    if (!folderRes.ok) return { ok: false, error: folderRes.error };
    folder = folderRes.path;

    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }

    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      {
        outputMode: options.outputMode,
        outputDir: options.outputDir,
        recycleDirAbs: recycleDir,
        dataDirAbs: DATA_DIR,
      },
      folder
    );

    try {
      scan = await scanFolder({
        folder,
        recursive: options.recursive,
        extensions: norm.scanExts,
        minSizeKb: options.minSizeKb,
        excludePaths,
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    if (!scan.count) {
      return { ok: false, error: '未找到匹配的图片文件（请检查文件夹、源格式过滤或最小大小限制）' };
    }
  }

  const targetDirForDisk = options.outputMode === 'folder' ? options.outputDir : folder;
  const freeBytes = await getDiskFreeBytes(targetDirForDisk);
  if (freeBytes != null && freeBytes < 50 * 1024 * 1024) {
    return { ok: false, error: '目标磁盘剩余空间不足 50 MB，请清理空间后再试' };
  }

  const recycleDir = path.resolve(getRecycleDir(config));
  const title = explicitFiles.length > 0 ? `已选 ${scan.count} 个图片文件` : folder;
  const job = newJob('image', folder, options, {
    title,
    backendId: norm.backend.id,
    backendLabel: norm.backend.name,
    recycleDir,
  });
  job.items = buildItems(scan.files);
  job.total = job.items.length;
  job.bytesBefore = scan.totalSize;

  jobs.set(job.id, job);
  saveJobItems(job);
  queue.push(job);
  pump();
  emitJobsList();
  logOperation({ action: 'job-create', type: 'image', id: job.id, folder, total: job.total, backend: job.backendId });
  return { ok: true, job: serializeSummary(job) };
}

export async function createVideoJob(raw, config) {
  if (config) runtimeConfig = config;
  const enginesState = getEnginesState();
  const norm = normalizeVideoOptions(raw, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const options = norm.options;
  const explicitFiles = Array.isArray(raw && raw.files) ? raw.files.filter((x) => typeof x === 'string' && x.trim()) : [];
  let folder = '';
  let scan;

  if (explicitFiles.length > 0) {
    scan = await buildScanFromExplicitFiles(explicitFiles, norm.scanExts, options.minSizeKb);
    if (!scan.count) {
      return { ok: false, error: '所选文件中没有匹配当前格式/大小条件的视频' };
    }
    folder = scan.folder;
    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }
  } else {
    const folderRes = await validateFolder(raw && raw.folder);
    if (!folderRes.ok) return { ok: false, error: folderRes.error };
    folder = folderRes.path;

    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }

    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      {
        outputMode: options.outputMode,
        outputDir: options.outputDir,
        recycleDirAbs: recycleDir,
        dataDirAbs: DATA_DIR,
      },
      folder
    );

    try {
      scan = await scanFolder({
        folder,
        recursive: options.recursive,
        extensions: norm.scanExts,
        minSizeKb: options.minSizeKb,
        excludePaths,
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    if (!scan.count) {
      return { ok: false, error: '未找到匹配的视频文件（请检查文件夹、源格式过滤或最小大小限制）' };
    }
  }

  const targetDirForDisk = options.outputMode === 'folder' ? options.outputDir : folder;
  const freeBytes = await getDiskFreeBytes(targetDirForDisk);
  if (freeBytes != null && freeBytes < 100 * 1024 * 1024) {
    return { ok: false, error: '目标磁盘剩余空间不足 100 MB，请清理空间后再试' };
  }

  const recycleDir = path.resolve(getRecycleDir(config));
  const title = explicitFiles.length > 0 ? `已选 ${scan.count} 个视频文件` : folder;
  const job = newJob('video', folder, options, {
    title,
    encoderId: norm.encoder.id,
    encoderLabel: norm.encoder.label,
    recycleDir,
  });
  job.items = buildItems(scan.files);
  job.total = job.items.length;
  job.bytesBefore = scan.totalSize;

  jobs.set(job.id, job);
  saveJobItems(job);
  queue.push(job);
  pump();
  emitJobsList();
  logOperation({ action: 'job-create', type: 'video', id: job.id, folder, total: job.total, encoder: norm.encoder.ffmpeg });
  return { ok: true, job: serializeSummary(job) };
}

export async function createAudioJob(raw, config) {
  if (config) runtimeConfig = config;
  const enginesState = getEnginesState();
  const norm = normalizeAudioOptions(raw, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const options = norm.options;
  const explicitFiles = Array.isArray(raw && raw.files) ? raw.files.filter((x) => typeof x === 'string' && x.trim()) : [];
  let folder = '';
  let scan;

  if (explicitFiles.length > 0) {
    scan = await buildScanFromExplicitFiles(explicitFiles, norm.scanExts, options.minSizeKb);
    if (!scan.count) return { ok: false, error: '所选文件中没有匹配条件的音频' };
    folder = scan.folder;
    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }
  } else {
    const folderRes = await validateFolder(raw && raw.folder);
    if (!folderRes.ok) return { ok: false, error: folderRes.error };
    folder = folderRes.path;
    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }
    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      { outputMode: options.outputMode, outputDir: options.outputDir, recycleDirAbs: recycleDir, dataDirAbs: DATA_DIR },
      folder
    );
    try {
      scan = await scanFolder({ folder, recursive: options.recursive, extensions: norm.scanExts, minSizeKb: options.minSizeKb, excludePaths });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    if (!scan.count) return { ok: false, error: '未找到匹配的音频文件（请检查文件夹、源格式过滤或最小大小限制）' };
  }

  const targetDirForDisk = options.outputMode === 'folder' ? options.outputDir : folder;
  const freeBytes = await getDiskFreeBytes(targetDirForDisk);
  if (freeBytes != null && freeBytes < 50 * 1024 * 1024) {
    return { ok: false, error: '目标磁盘剩余空间不足 50 MB，请清理空间后再试' };
  }

  const recycleDir = path.resolve(getRecycleDir(config));
  const title = explicitFiles.length > 0 ? `已选 ${scan.count} 个音频文件` : folder;
  const job = newJob('audio', folder, options, {
    title,
    encoderLabel: norm.fmtSpec.label,
    recycleDir,
  });
  job.items = buildItems(scan.files);
  job.total = job.items.length;
  job.bytesBefore = scan.totalSize;

  jobs.set(job.id, job);
  saveJobItems(job);
  queue.push(job);
  pump();
  emitJobsList();
  logOperation({ action: 'job-create', type: 'audio', id: job.id, folder, total: job.total, format: norm.fmtSpec.id });
  return { ok: true, job: serializeSummary(job) };
}

export async function createDocJob(raw, config) {
  if (config) runtimeConfig = config;
  const enginesState = getEnginesState();
  const norm = normalizeDocOptions(raw, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const options = norm.options;
  const explicitFiles = Array.isArray(raw && raw.files) ? raw.files.filter((x) => typeof x === 'string' && x.trim()) : [];
  let folder = '';
  let scan;

  if (explicitFiles.length > 0) {
    scan = await buildScanFromExplicitFiles(explicitFiles, norm.scanExts, options.minSizeKb);
    if (!scan.count) return { ok: false, error: '所选文件中没有匹配条件的文档' };
    folder = scan.folder;
    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }
  } else {
    const folderRes = await validateFolder(raw && raw.folder);
    if (!folderRes.ok) return { ok: false, error: folderRes.error };
    folder = folderRes.path;
    if (options.outputMode === 'folder') {
      const outRes = await validateOutputDir(options.outputDir, folder);
      if (!outRes.ok) return { ok: false, error: outRes.error };
      options.outputDir = outRes.path;
    }
    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      { outputMode: options.outputMode, outputDir: options.outputDir, recycleDirAbs: recycleDir, dataDirAbs: DATA_DIR },
      folder
    );
    try {
      scan = await scanFolder({ folder, recursive: options.recursive, extensions: norm.scanExts, minSizeKb: options.minSizeKb, excludePaths });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    if (!scan.count) return { ok: false, error: '未找到匹配的文档文件（PPTX / DOCX / XLSX / PDF）' };
  }

  const recycleDir = path.resolve(getRecycleDir(config));
  const title = explicitFiles.length > 0 ? `已选 ${scan.count} 个文档` : folder;
  const job = newJob('doc', folder, options, {
    title,
    backendLabel: norm.gsOk ? 'sharp + Ghostscript' : 'sharp (Office)',
    recycleDir,
  });
  job.items = buildItems(scan.files);
  job.total = job.items.length;
  job.bytesBefore = scan.totalSize;

  jobs.set(job.id, job);
  saveJobItems(job);
  queue.push(job);
  pump();
  emitJobsList();
  logOperation({ action: 'job-create', type: 'doc', id: job.id, folder, total: job.total });
  return { ok: true, job: serializeSummary(job) };
}

export async function previewScan(body, config) {
  const input = body && typeof body === 'object' ? body : {};
  const kind = input.kind;
  const folderRes = await validateFolder(input.folder);
  if (!folderRes.ok) return { ok: false, error: folderRes.error };
  const folder = folderRes.path;
  const enginesState = getEnginesState();

  if (kind === 'image') {
    const norm = normalizeImageOptions(input.options || {}, enginesState);
    if (!norm.ok) return { ok: false, error: norm.error };
    const options = norm.options;
    let outputDir = options.outputDir;
    if (options.outputMode === 'folder' && outputDir) {
      outputDir = path.resolve(outputDir);
      if (samePath(outputDir, folder)) return { ok: false, error: '输出文件夹不能与源文件夹相同' };
    }
    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      { outputMode: options.outputMode, outputDir, recycleDirAbs: recycleDir, dataDirAbs: DATA_DIR },
      folder
    );
    let scan;
    try {
      scan = await scanFolder({
        folder,
        recursive: options.recursive,
        extensions: norm.scanExts,
        minSizeKb: options.minSizeKb,
        excludePaths,
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    const diskFreeBytes = await getDiskFreeBytes(options.outputMode === 'folder' && outputDir ? outputDir : folder);
    return {
      ok: true,
      kind: 'image',
      folder,
      count: scan.count,
      totalSize: scan.totalSize,
      diskFreeBytes,
      truncated: scan.count > 150,
      files: scan.files.slice(0, 150).map((f) => ({ relPath: f.relPath, absPath: f.absPath, size: f.size })),
      backend: {
        id: norm.backend.id,
        name: norm.backend.name,
        short: norm.backend.short,
        desc: norm.backend.desc,
      },
      scanExts: norm.scanExts,
      notes: [],
    };
  }

  if (kind === 'video') {
    const norm = normalizeVideoOptions(input.options || {}, enginesState);
    if (!norm.ok) return { ok: false, error: norm.error };
    const options = norm.options;
    let outputDir = options.outputDir;
    if (options.outputMode === 'folder' && outputDir) {
      outputDir = path.resolve(outputDir);
      if (samePath(outputDir, folder)) return { ok: false, error: '输出文件夹不能与源文件夹相同' };
    }
    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      { outputMode: options.outputMode, outputDir, recycleDirAbs: recycleDir, dataDirAbs: DATA_DIR },
      folder
    );
    let scan;
    try {
      scan = await scanFolder({
        folder,
        recursive: options.recursive,
        extensions: norm.scanExts,
        minSizeKb: options.minSizeKb,
        excludePaths,
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    const diskFreeBytes = await getDiskFreeBytes(options.outputMode === 'folder' && outputDir ? outputDir : folder);
    return {
      ok: true,
      kind: 'video',
      folder,
      count: scan.count,
      totalSize: scan.totalSize,
      diskFreeBytes,
      truncated: scan.count > 150,
      files: scan.files.slice(0, 150).map((f) => ({ relPath: f.relPath, absPath: f.absPath, size: f.size })),
      encoder: { id: norm.encoder.id, label: norm.encoder.label, desc: norm.encoder.desc },
      scanExts: norm.scanExts,
      notes: norm.notes,
      encoders: enginesState.engines.ffmpeg.encoders || {},
    };
  }

  if (kind === 'audio') {
    const norm = normalizeAudioOptions(input.options || {}, enginesState);
    if (!norm.ok) return { ok: false, error: norm.error };
    const options = norm.options;
    let outputDir = options.outputDir;
    if (options.outputMode === 'folder' && outputDir) {
      outputDir = path.resolve(outputDir);
      if (samePath(outputDir, folder)) return { ok: false, error: '输出文件夹不能与源文件夹相同' };
    }
    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      { outputMode: options.outputMode, outputDir, recycleDirAbs: recycleDir, dataDirAbs: DATA_DIR },
      folder
    );
    let scan;
    try {
      scan = await scanFolder({ folder, recursive: options.recursive, extensions: norm.scanExts, minSizeKb: options.minSizeKb, excludePaths });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    const diskFreeBytes = await getDiskFreeBytes(options.outputMode === 'folder' && outputDir ? outputDir : folder);
    return {
      ok: true,
      kind: 'audio',
      folder,
      count: scan.count,
      totalSize: scan.totalSize,
      diskFreeBytes,
      truncated: scan.count > 150,
      files: scan.files.slice(0, 150).map((f) => ({ relPath: f.relPath, absPath: f.absPath, size: f.size })),
      encoder: { id: norm.fmtSpec.id, label: norm.fmtSpec.label },
      scanExts: norm.scanExts,
      notes: [],
    };
  }

  if (kind === 'doc') {
    const norm = normalizeDocOptions(input.options || {}, enginesState);
    if (!norm.ok) return { ok: false, error: norm.error };
    const options = norm.options;
    let outputDir = options.outputDir;
    if (options.outputMode === 'folder' && outputDir) {
      outputDir = path.resolve(outputDir);
      if (samePath(outputDir, folder)) return { ok: false, error: '输出文件夹不能与源文件夹相同' };
    }
    const recycleDir = path.resolve(getRecycleDir(config));
    const excludePaths = buildExcludePaths(
      { outputMode: options.outputMode, outputDir, recycleDirAbs: recycleDir, dataDirAbs: DATA_DIR },
      folder
    );
    let scan;
    try {
      scan = await scanFolder({ folder, recursive: options.recursive, extensions: norm.scanExts, minSizeKb: options.minSizeKb, excludePaths });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    const diskFreeBytes = await getDiskFreeBytes(options.outputMode === 'folder' && outputDir ? outputDir : folder);
    return {
      ok: true,
      kind: 'doc',
      folder,
      count: scan.count,
      totalSize: scan.totalSize,
      diskFreeBytes,
      truncated: scan.count > 150,
      files: scan.files.slice(0, 150).map((f) => ({ relPath: f.relPath, absPath: f.absPath, size: f.size })),
      scanExts: norm.scanExts,
      notes: norm.gsOk ? [] : ['未检测到 Ghostscript，已自动跳过 PDF，仅扫描 Office 文档（PPTX/DOCX/XLSX）'],
    };
  }

  return { ok: false, error: '未知的扫描类型' };
}

/* ------------------------------ execution ------------------------------ */

async function runWorkers(job, processItem) {
  const maxPossible = Math.max(1, Math.min(128, job.items.length));
  const isGpu = !!(job.type === 'video' && job.encoderId && VIDEO_ENCODERS[job.encoderId] && VIDEO_ENCODERS[job.encoderId].gpu);
  let next = 0;
  let active = 0;

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearInterval(schedTimer);
      job._wakeLaunch = null;
      resolve();
    };

    const launch = () => {
      if (settled) return;
      if (job.cancelled) {
        if (active === 0) finish();
        return;
      }
      if (job.paused) return;

      const policy = getEffectivePolicy(runtimeConfig, {
        requestedConcurrency: job.options.concurrency,
        taskType: job.type,
        backendId: job.backendId || '',
        isGpu,
      });
      applyProcessPriority(process.pid, policy.priority);
      const limit = Math.max(1, Math.min(maxPossible, policy.concurrencyLimit || 1));

      while (active < limit && next < job.items.length && !job.cancelled && !job.paused) {
        const item = job.items[next++];
        if (item.status !== 'pending') continue;
        active++;
        Promise.resolve(processItem(item, policy))
          .catch(() => {})
          .finally(() => {
            active--;
            if (job.cancelled) {
              if (active === 0) finish();
            } else if (next >= job.items.length) {
              if (active === 0) finish();
            } else if (!job.paused) {
              launch();
            }
          });
      }
      if (active === 0 && !job.paused && (next >= job.items.length || job.cancelled)) {
        finish();
      }
    };

    job._wakeLaunch = launch;
    // Periodically re-check schedule (e.g. daytime -> nighttime transition ramps concurrency automatically)
    const schedTimer = setInterval(() => {
      if (!job.paused && !job.cancelled) launch();
    }, 30000);
    if (typeof schedTimer.unref === 'function') schedTimer.unref();

    launch();
  });
}

async function processImageItem(job, item, policy) {
  item.status = 'running';
  item.startedAt = Date.now();
  item.progress = 0;
  const curEntry = { index: item.index, name: item.relPath, progress: 0 };
  if (job.runningItems) job.runningItems.set(item.index, curEntry);
  job.current = curEntry;
  emitItem(job, item);
  emitJob(job);

  const enginesState = getEnginesState();
  const backend = enginesState.imageBackends.find((b) => b.id === job.backendId);
  let tempPath = null;

  try {
    if (!backend) throw new Error('图片后端不可用（引擎配置可能已变化）');
    const srcExt = path.extname(item.srcPath).slice(1).toLowerCase();
    const srcFmt = formatFromExt(srcExt);
    if (!srcFmt) throw new Error(`不支持的图片格式：${srcExt || '无后缀'}`);
    const targetFormat = job.options.format === 'keep' ? srcFmt : job.options.format;

    const plan = computeImageFinalPath(job, item, targetFormat);
    item.outPath = plan.finalPath;
    await fsp.mkdir(path.dirname(plan.finalPath), { recursive: true });
    tempPath = makeTempPath(plan.finalPath, 'tmp', `.${plan.targetExt}`);

    await compressImage({
      enginesState,
      backendId: backend.id,
      options: job.options,
      input: item.srcPath,
      output: tempPath,
      targetFormat,
      job,
      policy,
    });
    if (job.cancelled) throw cancelledError();

    const st = await statSafe(tempPath);
    if (!st || !st.isFile() || st.size <= 0) throw new Error('压缩输出为空');

    if (job.options.skipIfLarger && st.size >= item.before) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      item.outPath = item.srcPath;
      item.after = item.before;
      item.status = 'skipped';
      item.error = `压缩后变大（${st.size} >= ${item.before} B），已保留原文件`;
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.skipped = (job.skipped || 0) + 1;
      logOperation({ action: 'compress-image-skipped', job: job.id, src: item.srcPath, before: item.before, attemptedAfter: st.size });
    } else {
      await finalizeFile(job, {
        srcPath: item.srcPath,
        finalPath: plan.finalPath,
        tempPath,
        relPath: item.relPath,
      });

      item.after = st.size;
      item.status = 'done';
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.succeeded++;
      job.succeededBytesBefore = (job.succeededBytesBefore || 0) + item.before;
      job.bytesAfter += st.size;
      logOperation({
        action: 'compress-image',
        job: job.id,
        src: item.srcPath,
        out: plan.finalPath,
        before: item.before,
        after: st.size,
        backend: backend.id,
        targetFormat,
        deletedOriginal: job.options.outputMode === 'inplace' || !!job.options.deleteOriginal,
        recycle: !!job.options.recycle,
      });
    }
  } catch (err) {
    if (tempPath) await fsp.rm(tempPath, { force: true }).catch(() => {});
    if (job.cancelled || err.cancelled) {
      item.status = 'cancelled';
      item.error = null;
    } else {
      item.status = 'failed';
      item.error = errorMessage(err);
      job.failed++;
      logOperation({ action: 'compress-image-failed', job: job.id, src: item.srcPath, error: item.error });
    }
  } finally {
    if (job.runningItems) job.runningItems.delete(item.index);
    item.progress = item.status === 'done' || item.status === 'skipped' ? 1 : 0;
    job.done++;
    job.current = job.runningItems && job.runningItems.size ? [...job.runningItems.values()][0] : null;
    recomputeProgress(job);
    emitItem(job, item);
    emitJob(job);
  }
}

async function processVideoItem(job, item, policy) {
  item.status = 'running';
  item.startedAt = Date.now();
  item.progress = 0;
  const curEntry = { index: item.index, name: item.relPath, progress: 0 };
  if (job.runningItems) job.runningItems.set(item.index, curEntry);
  job.current = curEntry;
  emitItem(job, item);
  emitJob(job);

  const enginesState = getEnginesState();
  const encoder = VIDEO_ENCODERS[job.options.encoder];
  let tempPath = null;

  try {
    if (!encoder) throw new Error('未知的视频编码器');
    const plan = computeVideoFinalPath(job, item);
    item.outPath = plan.finalPath;
    await fsp.mkdir(path.dirname(plan.finalPath), { recursive: true });
    tempPath = makeTempPath(plan.finalPath, 'tmp', `.${plan.outExt || 'mp4'}`);

    const onProgress = (frac) => {
      if (job.cancelled) return;
      item.progress = Math.max(0, Math.min(1, Number(frac) || 0));
      curEntry.progress = item.progress;
      job.current = curEntry;
      recomputeProgress(job);
      emitJob(job);
    };

    await compressVideo({
      engines: enginesState.engines,
      options: job.options,
      encoder,
      input: item.srcPath,
      output: tempPath,
      job,
      onProgress,
      policy,
    });
    if (job.cancelled) throw cancelledError();

    const st = await statSafe(tempPath);
    if (!st || !st.isFile() || st.size <= 0) throw new Error('编码输出为空');

    try {
      const verify = await probeVideo(tempPath, enginesState.engines, job);
      if (!verify || (!verify.width && !verify.duration)) {
        throw new Error('输出文件无法识别为有效视频');
      }
    } catch (err) {
      if (job.cancelled || err.cancelled) throw cancelledError();
      throw new Error(`输出文件校验失败：${errorMessage(err)}`);
    }

    if (job.options.skipIfLarger && st.size >= item.before) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      item.outPath = item.srcPath;
      item.after = item.before;
      item.status = 'skipped';
      item.error = `压缩后变大（${st.size} >= ${item.before} B），已保留原文件`;
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.skipped = (job.skipped || 0) + 1;
      logOperation({ action: 'compress-video-skipped', job: job.id, src: item.srcPath, before: item.before, attemptedAfter: st.size });
    } else {
      await finalizeFile(job, {
        srcPath: item.srcPath,
        finalPath: plan.finalPath,
        tempPath,
        relPath: item.relPath,
      });

      item.after = st.size;
      item.status = 'done';
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.succeeded++;
      job.succeededBytesBefore = (job.succeededBytesBefore || 0) + item.before;
      job.bytesAfter += st.size;
      logOperation({
        action: 'compress-video',
        job: job.id,
        src: item.srcPath,
        out: plan.finalPath,
        before: item.before,
        after: st.size,
        encoder: encoder.ffmpeg,
        deletedOriginal: job.options.outputMode === 'inplace' || !!job.options.deleteOriginal,
        recycle: !!job.options.recycle,
      });
    }
  } catch (err) {
    if (tempPath) await fsp.rm(tempPath, { force: true }).catch(() => {});
    if (job.cancelled || err.cancelled) {
      item.status = 'cancelled';
      item.error = null;
    } else {
      item.status = 'failed';
      item.error = errorMessage(err);
      job.failed++;
      logOperation({ action: 'compress-video-failed', job: job.id, src: item.srcPath, error: item.error });
    }
  } finally {
    if (job.runningItems) job.runningItems.delete(item.index);
    item.progress = item.status === 'done' || item.status === 'skipped' ? 1 : 0;
    job.done++;
    job.current = job.runningItems && job.runningItems.size ? [...job.runningItems.values()][0] : null;
    recomputeProgress(job);
    emitItem(job, item);
    emitJob(job);
  }
}

async function processAudioItem(job, item, policy) {
  item.status = 'running';
  item.startedAt = Date.now();
  item.progress = 0;
  const curEntry = { index: item.index, name: item.relPath, progress: 0 };
  if (job.runningItems) job.runningItems.set(item.index, curEntry);
  job.current = curEntry;
  emitItem(job, item);
  emitJob(job);

  const enginesState = getEnginesState();
  const fmtSpec = AUDIO_FORMATS[job.options.format] || AUDIO_FORMATS.opus;
  let tempPath = null;

  try {
    const plan = computeAudioFinalPath(job, item, fmtSpec.ext);
    item.outPath = plan.finalPath;
    await fsp.mkdir(path.dirname(plan.finalPath), { recursive: true });
    tempPath = makeTempPath(plan.finalPath, 'tmp', `.${plan.outExt}`);

    await compressAudio({
      engines: enginesState.engines,
      options: job.options,
      fmtSpec,
      input: item.srcPath,
      output: tempPath,
      job,
      policy,
    });
    if (job.cancelled) throw cancelledError();

    const st = await statSafe(tempPath);
    if (!st || !st.isFile() || st.size <= 0) throw new Error('音频编码输出为空');

    if (job.options.skipIfLarger && st.size >= item.before) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      item.outPath = item.srcPath;
      item.after = item.before;
      item.status = 'skipped';
      item.error = `压缩后变大（${st.size} >= ${item.before} B），已保留原文件`;
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.skipped = (job.skipped || 0) + 1;
    } else {
      await finalizeFile(job, { srcPath: item.srcPath, finalPath: plan.finalPath, tempPath, relPath: item.relPath });
      item.after = st.size;
      item.status = 'done';
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.succeeded++;
      job.succeededBytesBefore = (job.succeededBytesBefore || 0) + item.before;
      job.bytesAfter += st.size;
      logOperation({ action: 'compress-audio', job: job.id, src: item.srcPath, out: plan.finalPath, before: item.before, after: st.size, format: fmtSpec.id });
    }
  } catch (err) {
    if (tempPath) await fsp.rm(tempPath, { force: true }).catch(() => {});
    if (job.cancelled || err.cancelled) {
      item.status = 'cancelled';
      item.error = null;
    } else {
      item.status = 'failed';
      item.error = errorMessage(err);
      job.failed++;
      logOperation({ action: 'compress-audio-failed', job: job.id, src: item.srcPath, error: item.error });
    }
  } finally {
    if (job.runningItems) job.runningItems.delete(item.index);
    item.progress = item.status === 'done' || item.status === 'skipped' ? 1 : 0;
    job.done++;
    job.current = job.runningItems && job.runningItems.size ? [...job.runningItems.values()][0] : null;
    recomputeProgress(job);
    emitItem(job, item);
    emitJob(job);
  }
}

async function processDocItem(job, item, policy) {
  item.status = 'running';
  item.startedAt = Date.now();
  item.progress = 0;
  const curEntry = { index: item.index, name: item.relPath, progress: 0 };
  if (job.runningItems) job.runningItems.set(item.index, curEntry);
  job.current = curEntry;
  emitItem(job, item);
  emitJob(job);

  const enginesState = getEnginesState();
  let tempPath = null;

  try {
    const plan = computeDocFinalPath(job, item);
    item.outPath = plan.finalPath;
    await fsp.mkdir(path.dirname(plan.finalPath), { recursive: true });
    tempPath = makeTempPath(plan.finalPath, 'tmp', `.${plan.outExt}`);

    await compressDocument({
      enginesState,
      options: job.options,
      input: item.srcPath,
      output: tempPath,
      job,
      policy,
    });
    if (job.cancelled) throw cancelledError();

    const st = await statSafe(tempPath);
    if (!st || !st.isFile() || st.size <= 0) throw new Error('文档输出为空');

    if (job.options.skipIfLarger && st.size >= item.before) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      item.outPath = item.srcPath;
      item.after = item.before;
      item.status = 'skipped';
      item.error = '文档已接近最优（压缩后未变小），已保留原文件';
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.skipped = (job.skipped || 0) + 1;
    } else {
      await finalizeFile(job, { srcPath: item.srcPath, finalPath: plan.finalPath, tempPath, relPath: item.relPath });
      item.after = st.size;
      item.status = 'done';
      item.progress = 1;
      item.ms = Date.now() - item.startedAt;
      job.succeeded++;
      job.succeededBytesBefore = (job.succeededBytesBefore || 0) + item.before;
      job.bytesAfter += st.size;
      logOperation({ action: 'compress-doc', job: job.id, src: item.srcPath, out: plan.finalPath, before: item.before, after: st.size });
    }
  } catch (err) {
    if (tempPath) await fsp.rm(tempPath, { force: true }).catch(() => {});
    if (job.cancelled || err.cancelled) {
      item.status = 'cancelled';
      item.error = null;
    } else {
      item.status = 'failed';
      item.error = errorMessage(err);
      job.failed++;
      logOperation({ action: 'compress-doc-failed', job: job.id, src: item.srcPath, error: item.error });
    }
  } finally {
    if (job.runningItems) job.runningItems.delete(item.index);
    item.progress = item.status === 'done' || item.status === 'skipped' ? 1 : 0;
    job.done++;
    job.current = job.runningItems && job.runningItems.size ? [...job.runningItems.values()][0] : null;
    recomputeProgress(job);
    emitItem(job, item);
    emitJob(job);
  }
}

async function runJob(job) {
  job.status = 'running';
  job.startedAt = Date.now();
  emitJob(job, true);
  emitJobsList();

  try {
    if (job.type === 'image') {
      await runWorkers(job, (item, policy) => processImageItem(job, item, policy));
    } else if (job.type === 'video') {
      await runWorkers(job, (item, policy) => processVideoItem(job, item, policy));
    } else if (job.type === 'audio') {
      await runWorkers(job, (item, policy) => processAudioItem(job, item, policy));
    } else if (job.type === 'doc') {
      await runWorkers(job, (item, policy) => processDocItem(job, item, policy));
    } else {
      throw new Error(`未知任务类型：${job.type}`);
    }
    if (!job.cancelled) job.status = 'done';
  } catch (err) {
    if (job.cancelled) {
      job.status = 'cancelled';
    } else {
      job.status = 'failed';
      job.error = errorMessage(err);
      logOperation({ action: 'job-failed', id: job.id, error: job.error });
    }
  } finally {
    if (job.cancelled) {
      job.status = 'cancelled';
      for (const it of job.items) {
        if (it.status === 'pending' || it.status === 'running') {
          it.status = 'cancelled';
          it.progress = 0;
        }
      }
    }
    job.finishedAt = Date.now();
    job.paused = false;
    job.current = null;
    if (job.runningItems) job.runningItems.clear();
    job.progress = job.total ? Math.min(1, job.done / job.total) : job.status === 'done' ? 1 : 0;
    emitJob(job, true);
    emitJobsList();
    saveHistory();
    saveJobItems(job);
    if (currentJob === job) currentJob = null;
    pump();
  }
}

function pump() {
  if (currentJob) return;
  const next = queue.shift();
  if (!next) return;
  currentJob = next;
  runJob(next).catch((err) => {
    appendServerLog(`任务执行异常：${errorMessage(err)}`);
    if (currentJob === next) currentJob = null;
    if (next.status === 'queued' || next.status === 'running') {
      next.status = 'failed';
      next.error = errorMessage(err);
      next.finishedAt = Date.now();
      emitJob(next, true);
      emitJobsList();
    }
    pump();
  });
}

export function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) return { ok: false, status: 404, error: '任务不存在' };
  if (job.status !== 'queued' && job.status !== 'running' && job.status !== 'paused') {
    return { ok: false, status: 400, error: '任务已结束，无法取消' };
  }
  job.cancelled = true;
  job.paused = false;

  const qi = queue.indexOf(job);
  if (qi >= 0) {
    queue.splice(qi, 1);
    job.status = 'cancelled';
    job.finishedAt = Date.now();
    for (const it of job.items) {
      if (it.status === 'pending') it.status = 'cancelled';
    }
    job.progress = job.total ? Math.min(1, job.done / job.total) : 0;
    emitJob(job, true);
    emitJobsList();
    saveHistory();
    saveJobItems(job);
    return { ok: true };
  }

  for (const child of job.children) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  if (job._wakeLaunch) job._wakeLaunch();
  emitJob(job, true);
  return { ok: true };
}

export function pauseJob(id) {
  const job = jobs.get(id);
  if (!job) return { ok: false, status: 404, error: '任务不存在' };
  if (job.status !== 'running') return { ok: false, status: 400, error: '仅运行中的任务可暂停' };
  job.paused = true;
  job.status = 'paused';
  emitJob(job, true);
  emitJobsList();
  return { ok: true };
}

export function resumeJob(id) {
  const job = jobs.get(id);
  if (!job) return { ok: false, status: 404, error: '任务不存在' };
  if (job.status !== 'paused') return { ok: false, status: 400, error: '任务未处于暂停状态' };
  job.paused = false;
  job.status = 'running';
  emitJob(job, true);
  emitJobsList();
  if (job._wakeLaunch) job._wakeLaunch();
  return { ok: true };
}

export function retryFailedJob(id) {
  const job = jobs.get(id);
  if (!job) return { ok: false, status: 404, error: '任务不存在' };
  if (job.status === 'running' || job.status === 'queued' || job.status === 'paused') {
    return { ok: false, status: 400, error: '任务仍在执行中' };
  }
  const toRetry = job.items.filter((it) => it.status === 'failed' || it.status === 'pending' || it.status === 'cancelled');
  if (!toRetry.length) {
    return { ok: false, status: 400, error: '没有需要重试或继续的文件' };
  }
  for (const it of toRetry) {
    it.status = 'pending';
    it.error = null;
    it.progress = 0;
  }
  job.done = job.items.filter((it) => it.status === 'done' || it.status === 'skipped').length;
  job.failed = 0;
  job.cancelled = false;
  job.paused = false;
  job.error = null;
  job.status = 'queued';
  job.finishedAt = null;
  if (!job.recycleDir && runtimeConfig) {
    job.recycleDir = path.resolve(getRecycleDir(runtimeConfig));
  }
  recomputeProgress(job);
  queue.push(job);
  emitJob(job, true);
  emitJobsList();
  pump();
  return { ok: true, retried: toRetry.length };
}
