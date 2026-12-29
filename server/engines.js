import path from 'node:path';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import { runProcess } from './proc.js';
import { ENGINES_DIR, isWindows, statSafe, tailText } from './util.js';

const EXE = isWindows ? '.exe' : '';
const PLATFORM_DIR = process.platform;

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function exeNames(base) {
  const names = [`${base}${EXE}`];
  if (base === 'magick') names.push(`convert${EXE}`);
  return names;
}

const SPECS = {
  ffmpeg: { key: 'ffmpeg', label: 'ffmpeg', names: exeNames('ffmpeg'), verify: verifyFfmpeg },
  ffprobe: { key: 'ffprobe', label: 'ffprobe', names: exeNames('ffprobe'), verify: verifyFfprobe },
  magick: { key: 'magick', label: 'ImageMagick', names: exeNames('magick'), verify: verifyMagick },
  cwebp: { key: 'cwebp', label: 'cwebp', names: exeNames('cwebp'), verify: verifyCwebp },
  pngquant: { key: 'pngquant', label: 'pngquant', names: exeNames('pngquant'), verify: verifyPngquant },
};

async function verifyFfmpeg(bin) {
  const r = await runProcess(bin, ['-hide_banner', '-version'], { timeoutMs: 12000 });
  if (r.code !== 0) {
    return { ok: false, error: `执行失败：${tailText(r.stderr || r.stdout) || '退出码 ' + r.code}` };
  }
  const text = `${r.stdout}\n${r.stderr}`;
  const m = text.match(/ffmpeg version\s+(\S+)/i);
  if (!m) return { ok: false, error: '不是有效的 ffmpeg' };

  const enc = await runProcess(bin, ['-hide_banner', '-encoders'], { timeoutMs: 12000 });
  const encText = `${enc.stdout}\n${enc.stderr}`;
  const has = (name) => {
    const re = new RegExp(`^\\s*\\S{6}\\s+${escapeRegExp(name)}\\b`, 'm');
    return re.test(encText);
  };
  const encoders = {
    x264: has('libx264'),
    x265: has('libx265'),
    svtav1: has('libsvtav1'),
    aomav1: has('libaom-av1'),
    libwebp: has('libwebp'),
  };
  const imageFormats = ['jpeg', 'png'];
  if (encoders.libwebp) imageFormats.push('webp');
  return { ok: true, version: m[1], encoders, imageFormats };
}

async function verifyFfprobe(bin) {
  const r = await runProcess(bin, ['-hide_banner', '-version'], { timeoutMs: 8000 });
  if (r.code !== 0) {
    return { ok: false, error: `执行失败：${tailText(r.stderr || r.stdout)}` };
  }
  const text = `${r.stdout}\n${r.stderr}`;
  const m = text.match(/ffprobe version\s+(\S+)/i);
  if (!m) return { ok: false, error: '不是有效的 ffprobe' };
  return { ok: true, version: m[1] };
}

async function verifyMagick(bin) {
  const r = await runProcess(bin, ['-version'], { timeoutMs: 12000 });
  if (r.code !== 0) {
    return { ok: false, error: `执行失败：${tailText(r.stderr || r.stdout)}` };
  }
  const text = `${r.stdout}\n${r.stderr}`;
  if (!/ImageMagick/i.test(text)) return { ok: false, error: '不是有效的 ImageMagick' };
  const m = text.match(/ImageMagick\s+(\S+)/i);
  const version = m ? m[1] : '';

  const list = await runProcess(bin, ['-list', 'format'], { timeoutMs: 15000 });
  const listText = `${list.stdout}\n${list.stderr}`;
  const hasFmt = (imName) => {
    const re = new RegExp(`^\\s*${imName}\\*?\\s+(\\S+)`, 'mi');
    const mm = listText.match(re);
    return !!(mm && /w/i.test(mm[1]));
  };
  const formats = [];
  if (hasFmt('JPEG')) formats.push('jpeg');
  if (hasFmt('PNG')) formats.push('png');
  if (hasFmt('WEBP')) formats.push('webp');
  if (hasFmt('AVIF')) formats.push('avif');
  return { ok: true, version, formats };
}

async function verifyCwebp(bin) {
  const r = await runProcess(bin, ['-version'], { timeoutMs: 8000 });
  const text = `${r.stdout}\n${r.stderr}`;
  if (r.code !== 0) return { ok: false, error: `执行失败：${tailText(text)}` };
  const m = text.match(/WebP Encoder\s+(\S+)/i) || text.match(/libwebp[^\d]*(\d[\w.]*)/i);
  if (!/webp/i.test(text) || !m) return { ok: false, error: '不是有效的 cwebp' };
  return { ok: true, version: m[1] };
}

async function verifyPngquant(bin) {
  const r = await runProcess(bin, ['--version'], { timeoutMs: 8000 });
  const text = `${r.stdout}\n${r.stderr}`;
  if (r.code !== 0) return { ok: false, error: `执行失败：${tailText(text)}` };
  const m = text.match(/pngquant\s+(\S+)/i) || text.match(/(\d+\.\d+\.\d+)/);
  if (!/pngquant/i.test(text) && !/^\s*\d+\.\d+\.\d+/m.test(text)) {
    return { ok: false, error: '不是有效的 pngquant' };
  }
  return { ok: true, version: m ? m[1] : '' };
}

async function manualCandidates(manualValue, names) {
  const value = typeof manualValue === 'string' ? manualValue.trim() : '';
  if (!value) return [];
  const p = path.resolve(value);
  const st = await statSafe(p);
  if (!st) return [];
  if (st.isDirectory()) return names.map((n) => path.join(p, n));
  if (st.isFile()) return [p];
  return [];
}

function autoCandidates(names) {
  const list = [];
  for (const dir of [path.join(ENGINES_DIR, PLATFORM_DIR), ENGINES_DIR]) {
    for (const n of names) list.push(path.join(dir, n));
  }
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const rawDir of pathEnv.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const n of names) list.push(path.join(dir, n));
  }
  return list;
}

function sourceLabel(candidatePath) {
  const lower = candidatePath.toLowerCase();
  const platformDir = path.join(ENGINES_DIR, PLATFORM_DIR).toLowerCase();
  if (lower.startsWith(platformDir + path.sep) || lower === platformDir) return `engines/${PLATFORM_DIR}`;
  const enginesLower = ENGINES_DIR.toLowerCase();
  if (lower.startsWith(enginesLower + path.sep)) return 'engines';
  return '系统 PATH';
}

async function findEngine(spec, manualValue) {
  const manual = await manualCandidates(manualValue, spec.names);
  const auto = autoCandidates(spec.names);
  const seen = new Set();
  let manualError =
    typeof manualValue === 'string' && manualValue.trim() && !manual.length
      ? '指定路径不存在或无法访问'
      : null;

  const tryOne = async (p, isManual) => {
    const key = isWindows || process.platform === 'darwin' ? p.toLowerCase() : p;
    if (seen.has(key)) return null;
    seen.add(key);
    const st = await statSafe(p);
    if (!st || !st.isFile()) return null;
    if (!isWindows) {
      try {
        await fsp.access(p, fs.constants.X_OK);
      } catch {
        if (isManual) manualError = '指定文件没有可执行权限';
        return null;
      }
    }
    const v = await spec.verify(p);
    if (v.ok) {
      return {
        available: true,
        path: p,
        source: isManual ? '指定路径' : sourceLabel(p),
        version: v.version || '',
        ...v,
        _manualFailed: null,
      };
    }
    if (isManual && !manualError) manualError = v.error || '验证失败';
    return null;
  };

  for (const p of manual) {
    const res = await tryOne(p, true);
    if (res) return res;
  }
  for (const p of auto) {
    const res = await tryOne(p, false);
    if (res && manualError) res._manualFailed = manualError;
    if (res) return res;
  }

  return {
    available: false,
    path: null,
    source: null,
    version: '',
    error: manualError
      ? `指定路径无效：${manualError}（自动检测也未找到可用程序）`
      : '未找到（可放入 engines 目录、系统 PATH，或在下方指定路径）',
  };
}

async function verifySibling(engine, siblingName, verifyFn) {
  if (engine.available || !engine.path) return null;
  const dir = path.dirname(engine.path);
  for (const n of exeNames(siblingName)) {
    const p = path.join(dir, n);
    const st = await statSafe(p);
    if (!st || !st.isFile()) continue;
    if (!isWindows) {
      try {
        await fsp.access(p, fs.constants.X_OK);
      } catch {
        continue;
      }
    }
    const v = await verifyFn(p);
    if (v.ok) {
      return { available: true, path: p, source: 'ffmpeg 同目录', version: v.version || '', ...v };
    }
  }
  return null;
}

let sharpCache = { tried: false, mod: null, error: null };

async function loadSharp() {
  if (!sharpCache.tried) {
    sharpCache.tried = true;
    try {
      const mod = await import('sharp');
      sharpCache.mod = mod.default || mod;
    } catch (err) {
      sharpCache.mod = null;
      sharpCache.error = err && err.message ? err.message : String(err);
    }
  }
  return sharpCache;
}

export function getSharpModule() {
  return sharpCache.mod;
}

let state = null;

function buildImageBackends(engines) {
  const sharpOk = engines.sharp.available;
  const ff = engines.ffmpeg;
  const magick = engines.magick;
  const cwebp = engines.cwebp;
  const pngquant = engines.pngquant;

  const list = [
    {
      id: 'sharp',
      name: 'sharp（内置）',
      short: '全格式 · 批量最快',
      available: sharpOk,
      version: engines.sharp.version || '',
      path: engines.sharp.path || '内置 npm 依赖',
      source: '内置',
      error: engines.sharp.error || null,
      formats: ['jpeg', 'png', 'webp', 'avif'],
      inputFormats: ['jpeg', 'png', 'webp', 'avif'],
      losslessFormats: ['png', 'webp', 'avif'],
      resize: 'both',
      quality: true,
      targetSize: true,
      desc: 'npm 内置依赖，无需单独安装。支持 JPEG/PNG/WebP/AVIF，批量处理最快，缩放、无损、目标大小都支持。',
    },
    {
      id: 'cwebp',
      name: 'cwebp（外部 CLI）',
      short: '仅 WebP · 压缩效果好',
      available: cwebp.available,
      version: cwebp.version || '',
      path: cwebp.path || '',
      source: cwebp.source || '',
      error: cwebp.error || null,
      formats: ['webp'],
      inputFormats: ['jpeg', 'png', 'webp'],
      losslessFormats: ['webp'],
      resize: 'single',
      quality: true,
      targetSize: true,
      desc: '需自行安装（engines 目录或系统 PATH）。仅输出 WebP，压缩质量好；缩放只支持单边（同时填写宽高时以宽度为准）。',
    },
    {
      id: 'pngquant',
      name: 'pngquant（外部 CLI）',
      short: '仅 PNG · 有损调色板压缩强',
      available: pngquant.available,
      version: pngquant.version || '',
      path: pngquant.path || '',
      source: pngquant.source || '',
      error: pngquant.error || null,
      formats: ['png'],
      inputFormats: ['png'],
      losslessFormats: [],
      resize: 'chain',
      quality: true,
      targetSize: true,
      desc: '需自行安装。仅压缩 PNG（有损调色板量化），压缩效果强；本身不支持缩放，填写缩放时会自动借助 ffmpeg 预处理（需要已安装 ffmpeg）。',
    },
    {
      id: 'magick',
      name: 'ImageMagick（外部 CLI）',
      short: '格式多 · 速度较慢',
      available: magick.available,
      version: magick.version || '',
      path: magick.path || '',
      source: magick.source || '',
      error: magick.error || null,
      formats: magick.available ? magick.formats : [],
      inputFormats: magick.available ? magick.formats : [],
      losslessFormats: ['png', 'webp'],
      resize: 'both',
      quality: true,
      targetSize: true,
      desc: '需自行安装。格式多、功能全；批量速度较慢。无损支持 PNG/WebP（AVIF 无损不可用）。',
    },
    {
      id: 'ffmpeg',
      name: 'ffmpeg（外部 CLI）',
      short: '图片+视频通用 · 速度一般',
      available: ff.available,
      version: ff.version || '',
      path: ff.path || '',
      source: ff.source || '',
      error: ff.error || null,
      formats: ff.available ? ff.imageFormats : [],
      inputFormats: ff.available ? ff.imageFormats : [],
      losslessFormats: ['png', 'webp'],
      resize: 'both',
      quality: true,
      targetSize: true,
      desc: '需自行安装。装一次图片和视频后端都能用；图片支持 JPEG/PNG/WebP（不含 AVIF），速度一般，PNG 仅无损压缩。',
    },
  ];
  return list;
}

export async function detectEngines(config) {
  const paths = (config && config.engines) || {};
  const sharpInfo = await loadSharp();

  const [ffmpeg, ffprobe, magick, cwebp, pngquant] = await Promise.all([
    findEngine(SPECS.ffmpeg, paths.ffmpeg),
    findEngine(SPECS.ffprobe, paths.ffprobe),
    findEngine(SPECS.magick, paths.magick),
    findEngine(SPECS.cwebp, paths.cwebp),
    findEngine(SPECS.pngquant, paths.pngquant),
  ]);

  let ffprobeFinal = ffprobe;
  if (!ffprobeFinal.available && ffmpeg.available) {
    const sib = await verifySibling(ffmpeg, 'ffprobe', verifyFfprobe);
    if (sib) ffprobeFinal = sib;
  }
  let ffmpegFinal = ffmpeg;
  if (!ffmpegFinal.available && ffprobeFinal.available) {
    const sib = await verifySibling(ffprobeFinal, 'ffmpeg', verifyFfmpeg);
    if (sib) ffmpegFinal = { ...sib, source: 'ffprobe 同目录' };
  }

  const sharpAvailable = !!sharpInfo.mod;
  const sharpVersions = sharpInfo.mod && sharpInfo.mod.versions ? sharpInfo.mod.versions : {};
  const sharpVersion = sharpAvailable
    ? `sharp ${sharpVersions.sharp || ''}${sharpVersions.vips ? ` (libvips ${sharpVersions.vips})` : ''}`.trim()
    : '';

  const engines = {
    sharp: {
      key: 'sharp',
      name: 'sharp',
      available: sharpAvailable,
      version: sharpVersion,
      path: '内置（npm 依赖）',
      source: '内置',
      error: sharpAvailable ? null : `加载失败：${sharpInfo.error || '未安装'}`,
    },
    ffmpeg: {
      key: 'ffmpeg',
      name: 'ffmpeg',
      available: ffmpegFinal.available,
      path: ffmpegFinal.path || '',
      version: ffmpegFinal.version || '',
      source: ffmpegFinal.source || '',
      error: ffmpegFinal.available ? null : ffmpegFinal.error || null,
      warning: ffmpegFinal._manualFailed ? `指定路径无效（${ffmpegFinal._manualFailed}），已自动识别其他位置` : null,
      encoders: ffmpegFinal.encoders || { x264: false, x265: false, svtav1: false, aomav1: false, libwebp: false },
      imageFormats: ffmpegFinal.imageFormats || [],
    },
    ffprobe: {
      key: 'ffprobe',
      name: 'ffprobe',
      available: ffprobeFinal.available,
      path: ffprobeFinal.path || '',
      version: ffprobeFinal.version || '',
      source: ffprobeFinal.source || '',
      error: ffprobeFinal.available ? null : ffprobeFinal.error || null,
      warning: ffprobeFinal._manualFailed ? `指定路径无效（${ffprobeFinal._manualFailed}），已自动识别其他位置` : null,
    },
    magick: {
      key: 'magick',
      name: 'ImageMagick',
      available: magick.available,
      path: magick.path || '',
      version: magick.version || '',
      source: magick.source || '',
      error: magick.available ? null : magick.error || null,
      warning: magick._manualFailed ? `指定路径无效（${magick._manualFailed}），已自动识别其他位置` : null,
      formats: magick.formats || [],
    },
    cwebp: {
      key: 'cwebp',
      name: 'cwebp',
      available: cwebp.available,
      path: cwebp.path || '',
      version: cwebp.version || '',
      source: cwebp.source || '',
      error: cwebp.available ? null : cwebp.error || null,
      warning: cwebp._manualFailed ? `指定路径无效（${cwebp._manualFailed}），已自动识别其他位置` : null,
    },
    pngquant: {
      key: 'pngquant',
      name: 'pngquant',
      available: pngquant.available,
      path: pngquant.path || '',
      version: pngquant.version || '',
      source: pngquant.source || '',
      error: pngquant.available ? null : pngquant.error || null,
      warning: pngquant._manualFailed ? `指定路径无效（${pngquant._manualFailed}），已自动识别其他位置` : null,
    },
  };

  state = {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    engines,
    imageBackends: buildImageBackends(engines),
  };
  return state;
}

export function getEnginesState() {
  if (!state) {
    throw new Error('引擎尚未检测');
  }
  return state;
}

export function getEnginePathsConfig(config) {
  return { ...(config && config.engines ? config.engines : {}) };
}
