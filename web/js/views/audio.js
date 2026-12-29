import { h, clear, withBusy, toast } from '../dom.js';
import { post } from '../api.js';
import { store } from '../store.js';
import { pickFiles } from '../folders.js';
import {
  loadSaved,
  saveState,
  field,
  checkbox,
  select,
  folderField,
  buildOutputSection,
  renderScanResult,
  rememberFolder,
} from '../shared.js';

const DEFAULTS = {
  folder: '',
  files: [],
  recursive: true,
  format: 'opus',
  bitrate: '96',
  channels: 0,
  sampleRate: 0,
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

const AUDIO_PRESETS = [
  { name: '语音/会议录音（Opus 48k 单声道 · 省90%+）', patch: { format: 'opus', bitrate: '48', channels: 1, sampleRate: 24000, skipIfLarger: true } },
  { name: '音乐高性价比归档（Opus 128k 立体声）', patch: { format: 'opus', bitrate: '128', channels: 0, sampleRate: 0, skipIfLarger: true } },
  { name: '手机通用归档（AAC 128k .m4a）', patch: { format: 'aac', bitrate: '128', channels: 0, sampleRate: 0, skipIfLarger: true } },
  { name: '全平台兼容（MP3 192k）', patch: { format: 'mp3', bitrate: '192', channels: 0, sampleRate: 0, skipIfLarger: true } },
  { name: '无损音乐压缩（WAV → FLAC）', patch: { sourceFormats: ['wav', 'aiff'], format: 'flac', channels: 0, sampleRate: 0, skipIfLarger: true } },
];

export function viewAudio(container) {
  const state = loadSaved('audio', DEFAULTS);
  const persist = () => saveState('audio', state);
  persist();

  const ff = store.status && store.status.engines && store.status.engines.ffmpeg;
  const ffOk = !!(ff && ff.available);

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  const folderInput = folderField({
    value: state.folder,
    placeholder: '输入或选择音频文件夹路径',
    title: '选择音频源文件夹',
    onInput: (v) => {
      state.folder = v;
      persist();
    },
  });

  const filesHint = h('div', { class: 'note-line' });
  const syncFilesHint = () => {
    const list = Array.isArray(state.files) ? state.files : [];
    filesHint.textContent = list.length
      ? `已直接选择 ${list.length} 个音频：${list.slice(0, 3).map((p) => p.split(/[\\/]/).pop()).join('、')}${list.length > 3 ? ' 等' : ''}`
      : '';
  };
  syncFilesHint();

  const pickFilesBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        const picked = await pickFiles({ title: '选择一个或多个音频文件', multiple: true, filter: 'all' });
        if (picked.length) {
          state.files = picked;
          persist();
          syncFilesHint();
        }
      },
    },
    '选单个/多个音频'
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
    ...['wav', 'flac', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'amr', 'ape', 'mka'].map((ext) => {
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

  const presetsWrap = h(
    'div',
    { class: 'tags' },
    ...AUDIO_PRESETS.map((p) =>
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onClick: () => {
            Object.assign(state, p.patch);
            persist();
            toast(`已应用预设：${p.name}`, 'ok');
            clear(container);
            viewAudio(container);
          },
        },
        p.name
      )
    )
  );

  const scanResult = h('div');
  const scanBtn = h('button', { type: 'button', class: 'btn btn-ghost', disabled: !ffOk }, '扫描文件夹');
  scanBtn.addEventListener('click', async () => {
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
        const data = await post('/api/scan', { kind: 'audio', folder: state.folder, options: collectOptions() });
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
    h('div', { class: 'card-title' }, h('h2', null, '音频源与快捷预设')),
    h(
      'div',
      { class: 'grid-fields' },
      field('归档快捷预设', presetsWrap, '针对录音、会议、音乐归档优化的省空间参数', 'span-2'),
      field('音频文件夹', folderInput.el, '支持 WAV / FLAC / MP3 / M4A / AAC / OGG / OPUS / WMA / AIFF / AMR / APE', 'span-2'),
      field('或直接选择音频文件', h('div', null, h('div', { class: 'btn-row' }, pickFilesBtn, clearFilesBtn), filesHint), null, 'span-2'),
      field('源格式过滤（留空 = 全部音频格式）', srcFmtWrap, '例如只勾选 WAV/FLAC 压缩，跳过已有 MP3/Opus', 'span-2'),
      h('div', { class: 'field' }, recursiveChk.el),
      h('div', { class: 'field' }, h('div', { class: 'btn-row' }, scanBtn))
    ),
    scanResult
  );

  const fmtSel = select({
    value: state.format,
    options: [
      { value: 'opus', label: 'Opus (.opus) — 压缩率最高，语音/音乐首选' },
      { value: 'aac', label: 'AAC (.m4a) — 苹果/手机生态通用' },
      { value: 'mp3', label: 'MP3 (.mp3) — 全平台最兼容' },
      { value: 'flac', label: 'FLAC (.flac) — 无损压缩归档' },
    ],
    onChange: (v) => {
      state.format = v;
      bitrateSel.select.disabled = v === 'flac';
      persist();
    },
  });

  const bitrateSel = select({
    value: String(state.bitrate || '96'),
    options: [
      { value: '32', label: '32 kbps（极小语音）' },
      { value: '48', label: '48 kbps（Opus 语音推荐）' },
      { value: '64', label: '64 kbps（清晰语音/播客）' },
      { value: '96', label: '96 kbps（Opus 日常均衡）' },
      { value: '128', label: '128 kbps（Opus/AAC 音乐推荐）' },
      { value: '160', label: '160 kbps（高音质音乐）' },
      { value: '192', label: '192 kbps（MP3 推荐）' },
      { value: '256', label: '256 kbps' },
      { value: '320', label: '320 kbps（极高码率）' },
    ],
    onChange: (v) => {
      state.bitrate = v;
      persist();
    },
  });
  bitrateSel.select.disabled = state.format === 'flac';

  const chSel = select({
    value: String(state.channels || 0),
    options: [
      { value: '0', label: '保持原声道' },
      { value: '1', label: '单声道（语音/会议录音再省近一半）' },
      { value: '2', label: '立体声' },
    ],
    onChange: (v) => {
      state.channels = Number(v) || 0;
      persist();
    },
  });

  const srSel = select({
    value: String(state.sampleRate || 0),
    options: [
      { value: '0', label: '保持原采样率' },
      { value: '48000', label: '48000 Hz（Opus 标准）' },
      { value: '44100', label: '44100 Hz（CD 标准）' },
      { value: '24000', label: '24000 Hz（清晰语音）' },
      { value: '16000', label: '16000 Hz（极限语音体积）' },
    ],
    onChange: (v) => {
      state.sampleRate = Number(v) || 0;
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

  const optsCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '音频压缩设置')),
    h(
      'div',
      { class: 'grid-fields' },
      field('目标格式', fmtSel.el),
      field('码率（FLAC 无损时忽略）', bitrateSel.el),
      field('声道', chSel.el),
      field('采样率', srSel.el),
      h('div', { class: 'field span-2' }, skipLargerChk.el)
    )
  );

  const outputSection = buildOutputSection({
    state,
    onChange: persist,
    concurrencyHint: '0 = 自动按 CPU 核心数满载（音频单路轻载，支持最高 64 并发）',
    concurrencyMax: 64,
  });

  const outputCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '输出与删除')),
    outputSection.el
  );

  function collectOptions() {
    return {
      recursive: state.recursive !== false,
      format: state.format,
      bitrate: state.bitrate,
      channels: Number(state.channels) || 0,
      sampleRate: Number(state.sampleRate) || 0,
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

  const startBtn = h('button', { type: 'button', class: 'btn btn-lg', disabled: !ffOk }, '开始压缩音频');
  startBtn.addEventListener('click', async () => {
    showError('');
    const hasFiles = Array.isArray(state.files) && state.files.length > 0;
    if (!hasFiles && !String(state.folder || '').trim()) {
      showError('请先选择音频文件夹或直接选择音频文件');
      return;
    }
    if (!hasFiles) rememberFolder(state.folder);
    persist();
    await withBusy(startBtn, async () => {
      try {
        const res = await post('/api/jobs/audio', {
          folder: state.folder.trim(),
          files: hasFiles ? state.files : undefined,
          ...collectOptions(),
        });
        toast('音频压缩任务已创建', 'ok');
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
    h('div', null, h('h1', null, '音频压缩'), h('p', null, '批量将语音备忘录、会议录音、无损音乐压缩为 Opus / AAC / MP3 / FLAC 归档，零新依赖复用 ffmpeg。')),
    h('div', { class: 'tags' }, ffOk ? h('span', { class: 'tag good' }, `ffmpeg ${ff.version || '可用'}`) : h('span', { class: 'tag' }, 'ffmpeg 未检测到'))
  );

  const warn = ffOk ? null : h('div', { class: 'banner warn' }, '未检测到 ffmpeg，请先到“引擎与设置”页下载或配置 ffmpeg。');
  const actionCard = h('section', { class: 'card' }, h('div', { class: 'action-bar' }, h('div', { class: 'hint' }, '进入“任务”页可实时查看进度并随时暂停/取消。'), startBtn));

  container.append(h('div', null, head, errBox, warn, sourceCard, optsCard, outputCard, actionCard));
  return () => {};
}
