import { h, clear } from './dom.js';
import { get } from './api.js';
import { initStore, store, onUpdate } from './store.js';
import { viewImages } from './views/images.js';
import { viewVideos } from './views/videos.js';
import { viewAudio } from './views/audio.js';
import { viewDocs } from './views/docs.js';
import { viewTools } from './views/tools.js';
import { viewAudit } from './views/audit.js';
import { viewRename } from './views/rename.js';
import { viewEngines } from './views/engines.js';
import { viewJobs } from './views/jobs.js';

const viewEl = document.getElementById('view');
const chipsEl = document.getElementById('engine-chips');
const controlsEl = document.getElementById('topbar-controls');
const footerEl = document.getElementById('footer-info');
const navEl = document.getElementById('topnav');

const DEFAULT_FONT_STACK =
  '"Segoe UI Variable Text", "HarmonyOS Sans SC", "MiSans", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';

function applyTheme(mode) {
  const m = mode === 'light' || mode === 'dark' ? mode : 'auto';
  try {
    localStorage.setItem('ffw:theme', m);
  } catch {
    /* ignore */
  }
  if (m === 'auto') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = m;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const isDark = m === 'dark' || (m === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    meta.setAttribute('content', isDark ? '#0a1120' : '#2563eb');
  }
}

function applyFont(fontName) {
  const clean = String(fontName || '').replace(/["\\;]/g, '').trim();
  try {
    if (clean) localStorage.setItem('ffw:font', clean);
    else localStorage.removeItem('ffw:font');
  } catch {
    /* ignore */
  }
  if (clean) {
    document.documentElement.style.setProperty('--sans', `"${clean}", ${DEFAULT_FONT_STACK}`);
  } else {
    document.documentElement.style.setProperty('--sans', DEFAULT_FONT_STACK);
  }
}

let cachedFonts = null;
let fontBtnEl = null;

function getSavedFont() {
  try {
    return localStorage.getItem('ffw:font') || '';
  } catch {
    return '';
  }
}

function updateFontBtnLabel() {
  if (!fontBtnEl) return;
  const cur = getSavedFont();
  fontBtnEl.textContent = cur ? `Aa ${cur}` : 'Aa 字体';
  fontBtnEl.title = cur ? `当前字体：${cur}（点击更换系统字体）` : '点击选择系统已安装字体（改善 Windows 显示效果）';
}

async function openFontPickerModal() {
  const overlay = h('div', { class: 'modal-overlay' });
  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });

  const searchInput = h('input', {
    type: 'text',
    class: 'input',
    placeholder: '搜索系统已安装字体（例如：HarmonyOS、MiSans、Noto、LXGW、YaHei）',
    autocomplete: 'off',
  });
  const listEl = h('div', { class: 'font-modal-list' });
  const statusEl = h('div', { class: 'note-line' }, '正在读取本机已安装字体…');

  const modal = h(
    'div',
    { class: 'modal', style: 'max-width:760px;width:92vw', role: 'dialog', 'aria-modal': 'true', 'aria-label': '选择页面字体' },
    h(
      'div',
      { class: 'modal-head' },
      h('h3', null, '选择系统字体（即时预览与生效）'),
      h('button', { type: 'button', class: 'modal-close', onClick: close }, '×')
    ),
    h('div', { class: 'modal-body' }, searchInput, statusEl, listEl),
    h(
      'div',
      { class: 'modal-foot' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onClick: () => {
            applyFont('');
            updateFontBtnLabel();
            renderList();
          },
        },
        '恢复系统优化默认'
      ),
      h('button', { type: 'button', class: 'btn', onClick: close }, '完成')
    )
  );
  overlay.append(modal);
  document.body.append(overlay);
  searchInput.focus();

  const renderList = () => {
    clear(listEl);
    const q = searchInput.value.trim().toLowerCase();
    const current = getSavedFont();

    if (!cachedFonts) {
      return;
    }

    const makeCard = (fontName) => {
      const active = current === fontName;
      return h(
        'button',
        {
          type: 'button',
          class: `font-item ${active ? 'active' : ''}`,
          onClick: () => {
            applyFont(fontName);
            updateFontBtnLabel();
            renderList();
          },
        },
        h('span', { class: 'font-item-name', style: `font-family:"${fontName}",sans-serif` }, fontName),
        h('span', { class: 'font-item-sample', style: `font-family:"${fontName}",sans-serif` }, 'FFmpeg 管理台 123456 压缩归档')
      );
    };

    const rec = (cachedFonts.recommended || []).filter((f) => !q || f.toLowerCase().includes(q));
    const others = (cachedFonts.others || []).filter((f) => !q || f.toLowerCase().includes(q));

    if (!rec.length && !others.length) {
      listEl.append(h('div', { class: 'note-line', style: 'grid-column:1/-1' }, '没有匹配的字体'));
      return;
    }

    if (rec.length) {
      listEl.append(h('div', { class: 'font-group-title' }, `推荐清晰中文字体（本机已安装 ${rec.length} 个）`));
      for (const f of rec) listEl.append(makeCard(f));
    }
    if (others.length) {
      listEl.append(h('div', { class: 'font-group-title' }, `其他系统已安装字体（${others.length} 个）`));
      for (const f of others) listEl.append(makeCard(f));
    }
  };

  searchInput.addEventListener('input', renderList);

  if (!cachedFonts) {
    try {
      cachedFonts = await get('/api/system/fonts');
      statusEl.textContent = `已扫描到本机 ${(cachedFonts.all || []).length} 个已安装字体，点击任意字体立即切换`;
      renderList();
    } catch (err) {
      statusEl.textContent = `读取系统字体失败：${err.message || err}（请确认已重启最新后端服务）`;
    }
  } else {
    statusEl.textContent = `已扫描到本机 ${(cachedFonts.all || []).length} 个已安装字体，点击任意字体立即切换`;
    renderList();
  }
}

function renderTopbarControls() {
  if (!controlsEl) return;
  clear(controlsEl);

  const curTheme = (() => {
    try {
      const v = localStorage.getItem('ffw:theme');
      return v === 'light' || v === 'dark' ? v : 'auto';
    } catch {
      return 'auto';
    }
  })();

  const themeSeg = h('div', { class: 'theme-seg', title: '切换界面外观（跟随系统 / 浅色 / 深色）' });
  const syncThemeBtns = (activeMode) => {
    for (const btn of themeSeg.querySelectorAll('button')) {
      btn.classList.toggle('active', btn.dataset.mode === activeMode);
    }
  };
  for (const [mode, label] of [
    ['auto', '自动'],
    ['light', '浅色'],
    ['dark', '深色'],
  ]) {
    themeSeg.append(
      h(
        'button',
        {
          type: 'button',
          dataset: { mode },
          class: curTheme === mode ? 'active' : '',
          onClick: () => {
            applyTheme(mode);
            syncThemeBtns(mode);
          },
        },
        label
      )
    );
  }

  const refreshBtn = h(
    'button',
    {
      type: 'button',
      class: 'font-picker-btn',
      title: '强制清缓存并刷新页面（更新前端界面与后端状态，无需关掉重开窗口）',
      onClick: async () => {
        refreshBtn.disabled = true;
        refreshBtn.textContent = '刷新中…';
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.update().catch(() => {})));
          }
        } catch {
          /* ignore */
        }
        location.reload();
      },
    },
    '↻ 刷新'
  );

  fontBtnEl = h(
    'button',
    {
      type: 'button',
      class: 'font-picker-btn',
      onClick: () => openFontPickerModal(),
    },
    'Aa 字体'
  );
  updateFontBtnLabel();

  controlsEl.append(refreshBtn, fontBtnEl, themeSeg);
}

const TITLES = {
  images: '图片压缩',
  videos: '视频压缩',
  audio: '音频压缩',
  docs: '文档瘦身',
  tools: '媒体工具',
  audit: '空间体检与查重',
  rename: '批量重命名与归档',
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
  for (const key of ['cjpegli', 'cjxl', 'avifenc', 'oxipng', 'gs']) {
    const eng = engines[key];
    if (!eng || !eng.available) continue;
    chipsEl.append(
      h(
        'button',
        {
          type: 'button',
          class: 'engine-chip on',
          title: `${eng.version || ''}${eng.path ? '\n' + eng.path : ''}`.trim(),
          onClick: () => {
            location.hash = '#/engines';
          },
        },
        h('span', { class: 'dot' }),
        key
      )
    );
  }

  const active = store.jobs.filter((j) => j.status === 'running' || j.status === 'queued' || j.status === 'paused').length;
  const jobsLink = navEl.querySelector('a[data-route="jobs"]');
  if (jobsLink) {
    const old = jobsLink.querySelector('.nav-badge');
    if (old) old.remove();
    if (active > 0) jobsLink.append(h('span', { class: 'nav-badge' }, String(active)));
  }

  const platform = PLATFORM_LABEL[store.status.platform] || store.status.platform;
  const cores = store.status.hardware && store.status.hardware.cpuThreads ? ` · ${store.status.hardware.cpuThreads} 核` : '';
  const perfLabel = store.status.performanceState && store.status.performanceState.label
    ? ` · ${store.status.performanceState.label}`
    : '';
  footerEl.textContent = `FFmpeg 管理台 v${store.status.version} · ${platform}${cores} · Node ${store.status.node}${perfLabel} · 仅监听本机 127.0.0.1`;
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
  const valid = ['images', 'videos', 'audio', 'docs', 'tools', 'audit', 'rename', 'engines', 'jobs'];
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
    else if (section === 'audio') cleanup = viewAudio(viewEl);
    else if (section === 'docs') cleanup = viewDocs(viewEl);
    else if (section === 'tools') cleanup = viewTools(viewEl);
    else if (section === 'audit') cleanup = viewAudit(viewEl);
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

  renderTopbarControls();
  onUpdate(() => renderHeader());
  window.addEventListener('hashchange', renderRoute);
  if (!location.hash) history.replaceState(null, '', '#/images');
  renderRoute();
  registerServiceWorker();
}

boot();
