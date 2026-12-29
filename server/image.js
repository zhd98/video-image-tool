import path from 'node:path';
import os from 'node:os';
import fsp from 'node:fs/promises';
import { runProcess } from './proc.js';
import { getSharpModule } from './engines.js';
import { getCpuThreads } from './performance.js';
import { extsForFormats, formatFromExt, canonicalExt } from './scan.js';
import { randomToken, statSafe, tailText } from './util.js';

const ALL_IMAGE_FORMATS = ['jpeg', 'png', 'webp', 'avif', 'jxl', 'gif', 'heic', 'bmp', 'tiff'];
const OUTPUT_IMAGE_FORMATS = ['keep', 'jpeg', 'png', 'webp', 'avif', 'jxl', 'gif'];

function intIn(v, min, max, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function cancelledError() {
  const err = new Error('已取消');
  err.cancelled = true;
  return err;
}

function checkRun(result, ctx, label) {
  if (result.killed || (ctx.job && ctx.job.cancelled)) throw cancelledError();
  if (result.code !== 0) {
    const detail = tailText(result.stderr || result.stdout);
    if (result.spawnError) throw new Error(`${label}无法启动：${result.spawnError}`);
    throw new Error(`${label}失败：${detail || `退出码 ${result.code}`}`);
  }
}

export function normalizeImageOptions(raw, enginesState) {
  const input = raw && typeof raw === 'object' ? raw : {};

  const options = {
    recursive: input.recursive !== false,
    backend: typeof input.backend === 'string' && input.backend ? input.backend : 'auto',
    format: OUTPUT_IMAGE_FORMATS.includes(input.format) ? input.format : 'keep',
    quality: intIn(input.quality, 1, 100, 80),
    maxWidth: intIn(input.maxWidth, 0, 20000, 0),
    maxHeight: intIn(input.maxHeight, 0, 20000, 0),
    keepMetadata: !!input.keepMetadata,
    lossless: !!input.lossless,
    skipIfLarger: !!input.skipIfLarger,
    targetKb: intIn(input.targetKb, 0, 1000000, 0),
    outputMode: input.outputMode === 'folder' ? 'folder' : 'inplace',
    outputDir: typeof input.outputDir === 'string' ? input.outputDir.trim() : '',
    deleteOriginal: !!input.deleteOriginal,
    recycle: !!input.recycle,
    template:
      typeof input.template === 'string' && input.template.trim()
        ? input.template.trim().slice(0, 200)
        : '{name}',
    minSizeKb: intIn(input.minSizeKb, 0, 10000000, 0),
    concurrency: intIn(input.concurrency, 0, 128, 0),
    sourceFormats: Array.isArray(input.sourceFormats)
      ? [...new Set(input.sourceFormats.map((f) => String(f).toLowerCase()).filter((f) => ALL_IMAGE_FORMATS.includes(f)))]
      : [],
  };

  if (options.lossless && options.targetKb > 0) {
    return { ok: false, error: '无损模式不能同时设置目标大小，请取消其中一个选项' };
  }
  if (options.lossless && options.format === 'jpeg') {
    return { ok: false, error: 'JPEG 不支持无损模式，请改用 PNG / WebP / AVIF 或关闭无损' };
  }

  const backends = enginesState.imageBackends || [];
  const hasResize = options.maxWidth > 0 || options.maxHeight > 0;

  const check = (backend, forAuto) => {
    if (!backend.available) {
      return forAuto ? 'skip' : `${backend.name} 不可用：${backend.error || '未检测到'}`;
    }
    const id = backend.id;
    const fixedFormat = options.format !== 'keep';

    const singleFormatMap = {
      cwebp: 'webp',
      pngquant: 'png',
      oxipng: 'png',
      cjpegli: 'jpeg',
      cjxl: 'jxl',
      avifenc: 'avif',
    };
    if (singleFormatMap[id]) {
      const only = singleFormatMap[id];
      if (!fixedFormat || options.format !== only) {
        if (forAuto) return 'skip';
        return `${backend.name} 仅支持输出 ${only.toUpperCase()}，请把目标格式选为 ${only.toUpperCase()}`;
      }
    }

    if (fixedFormat) {
      if (!backend.formats.includes(options.format)) {
        return forAuto ? 'skip' : `${backend.name} 不支持输出 ${options.format.toUpperCase()}`;
      }
      if (options.lossless && !backend.losslessFormats.includes(options.format)) {
        return forAuto ? 'skip' : `${backend.name} 不支持 ${options.format.toUpperCase()} 无损压缩`;
      }
    } else {
      const coversAll = backend.formats.length > 1;
      if (!coversAll) return 'skip';
      if (options.lossless && backend.losslessFormats.length < 2) {
        if (forAuto) return 'skip';
        if (id === 'magick') {
          return 'ImageMagick 在“保持原格式 + 无损”下无法覆盖其支持的全部格式（AVIF 无法无损），请改用其他后端或关闭无损';
        }
      }
    }

    if (id === 'pngquant' && hasResize && !enginesState.engines.ffmpeg.available) {
      return forAuto
        ? 'skip'
        : 'pngquant 本身不支持缩放，且未检测到 ffmpeg 无法协助缩放；请安装 ffmpeg 或改用其他后端';
    }

    return null;
  };

  let backend = null;
  if (options.backend !== 'auto') {
    backend = backends.find((b) => b.id === options.backend) || null;
    if (!backend) return { ok: false, error: `未知的图片后端：${options.backend}` };
    const problem = check(backend, false);
    if (problem) return { ok: false, error: problem };
  } else {
    for (const b of backends) {
      if (check(b, true) === null) {
        backend = b;
        break;
      }
    }
    if (!backend) {
      return {
        ok: false,
        error: '没有可用的图片后端满足当前选项。请到“引擎与设置”检查 sharp / ffmpeg 等后端，或调整格式 / 无损 / 缩放选项',
      };
    }
  }

  let scanFormats;
  if (options.format === 'keep') {
    scanFormats = backend.inputFormats.filter((f) => backend.formats.includes(f));
  } else {
    scanFormats = [...backend.inputFormats];
  }
  if (options.sourceFormats.length > 0) {
    scanFormats = scanFormats.filter((f) => options.sourceFormats.includes(f));
  }
  const scanExts = extsForFormats(scanFormats);
  if (!scanExts.length) {
    return { ok: false, error: `${backend.name} 不支持或未匹配所选的源图片格式` };
  }

  return { ok: true, options, backend, scanFormats, scanExts };
}

/* ------------------------------- adapters ------------------------------- */

let sharpCacheConfigured = false;

function getSharp() {
  const sharp = getSharpModule();
  if (sharp && !sharpCacheConfigured) {
    sharpCacheConfigured = true;
    try {
      // Windows 上 sharp 的文件缓存会持有输入文件句柄，导致原地覆盖/删除/重命名失败；
      // 内存缓存随逻辑核心数扩展以提升多核高并发吞吐
      const memMb = Math.min(512, Math.max(64, getCpuThreads() * 16));
      sharp.cache({ memory: memMb, files: 0, items: 256 });
    } catch {
      /* ignore */
    }
  }
  return sharp;
}

async function encodeSharp(ctx) {
  const sharp = getSharp();
  if (!sharp) throw new Error('sharp 不可用');
  if (ctx.policy && Number.isFinite(ctx.policy.sharpConcurrency)) {
    try {
      sharp.concurrency(ctx.policy.sharpConcurrency);
    } catch {
      /* ignore */
    }
  }
  const { input, output, targetFormat, quality, maxW, maxH, keepMetadata, lossless } = ctx;
  const srcExt = path.extname(input).slice(1).toLowerCase();
  const isAnimSrc = srcExt === 'gif' || srcExt === 'webp';
  const keepAnim = isAnimSrc && (targetFormat === 'gif' || targetFormat === 'webp');

  let img = sharp(input, { failOn: 'none', animated: keepAnim }).autoOrient();
  if (maxW || maxH) {
    img = img.resize({
      width: maxW || null,
      height: maxH || null,
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  if (targetFormat === 'jpeg') {
    img = img.jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:2:0' });
  } else if (targetFormat === 'png') {
    if (lossless || quality >= 100) {
      img = img.png({ compressionLevel: 9, palette: false });
    } else {
      img = img.png({ compressionLevel: 9, palette: true, quality });
    }
  } else if (targetFormat === 'webp') {
    img = img.webp({ quality, lossless, effort: 4 });
  } else if (targetFormat === 'avif') {
    img = img.avif({ quality, lossless, effort: 4 });
  } else if (targetFormat === 'gif') {
    img = img.gif({ effort: 7 });
  } else {
    throw new Error(`未知输出格式：${targetFormat}`);
  }

  if (keepMetadata) img = img.withMetadata();
  await img.toFile(output);
}

function imageScaleFilters(maxW, maxH, targetFormat) {
  const filters = [];
  if (maxW && maxH) {
    filters.push(`scale=w='min(${maxW},iw)':h='min(${maxH},ih)':force_original_aspect_ratio=decrease`);
  } else if (maxW) {
    filters.push(`scale=w='min(${maxW},iw)':h=-1`);
  } else if (maxH) {
    filters.push(`scale=w=-1:h='min(${maxH},ih)'`);
  }
  if (targetFormat === 'jpeg') {
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  return filters;
}

async function encodeFfmpeg(ctx) {
  const engine = ctx.enginesState.engines.ffmpeg;
  if (!engine.available) throw new Error('ffmpeg 不可用');
  const { input, output, targetFormat, quality, maxW, maxH, keepMetadata, lossless } = ctx;

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  if (ctx.policy && ctx.policy.ffmpegThreads > 0) {
    args.push('-threads', String(ctx.policy.ffmpegThreads));
  }
  args.push('-i', input);
  const filters = imageScaleFilters(maxW, maxH, targetFormat);
  if (filters.length) args.push('-vf', filters.join(','));
  if (!keepMetadata) args.push('-map_metadata', '-1');

  if (targetFormat === 'jpeg') {
    const qv = Math.max(2, Math.min(31, Math.round(31 - (quality / 100) * 29)));
    args.push('-c:v', 'mjpeg', '-q:v', String(qv), '-pix_fmt', 'yuvj420p');
  } else if (targetFormat === 'webp') {
    args.push('-c:v', 'libwebp', '-quality', String(quality));
    if (lossless) args.push('-lossless', '1', '-compression_level', '6');
    else args.push('-compression_level', '4');
  } else if (targetFormat === 'png') {
    args.push('-c:v', 'png', '-compression_level', '9');
  } else {
    throw new Error(`ffmpeg 后端不支持输出 ${targetFormat.toUpperCase()}`);
  }
  args.push('-frames:v', '1', output);

  const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
  checkRun(r, ctx, 'ffmpeg 图片压缩');
}

async function encodeMagick(ctx) {
  const engine = ctx.enginesState.engines.magick;
  if (!engine.available) throw new Error('ImageMagick 不可用');
  const { input, output, targetFormat, quality, maxW, maxH, keepMetadata, lossless } = ctx;

  const args = [];
  if (ctx.policy && ctx.policy.threadsPerWorker > 0) {
    args.push('-limit', 'thread', String(ctx.policy.threadsPerWorker));
  }
  args.push(input, '-auto-orient');
  if (!keepMetadata) args.push('-strip');
  if (maxW && maxH) args.push('-resize', `${maxW}x${maxH}>`);
  else if (maxW) args.push('-resize', `${maxW}x>`);
  else if (maxH) args.push('-resize', `x${maxH}>`);

  if (targetFormat === 'jpeg') {
    args.push('-sampling-factor', '4:2:0', '-quality', String(quality));
  } else if (targetFormat === 'webp') {
    if (lossless) args.push('-define', 'webp:lossless=true');
    else args.push('-define', 'webp:method=4', '-quality', String(quality));
  } else if (targetFormat === 'avif') {
    if (lossless) args.push('-define', 'heic:lossless=true');
    args.push('-quality', String(quality));
  } else if (targetFormat === 'png') {
    args.push('-define', 'png:compression-level=9');
  } else {
    throw new Error(`ImageMagick 后端不支持输出 ${targetFormat.toUpperCase()}`);
  }
  args.push(output);

  const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
  checkRun(r, ctx, 'ImageMagick 压缩');
}

async function encodeCwebp(ctx) {
  const engine = ctx.enginesState.engines.cwebp;
  if (!engine.available) throw new Error('cwebp 不可用');
  const { input, output, quality, maxW, maxH, keepMetadata, lossless } = ctx;

  const args = ['-quiet'];
  if (ctx.policy && ctx.policy.threadsPerWorker >= 2) args.push('-mt');
  if (lossless) args.push('-lossless', '-z', '9');
  else args.push('-q', String(quality), '-m', '4');
  if (maxW) args.push('-resize', String(maxW), '0');
  else if (maxH) args.push('-resize', '0', String(maxH));
  args.push('-metadata', keepMetadata ? 'all' : 'none');
  args.push('-o', output, input);

  const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
  checkRun(r, ctx, 'cwebp 压缩');
}

async function encodePngquant(ctx) {
  const engine = ctx.enginesState.engines.pngquant;
  if (!engine.available) throw new Error('pngquant 不可用');
  const { input, output, quality, maxW, maxH } = ctx;

  let source = input;
  let preFile = null;
  try {
    if (maxW || maxH) {
      const ff = ctx.enginesState.engines.ffmpeg;
      if (!ff.available) throw new Error('pngquant 不支持缩放，需要 ffmpeg 协助缩放');
      preFile = `${output.replace(/\.png$/i, '')}.pre.ffw-tmp.png`;
      const filters = [];
      if (maxW && maxH) {
        filters.push(`scale=w='min(${maxW},iw)':h='min(${maxH},ih)':force_original_aspect_ratio=decrease`);
      } else if (maxW) {
        filters.push(`scale=w='min(${maxW},iw)':h=-1`);
      } else {
        filters.push(`scale=w=-1:h='min(${maxH},ih)'`);
      }
      const ffArgs = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-i',
        input,
        '-vf',
        filters.join(','),
        '-frames:v',
        '1',
        '-c:v',
        'png',
        '-compression_level',
        '1',
        preFile,
      ];
      const r0 = await runProcess(ff.path, ffArgs, { job: ctx.job });
      checkRun(r0, ctx, 'ffmpeg 预处理缩放');
      source = preFile;
    }

    const args = ['--force', '--speed', '3'];
    if (quality < 100) args.push('--quality', `0-${quality}`);
    args.push('--output', output, source);
    const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
    checkRun(r, ctx, 'pngquant 压缩');
  } finally {
    if (preFile) await fsp.rm(preFile, { force: true }).catch(() => {});
  }
}

async function prepareTempPng(ctx, nativeExts) {
  const { input, output, maxW, maxH, keepMetadata } = ctx;
  const ext = path.extname(input).slice(1).toLowerCase();
  const needPre = !!(maxW || maxH) || !nativeExts.includes(ext);
  if (!needPre) return { source: input, preFile: null };

  const sharp = getSharp();
  if (!sharp) throw new Error('预处理缩放或跨格式转换需要内置 sharp 支持');
  const preFile = `${output}.pre.${randomToken(3)}.ffw-tmp.png`;
  let img = sharp(input, { failOn: 'none', animated: false }).autoOrient();
  if (maxW || maxH) {
    img = img.resize({
      width: maxW || null,
      height: maxH || null,
      fit: 'inside',
      withoutEnlargement: true,
    });
  }
  if (keepMetadata) img = img.withMetadata();
  await img.png({ compressionLevel: 1 }).toFile(preFile);
  return { source: preFile, preFile };
}

async function encodeOxipng(ctx) {
  const engine = ctx.enginesState.engines.oxipng;
  if (!engine || !engine.available) throw new Error('oxipng 不可用');
  const { source, preFile } = await prepareTempPng(ctx, ['png']);
  try {
    const args = ['-o', '4'];
    if (!ctx.keepMetadata) args.push('--strip', 'safe');
    if (ctx.policy && ctx.policy.ffmpegThreads > 0) args.push('--threads', String(ctx.policy.ffmpegThreads));
    args.push('--out', ctx.output, source);
    const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
    checkRun(r, ctx, 'oxipng 压缩');
  } finally {
    if (preFile) await fsp.rm(preFile, { force: true }).catch(() => {});
  }
}

async function encodeCjpegli(ctx) {
  const engine = ctx.enginesState.engines.cjpegli;
  if (!engine || !engine.available) throw new Error('cjpegli 不可用');
  const { source, preFile } = await prepareTempPng(ctx, ['jpg', 'jpeg', 'png']);
  try {
    const args = [source, ctx.output, '-q', String(ctx.quality)];
    const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
    checkRun(r, ctx, 'Jpegli 压缩');
  } finally {
    if (preFile) await fsp.rm(preFile, { force: true }).catch(() => {});
  }
}

async function encodeCjxl(ctx) {
  const engine = ctx.enginesState.engines.cjxl;
  if (!engine || !engine.available) throw new Error('cjxl 不可用');
  const { source, preFile } = await prepareTempPng(ctx, ['jpg', 'jpeg', 'png', 'gif']);
  try {
    const args = [source, ctx.output, '-e', '7'];
    if (ctx.lossless) {
      args.push('-d', '0');
    } else {
      args.push('-q', String(ctx.quality));
    }
    if (ctx.policy && ctx.policy.ffmpegThreads > 0) {
      args.push(`--num_threads=${ctx.policy.ffmpegThreads}`);
    }
    const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
    checkRun(r, ctx, 'JPEG XL (cjxl) 压缩');
  } finally {
    if (preFile) await fsp.rm(preFile, { force: true }).catch(() => {});
  }
}

async function encodeAvifenc(ctx) {
  const engine = ctx.enginesState.engines.avifenc;
  if (!engine || !engine.available) throw new Error('avifenc 不可用');
  const { source, preFile } = await prepareTempPng(ctx, ['jpg', 'jpeg', 'png']);
  try {
    const args = ['-s', '6'];
    if (ctx.lossless) {
      args.push('-l');
    } else {
      args.push('-q', String(ctx.quality));
    }
    if (ctx.policy && ctx.policy.ffmpegThreads > 0) {
      args.push('-j', String(ctx.policy.ffmpegThreads));
    }
    args.push(source, ctx.output);
    const r = await runProcess(engine.path, args, { job: ctx.job, priority: ctx.policy && ctx.policy.priority });
    checkRun(r, ctx, 'libavif (avifenc) 压缩');
  } finally {
    if (preFile) await fsp.rm(preFile, { force: true }).catch(() => {});
  }
}

function adapterFor(backendId) {
  switch (backendId) {
    case 'sharp':
      return encodeSharp;
    case 'ffmpeg':
      return encodeFfmpeg;
    case 'magick':
      return encodeMagick;
    case 'cwebp':
      return encodeCwebp;
    case 'pngquant':
      return encodePngquant;
    case 'oxipng':
      return encodeOxipng;
    case 'cjpegli':
      return encodeCjpegli;
    case 'cjxl':
      return encodeCjxl;
    case 'avifenc':
      return encodeAvifenc;
    default:
      throw new Error(`未知图片后端：${backendId}`);
  }
}

async function encodeWithTargetSize(adapter, ctx, targetBytes) {
  const dir = path.dirname(ctx.output);
  const ext = path.extname(ctx.output);
  const base = path.basename(ctx.output, ext);
  const attempts = new Set();
  let lo = 1;
  let hi = 100;
  let best = null;
  let smallest = null;

  try {
    for (let iter = 0; iter < 7 && lo <= hi; iter++) {
      if (ctx.job && ctx.job.cancelled) throw cancelledError();
      const mid = Math.floor((lo + hi) / 2);
      const p = path.join(dir, `${base}.q${mid}.ffw-tmp${ext}`);
      attempts.add(p);
      await adapter({ ...ctx, output: p, quality: mid });
      const st = await statSafe(p);
      const size = st ? st.size : 0;
      const candidate = { p, q: mid, size };
      if (!smallest || size < smallest.size) smallest = candidate;
      if (size > 0 && size <= targetBytes) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const winner = best || smallest;
    if (!winner || winner.size <= 0) throw new Error('未能生成有效的压缩结果');
    await fsp.rm(ctx.output, { force: true }).catch(() => {});
    await fsp.rename(winner.p, ctx.output);
    for (const p of attempts) {
      if (p !== winner.p) await fsp.rm(p, { force: true }).catch(() => {});
    }
    return { quality: winner.q, size: winner.size };
  } catch (err) {
    for (const p of attempts) await fsp.rm(p, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Compress one image from `input` to `output` (temp path managed by caller).
 */
export async function compressImage({ enginesState, backendId, options, input, output, targetFormat, job, policy }) {
  const adapter = adapterFor(backendId);
  const ctx = {
    input,
    output,
    targetFormat,
    quality: options.quality,
    maxW: options.maxWidth,
    maxH: options.maxHeight,
    keepMetadata: options.keepMetadata,
    lossless: options.lossless,
    enginesState,
    job,
    policy: policy || null,
  };

  if (options.targetKb > 0) {
    return await encodeWithTargetSize(adapter, ctx, options.targetKb * 1024);
  }
  await adapter(ctx);
  const st = await statSafe(output);
  return { quality: options.quality, size: st ? st.size : 0 };
}

const MIME_BY_FMT = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
};

/**
 * Compress a single image into a temp preview and return before/after sizes and data URLs.
 */
export async function previewSingleImage({ enginesState, rawOptions, inputPath }) {
  const abs = path.resolve(String(inputPath || '').trim());
  const inSt = await statSafe(abs);
  if (!inSt || !inSt.isFile()) return { ok: false, error: '所选图片文件不存在' };

  const norm = normalizeImageOptions(rawOptions || {}, enginesState);
  if (!norm.ok) return { ok: false, error: norm.error };

  const srcExt = path.extname(abs).slice(1).toLowerCase();
  const srcFmt = formatFromExt(srcExt);
  if (!srcFmt) return { ok: false, error: `不支持的图片格式：${srcExt || '无后缀'}` };
  const targetFormat = norm.options.format === 'keep' ? (norm.backend.formats.includes(srcFmt) ? srcFmt : 'webp') : norm.options.format;
  const outExt = canonicalExt(targetFormat);
  const tmpOut = path.join(os.tmpdir(), `ffw-preview-${randomToken(6)}.${outExt}`);

  try {
    const t0 = Date.now();
    await compressImage({
      enginesState,
      backendId: norm.backend.id,
      options: norm.options,
      input: abs,
      output: tmpOut,
      targetFormat,
      job: null,
      policy: null,
    });
    const ms = Date.now() - t0;
    const outSt = await statSafe(tmpOut);
    if (!outSt || !outSt.size) return { ok: false, error: '预览压缩输出为空' };

    const MAX_PREVIEW_BYTES = 12 * 1024 * 1024;
    let origDataUrl = null;
    let outDataUrl = null;
    const sharp = getSharp();
    if (sharp && inSt.size <= MAX_PREVIEW_BYTES) {
      try {
        const origBuf = await sharp(abs, { failOn: 'none' }).autoOrient().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer();
        origDataUrl = `data:image/webp;base64,${origBuf.toString('base64')}`;
      } catch {
        /* ignore */
      }
    }
    if (!origDataUrl && inSt.size <= 4 * 1024 * 1024 && MIME_BY_FMT[srcFmt]) {
      const origRaw = await fsp.readFile(abs);
      origDataUrl = `data:${MIME_BY_FMT[srcFmt]};base64,${origRaw.toString('base64')}`;
    }
    if (outSt.size <= MAX_PREVIEW_BYTES) {
      if (MIME_BY_FMT[targetFormat] && outSt.size <= 4 * 1024 * 1024) {
        const outRaw = await fsp.readFile(tmpOut);
        outDataUrl = `data:${MIME_BY_FMT[targetFormat]};base64,${outRaw.toString('base64')}`;
      } else if (sharp) {
        const outBuf = await sharp(tmpOut, { failOn: 'none' }).resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer();
        outDataUrl = `data:image/webp;base64,${outBuf.toString('base64')}`;
      }
    }

    return {
      ok: true,
      name: path.basename(abs),
      backend: norm.backend.name,
      targetFormat,
      before: inSt.size,
      after: outSt.size,
      ms,
      wouldSkip: !!(norm.options.skipIfLarger && outSt.size >= inSt.size),
      origDataUrl,
      outDataUrl,
    };
  } finally {
    await fsp.rm(tmpOut, { force: true }).catch(() => {});
  }
}
