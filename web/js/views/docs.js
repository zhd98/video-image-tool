import { h, clear, withBusy, toast, fmtBytes, fmtDuration } from '../dom.js';
import { post } from '../api.js';
import { store } from '../store.js';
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
  officeQuality: 78,
  officeMaxDim: 1920,
  pdfPreset: 'ebook',
  skipIfLarger: true,
  outputMode: 'inplace',
  outputDir: '',
  deleteOriginal: false,
  recycle: false,
  template: '{name}',
  minSizeKb: 0,
  concurrency: 0,
  sourceFormats: [],
};

export function viewDocs(container) {
  const state = loadSaved('docs', DEFAULTS);
  const persist = () => saveState('docs', state);
  persist();

  const engines = (store.status && store.status.engines) || {};
  const gsOk = !!(engines.gs && engines.gs.available);

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  /* ---------------- 1. Batch Office & PDF compression ---------------- */
  const folderInput = folderField({
    value: state.folder,
    placeholder: '输入或选择文档文件夹路径',
    title: '选择文档文件夹',
    onInput: (v) => {
      state.folder = v;
      persist();
    },
  });

  const filesHint = h('div', { class: 'note-line' });
  const syncFilesHint = () => {
    const list = Array.isArray(state.files) ? state.files : [];
    filesHint.textContent = list.length
      ? `已直接选择 ${list.length} 个文档：${list.slice(0, 3).map((p) => p.split(/[\\/]/).pop()).join('、')}${list.length > 3 ? ' 等' : ''}`
      : '';
  };
  syncFilesHint();

  const pickFilesBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        const picked = await pickFiles({ title: '选择一个或多个文档（PPTX / DOCX / XLSX / PDF）', multiple: true, filter: 'all' });
        if (picked.length) {
          state.files = picked;
          persist();
          syncFilesHint();
        }
      },
    },
    '选单个/多个文档'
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

  const recursiveChk = checkbox({
    label: '包含子文件夹',
    checked: state.recursive !== false,
    onChange: (v) => {
      state.recursive = v;
      persist();
    },
  });

  const srcFmtList = Array.isArray(state.sourceFormats) ? state.sourceFormats : [];
  const srcFmtWrap = h(
    'div',
    { class: 'tags' },
    ...[
      ['pptx', 'PPTX'],
      ['docx', 'DOCX'],
      ['xlsx', 'XLSX'],
      ['pdf', gsOk ? 'PDF' : 'PDF（需 Ghostscript）'],
    ].map(([ext, label]) => {
      const chk = checkbox({
        label,
        checked: srcFmtList.includes(ext),
        disabled: ext === 'pdf' && !gsOk,
        onChange: (checked) => {
          const cur = new Set(Array.isArray(state.sourceFormats) ? state.sourceFormats : []);
          if (checked) cur.add(ext);
          else cur.delete(ext);
          state.sourceFormats = [...cur];
          persist();
        },
      });
      return chk.el;
    })
  );

  const scanResult = h('div');
  const scanBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '扫描文档');
  scanBtn.addEventListener('click', async () => {
    showError('');
    state.folder = String(folderInput.input.value || state.folder || '').trim();
    if (!state.folder) {
      const msg = '请先选择文档文件夹';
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
        const data = await post('/api/scan', { kind: 'doc', folder: state.folder, options: collectOptions() });
        renderScanResult(scanResult, data);
      } catch (err) {
        const msg = err.message || String(err);
        clear(scanResult);
        scanResult.append(h('div', { class: 'banner error', style: 'margin-top:10px' }, `扫描失败：${msg}`));
        showError(msg);
        toast(msg, 'error');
      }
    });
  });

  const sourceCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '批量文档瘦身（Office 内嵌图 + PDF）')),
    h(
      'div',
      { class: 'card-desc' },
      'PPTX / DOCX / XLSX 无需安装 Office 或 LibreOffice：直接解包压缩文档内嵌入的高清原图再封装，排版 100% 不变；PDF 压缩基于可选解耦引擎 Ghostscript。'
    ),
    h(
      'div',
      { class: 'grid-fields' },
      field('文档文件夹', folderInput.el, null, 'span-2'),
      field('或直接选择文档文件', h('div', null, h('div', { class: 'btn-row' }, pickFilesBtn, clearFilesBtn), filesHint), null, 'span-2'),
      field('源格式过滤（留空 = 自动处理当前可用格式）', srcFmtWrap, null, 'span-2'),
      h('div', { class: 'field' }, recursiveChk.el),
      h('div', { class: 'field' }, h('div', { class: 'btn-row' }, scanBtn))
    ),
    scanResult
  );

  const officeQ = slider({
    value: Number(state.officeQuality) || 78,
    min: 30,
    max: 95,
    onInput: (v) => {
      state.officeQuality = v;
      persist();
    },
  });
  const officeMaxDim = numberInput({
    value: state.officeMaxDim ?? 1920,
    min: 0,
    max: 8000,
    step: 100,
    onInput: (v) => {
      state.officeMaxDim = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });
  const pdfPresetSel = select({
    value: state.pdfPreset || 'ebook',
    options: [
      { value: 'screen', label: 'screen（72 DPI · 极限最小体积，适合仅屏幕阅读）' },
      { value: 'ebook', label: 'ebook（150 DPI · 推荐归档平衡）' },
      { value: 'printer', label: 'printer（300 DPI · 保留打印清晰度）' },
      { value: 'prepress', label: 'prepress（300 DPI · 印刷级）' },
    ],
    onChange: (v) => {
      state.pdfPreset = v;
      persist();
    },
  });
  const skipLargerChk = checkbox({
    label: '压缩后未变小则跳过并保留原文件（推荐）',
    checked: state.skipIfLarger !== false,
    onChange: (v) => {
      state.skipIfLarger = v;
      persist();
    },
  });

  const optsCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '文档瘦身参数')),
    h(
      'div',
      { class: 'grid-fields' },
      field('Office 内嵌图片压缩质量', officeQ.el, '推荐 75–82，肉眼几乎无差异即可让几十 MB 的 PPT 缩小 70%+', 'span-2'),
      field('Office 内嵌图最大边长 (px)', officeMaxDim, '0 = 不缩放；推荐 1920（全高清投影/屏幕完全够用）'),
      field('PDF 压缩档位（需 Ghostscript）', pdfPresetSel.el, gsOk ? `已检测到 Ghostscript ${engines.gs.version || ''}` : '未检测到 Ghostscript，可在“引擎与设置”页下载配置'),
      h('div', { class: 'field span-2' }, skipLargerChk.el)
    )
  );

  const outputSection = buildOutputSection({
    state,
    onChange: persist,
    concurrencyHint: '0 = 自动按多核 CPU 分配（Office 内部图片本身已多核并行）',
    concurrencyMax: 32,
  });
  const outputCard = h('section', { class: 'card' }, h('div', { class: 'card-title' }, h('h2', null, '输出与删除')), outputSection.el);

  function collectOptions() {
    return {
      recursive: state.recursive !== false,
      officeQuality: Number(state.officeQuality) || 78,
      officeMaxDim: Number(state.officeMaxDim) || 0,
      pdfPreset: state.pdfPreset || 'ebook',
      skipIfLarger: state.skipIfLarger !== false,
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

  const startBtn = h('button', { type: 'button', class: 'btn btn-lg' }, '开始文档瘦身');
  startBtn.addEventListener('click', async () => {
    showError('');
    const hasFiles = Array.isArray(state.files) && state.files.length > 0;
    if (!hasFiles && !String(state.folder || '').trim()) {
      showError('请先选择文档文件夹或直接选择文档文件');
      return;
    }
    if (!hasFiles) rememberFolder(state.folder);
    persist();
    await withBusy(startBtn, async () => {
      try {
        const res = await post('/api/jobs/doc', {
          folder: state.folder.trim(),
          files: hasFiles ? state.files : undefined,
          ...collectOptions(),
        });
        toast('文档瘦身任务已创建', 'ok');
        location.hash = `#/jobs/${res.job.id}`;
      } catch (err) {
        showError(err.message || String(err));
        toast(err.message || '创建任务失败', 'error');
      }
    });
  });

  const actionCard = h('section', { class: 'card' }, h('div', { class: 'action-bar' }, h('div', { class: 'hint' }, '安全临时文件替换，失败自动保留原文档。'), startBtn));

  /* ---------------- 2. Images -> Compressed PDF (zero deps) ---------------- */
  const pdfState = { files: [], quality: 80, maxDim: 1920, outputName: 'images-merged', outputDir: '' };
  const pdfFilesEl = h('div', { class: 'note-line' }, '尚未选择图片（按选择顺序每张生成一页）');
  const pdfPickBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost',
      onClick: async () => {
        const picked = await pickFiles({ title: '选择要合并成 PDF 的图片（可多选）', multiple: true, filter: 'image' });
        if (picked.length) {
          pdfState.files = picked;
          pdfFilesEl.textContent = `已选 ${picked.length} 张图片：${picked.slice(0, 3).map((p) => p.split(/[\\/]/).pop()).join('、')}${picked.length > 3 ? ' 等' : ''}`;
        }
      },
    },
    '选择图片（可多选）'
  );
  const pdfNameIn = textInput({ value: 'images-merged', placeholder: '输出 PDF 文件名（不含 .pdf）', onInput: (v) => (pdfState.outputName = v) });
  const pdfOutDir = folderField({ value: '', placeholder: '留空输出到首张图片同目录', title: '选择 PDF 输出目录', onInput: (v) => (pdfState.outputDir = v) });
  const pdfQIn = numberInput({ value: 80, min: 30, max: 95, onInput: (v) => (pdfState.quality = v || 80) });
  const pdfMaxIn = numberInput({ value: 1920, min: 0, max: 6000, onInput: (v) => (pdfState.maxDim = v === '' ? 0 : v) });
  const pdfResult = h('div');
  const pdfRunBtn = h('button', { type: 'button', class: 'btn' }, '一键合并为压缩 PDF');
  pdfRunBtn.addEventListener('click', async () => {
    clear(pdfResult);
    await withBusy(pdfRunBtn, async () => {
      try {
        const r = await post('/api/docs/images-to-pdf', pdfState);
        toast(`已生成 ${r.pages} 页 PDF`, 'ok');
        pdfResult.append(
          h(
            'div',
            { class: 'banner info', style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
            h('span', null, `已输出：${r.output}（${r.pages} 页，${fmtBytes(r.size)}，耗时 ${fmtDuration(r.ms)}）`),
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-ghost btn-sm',
                onClick: () => post('/api/fs/open', { path: r.output }).catch(() => {}),
              },
              '打开所在文件夹'
            )
          )
        );
      } catch (err) {
        pdfResult.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  const img2pdfCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '多图合并为压缩 PDF'), h('span', { class: 'badge ok' }, '内置零依赖')),
    h('div', { class: 'card-desc' }, '把手机拍的票据、证件、讲义截图或网页长图一键压缩并合并为一个紧凑 PDF 归档。'),
    h(
      'div',
      { class: 'grid-fields' },
      h('div', { class: 'field span-2' }, h('div', { class: 'btn-row' }, pdfPickBtn), pdfFilesEl),
      field('输出文件名（不含后缀）', pdfNameIn),
      field('输出目录（可选）', pdfOutDir.el),
      field('图片压缩质量 (30–95)', pdfQIn),
      field('单页最大边长 (px)', pdfMaxIn, '0 = 不缩放，推荐 1920')
    ),
    h('div', { class: 'btn-row', style: 'margin-top:12px' }, pdfRunBtn),
    pdfResult
  );

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '文档瘦身'), h('p', null, 'Office 文档（PPTX / DOCX / XLSX）内嵌图片零依赖瘦身、PDF 压缩与多图合并 PDF。')),
    h(
      'div',
      { class: 'tags' },
      h('span', { class: 'tag good' }, 'Office 瘦身：内置可用'),
      gsOk ? h('span', { class: 'tag good' }, `Ghostscript ${engines.gs.version || '可用'}`) : h('span', { class: 'tag' }, 'Ghostscript 未检测（PDF 可选）')
    )
  );

  container.append(h('div', null, head, errBox, sourceCard, optsCard, outputCard, actionCard, img2pdfCard));
  return () => {};
}
