import { h, clear, ICON_FOLDER } from './dom.js';
import { get, post } from './api.js';

function normPath(p) {
  return String(p || '')
    .trim()
    .replace(/[\\/]+$/, '')
    .toLowerCase();
}

export async function pickFolder({ initial = '', title = '选择文件夹' } = {}) {
  try {
    const res = await post('/api/fs/pick', { initial, title });
    if (res && res.ok && !res.fallback) {
      return res.cancelled ? null : res.path || null;
    }
  } catch {
    /* fall back to web modal */
  }
  return pickFolderModal({ initial, title });
}

export async function pickFiles({ initial = '', title = '选择文件', multiple = true, filter = 'all' } = {}) {
  const res = await post('/api/fs/pick-files', { initial, title, multiple, filter });
  if (!res || !res.ok || res.cancelled) return [];
  return Array.isArray(res.paths) ? res.paths : [];
}

function pickFolderModal({ initial = '', title = '选择文件夹' } = {}) {
  return new Promise((resolve) => {
    let data = null;
    let closed = false;

    const pathInput = h('input', {
      type: 'text',
      class: 'input',
      placeholder: '输入路径后按回车或点击“转到”',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const goBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => load(pathInput.value) }, '转到');
    const upBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onClick: () => {
          if (data && data.parent) load(data.parent);
        },
      },
      '上级'
    );
    const quick = h('div', { class: 'fp-quick' });
    const msg = h('div', { class: 'fp-msg' });
    const list = h('div', { class: 'fp-list' });
    const curText = h('div', { class: 'fp-current' });
    const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => close(null) }, '取消');
    const chooseBtn = h('button', { type: 'button', class: 'btn', onClick: () => choose() }, '选择此文件夹');

    pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        load(pathInput.value);
      }
    });

    const overlay = h('div', { class: 'modal-overlay' });
    const modal = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h(
        'div',
        { class: 'modal-head' },
        h('h3', null, title),
        h('button', { type: 'button', class: 'modal-close', 'aria-label': '关闭', onClick: () => close(null) }, '×')
      ),
      h('div', { class: 'modal-body' }, h('div', { class: 'fp-pathbar' }, pathInput, goBtn, upBtn), quick, msg, list),
      h('div', { class: 'modal-foot' }, curText, h('div', { class: 'btn-row' }, cancelBtn, chooseBtn))
    );
    overlay.append(modal);
    document.body.append(overlay);
    pathInput.focus();

    function close(result) {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(result || null);
    }

    function onKey(e) {
      if (e.key === 'Escape') close(null);
    }
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close(null);
    });

    function renderQuick() {
      clear(quick);
      if (data && data.home) {
        quick.append(h('button', { type: 'button', onClick: () => load(data.home) }, '主目录'));
      }
      for (const r of (data && data.roots) || []) {
        quick.append(h('button', { type: 'button', onClick: () => load(r.path) }, r.name));
      }
    }

    function renderList() {
      clear(list);
      msg.textContent = data.error || '';
      if (!data.dirs || !data.dirs.length) {
        list.append(h('div', { class: 'fp-empty' }, '没有可进入的子文件夹，可直接点击“选择此文件夹”'));
        return;
      }
      for (const d of data.dirs) {
        const btn = h(
          'button',
          { type: 'button', class: 'fp-entry', title: d.path, onClick: () => load(d.path) },
          h('span', { html: ICON_FOLDER }),
          d.name
        );
        list.append(btn);
      }
    }

    async function load(p) {
      clear(list);
      list.append(h('div', { class: 'fp-empty' }, '加载中…'));
      msg.textContent = '';
      let res;
      try {
        res = await get(`/api/fs/list?path=${encodeURIComponent(p || '')}`);
      } catch (err) {
        msg.textContent = err.message || String(err);
        clear(list);
        data = null;
        return;
      }
      if (closed) return;
      data = res;
      pathInput.value = data.path || '';
      curText.textContent = data.path || '';
      curText.title = data.path || '';
      upBtn.disabled = !data.parent;
      renderQuick();
      renderList();
    }

    async function choose() {
      const target = pathInput.value.trim();
      if (data && !data.fallback && normPath(target) === normPath(data.path)) {
        close(data.path);
        return;
      }
      await load(target);
      if (data && !data.fallback) close(data.path);
    }

    load(initial || '');
  });
}
