import { h, clear, withBusy, toast } from '../dom.js';
import { post } from '../api.js';
import { store } from '../store.js';
import {
  loadSaved,
  saveState,
  field,
  textInput,
  numberInput,
  checkbox,
  select,
  slider,
  folderField,
  buildOutputSection,
  renderScanResult,
  rememberFolder,
} from '../shared.js';

const DEFAULTS = {
  folder: '',
  recursive: true,
  backend: 'auto',
  format: 'keep',
  quality: 80,
  maxWidth: 0,
  maxHeight: 0,
  keepMetadata: false,
  lossless: false,
  targetKb: 0,
  outputMode: 'inplace',
  outputDir: '',
  deleteOriginal: false,
  recycle: false,
  template: '{name}',
  minSizeKb: 0,
  concurrency: 4,
};

const FORMAT_LABELS = {
  keep: '保持原格式',
  jpeg: 'JPEG (.jpg)',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
};

function keepAllowedFor(b) {
  return b.formats.length > 1 && b.inputFormats.every((f) => b.formats.includes(f));
}

export function viewImages(container) {
  const state = loadSaved('images', DEFAULTS);
  if (state.lossless && Number(state.targetKb) > 0) state.lossless = false;
  if (!['auto', 'sharp', 'ffmpeg', 'magick', 'cwebp', 'pngquant'].includes(state.backend)) state.backend = 'auto';

  const persist = () => saveState('images', state);
  persist();

  const backends = (store.status && store.status.imageBackends) || [];
  if (state.backend !== 'auto') {
    const picked = backends.find((b) => b.id === state.backend);
    if (!picked || !picked.available) state.backend = 'auto';
  }

  const selectedBackend = () => {
    if (state.backend === 'auto') return null;
    return backends.find((b) => b.id === state.backend) || null;
  };
  const availableBackends = () => backends.filter((b) => b.available);

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  /* ---------------- source ---------------- */

  const folderInput = folderField({
    value: state.folder,
    placeholder: '输入或选择图片文件夹路径',
    title: '选择图片源文件夹',
    onInput: (v) => {
      state.folder = v;
      persist();
    },
  });
  const recursiveChk = checkbox({
    label: '包含子文件夹',
    checked: state.recursive !== false,
    onChange: (v) => {
      state.recursive = v;
      persist();
    },
  });
  const scanResult = h('div');
  const scanBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '扫描文件夹');
  scanBtn.addEventListener('click', () => doScan());

  const sourceCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '源文件夹')),
    h(
      'div',
      { class: 'grid-fields' },
      field('图片文件夹', folderInput.el, '可输入路径、从最近使用中选择，或点击“选择”浏览目录', 'span-2'),
      h('div', { class: 'field' }, recursiveChk.el, h('div', { class: 'field-hint' }, '递归处理所有子目录；同目录的临时文件与被排除目录会自动跳过')),
      h('div', { class: 'field' }, h('div', { class: 'btn-row' }, scanBtn), h('div', { class: 'field-hint' }, '扫描只统计匹配文件，不会修改任何文件'))
    ),
    scanResult
  );

  /* ---------------- compression settings ---------------- */

  function backendOptions() {
    return [
      { value: 'auto', label: '自动（推荐，按可用后端优先级）' },
      ...backends.map((b) => ({
        value: b.id,
        label: `${b.name}${b.available ? ' — ' + b.short : '（未检测到）'}`,
        disabled: !b.available,
      })),
    ];
  }

  const backendSel = select({
    value: state.backend,
    options: backendOptions(),
    onChange: (v) => {
      state.backend = v;
      const b = selectedBackend();
      if (b) {
        if (b.id === 'cwebp') state.format = 'webp';
        if (b.id === 'pngquant') state.format = 'png';
        if (state.format === 'keep' && !keepAllowedFor(b)) {
          state.format = b.formats[0] || 'keep';
        }
        if (state.format !== 'keep' && !b.formats.includes(state.format)) {
          state.format = b.formats[0] || 'keep';
        }
      }
      persist();
      syncFormatSelect();
      syncBackendNote();
      syncOptionStates();
    },
  });

  const backendNote = h('div', { class: 'note-line' });

  function formatOptions() {
    const b = selectedBackend();
    const avail = availableBackends();
    const has = (f) => (b ? b.formats.includes(f) : avail.some((x) => x.formats.includes(f)));
    const keepOk = b ? keepAllowedFor(b) : avail.some((x) => keepAllowedFor(x));
    return [
      { value: 'keep', label: '保持原格式', disabled: !keepOk },
      { value: 'jpeg', label: FORMAT_LABELS.jpeg, disabled: !has('jpeg') },
      { value: 'png', label: FORMAT_LABELS.png, disabled: !has('png') },
      { value: 'webp', label: FORMAT_LABELS.webp, disabled: !has('webp') },
      { value: 'avif', label: FORMAT_LABELS.avif, disabled: !has('avif') },
    ];
  }

  const formatSel = select({
    value: state.format,
    options: formatOptions(),
    onChange: (v) => {
      state.format = v;
      persist();
      syncOptionStates();
      syncBackendNote();
    },
  });

  const qualitySlider = slider({
    value: Number(state.quality) || 80,
    min: 1,
    max: 100,
    onInput: (v) => {
      state.quality = v;
      persist();
    },
  });

  const maxWidthInput = numberInput({
    value: state.maxWidth || 0,
    min: 0,
    max: 20000,
    step: 1,
    onInput: (v) => {
      state.maxWidth = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });

  const maxHeightInput = numberInput({
    value: state.maxHeight || 0,
    min: 0,
    max: 20000,
    step: 1,
    onInput: (v) => {
      state.maxHeight = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });

  const metaChk = checkbox({
    label: '保留元数据（EXIF / ICC 等）',
    checked: !!state.keepMetadata,
    onChange: (v) => {
      state.keepMetadata = v;
      persist();
    },
  });

  const losslessChk = checkbox({
    label: '无损压缩（PNG / WebP / AVIF）',
    checked: !!state.lossless,
    onChange: (v) => {
      state.lossless = v;
      if (v && Number(state.targetKb) > 0) {
        state.targetKb = 0;
        targetKbInput.value = '0';
      }
      persist();
      syncOptionStates();
    },
  });

  const targetKbInput = numberInput({
    value: state.targetKb || 0,
    min: 0,
    max: 1000000,
    step: 1,
    onInput: (v) => {
      const n = v === '' ? 0 : Math.max(0, Math.round(v));
      state.targetKb = n;
      if (n > 0 && state.lossless) {
        state.lossless = false;
        losslessChk.input.checked = false;
      }
      persist();
      syncOptionStates();
    },
  });

  const qualityField = field(
    '质量',
    qualitySlider.el,
    h('div', null, '1–100，数值越高画质越好、体积越大；JPEG / WebP / AVIF 生效'),
    'span-2'
  );

  const optionsCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '图片压缩设置')),
    h(
      'div',
      { class: 'grid-fields' },
      field('图片后端', backendSel.el, null),
      field('目标格式', formatSel.el, null),
      qualityField,
      field('最大宽度 (px)', maxWidthInput, '0 = 不限制；只缩小不放大，保持宽高比'),
      field('最大高度 (px)', maxHeightInput, '0 = 不限制；只缩小不放大，保持宽高比'),
      field('目标大小 (KB)', targetKbInput, '0 = 关闭；填写后自动搜索质量使输出尽量不超过该大小（会多次试编码，且不能与无损同时使用）'),
      h('div', { class: 'field' }, metaChk.el, h('div', { class: 'field-hint' }, '默认会移除元数据（EXIF 方向会先自动校正）')),
      h('div', { class: 'field span-2' }, losslessChk.el, h('div', { class: 'field-hint' }, '无损时忽略质量参数；JPEG 不支持无损。PNG 无损即默认行为'))
    ),
    backendNote
  );

  function syncFormatSelect() {
    formatSel.setOptions(formatOptions(), state.format);
    if (formatSel.select.value !== state.format) {
      state.format = formatSel.select.value;
      persist();
    }
  }

  function syncBackendNote() {
    clear(backendNote);
    const b = selectedBackend();
    const lines = [];
    if (!b) {
      lines.push(
        '自动选择：按 sharp → cwebp → pngquant → magick → ffmpeg 的可用顺序，挑选满足当前格式与选项的后端。实际使用后端会在扫描结果与任务信息中显示。'
      );
      const avail = availableBackends();
      if (avail.length) {
        lines.push(h('div', null, '当前可用后端：', avail.map((x) => x.name).join('、')));
      } else {
        lines.push(h('div', { class: 'banner error' }, '当前没有可用的图片后端。请到“引擎与设置”检查 sharp / ffmpeg 等后端。'));
      }
    } else {
      lines.push(h('div', null, h('strong', null, b.name), ' — ', b.desc));
      const tags = [];
      tags.push(h('span', { class: 'tag good' }, `输出格式：${b.formats.map((f) => FORMAT_LABELS[f] || f).join(' / ') || '无'}`));
      tags.push(
        h(
          'span',
          { class: 'tag' },
          `无损：${b.losslessFormats.length ? b.losslessFormats.map((f) => f.toUpperCase()).join(' / ') : '不支持'}`
        )
      );
      tags.push(h('span', { class: 'tag' }, `缩放：${b.resize === 'both' ? '支持' : b.resize === 'single' ? '仅单边' : '需 ffmpeg 协助'}`));
      lines.push(h('div', { class: 'tags' }, ...tags));
      if (b.id === 'cwebp') {
        lines.push(h('div', null, '缩放提示：同时填写最大宽高时，cwebp 以宽度为准。'));
      }
      if (b.id === 'pngquant') {
        lines.push(h('div', null, '缩放提示：pngquant 本身不缩放；填写缩放时会先调用 ffmpeg 预处理，需要 ffmpeg 可用。'));
      }
      if (b.id === 'ffmpeg') {
        lines.push(h('div', null, 'ffmpeg 后端不支持 AVIF；输出 PNG 为无损压缩，质量参数对 PNG 无效。'));
      }
    }
    backendNote.append(...lines);
  }

  function losslessAllowed() {
    if (state.format === 'jpeg') return false;
    if (Number(state.targetKb) > 0) return false;
    const b = selectedBackend();
    if (!b) return true;
    if (b.id === 'pngquant') return false;
    if (state.format === 'keep') {
      return !(b.losslessFormats.length < b.formats.length - 1);
    }
    return b.losslessFormats.includes(state.format);
  }

  function syncOptionStates() {
    const losslessOk = losslessAllowed();
    losslessChk.setDisabled(!losslessOk);
    if (!losslessOk && state.lossless) {
      state.lossless = false;
      losslessChk.input.checked = false;
      persist();
    }
    const targetOff = state.lossless;
    targetKbInput.disabled = targetOff;

    const qualityOff = state.lossless || Number(state.targetKb) > 0;
    qualitySlider.setDisabled(qualityOff);
    const hintEl = qualityField.querySelector('.field-hint');
    if (hintEl) {
      hintEl.textContent = state.lossless
        ? '当前为无损模式，忽略质量参数'
        : Number(state.targetKb) > 0
          ? '当前按目标大小自动搜索质量，手动质量值被忽略'
          : '1–100，数值越高画质越好、体积越大；JPEG / WebP / AVIF 生效';
    }
    if (!losslessOk) {
      const lossHint = losslessChk.el.parentElement && losslessChk.el.parentElement.querySelector('.field-hint');
      if (lossHint) {
        lossHint.textContent = state.format === 'jpeg'
          ? 'JPEG 不支持无损压缩'
          : selectedBackend() && selectedBackend().id === 'pngquant'
            ? 'pngquant 是有损调色板压缩，不支持无损'
            : '当前目标格式或后端不支持无损压缩';
      }
    }
  }

  /* ---------------- output ---------------- */

  const outputSection = buildOutputSection({
    state,
    onChange: persist,
    concurrencyHint: '同时处理几个文件（1–16，图片推荐 4）',
    concurrencyMax: 16,
  });

  const outputCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '输出与删除')),
    h(
      'div',
      { class: 'card-desc' },
      '默认原地覆盖并永久删除原文件；删除前会先完整写入临时文件并校验输出，失败则保留原文件。'
    ),
    outputSection.el
  );

  /* ---------------- actions ---------------- */

  function collectOptions() {
    return {
      recursive: state.recursive !== false,
      backend: state.backend,
      format: state.format,
      quality: Number(state.quality) || 80,
      maxWidth: Number(state.maxWidth) || 0,
      maxHeight: Number(state.maxHeight) || 0,
      keepMetadata: !!state.keepMetadata,
      lossless: !!state.lossless,
      targetKb: Number(state.targetKb) || 0,
      outputMode: state.outputMode === 'folder' ? 'folder' : 'inplace',
      outputDir: String(state.outputDir || '').trim(),
      deleteOriginal: !!state.deleteOriginal,
      recycle: !!state.recycle,
      template: String(state.template || '{name}').trim() || '{name}',
      minSizeKb: Number(state.minSizeKb) || 0,
      concurrency: Number(state.concurrency) || 4,
    };
  }

  async function doScan() {
    showError('');
    if (!String(state.folder || '').trim()) {
      showError('请先选择源文件夹');
      return;
    }
    rememberFolder(state.folder);
    await withBusy(scanBtn, async () => {
      try {
        const data = await post('/api/scan', {
          kind: 'image',
          folder: state.folder.trim(),
          options: collectOptions(),
        });
        renderScanResult(scanResult, data);
      } catch (err) {
        clear(scanResult);
        showError(err.message || String(err));
      }
    });
  }

  const startBtn = h('button', { type: 'button', class: 'btn btn-lg' }, '开始压缩');
  startBtn.addEventListener('click', async () => {
    showError('');
    if (!String(state.folder || '').trim()) {
      showError('请先选择源文件夹');
      return;
    }
    rememberFolder(state.folder);
    persist();
    await withBusy(startBtn, async () => {
      try {
        const res = await post('/api/jobs/image', {
          folder: state.folder.trim(),
          ...collectOptions(),
        });
        toast('图片压缩任务已创建', 'ok');
        location.hash = `#/jobs/${res.job.id}`;
      } catch (err) {
        showError(err.message || String(err));
        toast(err.message || '创建任务失败', 'error');
      }
    });
  });

  const actionHint = h(
    'div',
    { class: 'hint' },
    '任务会按顺序执行，可在“任务”页查看实时进度、逐文件结果并取消。'
  );
  const actionCard = h('section', { class: 'card' }, h('div', { class: 'action-bar' }, actionHint, startBtn));

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '图片压缩'), h('p', null, '选择文件夹批量压缩图片，后端可自由选择，默认原地覆盖。')),
    h('div', { class: 'tags' }, ...backends.map((b) => h('span', { class: `tag ${b.available ? 'good' : ''}` }, `${b.name}${b.available ? '' : ' 未检测'}`)))
  );

  const wrap = h('div', null, head, errBox, sourceCard, optionsCard, outputCard, actionCard);
  container.append(wrap);

  syncFormatSelect();
  syncBackendNote();
  syncOptionStates();

  return () => {};
}
