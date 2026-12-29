import { get } from './api.js';

export const store = {
  status: null,
  jobs: [],
};

let sse = null;
const listeners = new Set();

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
      notify({ type: 'jobs' });
      return;
    }
    if (data.type === 'job' && data.job) {
      const i = store.jobs.findIndex((j) => j.id === data.job.id);
      if (i >= 0) store.jobs[i] = { ...store.jobs[i], ...data.job };
      else store.jobs.unshift(data.job);
      store.jobs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      notify({ type: 'job', job: data.job });
      return;
    }
    if (data.type === 'item') {
      notify({ type: 'item', jobId: data.jobId, item: data.item });
    }
  };
  sse.onerror = () => {
    /* EventSource reconnects automatically */
  };
}
