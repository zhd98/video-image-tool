import os from 'node:os';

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

export function getEffectivePolicy(config, requestedConcurrency = 4, now = new Date()) {
  const perf = (config && config.performance) || {};
  const mode = ['auto', 'low', 'normal', 'high'].includes(perf.mode) ? perf.mode : 'auto';
  const nightStart = perf.nightStart || '23:00';
  const nightEnd = perf.nightEnd || '07:00';
  const night = isNightTime(nightStart, nightEnd, now);

  const dayConcurrency = Math.max(1, Math.min(16, Number(perf.dayConcurrency) || 1));
  const nightConcurrency = Math.max(1, Math.min(16, Number(perf.nightConcurrency) || 4));
  const dayThreads = Math.max(0, Math.min(64, Number(perf.dayThreads) ?? 2));
  const nightThreads = Math.max(0, Math.min(64, Number(perf.nightThreads) ?? 0));

  let activeProfile = mode;
  if (mode === 'auto') {
    activeProfile = night ? 'high' : 'low';
  }

  if (activeProfile === 'low') {
    return {
      mode,
      activeProfile: 'low',
      isNight: night,
      label: mode === 'auto' ? '自动（白天低打扰）' : '低占用后台模式',
      concurrencyLimit: Math.max(1, Math.min(requestedConcurrency || dayConcurrency, dayConcurrency)),
      ffmpegThreads: dayThreads,
      sharpConcurrency: dayThreads > 0 ? dayThreads : 1,
      priority: 'below_normal',
    };
  }

  if (activeProfile === 'high') {
    return {
      mode,
      activeProfile: 'high',
      isNight: night,
      label: mode === 'auto' ? '自动（夜间高强度）' : '高强度全速模式',
      concurrencyLimit: Math.max(1, Math.min(16, nightConcurrency)),
      ffmpegThreads: nightThreads,
      sharpConcurrency: nightThreads,
      priority: 'normal',
    };
  }

  return {
    mode,
    activeProfile: 'normal',
    isNight: night,
    label: '均衡模式（按任务设置）',
    concurrencyLimit: Math.max(1, Math.min(16, Number(requestedConcurrency) || 4)),
    ffmpegThreads: 0,
    sharpConcurrency: 0,
    priority: 'normal',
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
