import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { runProcess } from './proc.js';
import { statSafe, tailText } from './util.js';
import { VIDEO_EXTS } from './scan.js';

export { VIDEO_EXTS };

export const VIDEO_ENCODERS = {
  h264: {
    id: 'h264',
    label: 'H.264 (CPU libx264)',
    desc: '兼容性最好',
    ffmpeg: 'libx264',
    cap: 'x264',
    gpu: false,
    defaultCrf: 23,
  },
  h265: {
    id: 'h265',
    label: 'H.265 (CPU libx265)',
    desc: '体积更小，兼容性一般（已加 hvc1 标签）',
    ffmpeg: 'libx265',
    cap: 'x265',
    gpu: false,
    defaultCrf: 26,
    tag: ['-tag:v', 'hvc1'],
  },
  av1: {
    id: 'av1',
    label: 'AV1 (CPU SVT-AV1)',
    desc: '压缩率最高，编码较慢（需要 ffmpeg 带 libsvtav1）',
    ffmpeg: 'libsvtav1',
    cap: 'svtav1',
    gpu: false,
    defaultCrf: 30,
  },
  h264_nvenc: {
    id: 'h264_nvenc',
    label: 'H.264 (NVIDIA GPU NVENC)',
    desc: 'NVIDIA 显卡硬件加速，极快且几乎不占 CPU',
    ffmpeg: 'h264_nvenc',
    cap: 'h264_nvenc',
    gpu: true,
    vendor: 'nvenc',
    defaultCrf: 24,
  },
  hevc_nvenc: {
    id: 'hevc_nvenc',
    label: 'H.265 (NVIDIA GPU NVENC)',
    desc: 'NVIDIA 显卡硬件加速 H.265，体积小速度快',
    ffmpeg: 'hevc_nvenc',
    cap: 'hevc_nvenc',
    gpu: true,
    vendor: 'nvenc',
    defaultCrf: 26,
    tag: ['-tag:v', 'hvc1'],
  },
  av1_nvenc: {
    id: 'av1_nvenc',
    label: 'AV1 (NVIDIA RTX 40+ NVENC)',
    desc: 'NVIDIA RTX 40 系列硬件 AV1 加速',
    ffmpeg: 'av1_nvenc',
    cap: 'av1_nvenc',
    gpu: true,
    vendor: 'nvenc',
    defaultCrf: 28,
  },
  h264_qsv: {
    id: 'h264_qsv',
    label: 'H.264 (Intel GPU QSV)',
    desc: 'Intel 核显/独显 QuickSync 硬件加速',
    ffmpeg: 'h264_qsv',
    cap: 'h264_qsv',
    gpu: true,
    vendor: 'qsv',
    defaultCrf: 24,
  },
  hevc_qsv: {
    id: 'hevc_qsv',
    label: 'H.265 (Intel GPU QSV)',
    desc: 'Intel 核显/独显 H.265 硬件加速',
    ffmpeg: 'hevc_qsv',
    cap: 'hevc_qsv',
    gpu: true,
    vendor: 'qsv',
    defaultCrf: 26,
    tag: ['-tag:v', 'hvc1'],
  },
  av1_qsv: {
    id: 'av1_qsv',
    label: 'AV1 (Intel Arc QSV)',
    desc: 'Intel Arc 硬件 AV1 加速',
    ffmpeg: 'av1_qsv',
    cap: 'av1_qsv',
    gpu: true,
    vendor: 'qsv',
    defaultCrf: 28,
  },
  h264_amf: {
    id: 'h264_amf',
    label: 'H.264 (AMD GPU AMF)',
    desc: 'AMD 显卡硬件加速',
    ffmpeg: 'h264_amf',
    cap: 'h264_amf',
    gpu: true,
    vendor: 'amf',
    defaultCrf: 24,
  },
  hevc_amf: {
    id: 'hevc_amf',
    label: 'H.265 (AMD GPU AMF)',
    desc: 'AMD 显卡 H.265 硬件加速',
    ffmpeg: 'hevc_amf',
    cap: 'hevc_amf',
    gpu: true,
    vendor: 'amf',
    defaultCrf: 26,
    tag: ['-tag:v', 'hvc1'],
  },
  av1_amf: {
    id: 'av1_amf',
    label: 'AV1 (AMD RX 7000+ AMF)',
    desc: 'AMD RX 7000+ 硬件 AV1 加速',
    ffmpeg: 'av1_amf',
    cap: 'av1_amf',
    gpu: true,
    vendor: 'amf',
    defaultCrf: 28,
  },
  h264_videotoolbox: {
    id: 'h264_videotoolbox',
    label: 'H.264 (Apple VideoToolbox)',
    desc: 'macOS Apple Silicon / Intel 硬件加速',
    ffmpeg: 'h264_videotoolbox',
    cap: 'h264_videotoolbox',
    gpu: true,
    vendor: 'vt',
    defaultCrf: 24,
  },
  hevc_videotoolbox: {
    id: 'hevc_videotoolbox',
    label: 'H.265 (Apple VideoToolbox)',
    desc: 'macOS H.265 硬件加速',
    ffmpeg: 'hevc_videotoolbox',
    cap: 'hevc_videotoolbox',
    gpu: true,
    vendor: 'vt',
    defaultCrf: 26,
    tag: ['-tag:v', 'hvc1'],
  },
};

export const VIDEO_CONTAINERS = ['mp4', 'mkv', 'webm'];

export const PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];

const AV1_PRESET_MAP = {
  ultrafast: 12,
  superfast: 11,
  veryfast: 10,
  faster: 9,
  fast: 8,
  medium: 6,
  slow: 5,
  slower: 3,
  veryslow: 1,
};

const NVENC_PRESET_MAP = {
  ultrafast: 'p1',
  superfast: 'p2',
  veryfast: 'p2',
  faster: 'p3',
  fast: 'p4',
  medium: 'p4',
  slow: 'p5',
  slower: 'p6',
  veryslow: 'p7',
};

export const AUDIO_OPTIONS = ['none', 'copy', '96', '128', '192', '256', '320'];

function intIn(v, min, max, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function numIn(v, min, max, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function cancelledError() {
  const err = new Error('已取消');
  err.cancelled = true;
  return err;
}

function parseFps(v) {
  if (!v) return null;
  const s = String(v);
  if (s.includes('/')) {
    const [a, b] = s.split('/').map(Number);
    if (b) {
      const f = a / b;
      return Number.isFinite(f) && f > 0 ? Math.round(f * 100) / 100 : null;
    }
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseHms(text) {
  const m = String(text || '').trim().match(/^(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Probe a video with ffprobe (preferred) or fall back to `ffmpeg -i`.
 */
export async function probeVideo(input, engines, job) {
  const ffprobe = engines.ffprobe;
  const ffmpeg = engines.ffmpeg;

  if (ffprobe && ffprobe.available) {
    const r = await runProcess(
      ffprobe.path,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input],
      { job }
    );
    if (r.code === 0) {
      try {
        const data = JSON.parse(r.stdout);
        const streams = Array.isArray(data.streams) ? data.streams : [];
        const videoStream = streams.find(
          (s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic)
        );
        const audioStream = streams.find((s) => s.codec_type === 'audio');
        if (videoStream) {
          let duration = Number(data.format && data.format.duration);
          if (!Number.isFinite(duration) || duration <= 0) duration = Number(videoStream.duration);
          if (!Number.isFinite(duration) || duration <= 0) duration = null;
          return {
            duration,
            width: Number(videoStream.width) || null,
            height: Number(videoStream.height) || null,
            fps: parseFps(videoStream.avg_frame_rate || videoStream.r_frame_rate),
            hasAudio: !!audioStream,
            videoCodec: videoStream.codec_name || null,
            audioCodec: audioStream ? audioStream.codec_name || null : null,
          };
        }
      } catch {
        /* fall through to ffmpeg parsing */
      }
    }
  }

  if (!ffmpeg || !ffmpeg.available) {
    throw new Error('无法读取视频信息：ffprobe 不可用，且 ffmpeg 也不可用');
  }
  const r = await runProcess(ffmpeg.path, ['-hide_banner', '-i', input], { job });
  const text = `${r.stderr}\n${r.stdout}`;
  if (!/Input #0/i.test(text)) {
    throw new Error(`无法读取视频信息：${tailText(text) || '未知错误'}`);
  }
  const durM = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = durM ? Number(durM[1]) * 3600 + Number(durM[2]) * 60 + Number(durM[3]) : null;
  const videoLine = text.split(/\r?\n/).find((l) => /Stream\s+.*Video:/i.test(l));
  const resM = videoLine ? videoLine.match(/(\d{2,5})x(\d{2,5})/) : null;
  const fpsM = videoLine ? videoLine.match(/(\d+(?:\.\d+)?)\s+fps/) : null;
  const hasAudio = text.split(/\r?\n/).some((l) => /Stream\s+.*Audio:/i.test(l));
  return {
    duration: duration && duration > 0 ? duration : null,
    width: resM ? Number(resM[1]) : null,
    height: resM ? Number(resM[2]) : null,
    fps: fpsM ? Number(fpsM[1]) : null,
    hasAudio,
    videoCodec: null,
    audioCodec: null,
  };
}

export function normalizeVideoOptions(raw, enginesState) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const options = {
    recursive: input.recursive !== false,
    encoder: Object.prototype.hasOwnProperty.call(VIDEO_ENCODERS, input.encoder) ? input.encoder : 'h264',
    container: VIDEO_CONTAINERS.includes(input.container) ? input.container : 'mp4',
    crf: intIn(input.crf, 0, 51, 24),
    preset: PRESETS.includes(input.preset) ? input.preset : 'medium',
    targetMb: numIn(input.targetMb, 0, 100000, 0),
    maxWidth: intIn(input.maxWidth, 0, 10000, 0),
    maxHeight: intIn(input.maxHeight, 0, 10000, 0),
    fps: intIn(input.fps, 0, 240, 0),
    audio: AUDIO_OPTIONS.includes(String(input.audio == null ? '128' : input.audio))
      ? String(input.audio == null ? '128' : input.audio)
      : '128',
    keepStreams: !!input.keepStreams,
    hdrToSdr: !!input.hdrToSdr,
    fullGpuPipeline: !!input.fullGpuPipeline,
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
    concurrency: intIn(input.concurrency, 0, 16, 0),
    sourceFormats: Array.isArray(input.sourceFormats)
      ? [...new Set(input.sourceFormats.map((e) => String(e).toLowerCase().replace(/^\./, '')).filter((e) => VIDEO_EXTS.includes(e)))]
      : [],
  };

  const ff = enginesState.engines.ffmpeg;
  if (!ff || !ff.available) {
    return { ok: false, error: '未检测到 ffmpeg，请安装后在“引擎与设置”中配置' };
  }
  if (options.targetMb > 0 && options.targetMb < 0.1) {
    return { ok: false, error: '目标大小至少为 0.1 MB' };
  }
  if (options.targetMb > 0 && options.audio === 'copy') {
    return { ok: false, error: '按目标大小压缩时不能“复制原音频”，请选择 AAC 码率或移除音频' };
  }

  if (options.container === 'webm' && !['av1', 'av1_nvenc', 'av1_qsv', 'av1_amf'].includes(options.encoder)) {
    return {
      ok: false,
      error: 'WebM 容器仅支持 AV1 编码器（请改选 AV1 或将输出容器设为 MP4 / MKV）',
    };
  }

  const encoder = VIDEO_ENCODERS[options.encoder];
  if (!ff.encoders || !ff.encoders[encoder.cap]) {
    return {
      ok: false,
      error: `当前 ffmpeg 不包含 ${encoder.label} 编码器（未找到 ${encoder.ffmpeg}）`,
    };
  }

  const notes = [];
  if (options.targetMb > 0) {
    notes.push(
      encoder.ffmpeg === 'libx264'
        ? '按目标大小：H.264 使用两遍编码，结果更接近目标体积'
        : '按目标大小：当前编码器使用单遍码率控制（两遍编码仅支持 H.264）'
    );
  }

  const scanExts = options.sourceFormats.length ? options.sourceFormats : VIDEO_EXTS;
  return { ok: true, options, encoder, scanExts, notes };
}

function buildArgs({ options, encoder, input, output, videoKbps, pass, passLogFile, ffmpegThreads, useFullGpu = false }) {
  const canCuda = useFullGpu && encoder.vendor === 'nvenc' && !options.hdrToSdr && !options.fps;
  const canQsv = useFullGpu && encoder.vendor === 'qsv' && !options.hdrToSdr && !options.fps;
  const filters = [];

  if (canCuda) {
    if (options.maxWidth && options.maxHeight) {
      filters.push(
        `scale_cuda=w='min(${options.maxWidth},iw)':h='min(${options.maxHeight},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`
      );
    } else if (options.maxWidth) {
      filters.push(`scale_cuda=w='min(${options.maxWidth},iw)':h=-2`);
    } else if (options.maxHeight) {
      filters.push(`scale_cuda=w=-2:h='min(${options.maxHeight},ih)'`);
    }
  } else if (canQsv) {
    if (options.maxWidth && options.maxHeight) {
      filters.push(`scale_qsv=w='min(${options.maxWidth},iw)':h='min(${options.maxHeight},ih)'`);
    } else if (options.maxWidth) {
      filters.push(`scale_qsv=w='min(${options.maxWidth},iw)':h=-2`);
    } else if (options.maxHeight) {
      filters.push(`scale_qsv=w=-2:h='min(${options.maxHeight},ih)'`);
    }
  } else {
    if (options.maxWidth && options.maxHeight) {
      filters.push(
        `scale=w='min(${options.maxWidth},iw)':h='min(${options.maxHeight},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`
      );
    } else if (options.maxWidth) {
      filters.push(`scale=w='min(${options.maxWidth},iw)':h=-2`);
    } else if (options.maxHeight) {
      filters.push(`scale=w=-2:h='min(${options.maxHeight},ih)'`);
    }
    if (options.fps > 0) filters.push(`fps=${options.fps}`);
    if (options.hdrToSdr) {
      filters.push('colorspace=all=bt709:iall=bt2020:fast=1');
    }
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats'];
  if (canCuda) {
    args.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda');
  } else if (canQsv) {
    args.push('-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv');
  }
  if (ffmpegThreads > 0 && !encoder.gpu) args.push('-threads', String(ffmpegThreads));
  if (passLogFile) args.push('-passlogfile', passLogFile);
  args.push('-i', input);
  if (options.keepStreams) {
    args.push('-map', '0:v:0', '-map', '0:a?', '-map', '0:s?');
  } else {
    args.push('-map', '0:v:0', '-map', '0:a:0?');
  }
  if (filters.length) args.push('-vf', filters.join(','));

  args.push('-c:v', encoder.ffmpeg);
  if (encoder.vendor === 'nvenc') {
    args.push('-preset', NVENC_PRESET_MAP[options.preset] || 'p4');
    if (videoKbps != null) {
      args.push('-rc', 'vbr', '-b:v', `${videoKbps}k`, '-maxrate', `${Math.round(videoKbps * 1.5)}k`);
    } else {
      args.push('-rc', 'vbr', '-cq', String(options.crf), '-b:v', '0');
    }
  } else if (encoder.vendor === 'qsv') {
    args.push('-preset', options.preset);
    if (videoKbps != null) {
      args.push('-b:v', `${videoKbps}k`);
    } else {
      args.push('-global_quality', String(options.crf));
    }
  } else if (encoder.vendor === 'amf') {
    const q = options.preset === 'slow' || options.preset === 'slower' || options.preset === 'veryslow' ? 'quality' : options.preset === 'ultrafast' || options.preset === 'superfast' || options.preset === 'veryfast' ? 'speed' : 'balanced';
    args.push('-quality', q);
    if (videoKbps != null) {
      args.push('-rc', 'vbr_latency', '-b:v', `${videoKbps}k`);
    } else {
      args.push('-rc', 'cqp', '-qp_i', String(options.crf), '-qp_p', String(options.crf));
    }
  } else if (encoder.vendor === 'vt') {
    if (videoKbps != null) {
      args.push('-b:v', `${videoKbps}k`);
    } else {
      const vtQ = Math.max(10, Math.min(95, Math.round(100 - (options.crf / 51) * 85)));
      args.push('-q:v', String(vtQ));
    }
  } else {
    if (encoder.ffmpeg === 'libsvtav1') {
      args.push('-preset', String(AV1_PRESET_MAP[options.preset] == null ? 6 : AV1_PRESET_MAP[options.preset]));
      if (ffmpegThreads > 0) {
        args.push('-svtav1-params', `lp=${ffmpegThreads}`);
      }
    } else {
      args.push('-preset', options.preset);
    }
    if (videoKbps != null) {
      args.push('-b:v', `${videoKbps}k`);
      if (encoder.ffmpeg === 'libx264') {
        args.push('-maxrate', `${Math.round(videoKbps * 1.5)}k`, '-bufsize', `${Math.round(videoKbps * 2)}k`);
      }
    } else {
      args.push('-crf', String(options.crf));
    }
  }
  if (!canCuda && !canQsv) {
    args.push('-pix_fmt', 'yuv420p');
  }
  if (encoder.tag && options.container === 'mp4') args.push(...encoder.tag);

  if (pass === 1) {
    args.push('-pass', '1', '-an', '-f', 'null', '-');
  } else {
    if (pass === 2) args.push('-pass', '2');
    if (options.audio === 'none') args.push('-an');
    else if (options.audio === 'copy') args.push('-c:a', 'copy');
    else if (options.container === 'webm') args.push('-c:a', 'libopus', '-b:a', `${Number(options.audio) || 128}k`);
    else args.push('-c:a', 'aac', '-b:a', `${Number(options.audio) || 128}k`);

    if (options.keepStreams) {
      if (options.container === 'mkv') args.push('-c:s', 'copy');
      else if (options.container === 'mp4') args.push('-c:s', 'mov_text');
      else args.push('-sn');
    }
    if (options.container === 'mp4') args.push('-movflags', '+faststart');
    args.push(output);
  }
  return args;
}

/**
 * Encode a video file from `input` to `output` (temp path managed by caller).
 */
export async function compressVideo({ engines, options, encoder, input, output, job, onProgress, policy }) {
  const probe = await probeVideo(input, engines, job);
  if (job && job.cancelled) throw cancelledError();

  const target = options.targetMb > 0;
  let videoKbps = null;
  let twoPass = false;
  let passLogFile = null;

  if (target) {
    if (!probe.duration) {
      throw new Error('无法读取视频时长，不能按目标大小压缩');
    }
    const audioKbps = options.audio === 'none' ? 0 : Math.round(Number(options.audio) || 128);
    const totalKbps = (options.targetMb * 1024 * 1024 * 8) / 1000 / probe.duration;
    videoKbps = Math.max(100, Math.floor(totalKbps * 0.96 - audioKbps));
    twoPass = encoder.ffmpeg === 'libx264';
    if (twoPass && job) {
      passLogFile = path.join(
        path.dirname(output),
        `.ffw-pass-${job.id}-${crypto.randomBytes(3).toString('hex')}`
      );
    }
  }

  const cleanupPassLogs = async () => {
    if (!passLogFile) return;
    const dir = path.dirname(passLogFile);
    const prefix = path.basename(passLogFile);
    try {
      const entries = await fsp.readdir(dir);
      for (const name of entries) {
        if (name.startsWith(prefix)) {
          await fsp.rm(path.join(dir, name), { force: true }).catch(() => {});
        }
      }
    } catch {
      /* ignore */
    }
  };

  const runPass = async (pass, mapFrac, useFullGpu = false) => {
    const ffmpegThreads = policy && policy.ffmpegThreads > 0 ? policy.ffmpegThreads : 0;
    const args = buildArgs({ options, encoder, input, output, videoKbps, pass, passLogFile, ffmpegThreads, useFullGpu });
    let lastUs = 0;
    const onStdoutLine = (line) => {
      if (line.startsWith('out_time_us=')) {
        const v = Number(line.slice(12));
        if (Number.isFinite(v)) lastUs = v;
      } else if (line.startsWith('out_time_ms=')) {
        const v = Number(line.slice(12));
        if (Number.isFinite(v)) lastUs = v;
      } else if (line.startsWith('out_time=')) {
        const t = parseHms(line.slice(9));
        if (t != null) lastUs = t * 1e6;
      }
      if (line === 'progress=end') {
        if (onProgress) onProgress(mapFrac(1));
      } else if (line === 'progress=continue' && probe.duration > 0) {
        const ratio = Math.max(0, Math.min(1, lastUs / 1e6 / probe.duration));
        if (onProgress) onProgress(mapFrac(ratio));
      }
    };

    const r = await runProcess(engines.ffmpeg.path, args, {
      job,
      onStdoutLine,
      priority: policy && policy.priority,
    });
    if (r.killed || (job && job.cancelled)) throw cancelledError();
    if (r.code !== 0) {
      if (useFullGpu) {
        // Automatic fallback to rock-solid CPU decode + GPU encode
        await fsp.rm(output, { force: true }).catch(() => {});
        return await runPass(pass, mapFrac, false);
      }
      throw new Error(`ffmpeg 视频编码失败：${tailText(r.stderr || r.stdout) || `退出码 ${r.code}`}`);
    }
  };

  const wantFullGpu = !!(options.fullGpuPipeline && (encoder.vendor === 'nvenc' || encoder.vendor === 'qsv') && !options.hdrToSdr && !options.fps);

  try {
    if (twoPass) {
      await runPass(1, (f) => f * 0.5, false);
      if (job && job.cancelled) throw cancelledError();
      await runPass(2, (f) => 0.5 + f * 0.5, false);
    } else {
      await runPass(0, (f) => f, wantFullGpu);
    }
  } finally {
    await cleanupPassLogs();
  }

  const st = await statSafe(output);
  if (!st || !st.isFile() || st.size <= 0) {
    throw new Error('编码输出文件为空或不存在');
  }
  if (onProgress) onProgress(1);
  return { probe, size: st.size };
}
