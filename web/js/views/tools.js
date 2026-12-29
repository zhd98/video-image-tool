import { h, clear, withBusy, toast, fmtBytes, fmtDuration } from '../dom.js';
import { post } from '../api.js';
import { store } from '../store.js';
import { pickFiles } from '../folders.js';
import { field, textInput, numberInput, checkbox, select, folderField } from '../shared.js';

function openOutputBtn(outPath) {
  return h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        try {
          await post('/api/fs/open', { path: outPath });
        } catch (err) {
          toast(err.message || '无法打开目录', 'error');
        }
      },
    },
    '打开所在文件夹'
  );
}

export function viewTools(container) {
  const ff = store.status && store.status.engines && store.status.engines.ffmpeg;
  const ffOk = !!(ff && ff.available);

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '媒体工具'), h('p', null, '基于 ffmpeg 的高频衍生实用工具：无损剪辑、批量提取音频、转 GIF/动图/封面、无损合并。')),
    h(
      'div',
      { class: 'tags' },
      ffOk ? h('span', { class: 'tag good' }, `ffmpeg ${ff.version || '可用'}`) : h('span', { class: 'tag' }, 'ffmpeg 未检测到')
    )
  );

  const warnBanner = ffOk
    ? null
    : h('div', { class: 'banner warn' }, '未检测到 ffmpeg，媒体工具暂不可用。请先到“引擎与设置”页下载或配置 ffmpeg。');

  /* ==================== 1. 视频剪切 ==================== */
  const trimState = { input: '', start: '00:00:00', end: '00:00:30', lossless: true, outputDir: '' };
  const trimFileIn = textInput({ value: '', placeholder: '选择或输入源视频路径', mono: true, onInput: (v) => (trimState.input = v) });
  const trimPickBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        const list = await pickFiles({ title: '选择要剪切的视频', multiple: false, filter: 'video' });
        if (list.length) {
          trimState.input = list[0];
          trimFileIn.value = list[0];
        }
      },
    },
    '选视频'
  );
  const trimStartIn = textInput({ value: trimState.start, placeholder: '如 00:00:10 或 10', mono: true, onInput: (v) => (trimState.start = v) });
  const trimEndIn = textInput({ value: trimState.end, placeholder: '如 00:01:30 或 90（留空到结尾）', mono: true, onInput: (v) => (trimState.end = v) });
  const trimLosslessChk = checkbox({ label: '无损极速剪切（-c copy，秒级完成，按关键帧对齐）', checked: true, onChange: (v) => (trimState.lossless = v) });
  const trimOutDir = folderField({ value: '', placeholder: '留空则输出到源视频同目录', title: '选择输出目录', onInput: (v) => (trimState.outputDir = v) });
  const trimResult = h('div');
  const trimRunBtn = h('button', { type: 'button', class: 'btn', disabled: !ffOk }, '开始剪切');
  trimRunBtn.addEventListener('click', async () => {
    clear(trimResult);
    await withBusy(trimRunBtn, async () => {
      try {
        const r = await post('/api/tools/trim', trimState);
        toast('视频剪切完成', 'ok');
        trimResult.append(
          h(
            'div',
            { class: 'banner info', style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
            h('span', null, `已输出：${r.output}（${fmtBytes(r.size)}，耗时 ${fmtDuration(r.ms)}）`),
            openOutputBtn(r.output)
          )
        );
      } catch (err) {
        trimResult.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  const trimCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '视频无损剪切 / 截取')),
    h(
      'div',
      { class: 'grid-fields' },
      field('源视频文件', h('div', { class: 'engine-input-row' }, trimFileIn, trimPickBtn), null, 'span-2'),
      field('开始时间', trimStartIn, '支持秒数或 HH:MM:SS'),
      field('结束时间', trimEndIn, '留空表示截到视频末尾'),
      field('输出目录（可选）', trimOutDir.el, null, 'span-2'),
      h('div', { class: 'field span-2' }, trimLosslessChk.el)
    ),
    h('div', { class: 'btn-row', style: 'margin-top:12px' }, trimRunBtn),
    trimResult
  );

  /* ==================== 2. 批量提取音频 ==================== */
  const audioState = { files: [], format: 'mp3', bitrate: '192', outputDir: '' };
  const audioFilesBox = h('div', { class: 'note-line' }, '尚未选择文件');
  const audioPickBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost',
      onClick: async () => {
        const list = await pickFiles({ title: '选择一个或多个视频文件', multiple: true, filter: 'video' });
        if (list.length) {
          audioState.files = list;
          audioFilesBox.textContent = `已选 ${list.length} 个文件：${list.slice(0, 3).map((p) => p.split(/[\\/]/).pop()).join('、')}${list.length > 3 ? ' 等' : ''}`;
        }
      },
    },
    '选择视频文件（可多选）'
  );
  const audioFmtSel = select({
    value: 'mp3',
    options: [
      { value: 'mp3', label: 'MP3（最通用）' },
      { value: 'aac', label: 'AAC (.m4a)' },
      { value: 'flac', label: 'FLAC（无损）' },
      { value: 'wav', label: 'WAV（无压缩 PCM）' },
      { value: 'copy', label: '直接复制原音轨 (.mka，极速无损)' },
    ],
    onChange: (v) => (audioState.format = v),
  });
  const audioBitSel = select({
    value: '192',
    options: [
      { value: '128', label: '128 kbps' },
      { value: '192', label: '192 kbps（推荐）' },
      { value: '256', label: '256 kbps' },
      { value: '320', label: '320 kbps' },
    ],
    onChange: (v) => (audioState.bitrate = v),
  });
  const audioOutDir = folderField({ value: '', placeholder: '留空则输出到各自源文件同目录', title: '选择音频输出目录', onInput: (v) => (audioState.outputDir = v) });
  const audioResult = h('div');
  const audioRunBtn = h('button', { type: 'button', class: 'btn', disabled: !ffOk }, '开始提取音频');
  audioRunBtn.addEventListener('click', async () => {
    clear(audioResult);
    await withBusy(audioRunBtn, async () => {
      try {
        const r = await post('/api/tools/extract-audio', audioState);
        toast(`提取完成：成功 ${r.succeeded}/${r.total}`, 'ok');
        const firstOut = r.results && r.results.find((x) => x.ok);
        audioResult.append(
          h(
            'div',
            { class: 'banner info', style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
            h('span', null, `完成：成功 ${r.succeeded} 个，失败 ${r.failed} 个`),
            firstOut ? openOutputBtn(firstOut.output) : null
          )
        );
      } catch (err) {
        audioResult.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  const audioCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '批量提取音频')),
    h(
      'div',
      { class: 'grid-fields' },
      h('div', { class: 'field span-2' }, h('div', { class: 'btn-row' }, audioPickBtn), audioFilesBox),
      field('输出格式', audioFmtSel),
      field('音频码率（MP3 / AAC 生效）', audioBitSel),
      field('输出目录（可选）', audioOutDir.el, null, 'span-2')
    ),
    h('div', { class: 'btn-row', style: 'margin-top:12px' }, audioRunBtn),
    audioResult
  );

  /* ==================== 3. 视频转 GIF / 动态 WebP / 封面 ==================== */
  const clipState = { input: '', mode: 'gif', start: '00:00:00', duration: 5, width: 480, fps: 12, outputDir: '' };
  const clipFileIn = textInput({ value: '', placeholder: '选择或输入源视频路径', mono: true, onInput: (v) => (clipState.input = v) });
  const clipPickBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onClick: async () => {
        const list = await pickFiles({ title: '选择源视频', multiple: false, filter: 'video' });
        if (list.length) {
          clipState.input = list[0];
          clipFileIn.value = list[0];
        }
      },
    },
    '选视频'
  );
  const clipModeSel = select({
    value: 'gif',
    options: [
      { value: 'gif', label: '高质量 GIF 动图（调色板优化）' },
      { value: 'webp', label: '动态 WebP（体积更小画质更好）' },
      { value: 'thumbnail', label: '截取单帧封面图 (.jpg)' },
    ],
    onChange: (v) => (clipState.mode = v),
  });
  const clipStartIn = textInput({ value: '00:00:00', mono: true, onInput: (v) => (clipState.start = v) });
  const clipDurIn = numberInput({ value: 5, min: 0.5, max: 120, step: 0.5, onInput: (v) => (clipState.duration = v || 5) });
  const clipWidthIn = numberInput({ value: 480, min: 64, max: 3840, step: 10, onInput: (v) => (clipState.width = v || 480) });
  const clipFpsIn = numberInput({ value: 12, min: 1, max: 30, step: 1, onInput: (v) => (clipState.fps = v || 12) });
  const clipOutDir = folderField({ value: '', placeholder: '留空则输出到源视频同目录', title: '选择输出目录', onInput: (v) => (clipState.outputDir = v) });
  const clipResult = h('div');
  const clipRunBtn = h('button', { type: 'button', class: 'btn', disabled: !ffOk }, '开始生成');
  clipRunBtn.addEventListener('click', async () => {
    clear(clipResult);
    await withBusy(clipRunBtn, async () => {
      try {
        const r = await post('/api/tools/clip', clipState);
        toast('生成完成', 'ok');
        clipResult.append(
          h(
            'div',
            { class: 'banner info', style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
            h('span', null, `已生成：${r.output}（${fmtBytes(r.size)}，耗时 ${fmtDuration(r.ms)}）`),
            openOutputBtn(r.output)
          )
        );
      } catch (err) {
        clipResult.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  const clipCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '视频转 GIF / 动态 WebP / 截封面')),
    h(
      'div',
      { class: 'grid-fields' },
      field('源视频文件', h('div', { class: 'engine-input-row' }, clipFileIn, clipPickBtn), null, 'span-2'),
      field('输出类型', clipModeSel),
      field('起始时间', clipStartIn, '秒数或 HH:MM:SS'),
      field('持续时长（秒）', clipDurIn, '仅 GIF / 动态 WebP 生效'),
      field('最大宽度（px）', clipWidthIn, '保持比例自动计算高度'),
      field('帧率（FPS）', clipFpsIn, '建议 10–15'),
      field('输出目录（可选）', clipOutDir.el)
    ),
    h('div', { class: 'btn-row', style: 'margin-top:12px' }, clipRunBtn),
    clipResult
  );

  /* ==================== 4. 视频无损合并 ==================== */
  const concatState = { files: [], outputName: 'merged', outputDir: '' };
  const concatListBox = h('div', { class: 'note-line' }, '尚未选择视频（至少选 2 个同编码视频）');
  const concatPickBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost',
      onClick: async () => {
        const list = await pickFiles({ title: '按顺序选择要合并的视频（至少 2 个）', multiple: true, filter: 'video' });
        if (list.length) {
          concatState.files = list;
          concatListBox.textContent = `已选 ${list.length} 个文件：` + list.map((p, i) => `${i + 1}. ${p.split(/[\\/]/).pop()}`).join(' → ');
        }
      },
    },
    '选择要合并的视频（多选）'
  );
  const concatNameIn = textInput({ value: 'merged', placeholder: '输出文件名（不含后缀）', onInput: (v) => (concatState.outputName = v) });
  const concatOutDir = folderField({ value: '', placeholder: '留空则输出到首个视频同目录', title: '选择输出目录', onInput: (v) => (concatState.outputDir = v) });
  const concatResult = h('div');
  const concatRunBtn = h('button', { type: 'button', class: 'btn', disabled: !ffOk }, '无损合并');
  concatRunBtn.addEventListener('click', async () => {
    clear(concatResult);
    await withBusy(concatRunBtn, async () => {
      try {
        const r = await post('/api/tools/concat', concatState);
        toast('视频合并完成', 'ok');
        concatResult.append(
          h(
            'div',
            { class: 'banner info', style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
            h('span', null, `已合并：${r.output}（${fmtBytes(r.size)}，耗时 ${fmtDuration(r.ms)}）`),
            openOutputBtn(r.output)
          )
        );
      } catch (err) {
        concatResult.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  const concatCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '视频无损合并（Concat）')),
    h('div', { class: 'card-desc' }, '使用 ffmpeg concat 解复用器直接流拷贝合并（不重新编码，秒级完成），要求各片段编码与分辨率一致。'),
    h(
      'div',
      { class: 'grid-fields' },
      h('div', { class: 'field span-2' }, h('div', { class: 'btn-row' }, concatPickBtn), concatListBox),
      field('输出文件名（不含后缀）', concatNameIn),
      field('输出目录（可选）', concatOutDir.el)
    ),
    h('div', { class: 'btn-row', style: 'margin-top:12px' }, concatRunBtn),
    concatResult
  );

  container.append(h('div', null, head, warnBanner, trimCard, audioCard, clipCard, concatCard));
  return () => {};
}
