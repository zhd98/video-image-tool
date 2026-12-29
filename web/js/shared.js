import { h, clear, fmtBytes, toast } from './dom.js';
import { pickFolder } from './folders.js';
import { store } from './store.js';

export function loadSaved(key, defaults) {
  try {
    const raw = JSON.parse(localStorage.getItem(`ffw:${key}`) || 'null');
    if (raw && typeof raw === 'object') return { ...defaults, ...raw };
  } catch {
    /* ignore */
  }
  return { ...defaults };
}

export function saveState(key, state) {
  try {
    localStorage.setItem(`ffw:${key}`, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

const RECENT_KEY = 'ffw:recentFolders';
let datalistEl = null;

export function recentFolders() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function refreshRecentDatalist() {
  if (!datalistEl || !document.body.contains(datalistEl)) {
    datalistEl = document.createElement('datalist');
    datalistEl.id = 'recent-folders';
    document.body.append(datalistEl);
  }
  clear(datalistEl);
  for (const p of recentFolders()) {
    const opt = document.createElement('option');
    opt.value = p;
    datalistEl.append(opt);
  }
}

export function rememberFolder(p) {
  const value = String(p || '').trim();
  if (!value) return;
  const list = recentFolders().filter((x) => x !== value);
  list.unshift(value);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* ignore */
  }
  refreshRecentDatalist();
}

export function field(label, control, hint, cls = '') {
  let hintNode = null;
  if (hint) hintNode = hint instanceof Node ? hint : h('div', { class: 'field-hint' }, hint);
  return h(
    'div',
    { class: `field ${cls}` },
    label ? h('div', { class: 'field-label' }, label) : null,
    control,
    hintNode
  );
}

export function textInput({ value = '', placeholder = '', onInput, onEnter, disabled = false, cls = '', mono = false }) {
  const input = h('input', {
    type: 'text',
    class: `input ${mono ? 'mono-input' : ''} ${cls}`,
    placeholder,
    disabled,
    autocomplete: 'off',
    spellcheck: 'false',
    onInput: (e) => onInput && onInput(e.target.value, e),
  });
  input.value = value == null ? '' : String(value);
  if (onEnter) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onEnter(input.value);
      }
    });
  }
  return input;
}

export function numberInput({ value = 0, min = -Infinity, max = Infinity, step = 1, onInput, disabled = false, cls = '' }) {
  const input = h('input', {
    type: 'number',
    class: `input ${cls}`,
    step: String(step),
    disabled,
    onInput: (e) => {
      if (!onInput) return;
      if (e.target.value === '') {
        onInput('');
        return;
      }
      const num = Number(e.target.value);
      if (Number.isFinite(num)) onInput(num);
    },
  });
  if (Number.isFinite(min)) input.min = String(min);
  if (Number.isFinite(max)) input.max = String(max);
  input.value = value == null ? '' : String(value);
  return input;
}

export function checkbox({ label, checked = false, onChange, disabled = false, title = '' }) {
  const input = h('input', {
    type: 'checkbox',
    checked: !!checked,
    disabled: !!disabled,
    onChange: (e) => onChange && onChange(e.target.checked),
  });
  const el = h('label', { class: `check ${disabled ? 'disabled' : ''}`, title }, input, h('span', null, label));
  return {
    el,
    input,
    setDisabled(d) {
      input.disabled = !!d;
      el.classList.toggle('disabled', !!d);
    },
  };
}

function fillSelect(sel, options, value) {
  clear(sel);
  let matched = false;
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = String(o.value);
    opt.textContent = o.label;
    if (o.disabled) opt.disabled = true;
    if (String(o.value) === String(value)) {
      opt.selected = true;
      matched = true;
    }
    sel.append(opt);
  }
  if (!matched && options.length) {
    const firstEnabled = options.find((o) => !o.disabled) || options[0];
    sel.value = String(firstEnabled.value);
  }
}

export function select({ value, options, onChange, disabled = false }) {
  const sel = h('select', {
    class: 'input select',
    disabled: !!disabled,
    onChange: (e) => onChange && onChange(e.target.value),
  });
  fillSelect(sel, options, value);
  return {
    el: sel,
    select: sel,
    setOptions(opts, val) {
      fillSelect(sel, opts, val == null ? sel.value : val);
    },
    setDisabled(d) {
      sel.disabled = !!d;
    },
  };
}

let radioSeq = 0;

export function radio({ value, options, onChange, name }) {
  const groupName = name || `radio-${++radioSeq}`;
  const wrap = h('div', { class: 'radio-group' });
  const inputs = new Map();
  for (const o of options) {
    const input = h('input', {
      type: 'radio',
      name: groupName,
      value: o.value,
      checked: o.value === value,
      onChange: () => onChange && onChange(o.value),
    });
    inputs.set(o.value, input);
    wrap.append(
      h('label', { class: 'radio' }, input, h('span', null, o.label, o.desc ? h('small', null, o.desc) : null))
    );
  }
  return {
    el: wrap,
    setDisabled(val, d) {
      const input = inputs.get(val);
      if (input) {
        input.disabled = !!d;
        const lbl = input.closest('label');
        if (lbl) lbl.classList.toggle('disabled', !!d);
      }
    },
  };
}

export function slider({ value, min = 0, max = 100, step = 1, onInput, disabled = false }) {
  const range = h('input', {
    type: 'range',
    min: String(min),
    max: String(max),
    step: String(step),
    disabled: !!disabled,
    onInput: (e) => {
      num.value = e.target.value;
      if (onInput) onInput(Number(e.target.value));
    },
  });
  const num = h('input', {
    type: 'number',
    class: 'input input-num',
    min: String(min),
    max: String(max),
    step: String(step),
    disabled: !!disabled,
    onInput: (e) => {
      if (e.target.value === '') return;
      let v = Number(e.target.value);
      if (!Number.isFinite(v)) return;
      v = Math.min(max, Math.max(min, v));
      range.value = String(v);
      if (onInput) onInput(v);
    },
  });
  range.value = String(value);
  num.value = String(value);
  const el = h('div', { class: 'slider' }, range, num);
  return {
    el,
    range,
    num,
    setDisabled(d) {
      range.disabled = !!d;
      num.disabled = !!d;
      el.classList.toggle('disabled', !!d);
    },
  };
}

export function folderField({ value = '', placeholder = '输入或选择文件夹路径', title = '选择文件夹', onInput }) {
  refreshRecentDatalist();
  const input = h('input', {
    type: 'text',
    class: 'input',
    placeholder,
    list: 'recent-folders',
    autocomplete: 'off',
    spellcheck: 'false',
    onInput: (e) => onInput && onInput(e.target.value),
  });
  input.value = value || '';
  const btn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost',
      onClick: async () => {
        const picked = await pickFolder({ initial: input.value.trim(), title });
        if (picked) {
          input.value = picked;
          rememberFolder(picked);
          if (onInput) onInput(picked);
        }
      },
    },
    '选择'
  );
  const el = h('div', { class: 'path-field' }, input, btn);
  return { el, input };
}

export function currentRecycleLabel() {
  const cfg = store.status && store.status.config;
  if (!cfg) return 'data/recycle';
  return cfg.recycleDir || cfg.defaultRecycleDir || 'data/recycle';
}

/**
 * Shared output / deletion / naming settings block for image & video pages.
 */
export function buildOutputSection({ state, onChange, concurrencyHint, concurrencyMax = 16 }) {
  const persist = () => onChange && onChange();

  const outModeRadio = radio({
    value: state.outputMode === 'folder' ? 'folder' : 'inplace',
    options: [
      {
        value: 'inplace',
        label: '原地覆盖（默认）',
        desc: '先压缩到临时文件，成功后替换原文件；默认永久删除原文件，可选移到回收目录',
      },
      {
        value: 'folder',
        label: '输出到指定文件夹',
        desc: '保持相对目录结构输出；原文件默认保留，也可勾选压缩成功后删除',
      },
    ],
    onChange: (v) => {
      state.outputMode = v;
      persist();
      sync();
    },
  });

  const outDirField = folderField({
    value: state.outputDir,
    placeholder: '选择输出文件夹',
    title: '选择输出文件夹',
    onInput: (v) => {
      state.outputDir = v;
      persist();
    },
  });

  const deleteChk = checkbox({
    label: '压缩成功后删除原文件',
    checked: !!state.deleteOriginal,
    onChange: (v) => {
      state.deleteOriginal = v;
      persist();
      sync();
    },
  });

  const deleteModeRadio = radio({
    value: state.recycle ? 'recycle' : 'permanent',
    options: [
      { value: 'permanent', label: '永久删除（默认）', desc: '压缩成功后直接删除原文件，不保留备份' },
      { value: 'recycle', label: '移到回收目录', desc: '原文件按任务 ID 与相对路径移入回收目录，可事后找回' },
    ],
    onChange: (v) => {
      state.recycle = v === 'recycle';
      persist();
    },
  });

  const templateInput = textInput({
    value: state.template || '{name}',
    placeholder: '{name}',
    onInput: (v) => {
      state.template = v;
      persist();
    },
  });

  const minSizeInput = numberInput({
    value: state.minSizeKb ?? 0,
    min: 0,
    max: 10000000,
    step: 1,
    onInput: (v) => {
      state.minSizeKb = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });

  const concurrencyInput = numberInput({
    value: state.concurrency ?? 0,
    min: 0,
    max: concurrencyMax,
    step: 1,
    onInput: (v) => {
      state.concurrency = v === '' ? 0 : Math.min(concurrencyMax, Math.max(0, Math.round(v)));
      persist();
    },
  });

  const outDirRow = field('输出文件夹', outDirField.el);
  const deleteRow = h('div', { class: 'field' }, deleteChk.el, h('div', { class: 'field-hint' }, '压缩失败的文件会保留原文件'));
  const deleteModeRow = field(
    '删除方式',
    deleteModeRadio.el,
    h('div', null, '回收目录：', h('code', null, currentRecycleLabel()), '（可在“引擎与设置”中修改）')
  );
  const templateRow = field(
    '输出命名模板',
    templateInput,
    h(
      'div',
      null,
      '可用变量：',
      h('code', null, '{name}'),
      ' 原名 ',
      h('code', null, '{ext}'),
      ' 原后缀 ',
      h('code', null, '{index}'),
      ' 序号 ',
      h('code', null, '{index:3}'),
      ' 三位序号 ',
      h('code', null, '{date}'),
      ' 日期 ',
      h('code', null, '{parent}'),
      ' 上级目录名。输出后缀由目标格式自动决定。'
    ),
    'span-2'
  );
  const minSizeRow = field('跳过小于 (KB)', minSizeInput, '0 表示不限制');
  const concurrencyRow = field('并发处理文件数', concurrencyInput, concurrencyHint);

  const el = h(
    'div',
    { class: 'grid-fields' },
    field('输出方式', outModeRadio.el, null, 'span-2'),
    outDirRow,
    deleteRow,
    deleteModeRow,
    templateRow,
    minSizeRow,
    concurrencyRow
  );

  function sync() {
    const folder = state.outputMode === 'folder';
    outDirRow.hidden = !folder;
    deleteRow.hidden = !folder;
    templateRow.hidden = !folder;
    const deleteOrig = !folder || !!state.deleteOriginal;
    deleteModeRow.hidden = !deleteOrig;
  }

  sync();
  return { el, sync };
}

export function renderScanResult(container, data) {
  clear(container);
  if (!data) return;
  const line = h(
    'div',
    { class: 'scan-line' },
    h('strong', null, `匹配 ${data.count} 个文件`),
    h('span', null, `共 ${fmtBytes(data.totalSize)}`),
    data.diskFreeBytes != null
      ? h('span', { class: `badge ${data.diskFreeBytes < data.totalSize ? 'warn' : 'muted'}` }, `磁盘可用 ${fmtBytes(data.diskFreeBytes)}`)
      : null,
    data.backend
      ? h('span', { class: 'badge accent', title: data.backend.desc || '' }, `后端：${data.backend.name}`)
      : null,
    data.encoder
      ? h('span', { class: 'badge accent', title: data.encoder.desc || '' }, `编码器：${data.encoder.label}`)
      : null,
    data.truncated ? h('span', { class: 'badge muted' }, `仅列出前 ${data.files.length} 个`) : null
  );

  const children = [line];
  if (data.folder) {
    const extNote =
      Array.isArray(data.scanExts) && data.scanExts.length
        ? ` · 扫描后缀：${data.scanExts.join(', ')}`
        : '';
    children.push(h('div', { class: 'note-line' }, `扫描目录：${data.folder}${extNote}`));
  }
  if (data.count === 0) {
    children.push(
      h(
        'div',
        { class: 'banner warn', style: 'margin:8px 0 0' },
        '该目录下没有匹配的文件。请检查：1) 是否勾选了「源格式过滤」排除了目录中的格式；2) 是否需要勾选「包含子文件夹」；3) 「跳过小于 (KB)」是否设置过高。'
      )
    );
  }
  if (data.backend && data.backend.desc) {
    children.push(h('div', { class: 'note-line' }, data.backend.desc));
  }
  for (const note of data.notes || []) {
    children.push(h('div', { class: 'note-line' }, note));
  }
  if (data.files && data.files.length) {
    children.push(
      h(
        'details',
        { open: true },
        h('summary', null, `匹配的文件列表（${data.files.length}${data.truncated ? '+' : ''}）`),
        h(
          'ul',
          null,
          ...data.files.map((f) => h('li', null, h('span', null, f.relPath), h('span', null, fmtBytes(f.size))))
        )
      )
    );
  }
  container.append(h('div', { class: 'scan-result' }, ...children));
}

export function bannerError(message) {
  return h('div', { class: 'banner error' }, message);
}

export function showToastError(err) {
  toast(err && err.message ? err.message : String(err), 'error', 5000);
}
