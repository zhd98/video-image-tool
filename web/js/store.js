import { get } from './api.js';

export const store = {
  status: null,
  jobs: [],
};

let sse = null;
let wakeLock = null;
const listeners = new Set();

export function hasActiveJobs() {
  return store.jobs.some((j) => j.status === 'running' || j.status === 'queued' || j.status === 'paused');
}

async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const active = hasActiveJobs();
  try {
    if (active && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } else if (!active && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* ignore wake lock denial */
  }
}

export async function requestNotifyPermission() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

function maybeNotifyJobFinish(prev, next) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!prev || prev.status === next.status) return;
  if (next.status !== 'done' && next.status !== 'failed') return;
  try {
    const title = next.status === 'done' ? 'FFmpeg 管理台：任务完成' : 'FFmpeg 管理台：任务失败';
    const body = `${next.title || next.folder} · 成功 ${next.succeeded || 0}/${next.total || 0}${next.failed ? `，失败 ${next.failed}` : ''}`;
    new Notification(title, { body, icon: '/icons/icon-192.png' });
  } catch {
    /* ignore */
  }
}

export function onUpdate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(detail) {
  for (const fn of [...listeners]) {
    try {
      fn(detail);
    } catch (err) {
      console.error(err);
    }
  }
}

export function setStatus(status) {
  store.status = status;
  notify({ type: 'status' });
}

export async function refreshStatus() {
  const status = await get('/api/status');
  setStatus(status);
  return status;
}

export async function initStore() {
  const [status, jobsRes] = await Promise.all([get('/api/status'), get('/api/jobs')]);
  store.status = status;
  store.jobs = jobsRes.jobs || [];
  connectSse();
  return store;
}

export function findBackend(id) {
  if (!store.status) return null;
  return (store.status.imageBackends || []).find((b) => b.id === id) || null;
}

function connectSse() {
  if (sse) return;
  sse = new EventSource('/api/events');
  sse.onmessage = (ev) => {
    let data;
    try {
      data = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (data.type === 'jobs') {
      store.jobs = Array.isArray(data.jobs) ? data.jobs : [];
      syncWakeLock();
      notify({ type: 'jobs' });
      return;
    }
    if (data.type === 'job' && data.job) {
      const i = store.jobs.findIndex((j) => j.id === data.job.id);
      const prev = i >= 0 ? store.jobs[i] : null;
      if (i >= 0) store.jobs[i] = { ...store.jobs[i], ...data.job };
      else store.jobs.unshift(data.job);
      store.jobs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      maybeNotifyJobFinish(prev, data.job);
      syncWakeLock();
      notify({ type: 'job', job: data.job });
      return;
    }
    if (data.type === 'item') {
      notify({ type: 'item', jobId: data.jobId, item: data.item });
      return;
    }
    if (data.type === 'items' && Array.isArray(data.items)) {
      for (const item of data.items) {
        notify({ type: 'item', jobId: data.jobId, item });
      }
    }
  };
  sse.onerror = () => {
    /* EventSource reconnects automatically */
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncWakeLock();
  });

  window.addEventListener('beforeunload', (e) => {
    if (hasActiveJobs()) {
      e.preventDefault();
      e.returnValue = '仍有压缩任务正在运行，关闭窗口将中止后台任务。确定要退出吗？';
    }
  });

  window.addEventListener('pagehide', () => {
    try {
      if (wakeLock) wakeLock.release().catch(() => {});
      wakeLock = null;
      if (sse) sse.close();
      sse = null;
    } catch {
      /* ignore */
    }
    if (navigator.sendBeacon) {
      try {
        navigator.sendBeacon('/api/lifecycle/closing', '{}');
      } catch {
        /* ignore */
      }
    }
  });
}
