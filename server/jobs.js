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
import { normalizeImageOptions, compressImage } from './image.js';
import {
  normalizeVideoOptions,
  compressVideo,
  probeVideo,
  VIDEO_ENCODERS,
  VIDEO_EXTS,
} from './video.js';
import {
  scanFolder,
  buildExcludePaths,
  formatFromExt,
  canonicalExt,
} from './scan.js';
import { applyTemplate, sanitizeName } from './naming.js';

export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(50);

const jobs = new Map();
const queue = [];
let currentJob = null;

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
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    title: job.title,
    folder: job.folder,
    total: job.total,
    done: job.done,
    succeeded: job.succeeded,
    failed: job.failed,
    current: job.current ? { index: job.current.index, name: job.current.name, progress: job.current.progress || 0 } : null,
    progress: Math.round((job.progress || 0) * 1000) / 1000,
    bytesBefore: job.bytesBefore,
    bytesAfter: job.bytesAfter,
    backend: job.backendLabel || null,
    encoder: job.encoderLabel || null,
    options: job.options || {},
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error || null,
    persisted: !!job.persisted,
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
  jobEvents.emit('item', { jobId: job.id, type: job.type, item: serializeItem(item) });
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

export async function initializeJobs() {
  const raw = await readJsonSafe(JOBS_FILE, []);
  if (!Array.isArray(raw)) return;
  for (const s of raw) {
    if (!s || !s.id) continue;
    const wasActive = s.status === 'queued' || s.status === 'running';
    const job = {
      id: s.id,
      type: s.type === 'video' ? 'video' : 'image',
      title: s.title || s.folder || '',
      folder: s.folder || '',
      options: s.options && typeof s.options === 'object' ? s.options : {},
      status: wasActive ? 'failed' : s.status || 'failed',
      total: Number(s.total) || 0,
      done: Number(s.done) || 0,
      succeeded: Number(s.succeeded) || 0,
      failed: Number(s.failed) || 0,
      bytesBefore: Number(s.bytesBefore) || 0,
      bytesAfter: Number(s.bytesAfter) || 0,
      current: null,
      progress: Number(s.progress) || 0,
      items: [],
      children: new Set(),
      cancelled: false,
      createdAt: s.createdAt || Date.now(),
      startedAt: s.startedAt || null,
      finishedAt: s.finishedAt || Date.now(),
      error: wasActive ? '服务重启导致任务中断' : s.error || null,
      backendId: null,
      backendLabel: s.backend || null,
      encoderLabel: s.encoder || null,
      persisted: true,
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
  const srcExt = path.extname(item.srcPath).slice(1).toLowerCase();
  const srcBase = path.basename(item.srcPath, path.extname(item.srcPath));
  const srcDir = path.dirname(item.srcPath);

  if (opts.outputMode === 'inplace') {
    if (srcExt === 'mp4') {
      job.claims.add(pathKey(item.srcPath));
      return { finalPath: item.srcPath };
    }
    const candidate = resolveAvailable(job, path.join(srcDir, `${srcBase}.mp4`));
    return { finalPath: candidate };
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
  const finalPath = path.join(opts.outputDir, relDirFs, `${base}.mp4`);
  if (!claim(job, finalPath)) {
    throw new Error(`输出文件名冲突：${path.basename(finalPath)}（同一任务中有多个文件生成相同名称）`);
  }
  return { finalPath };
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
  const currentFrac = job.current && job.current.progress ? job.current.progress : 0;
  job.progress = Math.max(0, Math.min(1, (job.done + currentFrac) / job.total));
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

function newJob(type, folder, options, extra) {
  return {
    id: `${type === 'video' ? 'vid' : 'img'}-${Date.now().toString(36)}-${randomToken(2)}`,
    type,
    title: folder,
    folder,
    options,
    status: 'queued',
    total: 0,
    done: 0,
    succeeded: 0,
    failed: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    current: null,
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

export async function createImageJob(raw, config) {
  const enginesState = getEnginesState();
  const norm = normalizeImageOptions(raw, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const options = norm.options;
  const folderRes = await validateFolder(raw && raw.folder);
  if (!folderRes.ok) return { ok: false, error: folderRes.error };
  const folder = folderRes.path;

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
  if (!scan.count) {
    return { ok: false, error: '未找到匹配的图片文件（请检查文件夹、后端支持格式或最小大小限制）' };
  }

  const job = newJob('image', folder, options, {
    backendId: norm.backend.id,
    backendLabel: norm.backend.name,
    recycleDir,
  });
  job.items = buildItems(scan.files);
  job.total = job.items.length;
  job.bytesBefore = scan.totalSize;

  jobs.set(job.id, job);
  queue.push(job);
  pump();
  emitJobsList();
  logOperation({ action: 'job-create', type: 'image', id: job.id, folder, total: job.total, backend: job.backendId });
  return { ok: true, job: serializeSummary(job) };
}

export async function createVideoJob(raw, config) {
  const enginesState = getEnginesState();
  const norm = normalizeVideoOptions(raw, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const options = norm.options;
  const folderRes = await validateFolder(raw && raw.folder);
  if (!folderRes.ok) return { ok: false, error: folderRes.error };
  const folder = folderRes.path;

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

  let scan;
  try {
    scan = await scanFolder({
      folder,
      recursive: options.recursive,
      extensions: VIDEO_EXTS,
      minSizeKb: options.minSizeKb,
      excludePaths,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (!scan.count) {
    return { ok: false, error: '未找到匹配的视频文件（请检查文件夹或最小大小限制）' };
  }

  const job = newJob('video', folder, options, {
    encoderId: norm.encoder.id,
    encoderLabel: norm.encoder.label,
    recycleDir,
  });
  job.items = buildItems(scan.files);
  job.total = job.items.length;
  job.bytesBefore = scan.totalSize;

  jobs.set(job.id, job);
  queue.push(job);
  pump();
  emitJobsList();
  logOperation({ action: 'job-create', type: 'video', id: job.id, folder, total: job.total, encoder: norm.encoder.ffmpeg });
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
    return {
      ok: true,
      kind: 'image',
      folder,
      count: scan.count,
      totalSize: scan.totalSize,
      truncated: scan.count > 150,
      files: scan.files.slice(0, 150).map((f) => ({ relPath: f.relPath, size: f.size })),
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
        extensions: VIDEO_EXTS,
        minSizeKb: options.minSizeKb,
        excludePaths,
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    return {
      ok: true,
      kind: 'video',
      folder,
      count: scan.count,
      totalSize: scan.totalSize,
      truncated: scan.count > 150,
      files: scan.files.slice(0, 150).map((f) => ({ relPath: f.relPath, size: f.size })),
      encoder: { id: norm.encoder.id, label: norm.encoder.label, desc: norm.encoder.desc },
      notes: norm.notes,
      encoders: enginesState.engines.ffmpeg.encoders || {},
    };
  }

  return { ok: false, error: '未知的扫描类型' };
}

/* ------------------------------ execution ------------------------------ */

async function runWorkers(job, processItem) {
  const count = Math.max(1, Math.min(job.options.concurrency || 1, job.items.length));
  let next = 0;
  const worker = async () => {
    for (;;) {
      if (job.cancelled) return;
      const idx = next++;
      if (idx >= job.items.length) return;
      const item = job.items[idx];
      if (item.status !== 'pending') continue;
      await processItem(item);
    }
  };
  await Promise.all(Array.from({ length: count }, () => worker()));
}

async function processImageItem(job, item) {
  item.status = 'running';
  item.startedAt = Date.now();
  item.progress = 0;
  job.current = { index: item.index, name: item.relPath, progress: 0 };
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
    });
    if (job.cancelled) throw cancelledError();

    const st = await statSafe(tempPath);
    if (!st || !st.isFile() || st.size <= 0) throw new Error('压缩输出为空');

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
    item.progress = item.status === 'done' ? 1 : 0;
    job.done++;
    job.current = null;
    recomputeProgress(job);
    emitItem(job, item);
    emitJob(job);
  }
}

async function processVideoItem(job, item) {
  item.status = 'running';
  item.startedAt = Date.now();
  item.progress = 0;
  job.current = { index: item.index, name: item.relPath, progress: 0 };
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
    tempPath = makeTempPath(plan.finalPath, 'tmp', '.mp4');

    const onProgress = (frac) => {
      if (job.cancelled) return;
      item.progress = Math.max(0, Math.min(1, Number(frac) || 0));
      job.current = { index: item.index, name: item.relPath, progress: item.progress };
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
    item.progress = item.status === 'done' ? 1 : 0;
    job.done++;
    job.current = null;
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
      await runWorkers(job, (item) => processImageItem(job, item));
    } else if (job.type === 'video') {
      await runWorkers(job, (item) => processVideoItem(job, item));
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
    job.current = null;
    job.progress = job.total ? Math.min(1, job.done / job.total) : job.status === 'done' ? 1 : 0;
    emitJob(job, true);
    emitJobsList();
    saveHistory();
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
  if (job.status !== 'queued' && job.status !== 'running') {
    return { ok: false, status: 400, error: '任务已结束，无法取消' };
  }
  job.cancelled = true;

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
    return { ok: true };
  }

  for (const child of job.children) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  emitJob(job, true);
  return { ok: true };
}
