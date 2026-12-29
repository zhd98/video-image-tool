import path from 'node:path';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { getEnginesState } from './engines.js';
import { runProcess } from './proc.js';
import { getEffectivePolicy } from './performance.js';
import { sanitizeName } from './naming.js';
import { errorMessage, logOperation, randomToken, statSafe, tailText, uniquePath } from './util.js';

function requireFfmpeg() {
  const state = getEnginesState();
  const ff = state && state.engines && state.engines.ffmpeg;
  if (!ff || !ff.available) throw new Error('未检测到 ffmpeg，请先到“引擎与设置”中安装或配置路径');
  return ff;
}

function cleanTime(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^\d+(?:\.\d+)?$/.test(s)) return s;
  if (/^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s)) return s;
  throw new Error(`时间格式无效：${s}（支持秒数或 HH:MM:SS）`);
}

async function resolveOutDir(outputDir, fallbackFile) {
  const raw = typeof outputDir === 'string' ? outputDir.trim() : '';
  const dir = raw ? path.resolve(raw) : path.dirname(fallbackFile);
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

export async function toolTrimVideo(body, config) {
  const ff = requireFfmpeg();
  const input = path.resolve(String(body.input || '').trim());
  const st = await statSafe(input);
  if (!st || !st.isFile()) return { ok: false, error: '请选择有效的源视频文件' };

  const start = cleanTime(body.start);
  const end = cleanTime(body.end);
  if (!start && !end) return { ok: false, error: '请至少填写开始时间或结束时间' };

  const lossless = body.lossless !== false;
  const outDir = await resolveOutDir(body.outputDir, input);
  const ext = path.extname(input) || '.mp4';
  const base = path.basename(input, ext);
  const outPath = uniquePath(path.join(outDir, `${sanitizeName(base)}-clip${lossless ? ext : '.mp4'}`));
  const policy = getEffectivePolicy(config, 1);

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  if (start) args.push('-ss', start);
  args.push('-i', input);
  if (end) args.push('-to', end);

  if (lossless) {
    args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
  } else {
    args.push('-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  }
  args.push(outPath);

  const t0 = Date.now();
  const r = await runProcess(ff.path, args, { priority: policy.priority });
  if (r.code !== 0) {
    await fsp.rm(outPath, { force: true }).catch(() => {});
    return { ok: false, error: `剪切失败：${tailText(r.stderr || r.stdout) || '退出码 ' + r.code}` };
  }
  const outSt = await statSafe(outPath);
  logOperation({ action: 'tool-trim', src: input, out: outPath, lossless, ms: Date.now() - t0 });
  return { ok: true, output: outPath, size: outSt ? outSt.size : 0, ms: Date.now() - t0 };
}

export async function toolExtractAudio(body, config) {
  const ff = requireFfmpeg();
  const files = Array.isArray(body.files) ? body.files.map((f) => path.resolve(String(f || '').trim())).filter(Boolean) : [];
  if (!files.length) return { ok: false, error: '请至少选择一个源视频/音频文件' };

  const format = ['mp3', 'aac', 'flac', 'wav', 'copy'].includes(body.format) ? body.format : 'mp3';
  const bitrate = ['96', '128', '192', '256', '320'].includes(String(body.bitrate)) ? String(body.bitrate) : '192';
  const policy = getEffectivePolicy(config, 1);

  const results = [];
  for (const input of files) {
    const st = await statSafe(input);
    if (!st || !st.isFile()) {
      results.push({ input, ok: false, error: '文件不存在' });
      continue;
    }
    const outDir = await resolveOutDir(body.outputDir, input);
    const base = path.basename(input, path.extname(input));
    const outExt = format === 'aac' ? 'm4a' : format === 'copy' ? 'mka' : format;
    const outPath = uniquePath(path.join(outDir, `${sanitizeName(base)}.${outExt}`));

    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, '-vn'];
    if (format === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', `${bitrate}k`);
    else if (format === 'aac') args.push('-c:a', 'aac', '-b:a', `${bitrate}k`);
    else if (format === 'flac') args.push('-c:a', 'flac');
    else if (format === 'wav') args.push('-c:a', 'pcm_s16le');
    else args.push('-c:a', 'copy');
    args.push(outPath);

    const r = await runProcess(ff.path, args, { priority: policy.priority });
    if (r.code !== 0) {
      await fsp.rm(outPath, { force: true }).catch(() => {});
      results.push({ input, ok: false, error: tailText(r.stderr || r.stdout) || `退出码 ${r.code}` });
    } else {
      const outSt = await statSafe(outPath);
      logOperation({ action: 'tool-extract-audio', src: input, out: outPath, format });
      results.push({ input, ok: true, output: outPath, size: outSt ? outSt.size : 0 });
    }
  }
  const succeeded = results.filter((r) => r.ok).length;
  return { ok: succeeded > 0, total: results.length, succeeded, failed: results.length - succeeded, results };
}

export async function toolVideoToClip(body, config) {
  const ff = requireFfmpeg();
  const input = path.resolve(String(body.input || '').trim());
  const st = await statSafe(input);
  if (!st || !st.isFile()) return { ok: false, error: '请选择有效的源视频文件' };

  const mode = ['gif', 'webp', 'thumbnail'].includes(body.mode) ? body.mode : 'gif';
  const start = cleanTime(body.start || '0');
  const duration = Math.max(0.5, Math.min(120, Number(body.duration) || 5));
  const width = Math.max(64, Math.min(3840, Math.round(Number(body.width) || (mode === 'thumbnail' ? 1280 : 480))));
  const fps = Math.max(1, Math.min(30, Math.round(Number(body.fps) || 12)));
  const outDir = await resolveOutDir(body.outputDir, input);
  const base = path.basename(input, path.extname(input));
  const ext = mode === 'thumbnail' ? 'jpg' : mode;
  const outPath = uniquePath(path.join(outDir, `${sanitizeName(base)}-${mode}.${ext}`));
  const policy = getEffectivePolicy(config, 1);

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  if (start) args.push('-ss', start);
  args.push('-i', input);

  if (mode === 'thumbnail') {
    args.push('-frames:v', '1', '-vf', `scale=w='min(${width},iw)':h=-1`, '-q:v', '2', outPath);
  } else if (mode === 'gif') {
    const vf = `fps=${fps},scale=w='min(${width},iw)':h=-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer`;
    args.push('-t', String(duration), '-vf', vf, '-loop', '0', outPath);
  } else {
    const vf = `fps=${fps},scale=w='min(${width},iw)':h=-1:flags=lanczos`;
    args.push('-t', String(duration), '-vf', vf, '-c:v', 'libwebp', '-lossless', '0', '-quality', '75', '-loop', '0', '-an', outPath);
  }

  const t0 = Date.now();
  const r = await runProcess(ff.path, args, { priority: policy.priority });
  if (r.code !== 0) {
    await fsp.rm(outPath, { force: true }).catch(() => {});
    return { ok: false, error: `生成失败：${tailText(r.stderr || r.stdout) || '退出码 ' + r.code}` };
  }
  const outSt = await statSafe(outPath);
  logOperation({ action: `tool-${mode}`, src: input, out: outPath, ms: Date.now() - t0 });
  return { ok: true, output: outPath, size: outSt ? outSt.size : 0, ms: Date.now() - t0 };
}

export async function toolConcatVideos(body, config) {
  const ff = requireFfmpeg();
  const files = Array.isArray(body.files) ? body.files.map((f) => path.resolve(String(f || '').trim())).filter(Boolean) : [];
  if (files.length < 2) return { ok: false, error: '合并视频至少需要选择 2 个文件' };

  for (const f of files) {
    const st = await statSafe(f);
    if (!st || !st.isFile()) return { ok: false, error: `文件不存在：${f}` };
  }

  const outDir = await resolveOutDir(body.outputDir, files[0]);
  const ext = path.extname(files[0]) || '.mp4';
  const rawName = sanitizeName(String(body.outputName || 'merged').trim() || 'merged');
  const outPath = uniquePath(path.join(outDir, `${rawName}${ext}`));
  const listFile = path.join(os.tmpdir(), `ffw-concat-${randomToken(6)}.txt`);
  const policy = getEffectivePolicy(config, 1);

  try {
    const content = files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n');
    await fsp.writeFile(listFile, content, 'utf8');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', outPath];
    const t0 = Date.now();
    const r = await runProcess(ff.path, args, { priority: policy.priority });
    if (r.code !== 0) {
      await fsp.rm(outPath, { force: true }).catch(() => {});
      return {
        ok: false,
        error: `无损合并失败（请确保各视频编码与分辨率一致）：${tailText(r.stderr || r.stdout) || '退出码 ' + r.code}`,
      };
    }
    const outSt = await statSafe(outPath);
    logOperation({ action: 'tool-concat', count: files.length, out: outPath, ms: Date.now() - t0 });
    return { ok: true, output: outPath, size: outSt ? outSt.size : 0, ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  } finally {
    await fsp.rm(listFile, { force: true }).catch(() => {});
  }
}
