import { h, clear, withBusy, toast, fmtBytes } from '../dom.js';
import { post, get } from '../api.js';
import { store, setStatus, requestNotifyPermission } from '../store.js';
import { pickFolder } from '../folders.js';
import { field, textInput, numberInput, checkbox, select, folderField, rememberFolder } from '../shared.js';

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
    downloadUrl: 'https://ffmpeg.org/download.html',
  },
  {
    key: 'ffprobe',
    name: 'ffprobe',
    desc: '读取视频分辨率、时长、帧率；推荐与 ffmpeg 一起安装（同目录会自动发现）。没有 ffprobe 时会用 ffmpeg 解析信息。',
    pathLabel: 'ffprobe 路径或所在文件夹',
    downloadUrl: 'https://ffmpeg.org/download.html',
  },
  {
    key: 'magick',
    name: 'ImageMagick',
    desc: '可选图片后端。命令为 magick（旧版 ImageMagick 也支持 convert，自动尝试）；格式多但整体偏慢，无损支持 PNG/WebP。',
    pathLabel: 'ImageMagick 路径或所在文件夹',
    downloadUrl: 'https://imagemagick.org/script/download.php',
  },
  {
    key: 'cwebp',
    name: 'cwebp',
    desc: '可选 WebP 专用编码器（libwebp 工具集）。仅输出 WebP，压缩效果好；缩放只支持单边（同时填写宽高时以宽度为准）。',
    pathLabel: 'cwebp 路径或所在文件夹',
    downloadUrl: 'https://developers.google.com/speed/webp/download',
  },
  {
    key: 'pngquant',
    name: 'pngquant',
    desc: '可选 PNG 有损调色板量化工具，压缩效果强。仅处理 PNG；本身不支持缩放，填写缩放时会自动借助 ffmpeg 预处理。',
    pathLabel: 'pngquant 路径或所在文件夹',
    downloadUrl: 'https://pngquant.org/',
  },
  {
    key: 'cjpegli',
    name: 'Jpegli (cjpegli)',
    desc: '特种引擎（libjxl 工具集内含）：Google 新一代 JPEG 编码器，100% 兼容普通 JPG，同画质比传统 JPG 小 20~35%，适合相册兼容归档。',
    pathLabel: 'cjpegli 路径或所在文件夹',
    downloadUrl: 'https://github.com/libjxl/libjxl/releases',
  },
  {
    key: 'cjxl',
    name: 'JPEG XL (cjxl)',
    desc: '特种引擎（libjxl 工具集内含）：下一代归档图片格式，支持极高压缩比有损编码，或对原 JPG 无损再压省 ~20% 空间。',
    pathLabel: 'cjxl 路径或所在文件夹',
    downloadUrl: 'https://github.com/libjxl/libjxl/releases',
  },
  {
    key: 'avifenc',
    name: 'libavif (avifenc)',
    desc: '特种引擎：AVIF 官方专业编码器，适合网页图片与手机相册的极限省空间归档（体积显著小于 JPG/WebP）。',
    pathLabel: 'avifenc 路径或所在文件夹',
    downloadUrl: 'https://github.com/AOMediaCodec/libavif/releases',
  },
  {
    key: 'oxipng',
    name: 'oxipng',
    desc: '特种引擎：Rust 编写的多线程无损 PNG 优化器，不损失任何画质即可深度压缩 PNG 文件体积。',
    pathLabel: 'oxipng 路径或所在文件夹',
    downloadUrl: 'https://github.com/shssoichiro/oxipng/releases',
  },
  {
    key: 'gs',
    name: 'Ghostscript',
    desc: '可选 PDF 压缩引擎（Windows 为 gswin64c.exe，macOS/Linux 为 gs）：用于扫描件/电子书 PDF 降采样瘦身；Office 文档瘦身与图片合 PDF 无需安装。',
    pathLabel: 'Ghostscript 路径或 bin 文件夹',
    downloadUrl: 'https://ghostscript.com/releases/gsdnld.html',
  },
];

const FORMAT_LABEL = { jpeg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF', jxl: 'JXL', gif: 'GIF' };

export function viewEngines(container) {
  let status = store.status;
  const defaultPerf = {
    mode: 'auto',
    nightStart: '23:00',
    nightEnd: '07:00',
    dayCpuPct: 25,
    nightCpuPct: 100,
    dayConcurrency: 0,
    nightConcurrency: 0,
    dayThreads: 0,
    nightThreads: 0,
  };
  let draft = {
    engines: { ...(status.config.engines || {}) },
    recycleDir: status.config.recycleDir || '',
    autoShutdownOnClose: status.config.autoShutdownOnClose !== false,
    performance: { ...defaultPerf, ...(status.config.performance || {}) },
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

    const hw = status.hardware || {};
    const infoCard = h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, '运行环境与多核硬件信息')),
      h(
        'div',
        { class: 'grid-fields' },
        h(
          'div',
          { class: 'field span-2' },
          h('div', { class: 'field-label' }, '系统与多核硬件'),
          h(
            'div',
            { class: 'tags' },
            h('span', { class: 'tag' }, `${platformLabel} / ${status.arch}`),
            hw.cpuThreads ? h('span', { class: 'tag good' }, `${hw.cpuThreads} 逻辑核心`) : null,
            hw.totalMemGb ? h('span', { class: 'tag' }, `${hw.totalMemGb} GB 内存`) : null,
            hw.uvThreadpoolSize ? h('span', { class: 'tag' }, `libuv 线程池 ${hw.uvThreadpoolSize}`) : null,
            h('span', { class: 'tag' }, `Node ${status.node}`),
            hw.cpuModel ? h('span', { class: 'tag' }, hw.cpuModel) : null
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
          ['x264', 'CPU H.264', true],
          ['x265', 'CPU H.265', true],
          ['svtav1', 'CPU AV1', true],
          ['libwebp', 'WebP', true],
          ['h264_nvenc', 'GPU NVENC H.264', false],
          ['hevc_nvenc', 'GPU NVENC H.265', false],
          ['av1_nvenc', 'GPU NVENC AV1', false],
          ['h264_qsv', 'GPU Intel QSV H.264', false],
          ['hevc_qsv', 'GPU Intel QSV H.265', false],
          ['av1_qsv', 'GPU Intel QSV AV1', false],
          ['h264_amf', 'GPU AMD AMF H.264', false],
          ['hevc_amf', 'GPU AMD AMF H.265', false],
          ['av1_amf', 'GPU AMD AMF AV1', false],
          ['h264_videotoolbox', 'GPU Apple H.264', false],
          ['hevc_videotoolbox', 'GPU Apple H.265', false],
        ];
        for (const [cap, label, showMissing] of items) {
          if (enc[cap]) caps.push(h('span', { class: 'tag good' }, label));
          else if (eng.available && showMissing) caps.push(h('span', { class: 'tag' }, `无 ${label}`));
        }
      }
      if (meta.key === 'magick' && eng.available) {
        const fmts = eng.formats || [];
        for (const f of ['jpeg', 'png', 'webp', 'avif']) {
          caps.push(h('span', { class: `tag ${fmts.includes(f) ? 'good' : ''}` }, FORMAT_LABEL[f]));
        }
      }

      const dlLink = meta.downloadUrl
        ? h(
            'a',
            {
              class: 'btn btn-ghost btn-sm',
              href: meta.downloadUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              title: `前往 ${meta.name} 官方下载页面`,
            },
            '官方下载 ↗'
          )
        : null;

      const cardChildren = [
        h(
          'div',
          { class: 'engine-head' },
          h('h3', null, meta.name),
          h('span', { class: `badge ${eng.available ? 'ok' : 'muted'}` }, eng.available ? '可用' : '未检测到'),
          eng.available && eng.version ? h('span', { class: 'badge muted' }, eng.version) : null,
          dlLink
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

    const dlImagesBtn =
      status.platform === 'win32'
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              onClick: async () => {
                await withBusy(dlImagesBtn, async () => {
                  try {
                    const r = await post('/api/engines/download', { scope: 'images' });
                    if (r.status) setStatus({ ...status, ...r.status });
                    toast('图片特种引擎下载并识别完成', 'ok');
                    render();
                  } catch (err) {
                    toast(err.message || '下载失败（请检查网络连接 GitHub）', 'error');
                  }
                });
              },
            },
            '一键拉取图片特种引擎'
          )
        : null;

    const dlAllBtn =
      status.platform === 'win32'
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              onClick: async () => {
                await withBusy(dlAllBtn, async () => {
                  try {
                    const r = await post('/api/engines/download', { scope: 'all' });
                    if (r.status) setStatus({ ...status, ...r.status });
                    toast('全部引擎（含 ffmpeg）下载并识别完成', 'ok');
                    render();
                  } catch (err) {
                    toast(err.message || '下载失败（请检查网络连接 GitHub）', 'error');
                  }
                });
              },
            },
            '一键拉取全部（含 ffmpeg）'
          )
        : null;

    const enginesCard = h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-title' },
        h('h2', null, '引擎状态与路径指定'),
        dlImagesBtn ? h('div', { class: 'btn-row' }, dlImagesBtn, dlAllBtn) : null
      ),
      h('div', { class: 'card-desc' }, '外部引擎解耦安装：可点击上方按钮一键下载到 engines/win32/，也可手动下载放入 engines 目录、系统 PATH，或在下方指定路径。'),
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
        '自动选择顺序：sharp → cwebp → pngquant → cjpegli → cjxl → avifenc → oxipng → magick → ffmpeg，取第一个可用且满足当前格式/无损/缩放条件的后端；在图片压缩页也可以手动指定任意可用后端。'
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

    /* ---------- performance & lifecycle ---------- */

    const perfState = status.performanceState || {};
    const autoShutdownChk = checkbox({
      label: '关闭所有前端窗口时自动停止后端服务与压缩程序',
      checked: draft.autoShutdownOnClose,
      onChange: (v) => {
        draft.autoShutdownOnClose = v;
      },
    });

    const perfModeSel = select({
      value: draft.performance.mode,
      options: [
        { value: 'auto', label: '自动分时段（推荐：白天低打扰，夜间高强度）' },
        { value: 'low', label: '始终低占用后台模式（低并发 + 限制线程 + 低进程优先级）' },
        { value: 'normal', label: '均衡模式（按每个任务自身设置的并发数运行）' },
        { value: 'high', label: '始终高强度全速模式' },
      ],
      onChange: (v) => {
        draft.performance.mode = v;
      },
    });

    const nightStartInput = textInput({
      value: draft.performance.nightStart,
      placeholder: '23:00',
      mono: true,
      onInput: (v) => {
        draft.performance.nightStart = v;
      },
    });
    const nightEndInput = textInput({
      value: draft.performance.nightEnd,
      placeholder: '07:00',
      mono: true,
      onInput: (v) => {
        draft.performance.nightEnd = v;
      },
    });
    const dayCpuPctInput = numberInput({
      value: draft.performance.dayCpuPct ?? 25,
      min: 10,
      max: 100,
      step: 5,
      onInput: (v) => {
        draft.performance.dayCpuPct = v === '' ? 25 : v;
      },
    });
    const nightCpuPctInput = numberInput({
      value: draft.performance.nightCpuPct ?? 100,
      min: 10,
      max: 100,
      step: 5,
      onInput: (v) => {
        draft.performance.nightCpuPct = v === '' ? 100 : v;
      },
    });
    const dayConcInput = numberInput({
      value: draft.performance.dayConcurrency ?? 0,
      min: 0,
      max: 128,
      onInput: (v) => {
        draft.performance.dayConcurrency = v === '' ? 0 : v;
      },
    });
    const dayThreadsInput = numberInput({
      value: draft.performance.dayThreads ?? 0,
      min: 0,
      max: 128,
      onInput: (v) => {
        draft.performance.dayThreads = v === '' ? 0 : v;
      },
    });
    const nightConcInput = numberInput({
      value: draft.performance.nightConcurrency ?? 0,
      min: 0,
      max: 128,
      onInput: (v) => {
        draft.performance.nightConcurrency = v === '' ? 0 : v;
      },
    });
    const nightThreadsInput = numberInput({
      value: draft.performance.nightThreads ?? 0,
      min: 0,
      max: 128,
      onInput: (v) => {
        draft.performance.nightThreads = v === '' ? 0 : v;
      },
    });

    const shortcutBtn =
      status.platform === 'win32'
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn btn-ghost',
              onClick: async () => {
                await withBusy(shortcutBtn, async () => {
                  try {
                    const r = await post('/api/shortcut', {});
                    toast(`已在项目目录生成快捷方式：${r.message || 'FFmpeg 管理台.lnk'}`, 'ok');
                  } catch (err) {
                    toast(err.message || '创建快捷方式失败', 'error');
                  }
                });
              },
            },
            '生成启动图标快捷方式'
          )
        : null;

    const notifyBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost',
        onClick: async () => {
          const perm = await requestNotifyPermission();
          if (perm === 'granted') toast('已开启任务完成桌面通知', 'ok');
          else if (perm === 'unsupported') toast('当前浏览器不支持桌面通知', 'warn');
          else toast('未授予通知权限，可在浏览器地址栏左侧开启', 'warn');
        },
      },
      typeof Notification !== 'undefined' && Notification.permission === 'granted' ? '桌面通知已开启 ✓' : '开启任务完成桌面通知'
    );

    const scheduleCard = h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-title' },
        h('h2', null, '多核调度、后台运行与 PWA 启动'),
        perfState.label ? h('span', { class: 'badge ok' }, `当前：${perfState.label}`) : null
      ),
      perfState.imageSummary
        ? h(
            'div',
            { class: 'tags', style: 'margin-bottom:12px' },
            h('span', { class: 'tag good' }, `当前实时配比：${perfState.imageSummary}`),
            perfState.videoSummary ? h('span', { class: 'tag good' }, perfState.videoSummary) : null,
            h('span', { class: 'tag' }, '多图并发时自动将 libvips 设为单图 1 线程，避免多核线程争抢')
          )
        : null,
      h(
        'div',
        { class: 'grid-fields' },
        field('调度策略', perfModeSel, '长耗时批量任务每 30 秒自动检测时段并动态升降并发与进程优先级；自动按本机逻辑核心数扩展（16/32/64 核均自动吃满）', 'span-2'),
        field('夜间高强度开始时间', nightStartInput, '24 小时制 HH:MM，例如 23:00'),
        field('夜间高强度结束时间', nightEndInput, '24 小时制 HH:MM，例如 07:00'),
        field('白天目标 CPU 占比 (%)', dayCpuPctInput, '10–100，默认 25%（多核电脑白天也能稳步跑且不卡前台）'),
        field('夜间目标 CPU 占比 (%)', nightCpuPctInput, '10–100，默认 100%（夜间跑满全部核心）'),
        field('白天最大并发覆盖', dayConcInput, '0 = 自动按 CPU 核心数与任务类型最优分配（推荐）'),
        field('白天每任务线程数覆盖', dayThreadsInput, '0 = 自动按 目标核心/并发数 精确分配，防止线程超发'),
        field('夜间最大并发覆盖', nightConcInput, '0 = 自动（如 32 核图片自动 32 并发、CPU 视频自动 4 路×8 线程）'),
        field('夜间每任务线程数覆盖', nightThreadsInput, '0 = 自动最优分配'),
        h(
          'div',
          { class: 'field span-2' },
          autoShutdownChk.el,
          h('div', { class: 'field-hint' }, '开启后，关闭全部应用窗口（等待约 6 秒防刷新误判）会自动终止压缩子进程并退出后端；运行中任务关闭前会二次确认防误触')
        ),
        h(
          'div',
          { class: 'field span-2' },
          h('div', { class: 'btn-row' }, shortcutBtn, notifyBtn),
          h('div', { class: 'field-hint' }, '在项目根目录生成“FFmpeg 管理台.lnk”图标，双击即可静默启动后端并打开独立 PWA 窗口')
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

    const recycleStatsEl = h('div', { class: 'note-line' }, '正在统计回收目录大小…');
    const loadRecycleStats = async () => {
      try {
        const r = await get('/api/recycle/info');
        recycleStatsEl.textContent = `当前回收目录：${r.files || 0} 个文件，共占用 ${fmtBytes(r.bytes || 0)}`;
      } catch {
        recycleStatsEl.textContent = '无法读取回收目录统计';
      }
    };
    loadRecycleStats();

    const openRecycleBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onClick: async () => {
          try {
            await post('/api/fs/open', { path: draft.recycleDir || status.config.defaultRecycleDir });
          } catch (err) {
            toast(err.message || '无法打开目录', 'error');
          }
        },
      },
      '打开回收目录'
    );

    const clearRecycleBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-danger-ghost btn-sm',
        onClick: async () => {
          if (!window.confirm('确定永久清空回收目录内的所有原文件吗？此操作不可恢复！')) return;
          await withBusy(clearRecycleBtn, async () => {
            try {
              const r = await post('/api/recycle/clear', {});
              recycleStatsEl.textContent = `当前回收目录：${r.files || 0} 个文件，共占用 ${fmtBytes(r.bytes || 0)}`;
              toast('回收目录已清空', 'ok');
            } catch (err) {
              toast(err.message || '清空失败', 'error');
            }
          });
        },
      },
      '一键清空回收目录'
    );

    const logsCard = h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, '回收目录与日志')),
      h(
        'div',
        { class: 'grid-fields' },
        field(
          '回收目录',
          h('div', null, recycleField.el, recycleStatsEl, h('div', { class: 'btn-row', style: 'margin-top:8px' }, openRecycleBtn, clearRecycleBtn)),
          h('div', null, '勾选“移到回收目录”时，原文件会按 ', h('code', null, '<回收目录>/<任务ID>/<相对路径>'), ' 存放。留空使用默认：', h('code', null, status.config.defaultRecycleDir))
        ),
        h(
          'div',
          { class: 'field' },
          h('div', { class: 'field-label' }, '日志位置（自动 10MB 轮转）'),
          h('div', { class: 'field-hint' }, '服务日志：', h('code', null, 'data/logs/server.log'), '；操作日志（压缩/删除/回收/重命名/工具）：', h('code', null, 'data/logs/operations.log'))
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
            autoShutdownOnClose: draft.autoShutdownOnClose,
            performance: draft.performance,
          });
          const clean = { ...status, ...res };
          setStatus(clean);
          draft = {
            engines: { ...(clean.config.engines || {}) },
            recycleDir: clean.config.recycleDir || '',
            autoShutdownOnClose: clean.config.autoShutdownOnClose !== false,
            performance: { ...defaultPerf, ...(clean.config.performance || {}) },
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

    container.append(h('div', null, head, errBox, infoCard, scheduleCard, enginesCard, backendTableCard, logsCard, note));
  }

  render();
  return () => {};
}
