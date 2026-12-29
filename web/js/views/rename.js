import { h, clear, withBusy, toast, fmtBytes, statusBadge, statusLabel } from '../dom.js';
import { get, post } from '../api.js';
import {
  loadSaved,
  saveState,
  field,
  textInput,
  numberInput,
  checkbox,
  select,
  folderField,
  rememberFolder,
} from '../shared.js';

const DEFAULTS = {
  folder: '',
  recursive: true,
  kind: 'all',
  customExts: '',
  template: '{name}',
  prefix: '',
  suffix: '',
  find: '',
  replace: '',
  useRegex: false,
  ignoreCase: false,
  caseMode: 'none',
  newExt: '',
  startIndex: 1,
  step: 1,
};

export function viewRename(container) {
  const state = loadSaved('rename', DEFAULTS);
  const persist = () => saveState('rename', state);

  let previewData = null;
  let stale = false;

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  const summaryBox = h('div');
  const resultsBox = h('div');

  const applyBtn = h('button', { type: 'button', class: 'btn' }, '应用重命名');
  applyBtn.disabled = true;

  function rulesChanged() {
    persist();
    if (previewData) {
      stale = true;
      applyBtn.disabled = true;
      clear(summaryBox);
      summaryBox.append(
        h('div', { class: 'banner warn' }, '规则已修改，请重新点击“预览”确认结果后再应用。')
      );
    }
  }

  /* ---------------- scope ---------------- */

  const folderInput = folderField({
    value: state.folder,
    placeholder: '输入或选择要重命名的文件夹路径',
    title: '选择重命名文件夹',
    onInput: (v) => {
      state.folder = v;
      rulesChanged();
    },
  });

  const recursiveChk = checkbox({
    label: '包含子文件夹',
    checked: state.recursive !== false,
    onChange: (v) => {
      state.recursive = v;
      rulesChanged();
    },
  });

  const customInput = textInput({
    value: state.customExts,
    placeholder: '例如：jpg, png, webp',
    onInput: (v) => {
      state.customExts = v;
      rulesChanged();
    },
  });

  const kindSel = select({
    value: state.kind,
    options: [
      { value: 'all', label: '全部文件' },
      { value: 'image', label: '仅图片（jpg / jpeg / png / webp / avif）' },
      { value: 'video', label: '仅视频（mp4 / mkv / mov / webm 等）' },
      { value: 'custom', label: '自定义后缀' },
    ],
    onChange: (v) => {
      state.kind = v;
      customInput.disabled = v !== 'custom';
      rulesChanged();
    },
  });

  const scopeCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '重命名范围')),
    h(
      'div',
      { class: 'grid-fields' },
      field('文件夹', folderInput.el, '点击“选择”可以浏览目录；最近使用的路径可从输入框下拉查看', 'span-2'),
      h('div', { class: 'field' }, recursiveChk.el),
      field('文件类型', kindSel.el),
      field('自定义后缀', customInput, '用逗号或空格分隔，不区分大小写')
    ),
    h(
      'div',
      { class: 'note-line' },
      '文件按相对路径自然排序（例如 2.jpg 排在 10.jpg 之前）；序号 {index} 按这个顺序递增。仅处理文件，不重命名文件夹。'
    )
  );

  /* ---------------- rules ---------------- */

  const templateInput = textInput({
    value: state.template || '{name}',
    placeholder: '{name}',
    onInput: (v) => {
      state.template = v;
      rulesChanged();
    },
  });
  const prefixInput = textInput({
    value: state.prefix,
    placeholder: '可留空',
    onInput: (v) => {
      state.prefix = v;
      rulesChanged();
    },
  });
  const suffixInput = textInput({
    value: state.suffix,
    placeholder: '可留空',
    onInput: (v) => {
      state.suffix = v;
      rulesChanged();
    },
  });
  const findInput = textInput({
    value: state.find,
    placeholder: '要查找的文本或正则',
    onInput: (v) => {
      state.find = v;
      rulesChanged();
    },
  });
  const replaceInput = textInput({
    value: state.replace,
    placeholder: '替换为（正则模式支持 $1 等）',
    onInput: (v) => {
      state.replace = v;
      rulesChanged();
    },
  });
  const regexChk = checkbox({
    label: '使用正则表达式',
    checked: !!state.useRegex,
    onChange: (v) => {
      state.useRegex = v;
      rulesChanged();
    },
  });
  const ignoreCaseChk = checkbox({
    label: '忽略大小写',
    checked: !!state.ignoreCase,
    onChange: (v) => {
      state.ignoreCase = v;
      rulesChanged();
    },
  });
  const caseSel = select({
    value: state.caseMode,
    options: [
      { value: 'none', label: '不转换' },
      { value: 'lower', label: '转小写' },
      { value: 'upper', label: '转大写' },
    ],
    onChange: (v) => {
      state.caseMode = v;
      rulesChanged();
    },
  });
  const newExtInput = textInput({
    value: state.newExt,
    placeholder: '留空则保持原后缀',
    onInput: (v) => {
      state.newExt = v;
      rulesChanged();
    },
  });
  const startIndexInput = numberInput({
    value: state.startIndex ?? 1,
    min: 0,
    max: 1000000,
    step: 1,
    onInput: (v) => {
      state.startIndex = v === '' ? 1 : Math.max(0, Math.round(v));
      rulesChanged();
    },
  });
  const stepInput = numberInput({
    value: state.step ?? 1,
    min: 1,
    max: 100000,
    step: 1,
    onInput: (v) => {
      state.step = v === '' ? 1 : Math.max(1, Math.round(v));
      rulesChanged();
    },
  });

  const rulesCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '重命名规则')),
    h(
      'div',
      { class: 'card-desc' },
      '流水线顺序：模板 → 查找替换 → 大小写转换 → 前后缀；然后自动清理非法字符（< > : " / \\ | ? *），最后应用新扩展名。模板与前后缀作用于文件名主体，扩展名单独设置。'
    ),
    h(
      'div',
      { class: 'grid-fields' },
      field(
        '文件名模板',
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
          ' 今天日期 ',
          h('code', null, '{mtime_date}'),
          ' 文件修改日期 ',
          h('code', null, '{res}'),
          ' 分辨率(宽x高) ',
          h('code', null, '{width}'),
          '/',
          h('code', null, '{height}'),
          ' ',
          h('code', null, '{codec}'),
          ' 编码 ',
          h('code', null, '{parent}'),
          ' 上级目录名'
        ),
        'span-2'
      ),
      field('前缀', prefixInput, '加在文件名主体前'),
      field('后缀', suffixInput, '加在文件名主体后（扩展名之前）'),
      field('查找', findInput, '非正则模式按字面文本替换'),
      field('替换为', replaceInput, null),
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'btn-row' }, regexChk.el, ignoreCaseChk.el),
        h('div', { class: 'field-hint' }, '正则模式查找与替换都按正则处理；替换支持 $1 等分组引用')
      ),
      field('大小写', caseSel.el),
      field('新扩展名', newExtInput, '不带点，例如 jpg / webp；留空保持原后缀'),
      field('起始序号', startIndexInput, '用于 {index}，默认 1'),
      field('序号步长', stepInput, '默认 1')
    )
  );

  /* ---------------- preview & apply ---------------- */

  function collectOptions() {
    return {
      folder: String(state.folder || '').trim(),
      recursive: state.recursive !== false,
      kind: state.kind,
      customExts: String(state.customExts || ''),
      template: String(state.template || '{name}').trim() || '{name}',
      prefix: String(state.prefix || ''),
      suffix: String(state.suffix || ''),
      find: String(state.find || ''),
      replace: String(state.replace || ''),
      useRegex: !!state.useRegex,
      ignoreCase: !!state.ignoreCase,
      caseMode: state.caseMode,
      newExt: String(state.newExt || ''),
      startIndex: Number(state.startIndex) || 0,
      step: Number(state.step) || 1,
    };
  }

  function renderPreview(data) {
    clear(summaryBox);
    clear(resultsBox);
    const c = data.counts;
    const badges = h(
      'div',
      { class: 'scan-line' },
      h('strong', null, `共 ${c.total} 个文件`),
      h('span', { class: 'badge ok' }, `将重命名 ${c.changed}`),
      h('span', { class: 'badge muted' }, `不变 ${c.unchanged}`),
      h('span', { class: `badge ${c.conflicts ? 'danger' : 'muted'}` }, `冲突 ${c.conflicts}`),
      h('span', { class: `badge ${c.errors ? 'danger' : 'muted'}` }, `错误 ${c.errors}`)
    );
    summaryBox.append(h('div', { class: 'scan-result' }, badges));

    if (c.conflicts || c.errors) {
      summaryBox.append(
        h('div', { class: 'banner error' }, '存在冲突或错误项（红色行），请根据“说明”调整规则后重新预览，冲突未解决前不能应用。')
      );
    }

    if (data.items.length) {
      const shown = data.items.slice(0, 500);
      const rows = shown.map((it) =>
        h(
          'tr',
          { class: it.status === 'conflict' || it.status === 'error' ? 'row-failed' : '' },
          h('td', null, statusBadge(it.status)),
          h('td', { class: 'path' }, it.relPath),
          h('td', { class: 'path' }, it.status === 'unchanged' ? '（不变）' : it.newRelPath),
          h('td', { class: 'err' }, it.reason || '')
        )
      );
      resultsBox.append(
        h(
          'div',
          { class: 'table-wrap', style: 'margin-top:12px' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, '状态'),
                h('th', null, '原路径'),
                h('th', null, '新路径'),
                h('th', null, '说明')
              )
            ),
            h('tbody', null, ...rows)
          )
        )
      );
      if (data.items.length > 500) {
        resultsBox.append(
          h('div', { class: 'note-line' }, `预览表格仅显示前 500 项，共 ${data.items.length} 项；应用时会处理全部匹配文件。`)
        );
      }
    }

    applyBtn.disabled = stale || c.conflicts > 0 || c.errors > 0 || c.changed === 0;
  }

  async function doPreview() {
    showError('');
    if (!String(state.folder || '').trim()) {
      showError('请先选择要重命名的文件夹');
      return;
    }
    rememberFolder(state.folder);
    persist();
    await withBusy(previewBtn, async () => {
      try {
        const data = await post('/api/rename/preview', collectOptions());
        previewData = data;
        stale = false;
        renderPreview(data);
        clear(errBox);
      } catch (err) {
        previewData = null;
        applyBtn.disabled = true;
        clear(summaryBox);
        clear(resultsBox);
        showError(err.message || String(err));
      }
    });
  }

  applyBtn.addEventListener('click', async () => {
    showError('');
    if (!previewData || stale) {
      showError('请先预览并确认没有冲突');
      return;
    }
    await withBusy(applyBtn, async () => {
      try {
        const res = await post('/api/rename/apply', collectOptions());
        toast(
          res.failedCount
            ? `已重命名 ${res.renamedCount} 个文件，${res.failedCount} 个失败`
            : `已重命名 ${res.renamedCount} 个文件`,
          res.failedCount ? 'warn' : 'ok'
        );
        clear(summaryBox);
        clear(resultsBox);
        const lines = [
          h(
            'div',
            { class: 'scan-line' },
            h('strong', null, '重命名完成'),
            h('span', { class: 'badge ok' }, `成功 ${res.renamedCount}`),
            res.failedCount ? h('span', { class: 'badge danger' }, `失败 ${res.failedCount}`) : null
          ),
        ];
        if (res.failed && res.failed.length) {
          lines.push(
            h(
              'div',
              { class: 'table-wrap', style: 'margin-top:12px' },
              h(
                'table',
                { class: 'table' },
                h('thead', null, h('tr', null, h('th', null, '原路径'), h('th', null, '目标路径'), h('th', null, '错误'))),
                h(
                  'tbody',
                  null,
                  ...res.failed.map((f) =>
                    h('tr', { class: 'row-failed' }, h('td', { class: 'path' }, f.oldRel), h('td', { class: 'path' }, f.newRel), h('td', { class: 'err' }, f.error))
                  )
                )
              )
            )
          );
        }
        summaryBox.append(h('div', { class: 'scan-result' }, ...lines));
        previewData = null;
        applyBtn.disabled = true;
        refreshUndoState();
      } catch (err) {
        showError(err.message || String(err));
        toast(err.message || '重命名失败', 'error');
      }
    });
  });

  const previewBtn = h('button', { type: 'button', class: 'btn btn-outline' }, '预览重命名');
  previewBtn.addEventListener('click', doPreview);

  const undoBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '撤销上次重命名');
  undoBtn.hidden = true;
  async function refreshUndoState() {
    try {
      const r = await get('/api/rename/undo-info');
      if (r && r.undo && r.undo.count) {
        undoBtn.hidden = false;
        undoBtn.textContent = `撤销上次重命名（${r.undo.count} 个文件）`;
      } else {
        undoBtn.hidden = true;
      }
    } catch {
      undoBtn.hidden = true;
    }
  }
  undoBtn.addEventListener('click', async () => {
    if (!window.confirm('确定将上一次批量重命名的所有文件还原为原文件名吗？')) return;
    await withBusy(undoBtn, async () => {
      try {
        const r = await post('/api/rename/undo', {});
        toast(`已撤销并还原 ${r.restored} 个文件`, 'ok');
        refreshUndoState();
      } catch (err) {
        showError(err.message || String(err));
        toast(err.message || '撤销失败', 'error');
      }
    });
  });
  refreshUndoState();

  const actionCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '预览与执行')),
    h(
      'div',
      { class: 'card-desc' },
      '先预览再应用：预览只读取不修改文件；应用采用两阶段临时改名，可处理互换/链式改名并支持一键撤销上次重命名。'
    ),
    h('div', { class: 'action-bar' }, h('div', { class: 'btn-row' }, previewBtn, applyBtn, undoBtn), h('div', { class: 'hint' }, '重命名操作会记录到 data/logs/operations.log')),
    summaryBox,
    resultsBox
  );

  /* ---------------- auto-organize by date / category ---------------- */
  const orgState = { folder: state.folder || '', recursive: false, scheme: 'y-ym', kind: 'media' };
  const orgFolder = folderField({
    value: orgState.folder,
    placeholder: '选择要按日期/类型自动分文件夹归档的目录（如手机导出相册）',
    title: '选择自动归档文件夹',
    onInput: (v) => (orgState.folder = v),
  });
  const orgSchemeSel = select({
    value: 'y-ym',
    options: [
      { value: 'y-ym', label: '按年份/年月分目录（如 2026/2026-12/）' },
      { value: 'ym', label: '按年月分目录（如 2026-12/）' },
      { value: 'type-ym', label: '按类型+年月分目录（如 图片/2026-12/、视频/2026-12/）' },
      { value: 'type', label: '仅按文件类型分目录（图片/、视频/、音频/、文档/）' },
    ],
    onChange: (v) => (orgState.scheme = v),
  });
  const orgKindSel = select({
    value: 'media',
    options: [
      { value: 'media', label: '仅照片与视频（推荐手机相册归档）' },
      { value: 'all', label: '全部文件' },
      { value: 'image', label: '仅图片' },
      { value: 'video', label: '仅视频' },
      { value: 'audio', label: '仅音频' },
      { value: 'document', label: '仅文档' },
    ],
    onChange: (v) => (orgState.kind = v),
  });
  const orgRecChk = checkbox({
    label: '递归整理子文件夹（慎用：会将深层文件汇总到根目录新结构）',
    checked: false,
    onChange: (v) => (orgState.recursive = v),
  });
  const orgResultBox = h('div');
  const orgPreviewBtn = h('button', { type: 'button', class: 'btn btn-outline' }, '预览归档目录结构');
  const orgApplyBtn = h('button', { type: 'button', class: 'btn' }, '执行自动归档');
  orgApplyBtn.disabled = true;
  const orgUndoBtn = h('button', { type: 'button', class: 'btn btn-ghost' }, '撤销上次归档');
  orgUndoBtn.hidden = true;

  async function refreshOrgUndo() {
    try {
      const r = await get('/api/organize/undo-info');
      if (r && r.undo && r.undo.count) {
        orgUndoBtn.hidden = false;
        orgUndoBtn.textContent = `撤销上次归档（${r.undo.count} 个文件）`;
      } else {
        orgUndoBtn.hidden = true;
      }
    } catch {
      orgUndoBtn.hidden = true;
    }
  }
  refreshOrgUndo();

  orgPreviewBtn.addEventListener('click', async () => {
    clear(orgResultBox);
    orgApplyBtn.disabled = true;
    if (!String(orgState.folder || '').trim()) {
      orgResultBox.append(h('div', { class: 'banner error' }, '请先选择要归档的文件夹'));
      return;
    }
    await withBusy(orgPreviewBtn, async () => {
      try {
        const plan = await post('/api/organize/preview', orgState);
        orgApplyBtn.disabled = !plan.counts || !plan.counts.changed;
        const rows = (plan.items || []).slice(0, 120).map((it) =>
          h('tr', null, h('td', null, statusBadge(it.status)), h('td', { class: 'path' }, it.relPath), h('td', { class: 'path' }, it.newRelPath))
        );
        orgResultBox.append(
          h(
            'div',
            { class: 'scan-result' },
            h('div', { class: 'scan-line' }, h('strong', null, `共 ${plan.counts.total} 个文件`), h('span', { class: 'badge ok' }, `将移动 ${plan.counts.changed}`), h('span', { class: 'badge muted' }, `不变 ${plan.counts.unchanged}`)),
            rows.length
              ? h('div', { class: 'table-wrap', style: 'margin-top:10px' }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, '状态'), h('th', null, '原路径'), h('th', null, '归档后路径'))), h('tbody', null, ...rows)))
              : null
          )
        );
      } catch (err) {
        orgResultBox.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  orgApplyBtn.addEventListener('click', async () => {
    if (!window.confirm('确定按预览结构自动移动文件分目录归档吗？（支持一键撤销）')) return;
    await withBusy(orgApplyBtn, async () => {
      try {
        const r = await post('/api/organize/apply', orgState);
        toast(`归档完成：已移动 ${r.moved} 个文件`, 'ok');
        orgApplyBtn.disabled = true;
        refreshOrgUndo();
      } catch (err) {
        orgResultBox.append(h('div', { class: 'banner error' }, err.message || String(err)));
      }
    });
  });

  orgUndoBtn.addEventListener('click', async () => {
    if (!window.confirm('确定将上次自动归档的文件全部还原回原位置吗？')) return;
    await withBusy(orgUndoBtn, async () => {
      try {
        const r = await post('/api/organize/undo', {});
        toast(`已还原 ${r.restored} 个文件`, 'ok');
        refreshOrgUndo();
      } catch (err) {
        toast(err.message || '撤销失败', 'error');
      }
    });
  });

  const organizeCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '按日期 / 类型自动分目录归档')),
    h('div', { class: 'card-desc' }, '把手机导出的乱序照片、录像或下载目录按修改日期（YYYY/YYYY-MM）或文件类型自动分类到子目录，先预览再执行，支持一键撤销。'),
    h(
      'div',
      { class: 'grid-fields' },
      field('要整理的文件夹', orgFolder.el, null, 'span-2'),
      field('归档目录方案', orgSchemeSel.el),
      field('整理文件范围', orgKindSel.el),
      h('div', { class: 'field span-2' }, orgRecChk.el)
    ),
    h('div', { class: 'btn-row', style: 'margin-top:12px' }, orgPreviewBtn, orgApplyBtn, orgUndoBtn),
    orgResultBox
  );

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '批量重命名与归档'), h('p', null, '按模板与规则批量重命名（支持元数据与一键撤销），以及按日期/类型自动分目录归档整理。'))
  );

  container.append(h('div', null, head, errBox, scopeCard, rulesCard, actionCard, organizeCard));

  customInput.disabled = state.kind !== 'custom';

  return () => {};
}
