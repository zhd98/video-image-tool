import { runProcess } from './proc.js';
import { AUDIO_EXTS } from './scan.js';
import { statSafe, tailText } from './util.js';

export { AUDIO_EXTS };

export const AUDIO_FORMATS = {
  opus: { id: 'opus', label: 'Opus (.opus) — 最省空间（语音/音乐首选）', ext: 'opus', codec: 'libopus' },
  aac: { id: 'aac', label: 'AAC (.m4a) — 手机/苹果生态通用', ext: 'm4a', codec: 'aac' },
  mp3: { id: 'mp3', label: 'MP3 (.mp3) — 全平台最兼容', ext: 'mp3', codec: 'libmp3lame' },
  flac: { id: 'flac', label: 'FLAC (.flac) — 无损压缩归档', ext: 'flac', codec: 'flac' },
};

export const AUDIO_BITRATES = ['32', '48', '64', '96', '128', '160', '192', '256', '320'];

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

export function normalizeAudioOptions(raw, enginesState) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const format = Object.prototype.hasOwnProperty.call(AUDIO_FORMATS, input.format) ? input.format : 'opus';
  const options = {
    recursive: input.recursive !== false,
    format,
    bitrate: AUDIO_BITRATES.includes(String(input.bitrate)) ? String(input.bitrate) : format === 'opus' ? '96' : '128',
    channels: [0, 1, 2].includes(Number(input.channels)) ? Number(input.channels) : 0,
    sampleRate: [0, 16000, 24000, 44100, 48000].includes(Number(input.sampleRate)) ? Number(input.sampleRate) : 0,
    skipIfLarger: !!input.skipIfLarger,
    outputMode: input.outputMode === 'folder' ? 'folder' : 'inplace',
    outputDir: typeof input.outputDir === 'string' ? input.outputDir.trim() : '',
    deleteOriginal: !!input.deleteOriginal,
    recycle: !!input.recycle,
    template:
      typeof input.template === 'string' && input.template.trim()
        ? input.template.trim().slice(0, 200)
        : '{name}',
    minSizeKb: intIn(input.minSizeKb, 0, 10000000, 0),
    concurrency: intIn(input.concurrency, 1, 16, 4),
    sourceFormats: Array.isArray(input.sourceFormats)
      ? [...new Set(input.sourceFormats.map((e) => String(e).toLowerCase().replace(/^\./, '')).filter((e) => AUDIO_EXTS.includes(e)))]
      : [],
  };

  const ff = enginesState && enginesState.engines && enginesState.engines.ffmpeg;
  if (!ff || !ff.available) {
    return { ok: false, error: '未检测到 ffmpeg，请先到“引擎与设置”安装或配置路径' };
  }

  const fmtSpec = AUDIO_FORMATS[format];
  const scanExts = options.sourceFormats.length ? options.sourceFormats : AUDIO_EXTS;
  return { ok: true, options, fmtSpec, scanExts };
}

export async function compressAudio({ engines, options, fmtSpec, input, output, job, policy }) {
  const ff = engines.ffmpeg;
  if (!ff || !ff.available) throw new Error('ffmpeg 不可用');

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  if (policy && policy.ffmpegThreads > 0) args.push('-threads', String(policy.ffmpegThreads));
  args.push('-i', input, '-vn', '-map', '0:a:0');

  if (options.channels === 1 || options.channels === 2) {
    args.push('-ac', String(options.channels));
  }
  if (options.sampleRate > 0) {
    args.push('-ar', String(options.sampleRate));
  }

  args.push('-c:a', fmtSpec.codec);
  if (fmtSpec.id !== 'flac') {
    args.push('-b:a', `${options.bitrate}k`);
    if (fmtSpec.id === 'opus') {
      args.push('-vbr', 'on', '-compression_level', '10');
    }
  } else {
    args.push('-compression_level', '8');
  }
  args.push(output);

  const r = await runProcess(ff.path, args, { job, priority: policy && policy.priority });
  if (r.killed || (job && job.cancelled)) throw cancelledError();
  if (r.code !== 0) {
    throw new Error(`ffmpeg 音频压缩失败：${tailText(r.stderr || r.stdout) || `退出码 ${r.code}`}`);
  }
  const st = await statSafe(output);
  if (!st || !st.isFile() || st.size <= 0) {
    throw new Error('音频编码输出为空');
  }
  return { size: st.size };
}
