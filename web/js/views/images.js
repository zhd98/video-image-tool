import { h, clear, withBusy, toast, fmtBytes, savedInfo } from '../dom.js';
import { post } from '../api.js';
import { store, setStatus } from '../store.js';
import { pickFiles } from '../folders.js';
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
  files: [],
  recursive: true,
  backend: 'auto',
  format: 'keep',
  quality: 80,
  maxWidth: 0,
  maxHeight: 0,
  keepMetadata: false,
  lossless: false,
  skipIfLarger: true,
  targetKb: 0,
  outputMode: 'inplace',
  outputDir: '',
  deleteOriginal: false,
  recycle: false,
  template: '{name}',
  minSizeKb: 0,
  concurrency: 0,
  sourceFormats: [],
};

const FORMAT_LABELS = {
  keep: '保持原格式',
  jpeg: 'JPEG (.jpg)',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  jxl: 'JPEG XL (.jxl)',
  gif: 'GIF',
};

const BUILTIN_IMG_PRESETS = [
  { name: '手机拍照归档（HEIC/JPG→WebP 78 · ≤2560px）', patch: { sourceFormats: ['heic', 'jpeg'], format: 'webp', quality: 78, maxWidth: 2560, maxHeight: 2560, lossless: false, skipIfLarger: true } },
  { name: '网页保存图归档（PNG/JPG/BMP→WebP 78）', patch: { sourceFormats: ['png', 'jpeg', 'bmp'], format: 'webp', quality: 78, maxWidth: 0, maxHeight: 0, lossless: false, skipIfLarger: true } },
  { name: '极限省空间归档（转 AVIF 65）', patch: { sourceFormats: [], format: 'avif', quality: 65, maxWidth: 0, maxHeight: 0, lossless: false, skipIfLarger: true } },
  { name: '兼容归档（JPG 80 · 可配 cjpegli）', patch: { sourceFormats: [], format: 'jpeg', quality: 80, maxWidth: 0, maxHeight: 0, lossless: false, skipIfLarger: true } },
  { name: '仅 PNG → WebP 80（跳过其他）', patch: { sourceFormats: ['png'], format: 'webp', quality: 80, maxWidth: 0, maxHeight: 0, lossless: false, skipIfLarger: true } },
];

function keepAllowedFor(b) {
  return b.formats.length > 1;
}

export function viewImages(container) {
  const state = loadSaved('images', DEFAULTS);
  if (state.lossless && Number(state.targetKb) > 0) state.lossless = false;
  if (!['auto', 'sharp', 'ffmpeg', 'magick', 'cwebp', 'pngquant', 'oxipng', 'cjpegli', 'cjxl', 'avifenc'].includes(state.backend)) state.backend = 'auto';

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
      if (v && Array.isArray(state.files) && state.files.length) {
        state.files = [];
        syncFilesHint();
      }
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
  let lastScanFiles = [];
  const scanBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '扫描文件夹');
  scanBtn.addEventListener('click', () => doScan());

  const filesHint = h('div', { class: 'note-line' });
  const syncFilesHint = () => {
    const list = Array.isArray(state.files) ? state.files : [];
    if (!list.length) {
      filesHint.textContent = '';
      return;
    }
    filesHint.textContent = `已直接选择 ${list.length} 个文件（将忽略上方文件夹设置）：${list.slice(0, 3).map((p) => p.split(/[\\/]/).pop()).join('、')}${list.length > 3 ? ' 等' : ''}`;
  };
  syncFilesHint();

  const pickFilesBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        const picked = await pickFiles({ title: '选择一个或多个图片文件', multiple: true, filter: 'image' });
        if (picked.length) {
          state.files = picked;
          persist();
          syncFilesHint();
          toast(`已选择 ${picked.length} 个图片文件`, 'ok');
        }
      },
    },
    '选单个/多个图片'
  );
  const clearFilesBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: () => {
        state.files = [];
        persist();
        syncFilesHint();
      },
    },
    '清除已选文件'
  );

  const srcFmtList = Array.isArray(state.sourceFormats) ? state.sourceFormats : [];
  const srcFmtWrap = h(
    'div',
    { class: 'tags' },
    ...[
      ['jpeg', 'JPEG'],
      ['png', 'PNG'],
      ['webp', 'WebP'],
      ['avif', 'AVIF'],
      ['jxl', 'JXL'],
      ['gif', 'GIF'],
      ['heic', 'HEIC'],
      ['bmp', 'BMP'],
      ['tiff', 'TIFF'],
    ].map(([fmt, label]) => {
      const chk = checkbox({
        label,
        checked: srcFmtList.includes(fmt),
        onChange: (checked) => {
          const cur = new Set(Array.isArray(state.sourceFormats) ? state.sourceFormats : []);
          if (checked) cur.add(fmt);
          else cur.delete(fmt);
          state.sourceFormats = [...cur];
          persist();
        },
      });
      return chk.el;
    })
  );

  const presetsWrap = h('div', { class: 'tags' });
  const renderPresets = () => {
    clear(presetsWrap);
    const custom = ((store.status && store.status.config && store.status.config.presets) || []).filter((p) => p.kind === 'image');
    const all = [...BUILTIN_IMG_PRESETS.map((p) => ({ ...p, builtin: true })), ...custom];
    for (const p of all) {
      presetsWrap.append(
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            onClick: () => {
              Object.assign(state, p.patch || p.options || {});
              persist();
              toast(`已应用预设：${p.name}`, 'ok');
              clear(container);
              viewImages(container);
            },
          },
          p.name
        )
      );
    }
    presetsWrap.append(
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onClick: async () => {
            const name = window.prompt('输入新图片预设名称（例如：日常 PNG 转 WebP）');
            if (!name || !name.trim()) return;
            const curPresets = [...((store.status && store.status.config && store.status.config.presets) || [])];
            curPresets.push({
              id: `img-${Date.now().toString(36)}`,
              kind: 'image',
              name: name.trim().slice(0, 40),
              options: collectOptions(),
            });
            try {
              const res = await post('/api/config', { presets: curPresets });
              setStatus({ ...store.status, ...res });
              renderPresets();
              toast('预设已保存', 'ok');
            } catch (err) {
              toast(err.message || '保存预设失败', 'error');
            }
          },
        },
        '+ 保存当前为预设'
      )
    );
  };
  renderPresets();

  const sourceCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '源文件夹 / 文件与快捷预设')),
    h(
      'div',
      { class: 'grid-fields' },
      field('快捷预设方案', presetsWrap, '一键套用常用参数，或把当前配置保存为自定义预设', 'span-2'),
      field('图片文件夹', folderInput.el, '可输入路径、从最近使用中选择，或点击“选择”调用系统文件夹选择器', 'span-2'),
      field('或直接选择图片文件', h('div', null, h('div', { class: 'btn-row' }, pickFilesBtn, clearFilesBtn), filesHint), null, 'span-2'),
      field('源格式过滤（留空 = 全部支持格式）', srcFmtWrap, '例如只勾选 PNG 并把目标格式设为 WebP，则会跳过 JPG 等其他格式', 'span-2'),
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
        if (b.id === 'pngquant' || b.id === 'oxipng') state.format = 'png';
        if (b.id === 'cjpegli') state.format = 'jpeg';
        if (b.id === 'cjxl') state.format = 'jxl';
        if (b.id === 'avifenc') state.format = 'avif';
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
      { value: 'jxl', label: FORMAT_LABELS.jxl, disabled: !has('jxl') },
      { value: 'gif', label: FORMAT_LABELS.gif, disabled: !has('gif') },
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

  const skipLargerChk = checkbox({
    label: '压缩后变大则跳过并保留原文件（推荐）',
    checked: state.skipIfLarger !== false,
    onChange: (v) => {
      state.skipIfLarger = v;
      persist();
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
      h('div', { class: 'field' }, losslessChk.el, h('div', { class: 'field-hint' }, '无损时忽略质量参数；JPEG 不支持无损')),
      h('div', { class: 'field' }, skipLargerChk.el, h('div', { class: 'field-hint' }, '若压缩产物不小于原文件，则自动丢弃产物保留原图'))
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
    concurrencyHint: '0 = 自动按 CPU 核心数满载（推荐，支持最高 128 并发）',
    concurrencyMax: 128,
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
      skipIfLarger: state.skipIfLarger !== false,
      targetKb: Number(state.targetKb) || 0,
      outputMode: state.outputMode === 'folder' ? 'folder' : 'inplace',
      outputDir: String(state.outputDir || '').trim(),
      deleteOriginal: !!state.deleteOriginal,
      recycle: !!state.recycle,
      template: String(state.template || '{name}').trim() || '{name}',
      minSizeKb: Number(state.minSizeKb) || 0,
      concurrency: Number(state.concurrency) || 0,
      sourceFormats: Array.isArray(state.sourceFormats) ? state.sourceFormats : [],
    };
  }

  function openPreviewModal(data) {
    const info = savedInfo(data.before, data.after);
    const overlay = h('div', { class: 'modal-overlay' });
    const close = () => overlay.remove();
    const modal = h(
      'div',
      { class: 'modal', style: 'max-width:860px;width:94vw' },
      h(
        'div',
        { class: 'modal-head' },
        h('h3', null, `试压对比预览 · ${data.name}`),
        h('button', { type: 'button', class: 'modal-close', onClick: close }, '×')
      ),
      h(
        'div',
        { class: 'modal-body' },
        h(
          'div',
          { class: 'tags', style: 'margin-bottom:10px' },
          h('span', { class: 'tag' }, `原图：${fmtBytes(data.before)}`),
          h('span', { class: 'tag good' }, `压缩后：${fmtBytes(data.after)}（${info.text}）`),
          h('span', { class: 'tag' }, `输出：${String(data.targetFormat || '').toUpperCase()}`),
          h('span', { class: 'tag' }, `后端：${data.backend}`),
          h('span', { class: 'tag' }, `耗时 ${data.ms} ms`),
          data.wouldSkip ? h('span', { class: 'badge warn' }, '实际任务中将触发“变大跳过”') : null
        ),
        h(
          'div',
          { style: 'display:grid;grid-template-columns:1fr 1fr;gap:12px' },
          h(
            'div',
            null,
            h('div', { class: 'field-label', style: 'margin-bottom:4px' }, '原图'),
            data.origDataUrl
              ? h('img', { src: data.origDataUrl, style: 'width:100%;max-height:52vh;object-fit:contain;border-radius:8px;background:#0f172a' })
              : h('div', { class: 'note-line' }, '原图格式不支持浏览器直接预览')
          ),
          h(
            'div',
            null,
            h('div', { class: 'field-label', style: 'margin-bottom:4px' }, '压缩后'),
            data.outDataUrl
              ? h('img', { src: data.outDataUrl, style: 'width:100%;max-height:52vh;object-fit:contain;border-radius:8px;background:#0f172a' })
              : h('div', { class: 'note-line' }, '输出图片过大，仅展示体积统计')
          )
        )
      ),
      h('div', { class: 'modal-foot' }, h('span', { class: 'note-line' }, '未修改原文件，仅用于调整参数参考'), h('button', { type: 'button', class: 'btn', onClick: close }, '关闭'))
    );
    overlay.append(modal);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close();
    });
    document.body.append(overlay);
  }

  async function doScan() {
    showError('');
    state.folder = String(folderInput.input.value || state.folder || '').trim();
    if (!state.folder) {
      const msg = '请先选择源文件夹';
      showError(msg);
      clear(scanResult);
      scanResult.append(h('div', { class: 'banner error', style: 'margin-top:10px' }, msg));
      toast(msg, 'error');
      return;
    }
    rememberFolder(state.folder);
    persist();
    await withBusy(scanBtn, async () => {
      try {
        const data = await post('/api/scan', {
          kind: 'image',
          folder: state.folder,
          options: collectOptions(),
        });
        lastScanFiles = Array.isArray(data.files) ? data.files : [];
        renderScanResult(scanResult, data);
      } catch (err) {
        const msg = err.message || String(err);
        clear(scanResult);
        scanResult.append(h('div', { class: 'banner error', style: 'margin-top:10px' }, `扫描失败：${msg}`));
        lastScanFiles = [];
        showError(msg);
        toast(msg, 'error');
      }
    });
  }

  const previewBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '单图试压对比预览');
  previewBtn.addEventListener('click', async () => {
    showError('');
    let sample = (Array.isArray(state.files) && state.files[0]) || (lastScanFiles[0] && lastScanFiles[0].absPath) || '';
    if (!sample) {
      const picked = await pickFiles({ title: '选择一张图片进行试压预览', multiple: false, filter: 'image' });
      sample = picked[0] || '';
    }
    if (!sample) return;
    await withBusy(previewBtn, async () => {
      try {
        const res = await post('/api/preview/image', { inputPath: sample, options: collectOptions() });
        openPreviewModal(res);
      } catch (err) {
        showError(err.message || String(err));
        toast(err.message || '试压预览失败', 'error');
      }
    });
  });

  const startBtn = h('button', { type: 'button', class: 'btn btn-lg' }, '开始压缩');
  startBtn.addEventListener('click', async () => {
    showError('');
    const hasFiles = Array.isArray(state.files) && state.files.length > 0;
    if (!hasFiles && !String(state.folder || '').trim()) {
      showError('请先选择源文件夹或直接选择图片文件');
      return;
    }
    if (!hasFiles) rememberFolder(state.folder);
    persist();
    await withBusy(startBtn, async () => {
      try {
        const res = await post('/api/jobs/image', {
          folder: state.folder.trim(),
          files: hasFiles ? state.files : undefined,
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
    '任务会按顺序执行，可在“任务”页查看实时进度、暂停/重试/取消。'
  );
  const actionCard = h('section', { class: 'card' }, h('div', { class: 'action-bar' }, actionHint, h('div', { class: 'btn-row' }, previewBtn, startBtn)));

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
