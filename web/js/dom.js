export function h(tag, props = null, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      applyProp(el, k, v);
    }
  }
  appendChildren(el, children);
  return el;
}

function applyProp(el, k, v) {
  if (k === 'class') {
    el.className = v;
  } else if (k === 'text') {
    el.textContent = v == null ? '' : String(v);
  } else if (k === 'html') {
    el.innerHTML = v;
  } else if (k === 'dataset') {
    Object.assign(el.dataset, v);
  } else if (k === 'style') {
    if (typeof v === 'string') el.style.cssText = v;
    else Object.assign(el.style, v);
  } else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden' || k === 'required' || k === 'readOnly') {
    el[k] = !!v;
  } else if (k === 'value') {
    el.value = v == null ? '' : String(v);
  } else if (/^on[A-Z]/.test(k) && typeof v === 'function') {
    el.addEventListener(k.slice(2).toLowerCase(), v);
  } else {
    el.setAttribute(k, v === true ? '' : String(v));
  }
}

export function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export async function withBusy(button, fn) {
  if (!button || button.disabled) return;
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span>';
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

export const ICON_FOLDER =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

export function fmtBytes(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  if (num < 1024) return `${num} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = num;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

export function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  if (total < 60) return `${total} 秒`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m} 分 ${s} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 时 ${m % 60} 分`;
}

export function pctText(p) {
  const n = Math.max(0, Math.min(1, Number(p) || 0));
  return `${Math.round(n * 100)}%`;
}

export function savedInfo(before, after) {
  if (!before || after == null) return { text: '—', cls: '' };
  const p = Math.round((1 - after / before) * 100);
  if (p === 0) return { text: '0%', cls: '' };
  if (p > 0) return { text: `省 ${p}%`, cls: 'saved-pos' };
  return { text: `增 ${Math.abs(p)}%`, cls: 'saved-neg' };
}

export function savedEl(before, after) {
  const info = savedInfo(before, after);
  return h('span', { class: info.cls }, info.text);
}

const STATUS_LABELS = {
  queued: '排队中',
  running: '处理中',
  paused: '已暂停',
  done: '已完成',
  skipped: '已跳过',
  failed: '失败',
  cancelled: '已取消',
  pending: '待处理',
  ok: '将重命名',
  unchanged: '不变',
  conflict: '冲突',
  error: '错误',
};

export function statusLabel(s) {
  return STATUS_LABELS[s] || s || '';
}

export function statusBadge(status) {
  let cls = 'muted';
  if (['done', 'ok'].includes(status)) cls = 'ok';
  else if (status === 'running') cls = 'accent';
  else if (status === 'paused' || status === 'skipped' || status === 'warn') cls = 'warn';
  else if (status === 'queued' || status === 'pending' || status === 'unchanged') cls = 'muted';
  else if (status === 'failed' || status === 'error' || status === 'conflict') cls = 'danger';
  return h('span', { class: `badge ${cls}` }, statusLabel(status));
}

export function toast(message, kind = 'ok', ms = 3800) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const node = h('div', { class: `toast toast-${kind}` }, String(message));
  root.append(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 260);
  }, ms);
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
