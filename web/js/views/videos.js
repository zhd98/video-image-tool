import { h, clear, withBusy, toast } from '../dom.js';
import { post } from '../api.js';
import { store, setStatus } from '../store.js';
import { pickFiles } from '../folders.js';
import {
  loadSaved,
  saveState,
  field,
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
  encoder: 'h264',
  container: 'mp4',
  crf: 24,
  preset: 'medium',
  targetMb: 0,
  maxWidth: 0,
  maxHeight: 0,
  fps: 0,
  audio: '128',
  keepStreams: false,
  hdrToSdr: false,
  fullGpuPipeline: false,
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

const ENCODER_META = [
  { id: 'h264_nvenc', cap: 'h264_nvenc', gpu: true, label: 'H.264 (NVIDIA GPU NVENC) — 极速低 CPU' },
  { id: 'hevc_nvenc', cap: 'hevc_nvenc', gpu: true, label: 'H.265 (NVIDIA GPU NVENC) — 极速小体积' },
  { id: 'av1_nvenc', cap: 'av1_nvenc', gpu: true, label: 'AV1 (NVIDIA RTX 40+ NVENC) — 极速高压缩' },
  { id: 'h264_qsv', cap: 'h264_qsv', gpu: true, label: 'H.264 (Intel GPU QSV) — 核显/独显加速' },
  { id: 'hevc_qsv', cap: 'hevc_qsv', gpu: true, label: 'H.265 (Intel GPU QSV) — 核显/独显加速' },
  { id: 'av1_qsv', cap: 'av1_qsv', gpu: true, label: 'AV1 (Intel Arc QSV) — 硬件加速' },
  { id: 'h264_amf', cap: 'h264_amf', gpu: true, label: 'H.264 (AMD GPU AMF) — AMD 显卡加速' },
  { id: 'hevc_amf', cap: 'hevc_amf', gpu: true, label: 'H.265 (AMD GPU AMF) — AMD 显卡加速' },
  { id: 'av1_amf', cap: 'av1_amf', gpu: true, label: 'AV1 (AMD RX 7000+ AMF) — 硬件加速' },
  { id: 'h264_videotoolbox', cap: 'h264_videotoolbox', gpu: true, label: 'H.264 (Apple VideoToolbox)' },
  { id: 'hevc_videotoolbox', cap: 'hevc_videotoolbox', gpu: true, label: 'H.265 (Apple VideoToolbox)' },
  { id: 'h264', cap: 'x264', gpu: false, label: 'H.264 (CPU libx264) — 兼容性最好' },
  { id: 'h265', cap: 'x265', gpu: false, label: 'H.265 (CPU libx265) — 体积更小，兼容性一般' },
  { id: 'av1', cap: 'svtav1', gpu: false, label: 'AV1 (CPU SVT-AV1) — 压缩率高，编码较慢' },
];

const PRESET_META = [
  ['ultrafast', 'ultrafast（极快，体积最大）'],
  ['superfast', 'superfast（超快）'],
  ['veryfast', 'veryfast（很快）'],
  ['faster', 'faster（较快）'],
  ['fast', 'fast（快）'],
  ['medium', 'medium（均衡，默认）'],
  ['slow', 'slow（较慢，体积更小）'],
  ['slower', 'slower（很慢）'],
  ['veryslow', 'veryslow（最慢，体积最小）'],
];

const AUDIO_BASE = [
  { value: '128', label: '128 kbps AAC（默认）' },
  { value: '96', label: '96 kbps AAC（更小）' },
  { value: '192', label: '192 kbps AAC' },
  { value: '256', label: '256 kbps AAC' },
  { value: '320', label: '320 kbps AAC' },
  { value: 'copy', label: '复制原音频（不重新编码）' },
  { value: 'none', label: '移除音频' },
];

export function viewVideos(container) {
  const state = loadSaved('videos', DEFAULTS);
  const persist = () => saveState('videos', state);
  persist();

  const engines = store.status ? store.status.engines : null;
  const ff = engines ? engines.ffmpeg : null;
  const ffOk = !!(ff && ff.available);
  const caps = (ff && ff.encoders) || {};

  const availGpuList = ENCODER_META.filter((e) => e.gpu && ffOk && caps[e.cap]);

  function encoderOptions() {
    const cpuList = ENCODER_META.filter((e) => !e.gpu);
    return [...availGpuList, ...cpuList].map((e) => ({
      value: e.id,
      label: `${e.gpu ? '[GPU] ' : ''}${e.label}${ffOk && caps[e.cap] ? '' : '（不可用）'}`,
      disabled: !(ffOk && caps[e.cap]),
    }));
  }

  if (!ffOk || !caps[ENCODER_META.find((e) => e.id === state.encoder)?.cap]) {
    const firstOk = ENCODER_META.find((e) => ffOk && caps[e.cap]);
    state.encoder = firstOk ? firstOk.id : 'h264';
    persist();
  } else if (!ENCODER_META.some((e) => e.id === state.encoder)) {
    state.encoder = 'h264';
  }

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  /* ---------------- source ---------------- */

  const folderInput = folderField({
    value: state.folder,
    placeholder: '输入或选择视频文件夹路径',
    title: '选择视频源文件夹',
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
  const scanBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '扫描文件夹');
  scanBtn.addEventListener('click', () => doScan());
  scanBtn.disabled = !ffOk;

  const srcFmtList = Array.isArray(state.sourceFormats) ? state.sourceFormats : [];
  const srcFmtWrap = h(
    'div',
    { class: 'tags' },
    ...['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'ts', 'flv', 'wmv', 'mpg', 'mpeg', '3gp'].map((ext) => {
      const chk = checkbox({
        label: ext.toUpperCase(),
        checked: srcFmtList.includes(ext),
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

  const filesHint = h('div', { class: 'note-line' });
  const syncFilesHint = () => {
    const list = Array.isArray(state.files) ? state.files : [];
    if (!list.length) {
      filesHint.textContent = '';
      return;
    }
    filesHint.textContent = `已直接选择 ${list.length} 个视频（将忽略上方文件夹设置）：${list.slice(0, 3).map((p) => p.split(/[\\/]/).pop()).join('、')}${list.length > 3 ? ' 等' : ''}`;
  };
  syncFilesHint();

  const pickFilesBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        const picked = await pickFiles({ title: '选择一个或多个视频文件', multiple: true, filter: 'video' });
        if (picked.length) {
          state.files = picked;
          persist();
          syncFilesHint();
          toast(`已选择 ${picked.length} 个视频文件`, 'ok');
        }
      },
    },
    '选单个/多个视频'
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

  const presetsWrap = h('div', { class: 'tags' });
  const renderPresets = () => {
    clear(presetsWrap);
    const firstGpu = availGpuList[0];
    const builtin = [
      { name: '手机录像归档（H.265 CRF27 · 省50~70%空间）', patch: { encoder: 'h265', container: 'mp4', crf: 27, preset: 'medium', fps: 0, audio: '128', targetMb: 0, skipIfLarger: true } },
      { name: '录屏极致省空间（H.265 CRF28 · 30fps · 96k）', patch: { encoder: 'h265', container: 'mp4', crf: 28, preset: 'medium', fps: 30, audio: '96', targetMb: 0, skipIfLarger: true } },
      ...(caps.svtav1 ? [{ name: '夜间极限归档（AV1 CRF32 · 体积最小）', patch: { encoder: 'av1', container: 'mp4', crf: 32, preset: 'medium', audio: '96', targetMb: 0, skipIfLarger: true } }] : []),
      ...(firstGpu ? [{ name: `白天 GPU 快速归档（${firstGpu.id}）`, patch: { encoder: firstGpu.id, container: 'mp4', crf: 26, preset: 'medium', targetMb: 0, skipIfLarger: true } }] : []),
      { name: '仅非 MP4 转 MP4（跳过已有 MP4）', patch: { sourceFormats: ['mkv', 'mov', 'avi', 'flv', 'wmv', 'ts', 'webm'], container: 'mp4', skipIfLarger: false } },
    ];
    const custom = ((store.status && store.status.config && store.status.config.presets) || []).filter((p) => p.kind === 'video');
    for (const p of [...builtin, ...custom]) {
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
              viewVideos(container);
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
            const name = window.prompt('输入新视频预设名称（例如：夜间 H.265 归档）');
            if (!name || !name.trim()) return;
            const curPresets = [...((store.status && store.status.config && store.status.config.presets) || [])];
            curPresets.push({
              id: `vid-${Date.now().toString(36)}`,
              kind: 'video',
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
      field('快捷预设方案', presetsWrap, '一键切换常用转码方案或显卡加速方案', 'span-2'),
      field(
        '视频文件夹',
        folderInput.el,
        '支持 MP4 / MKV / MOV / AVI / WebM / M4V / TS / FLV / WMV / MPG / 3GP。',
        'span-2'
      ),
      field('或直接选择视频文件', h('div', null, h('div', { class: 'btn-row' }, pickFilesBtn, clearFilesBtn), filesHint), null, 'span-2'),
      field('源格式过滤（留空 = 全部视频格式）', srcFmtWrap, '例如只勾选 MKV / MOV 转 MP4，则会跳过已有的 MP4 文件', 'span-2'),
      h('div', { class: 'field' }, recursiveChk.el, h('div', { class: 'field-hint' }, '递归处理所有子目录')),
      h('div', { class: 'field' }, h('div', { class: 'btn-row' }, scanBtn), h('div', { class: 'field-hint' }, '扫描只统计匹配文件，不会修改任何文件'))
    ),
    scanResult
  );

  /* ---------------- video settings ---------------- */

  const encoderSel = select({
    value: state.encoder,
    options: encoderOptions(),
    onChange: (v) => {
      state.encoder = v;
      persist();
      syncEncoderNote();
    },
  });

  const encoderNote = h('div', { class: 'note-line' });

  function syncEncoderNote() {
    clear(encoderNote);
    const meta = ENCODER_META.find((e) => e.id === state.encoder);
    const lines = [];
    if (meta) {
      const desc =
        meta.id === 'h264'
          ? '兼容性最好，几乎所有播放器/浏览器都支持。'
          : meta.id === 'h265'
            ? '体积更小，兼容性一般；输出 MP4 时会加上 hvc1 标签以兼容 Apple 设备。'
            : '压缩率最高，但编码较慢；需要 ffmpeg 构建包含 libsvtav1，预设会映射为 SVT-AV1 速度档位。';
      lines.push(h('div', null, desc));
    }
    if (Number(state.targetMb) > 0) {
      lines.push(
        h(
          'div',
          null,
          state.encoder === 'h264'
            ? '按目标大小：H.264 启用两遍编码，体积更接近目标；音频码率计入预算。'
            : '按目标大小：当前编码器使用单遍码率控制（两遍编码仅支持 H.264）；音频码率计入预算。'
        )
      );
    } else {
      lines.push(h('div', null, '输出统一为 MP4；未填写缩放时保持原分辨率；CRF 越小画质越高、体积越大（常用 18–28）。'));
    }
    encoderNote.append(...lines);
  }

  const crfSlider = slider({
    value: Number(state.crf) || 24,
    min: 0,
    max: 51,
    onInput: (v) => {
      state.crf = v;
      persist();
    },
  });
  const crfField = field('CRF 质量', crfSlider.el, '0–51，越小质量越高体积越大；常用 18–28。按目标大小压缩时忽略', 'span-2');

  const targetMbInput = numberInput({
    value: state.targetMb || 0,
    min: 0,
    max: 100000,
    step: 0.1,
    onInput: (v) => {
      const n = v === '' ? 0 : Math.max(0, Number(v));
      state.targetMb = Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
      if (state.targetMb > 0 && state.audio === 'copy') {
        state.audio = '128';
      }
      persist();
      syncOptionStates();
    },
  });

  const presetSel = select({
    value: state.preset,
    options: PRESET_META.map(([v, label]) => ({ value: v, label })),
    onChange: (v) => {
      state.preset = v;
      persist();
    },
  });

  const maxWidthInput = numberInput({
    value: state.maxWidth || 0,
    min: 0,
    max: 10000,
    step: 2,
    onInput: (v) => {
      state.maxWidth = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });

  const maxHeightInput = numberInput({
    value: state.maxHeight || 0,
    min: 0,
    max: 10000,
    step: 2,
    onInput: (v) => {
      state.maxHeight = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });

  const fpsInput = numberInput({
    value: state.fps || 0,
    min: 0,
    max: 240,
    step: 1,
    onInput: (v) => {
      state.fps = v === '' ? 0 : Math.max(0, Math.round(v));
      persist();
    },
  });

  const audioSel = select({
    value: state.audio,
    options: AUDIO_BASE,
    onChange: (v) => {
      state.audio = v;
      persist();
    },
  });

  function audioOptions() {
    const target = Number(state.targetMb) > 0;
    return AUDIO_BASE.map((o) => ({
      ...o,
      label: o.value === 'copy' && target ? '复制原音频（目标大小模式下不可用）' : o.label,
      disabled: o.value === 'copy' && target,
    }));
  }

  function syncOptionStates() {
    const targetOn = Number(state.targetMb) > 0;
    crfSlider.setDisabled(targetOn);
    const crfHint = crfField.querySelector('.field-hint');
    if (crfHint) {
      crfHint.textContent = targetOn
        ? '已启用目标大小模式，CRF 被忽略'
        : '0–51，越小质量越高体积越大；常用 18–28。按目标大小压缩时忽略';
    }
    audioSel.setOptions(audioOptions(), state.audio);
    if (audioSel.select.value !== state.audio) {
      state.audio = audioSel.select.value;
      persist();
    }
    syncEncoderNote();
  }

  const containerSel = select({
    value: state.container || 'mp4',
    options: [
      { value: 'mp4', label: 'MP4（通用首选）' },
      { value: 'mkv', label: 'MKV（最适合保留字幕与多音轨）' },
      { value: 'webm', label: 'WebM（仅 AV1 编码器）' },
    ],
    onChange: (v) => {
      state.container = v;
      persist();
    },
  });

  const keepStreamsChk = checkbox({
    label: '保留所有音轨与内嵌字幕流',
    checked: !!state.keepStreams,
    onChange: (v) => {
      state.keepStreams = v;
      persist();
    },
  });

  const hdrToSdrChk = checkbox({
    label: 'HDR 转 SDR（BT.2020 → BT.709，防发灰）',
    checked: !!state.hdrToSdr,
    onChange: (v) => {
      state.hdrToSdr = v;
      persist();
    },
  });

  const fullGpuChk = checkbox({
    label: '全链路 GPU 硬解 + 硬缩放（NVIDIA CUDA / Intel QSV，不兼容自动回退软解）',
    checked: !!state.fullGpuPipeline,
    onChange: (v) => {
      state.fullGpuPipeline = v;
      persist();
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

  const videoCard = h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-title' },
      h('h2', null, '视频压缩设置'),
      availGpuList.length
        ? h('span', { class: 'badge ok' }, `已探测 ${availGpuList.length} 个 GPU 硬件编码器`)
        : h('span', { class: 'badge muted' }, '仅 CPU 软件编码可用')
    ),
    h(
      'div',
      { class: 'grid-fields' },
      field('视频编码器（含自动探测 GPU）', encoderSel.el, null),
      field('输出容器', containerSel.el, '默认 MP4；需要无损保留复杂字幕建议选 MKV'),
      field('预设速度', presetSel.el, '越慢压缩率越高；GPU / AV1 会映射到对应速度档位'),
      field('目标大小 (MB)', targetMbInput, '0 = 关闭（使用 CRF）；填写后按目标体积控制码率，至少 0.1 MB'),
      crfField,
      field('最大宽度 (px)', maxWidthInput, '0 = 不限制；只缩小不放大，自动保持比例并对齐偶数'),
      field('最大高度 (px)', maxHeightInput, '0 = 不限制；只缩小不放大，自动保持比例并对齐偶数'),
      field('帧率 (fps)', fpsInput, '0 = 保持原帧率'),
      field('音频', audioSel.el, '默认 AAC 128 kbps；复制原音频在目标大小模式下不可用'),
      h('div', { class: 'field' }, keepStreamsChk.el, h('div', { class: 'field-hint' }, 'MP4 字幕将转为 mov_text，MKV 原样流拷贝')),
      h('div', { class: 'field' }, hdrToSdrChk.el, h('div', { class: 'field-hint' }, '仅当处理 10-bit HDR 素材且目标设备不支持 HDR 时开启')),
      h('div', { class: 'field span-2' }, fullGpuChk.el, h('div', { class: 'field-hint' }, '仅使用 NVENC/QSV 编码且未开启 HDR→SDR/改帧率时生效，4K 转码几乎 0 CPU 占用；遇不支持片源自动回退软解')),
      h('div', { class: 'field span-2' }, skipLargerChk.el, h('div', { class: 'field-hint' }, '若编码产物不小于原视频，则自动丢弃产物保留原文件'))
    ),
    encoderNote
  );

  /* ---------------- output ---------------- */

  const outputSection = buildOutputSection({
    state,
    onChange: persist,
    concurrencyHint: '0 = 自动按多核 CPU 最优配比（例如 32 核夜间自动 4 路×8 线程，最高 16）',
    concurrencyMax: 16,
  });

  const outputCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '输出与删除')),
    h(
      'div',
      { class: 'card-desc' },
      '默认原地覆盖并永久删除原文件；输出前会校验生成文件可识别为有效视频，校验通过后才替换原文件或删除原文件。非 MP4 源文件会输出为同名 .mp4。'
    ),
    outputSection.el
  );

  /* ---------------- actions ---------------- */

  function collectOptions() {
    return {
      recursive: state.recursive !== false,
      encoder: state.encoder,
      container: state.container || 'mp4',
      crf: Number(state.crf) || 0,
      preset: state.preset,
      targetMb: Number(state.targetMb) || 0,
      maxWidth: Number(state.maxWidth) || 0,
      maxHeight: Number(state.maxHeight) || 0,
      fps: Number(state.fps) || 0,
      audio: state.audio,
      keepStreams: !!state.keepStreams,
      hdrToSdr: !!state.hdrToSdr,
      fullGpuPipeline: !!state.fullGpuPipeline,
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

  async function doScan() {
    showError('');
    if (!ffOk) {
      const msg = '未检测到 ffmpeg，请先到“引擎与设置”安装或指定路径';
      showError(msg);
      clear(scanResult);
      scanResult.append(h('div', { class: 'banner error', style: 'margin-top:10px' }, msg));
      toast(msg, 'error');
      return;
    }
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
          kind: 'video',
          folder: state.folder,
          options: collectOptions(),
        });
        renderScanResult(scanResult, data);
      } catch (err) {
        const msg = err.message || String(err);
        clear(scanResult);
        scanResult.append(h('div', { class: 'banner error', style: 'margin-top:10px' }, `扫描失败：${msg}`));
        showError(msg);
        toast(msg, 'error');
      }
    });
  }

  const startBtn = h('button', { type: 'button', class: 'btn btn-lg' }, '开始压缩');
  startBtn.disabled = !ffOk;
  startBtn.addEventListener('click', async () => {
    showError('');
    const hasFiles = Array.isArray(state.files) && state.files.length > 0;
    if (!hasFiles && !String(state.folder || '').trim()) {
      showError('请先选择源文件夹或直接选择视频文件');
      return;
    }
    if (!hasFiles) rememberFolder(state.folder);
    persist();
    await withBusy(startBtn, async () => {
      try {
        const res = await post('/api/jobs/video', {
          folder: state.folder.trim(),
          files: hasFiles ? state.files : undefined,
          ...collectOptions(),
        });
        toast('视频压缩任务已创建', 'ok');
        location.hash = `#/jobs/${res.job.id}`;
      } catch (err) {
        showError(err.message || String(err));
        toast(err.message || '创建任务失败', 'error');
      }
    });
  });

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '视频压缩'), h('p', null, '选择文件夹或文件批量转码压缩视频，支持 CPU 与 GPU 硬件加速。')),
    h(
      'div',
      { class: 'tags' },
      ffOk
        ? h('span', { class: 'tag good' }, `ffmpeg ${ff.version || '可用'}`)
        : h('span', { class: 'tag' }, 'ffmpeg 未检测到'),
      ...availGpuList.slice(0, 3).map((g) => h('span', { class: 'tag good' }, `GPU: ${g.id}`))
    )
  );

  const ffBanner = ffOk
    ? null
    : h(
        'div',
        { class: 'banner warn' },
        '未检测到 ffmpeg，视频压缩不可用。请安装 ffmpeg 并放入 engines/' +
          (store.status ? store.status.platform : '<平台>') +
          ' 目录、加入系统 PATH，或在“引擎与设置”中指定路径。'
      );

  const actionHint = h(
    'div',
    { class: 'hint' },
    '任务会按顺序执行；可在“任务”页查看每个文件的实时进度与结果，并随时取消。'
  );
  const actionCard = h('section', { class: 'card' }, h('div', { class: 'action-bar' }, actionHint, startBtn));

  const wrap = h('div', null, head, errBox, ffBanner, sourceCard, videoCard, outputCard, actionCard);
  container.append(wrap);

  syncOptionStates();

  return () => {};
}
