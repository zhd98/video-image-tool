import os from 'node:os';

export function getCpuThreads() {
  if (typeof os.availableParallelism === 'function') {
    const n = os.availableParallelism();
    if (Number.isFinite(n) && n > 0) return n;
  }
  const list = os.cpus();
  return Array.isArray(list) && list.length > 0 ? list.length : 4;
}

export function getHardwareInfo() {
  const cpus = os.cpus() || [];
  const cpuThreads = getCpuThreads();
  const cpuModel = cpus[0] && cpus[0].model ? String(cpus[0].model).trim() : '';
  const totalMemGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const uvThreadpoolSize = Number(process.env.UV_THREADPOOL_SIZE) || 4;
  return {
    cpuThreads,
    cpuModel,
    totalMemGb,
    uvThreadpoolSize,
    maxRecommendedConcurrency: Math.max(16, Math.min(128, cpuThreads * 2)),
  };
}

function parseHhMm(str, fallbackMinutes) {
  const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

export function isNightTime(nightStart = '23:00', nightEnd = '07:00', now = new Date()) {
  const start = parseHhMm(nightStart, 23 * 60);
  const end = parseHhMm(nightEnd, 7 * 60);
  const cur = now.getHours() * 60 + now.getMinutes();
  if (start === end) return false;
  if (start < end) {
    return cur >= start && cur < end;
  }
  return cur >= start || cur < end;
}

const MULTI_THREAD_IMAGE_BACKENDS = new Set(['oxipng', 'cjxl', 'avifenc', 'magick', 'ffmpeg']);

function computeAutoConcurrency(targetCores, taskType, backendId, isGpu, activeProfile) {
  if (taskType === 'video') {
    if (isGpu) {
      return activeProfile === 'low' ? 1 : Math.max(1, Math.min(3, Math.floor(targetCores / 4) || 1));
    }
    // CPU video encoders (x264/x265/svt-av1) scale best around 6-8 threads per process.
    // On 16-64 core CPUs, running multiple concurrent videos x 6-8 threads achieves 2.5-3.5x higher throughput.
    if (activeProfile === 'low') return 1;
    return Math.max(1, Math.min(8, Math.floor(targetCores / 6) || 1));
  }

  if (taskType === 'doc') {
    return Math.max(1, Math.min(8, Math.ceil(targetCores / 4)));
  }

  if (taskType === 'audio') {
    return Math.max(1, Math.min(64, targetCores));
  }

  // Image tasks: file-level parallelism is the primary scaling axis on many-core CPUs.
  if (backendId && MULTI_THREAD_IMAGE_BACKENDS.has(backendId)) {
    return Math.max(1, Math.min(32, Math.ceil(targetCores / 2)));
  }
  return Math.max(1, Math.min(64, targetCores));
}

/**
 * Compute effective multi-core execution policy for a task.
 * @param {object} config
 * @param {number|object} [ctx] requestedConcurrency (number) or { requestedConcurrency, taskType, backendId, isGpu }
 * @param {Date} [now]
 */
export function getEffectivePolicy(config, ctx = {}, now = new Date()) {
  const perf = (config && config.performance) || {};
  const mode = ['auto', 'low', 'normal', 'high'].includes(perf.mode) ? perf.mode : 'auto';
  const nightStart = perf.nightStart || '23:00';
  const nightEnd = perf.nightEnd || '07:00';
  const night = isNightTime(nightStart, nightEnd, now);
  const cpuThreads = getCpuThreads();

  const opts =
    typeof ctx === 'number'
      ? { requestedConcurrency: ctx, taskType: 'image', backendId: 'sharp', isGpu: false }
      : {
          requestedConcurrency: Number(ctx && ctx.requestedConcurrency) || 0,
          taskType: (ctx && ctx.taskType) || 'image',
          backendId: (ctx && ctx.backendId) || '',
          isGpu: !!(ctx && ctx.isGpu),
        };

  const dayCpuPct = Math.max(10, Math.min(100, Number(perf.dayCpuPct) || 25));
  const nightCpuPct = Math.max(10, Math.min(100, Number(perf.nightCpuPct) || 100));
  const manualDayConc = Math.max(0, Math.min(128, Math.round(Number(perf.dayConcurrency) || 0)));
  const manualNightConc = Math.max(0, Math.min(128, Math.round(Number(perf.nightConcurrency) || 0)));
  const manualDayThreads = Math.max(0, Math.min(128, Math.round(Number(perf.dayThreads) || 0)));
  const manualNightThreads = Math.max(0, Math.min(128, Math.round(Number(perf.nightThreads) || 0)));

  let activeProfile = mode;
  if (mode === 'auto') {
    activeProfile = night ? 'high' : 'low';
  }

  let targetCores;
  let concurrencyLimit;
  let threadsPerWorker;
  let priority;
  let label;

  if (activeProfile === 'low') {
    targetCores = Math.max(1, Math.floor((cpuThreads * dayCpuPct) / 100));
    const autoConc = computeAutoConcurrency(targetCores, opts.taskType, opts.backendId, opts.isGpu, 'low');
    concurrencyLimit = manualDayConc > 0 ? manualDayConc : autoConc;
    if (opts.requestedConcurrency > 0 && manualDayConc === 0) {
      concurrencyLimit = Math.max(1, Math.min(opts.requestedConcurrency, concurrencyLimit));
    }
    threadsPerWorker = manualDayThreads > 0 ? manualDayThreads : Math.max(1, Math.floor(targetCores / concurrencyLimit));
    priority = 'below_normal';
    label = mode === 'auto' ? `自动（白天低打扰 · ${dayCpuPct}% 核心）` : `低占用后台模式（${dayCpuPct}% 核心）`;
  } else if (activeProfile === 'high') {
    targetCores = Math.max(1, Math.round((cpuThreads * nightCpuPct) / 100));
    const autoConc = computeAutoConcurrency(targetCores, opts.taskType, opts.backendId, opts.isGpu, 'high');
    concurrencyLimit = manualNightConc > 0 ? manualNightConc : autoConc;
    threadsPerWorker = manualNightThreads > 0 ? manualNightThreads : Math.max(1, Math.floor(targetCores / concurrencyLimit));
    priority = 'normal';
    label = mode === 'auto' ? `自动（夜间高强度 · ${nightCpuPct}% 核心）` : `高强度全速模式（${nightCpuPct}% 核心）`;
  } else {
    targetCores = Math.max(1, Math.round(cpuThreads * 0.75));
    const autoConc = computeAutoConcurrency(targetCores, opts.taskType, opts.backendId, opts.isGpu, 'normal');
    concurrencyLimit = opts.requestedConcurrency > 0 ? Math.min(128, opts.requestedConcurrency) : autoConc;
    threadsPerWorker = Math.max(1, Math.floor(targetCores / concurrencyLimit));
    priority = 'normal';
    label = '均衡模式（按任务/核心自动配比）';
  }

  // Libvips best practice: avoid thread oversubscription (workers x sharpThreads <= targetCores).
  // When running >= 4 images concurrently, 1 libvips thread per image gives peak throughput & lowest RAM.
  const sharpConcurrency =
    concurrencyLimit >= 4
      ? 1
      : Math.max(1, Math.min(4, threadsPerWorker));

  return {
    mode,
    activeProfile,
    isNight: night,
    cpuThreads,
    targetCores,
    label,
    concurrencyLimit: Math.max(1, Math.min(128, concurrencyLimit)),
    threadsPerWorker: Math.max(1, Math.min(64, threadsPerWorker)),
    ffmpegThreads: Math.max(1, Math.min(64, threadsPerWorker)),
    sharpConcurrency,
    priority,
  };
}

export function applyProcessPriority(pid, priority) {
  if (!pid || !os.constants || !os.constants.priority) return;
  try {
    const level =
      priority === 'below_normal'
        ? os.constants.priority.PRIORITY_BELOW_NORMAL
        : os.constants.priority.PRIORITY_NORMAL;
    os.setPriority(pid, level);
  } catch {
    /* ignore permission or platform limitations */
  }
}
