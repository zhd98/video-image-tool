import { h, clear, withBusy, toast, fmtBytes } from '../dom.js';
import { post, get } from '../api.js';
import { store, setStatus } from '../store.js';
import { pickFolder } from '../folders.js';
import { field, textInput, folderField, rememberFolder } from '../shared.js';

const PLATFORM_LABEL = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

const ENGINE_META = [
  {
    key: 'ffmpeg',
    name: 'ffmpeg',
    desc: '视频压缩必需；图片后端支持 JPEG/PNG/WebP（WebP 取决于构建是否带 libwebp），PNG 为无损压缩。',
    pathLabel: 'ffmpeg 路径或所在文件夹',
  },
  {
    key: 'ffprobe',
    name: 'ffprobe',
    desc: '读取视频分辨率、时长、帧率；推荐与 ffmpeg 一起安装（同目录会自动发现）。没有 ffprobe 时会用 ffmpeg 解析信息。',
    pathLabel: 'ffprobe 路径或所在文件夹',
  },
  {
    key: 'magick',
    name: 'ImageMagick',
    desc: '可选图片后端。命令为 magick（旧版 ImageMagick 也支持 convert，自动尝试）；格式多但整体偏慢，无损支持 PNG/WebP。',
    pathLabel: 'ImageMagick 路径或所在文件夹',
  },
  {
    key: 'cwebp',
    name: 'cwebp',
    desc: '可选 WebP 专用编码器（libwebp 工具集）。仅输出 WebP，压缩效果好；缩放只支持单边（同时填写宽高时以宽度为准）。',
    pathLabel: 'cwebp 路径或所在文件夹',
  },
  {
    key: 'pngquant',
    name: 'pngquant',
    desc: '可选 PNG 有损调色板量化工具，压缩效果强。仅处理 PNG；本身不支持缩放，填写缩放时会自动借助 ffmpeg 预处理。',
    pathLabel: 'pngquant 路径或所在文件夹',
  },
];

const FORMAT_LABEL = { jpeg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF' };

export function viewEngines(container) {
  let status = store.status;
  let draft = {
    engines: { ...(status.config.engines || {}) },
    recycleDir: status.config.recycleDir || '',
  };

  function render() {
    clear(container);
    status = store.status;
    const engines = status.engines || {};
    const platformLabel = PLATFORM_LABEL[status.platform] || status.platform;
    const backendList = status.imageBackends || [];

    const errBox = h('div');
    const showError = (msg) => {
      clear(errBox);
      if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
    };

    /* ---------- info + save ---------- */

    const saveBtn = h('button', { type: 'button', class: 'btn' }, '保存并重新检测');

    const infoCard = h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, '运行环境与引擎说明')),
      h(
        'div',
        { class: 'grid-fields' },
        h(
          'div',
          { class: 'field span-2' },
          h('div', { class: 'field-label' }, '系统'),
          h(
            'div',
            { class: 'tags' },
            h('span', { class: 'tag' }, `${platformLabel} / ${status.arch}`),
            h('span', { class: 'tag' }, `Node ${status.node}`),
            h('span', { class: 'tag' }, `本地服务 ${location.origin}`)
          )
        ),
        h(
          'div',
          { class: 'field span-2' },
          h('div', { class: 'field-label' }, '引擎识别顺序'),
          h(
            'div',
            { class: 'field-hint' },
            '1) 本页下方指定路径（可执行文件或所在文件夹）；2) 项目 ',
            h('code', null, `engines/${status.platform}/`),
            ' 目录（也兼容 ', h('code', null, 'engines/'), ' 根目录）；3) 系统 PATH。',
            ' sharp 为 npm 内置依赖（随 ',
            h('code', null, 'npm install'),
            ' 安装），无需单独安装。'
          )
        )
      ),
      h(
        'div',
        { class: 'banner info' },
        '引擎与前端完全解耦：外部软件自行安装到系统或放入 engines 目录即可自动识别；也可以在本页指定路径。视频必须安装 ffmpeg（建议同时放 ffprobe）；图片默认使用内置 sharp，外部 CLI 可选。'
      )
    );

    /* ---------- sharp + engines cards ---------- */

    const cards = [];

    const sharp = engines.sharp || {};
    cards.push(
      h(
        'div',
        { class: `engine-card ${sharp.available ? 'on' : ''}` },
        h(
          'div',
          { class: 'engine-head' },
          h('h3', null, 'sharp（内置）'),
          h('span', { class: `badge ${sharp.available ? 'ok' : 'danger'}` }, sharp.available ? '可用' : '不可用')
        ),
        sharp.available
          ? h('div', { class: 'path-line' }, sharp.version || '内置')
          : h('div', { class: 'err-text' }, sharp.error || '加载失败'),
        h(
          'div',
          { class: 'desc' },
          '图片后端，npm 内置依赖。支持 JPEG / PNG / WebP / AVIF，批量处理最快，缩放、无损、目标大小都支持。'
        )
      )
    );

    for (const meta of ENGINE_META) {
      const eng = engines[meta.key] || {};
      const input = textInput({
        value: draft.engines[meta.key] || '',
        placeholder: '留空自动检测；填可执行文件路径，或该文件夹路径',
        mono: true,
        onInput: (v) => {
          draft.engines[meta.key] = v;
        },
      });
      const pickBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          title: '选择软件所在文件夹',
          onClick: async () => {
            const picked = await pickFolder({ initial: input.value.trim(), title: `选择 ${meta.name} 所在文件夹` });
            if (picked) {
              input.value = picked;
              draft.engines[meta.key] = picked;
              rememberFolder(picked);
            }
          },
        },
        '选文件夹'
      );

      const caps = [];
      if (meta.key === 'ffmpeg') {
        const enc = eng.encoders || {};
        const items = [
          ['x264', 'H.264 (libx264)', true],
          ['x265', 'H.265 (libx265)', true],
          ['svtav1', 'AV1 (libsvtav1)', true],
          ['libwebp', 'WebP (libwebp)', true],
        ];
        for (const [cap, label] of items) {
          if (enc[cap]) caps.push(h('span', { class: 'tag good' }, label));
          else if (eng.available) caps.push(h('span', { class: 'tag' }, `无 ${label}`));
        }
      }
      if (meta.key === 'magick' && eng.available) {
        const fmts = eng.formats || [];
        for (const f of ['jpeg', 'png', 'webp', 'avif']) {
          caps.push(h('span', { class: `tag ${fmts.includes(f) ? 'good' : ''}` }, FORMAT_LABEL[f]));
        }
      }

      const cardChildren = [
        h(
          'div',
          { class: 'engine-head' },
          h('h3', null, meta.name),
          h('span', { class: `badge ${eng.available ? 'ok' : 'muted'}` }, eng.available ? '可用' : '未检测到'),
          eng.available && eng.version ? h('span', { class: 'badge muted' }, eng.version) : null
        ),
        eng.available
          ? h(
              'div',
              null,
              h('div', { class: 'path-line' }, eng.path || '—'),
              h('div', { class: 'note-line' }, `来源：${eng.source || '—'}`)
            )
          : h('div', { class: 'err-text' }, eng.error || '未找到'),
        eng.warning ? h('div', { class: 'warn-text' }, eng.warning) : null,
        caps.length ? h('div', { class: 'tags' }, ...caps) : null,
        h('div', { class: 'desc' }, meta.desc),
        h('div', { class: 'field' }, h('div', { class: 'field-label' }, meta.pathLabel), h('div', { class: 'engine-input-row' }, input, pickBtn)),
      ];

      cards.push(h('div', { class: `engine-card ${eng.available ? 'on' : ''}` }, ...cardChildren));
    }

    const enginesCard = h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, '引擎状态与路径指定')),
      h('div', { class: 'card-desc' }, '外部引擎解耦安装：可放入 engines 目录、系统 PATH，或在这里手动指定（支持可执行文件本身或其所在文件夹）。'),
      h('div', { class: 'engine-grid' }, ...cards)
    );

    /* ---------- image backends table ---------- */

    const backendRows = backendList.map((b) =>
      h(
        'tr',
        null,
        h('td', null, b.name),
        h('td', null, h('span', { class: `badge ${b.available ? 'ok' : 'muted'}` }, b.available ? '可用' : '未检测到')),
        h('td', null, (b.formats || []).map((f) => FORMAT_LABEL[f] || f).join(' / ') || '—'),
        h(
          'td',
          null,
          (b.losslessFormats || []).length ? b.losslessFormats.map((f) => FORMAT_LABEL[f] || f).join(' / ') : '不支持'
        ),
        h('td', null, b.resize === 'both' ? '支持' : b.resize === 'single' ? '仅单边（宽度优先）' : '需 ffmpeg 协助'),
        h('td', { class: 'desc' }, b.desc || '')
      )
    );

    const backendTableCard = h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, '图片后端对比与自动选择')),
      h(
        'div',
        { class: 'card-desc' },
        '自动选择顺序：sharp → cwebp → pngquant → magick → ffmpeg，取第一个可用且满足当前格式/无损/缩放条件的后端；在图片压缩页也可以手动指定任意可用后端。'
      ),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'table backend-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', null, '后端'),
              h('th', null, '状态'),
              h('th', null, '输出格式'),
              h('th', null, '无损支持'),
              h('th', null, '缩放'),
              h('th', null, '差异与说明')
            )
          ),
          h('tbody', null, ...backendRows)
        )
      )
    );

    /* ---------- recycle + logs ---------- */

    const recycleField = folderField({
      value: draft.recycleDir,
      placeholder: '留空使用默认目录 data/recycle',
      title: '选择回收目录',
      onInput: (v) => {
        draft.recycleDir = v;
      },
    });

    const logsCard = h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, '回收目录与日志')),
      h(
        'div',
        { class: 'grid-fields' },
        field(
          '回收目录',
          recycleField.el,
          h('div', null, '勾选“移到回收目录”时，原文件会按 ', h('code', null, '<回收目录>/<任务ID>/<相对路径>'), ' 存放。留空使用默认：', h('code', null, status.config.defaultRecycleDir))
        ),
        h(
          'div',
          { class: 'field' },
          h('div', { class: 'field-label' }, '日志位置'),
          h('div', { class: 'field-hint' }, '服务日志：', h('code', null, 'data/logs/server.log'), '；操作日志（压缩/删除/回收/重命名）：', h('code', null, 'data/logs/operations.log'))
        )
      )
    );

    saveBtn.addEventListener('click', async () => {
      showError('');
      await withBusy(saveBtn, async () => {
        try {
          const res = await post('/api/config', {
            engines: draft.engines,
            recycleDir: draft.recycleDir,
          });
          const clean = { ...status, ...res };
          setStatus(clean);
          draft = {
            engines: { ...(clean.config.engines || {}) },
            recycleDir: clean.config.recycleDir || '',
          };
          toast('已保存配置并重新检测引擎', 'ok');
          render();
        } catch (err) {
          showError(err.message || String(err));
          toast(err.message || '保存失败', 'error');
        }
      });
    });

    const head = h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        null,
        h('h1', null, '引擎与设置'),
        h('p', null, '查看 ffmpeg / ffprobe / ImageMagick / cwebp / pngquant / sharp 的识别状态，可手动指定路径并重新检测。')
      ),
      h('div', { class: 'btn-row' }, saveBtn)
    );

    const note = h(
      'div',
      { class: 'note-line' },
      '提示：修改外部工具路径后点击“保存并重新检测”；保存后各页面的能力选项会按最新检测结果生效。'
    );

    container.append(h('div', null, head, errBox, infoCard, enginesCard, backendTableCard, logsCard, note));
  }

  render();
  return () => {};
}
