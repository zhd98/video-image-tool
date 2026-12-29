import { h, clear } from './dom.js';
import { initStore, store, onUpdate } from './store.js';
import { viewImages } from './views/images.js';
import { viewVideos } from './views/videos.js';
import { viewRename } from './views/rename.js';
import { viewEngines } from './views/engines.js';
import { viewJobs } from './views/jobs.js';

const viewEl = document.getElementById('view');
const chipsEl = document.getElementById('engine-chips');
const footerEl = document.getElementById('footer-info');
const navEl = document.getElementById('topnav');

const TITLES = {
  images: '图片压缩',
  videos: '视频压缩',
  rename: '批量重命名',
  engines: '引擎与设置',
  jobs: '任务',
};

const PLATFORM_LABEL = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

let cleanup = null;

function renderHeader() {
  if (!store.status) return;
  const engines = store.status.engines || {};
  clear(chipsEl);
  for (const key of ['sharp', 'ffmpeg', 'magick', 'cwebp', 'pngquant']) {
    const eng = engines[key];
    if (!eng) continue;
    const label = key === 'sharp' ? 'sharp' : eng.name || key;
    const title = eng.available
      ? `${eng.version || ''}${eng.path ? '\n' + eng.path : ''}`.trim()
      : eng.error || '未检测到';
    chipsEl.append(
      h(
        'button',
        {
          type: 'button',
          class: `engine-chip ${eng.available ? 'on' : ''}`,
          title,
          onClick: () => {
            location.hash = '#/engines';
          },
        },
        h('span', { class: 'dot' }),
        label
      )
    );
  }

  const active = store.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  const jobsLink = navEl.querySelector('a[data-route="jobs"]');
  if (jobsLink) {
    const old = jobsLink.querySelector('.nav-badge');
    if (old) old.remove();
    if (active > 0) jobsLink.append(h('span', { class: 'nav-badge' }, String(active)));
  }

  const platform = PLATFORM_LABEL[store.status.platform] || store.status.platform;
  footerEl.textContent = `FFmpeg 管理台 v${store.status.version} · ${platform} · Node ${store.status.node} · 服务 ${location.origin} · 仅监听本机 127.0.0.1`;
}

function parseRoute() {
  const hash = location.hash || '#/images';
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const section = parts[0] || 'images';
  const param = parts[1] ? decodeURIComponent(parts[1]) : null;
  return { section, param };
}

function renderRoute() {
  if (!store.status) return;
  const { section, param } = parseRoute();
  const valid = ['images', 'videos', 'rename', 'engines', 'jobs'];
  if (!valid.includes(section)) {
    location.hash = '#/images';
    return;
  }

  if (cleanup) {
    try {
      cleanup();
    } catch {
      /* ignore */
    }
    cleanup = null;
  }

  clear(viewEl);
  for (const a of navEl.querySelectorAll('a[data-route]')) {
    a.classList.toggle('active', a.dataset.route === section);
  }
  document.title = `${TITLES[section] || ''} · FFmpeg 管理台`;

  try {
    if (section === 'images') cleanup = viewImages(viewEl);
    else if (section === 'videos') cleanup = viewVideos(viewEl);
    else if (section === 'rename') cleanup = viewRename(viewEl);
    else if (section === 'engines') cleanup = viewEngines(viewEl);
    else if (section === 'jobs') cleanup = viewJobs(viewEl, param);
  } catch (err) {
    console.error(err);
    viewEl.append(h('div', { class: 'banner error' }, `页面渲染失败：${err.message || err}`));
  }

  renderHeader();
  window.scrollTo({ top: 0 });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {
    /* PWA 离线壳注册失败不影响使用 */
  });
}

async function boot() {
  try {
    await initStore();
  } catch (err) {
    clear(viewEl);
    viewEl.append(
      h(
        'section',
        { class: 'card' },
        h('h1', null, '无法连接本地服务'),
        h('p', { class: 'note-line' }, err.message || String(err)),
        h(
          'button',
          { type: 'button', class: 'btn', onClick: () => location.reload() },
          '重试'
        )
      )
    );
    return;
  }

  onUpdate(() => renderHeader());
  window.addEventListener('hashchange', renderRoute);
  if (!location.hash) history.replaceState(null, '', '#/images');
  renderRoute();
  registerServiceWorker();
}

boot();
