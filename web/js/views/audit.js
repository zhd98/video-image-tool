import { h, clear, withBusy, toast, fmtBytes } from '../dom.js';
import { post } from '../api.js';
import { loadSaved, saveState, field, checkbox, select, folderField, rememberFolder } from '../shared.js';

const DEFAULTS = {
  folder: '',
  recursive: true,
  dupMode: 'both',
  maxDistance: 6,
};

export function viewAudit(container) {
  const state = loadSaved('audit', DEFAULTS);
  const persist = () => saveState('audit', state);

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  const folderInput = folderField({
    value: state.folder,
    placeholder: '输入或选择要体检/查重的文件夹路径',
    title: '选择要分析的文件夹',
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
  const dupModeSel = select({
    value: state.dupMode || 'both',
    options: [
      { value: 'both', label: '精确重复（全文件）+ 相似图片（感知哈希）' },
      { value: 'exact', label: '仅精确重复（SHA-256 100% 相同文件）' },
      { value: 'similar', label: '仅相似图片（连拍 / 不同分辨率同图）' },
    ],
    onChange: (v) => {
      state.dupMode = v;
      persist();
    },
  });
  const distSel = select({
    value: String(state.maxDistance || 6),
    options: [
      { value: '3', label: '严格（几乎一模一样，汉明距离 ≤ 3）' },
      { value: '6', label: '均衡推荐（连拍 / 重压同图，距离 ≤ 6）' },
      { value: '10', label: '宽松（构图高度相近，距离 ≤ 10）' },
    ],
    onChange: (v) => {
      state.maxDistance = Number(v) || 6;
      persist();
    },
  });

  const spaceHost = h('div');
  const dupHost = h('div');

  const spaceBtn = h('button', { type: 'button', class: 'btn' }, '空间占比体检');
  const dupBtn = h('button', { type: 'button', class: 'btn btn-outline' }, '扫描重复 & 相似图片');

  spaceBtn.addEventListener('click', async () => {
    showError('');
    if (!String(state.folder || '').trim()) {
      showError('请先选择要体检的文件夹');
      return;
    }
    rememberFolder(state.folder);
    await withBusy(spaceBtn, async () => {
      try {
        const data = await post('/api/audit/space', { folder: state.folder.trim(), recursive: state.recursive !== false });
        renderSpace(data);
      } catch (err) {
        showError(err.message || String(err));
      }
    });
  });

  dupBtn.addEventListener('click', async () => {
    showError('');
    if (!String(state.folder || '').trim()) {
      showError('请先选择要查重的文件夹');
      return;
    }
    rememberFolder(state.folder);
    await withBusy(dupBtn, async () => {
      try {
        const data = await post('/api/audit/duplicates', {
          folder: state.folder.trim(),
          recursive: state.recursive !== false,
          mode: state.dupMode || 'both',
          maxDistance: Number(state.maxDistance) || 6,
        });
        renderDuplicates(data);
      } catch (err) {
        showError(err.message || String(err));
      }
    });
  });

  function renderSpace(data) {
    clear(spaceHost);
    const total = Math.max(1, data.totalBytes || 0);

    const catStats = h(
      'div',
      { class: 'stat-strip' },
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '扫描总文件'), h('div', { class: 'v' }, String(data.totalFiles))),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '总占用空间'), h('div', { class: 'v' }, fmtBytes(data.totalBytes))),
      ...data.categories
        .filter((c) => c.count > 0)
        .map((c) =>
          h(
            'div',
            { class: 'stat' },
            h('div', { class: 'k' }, `${c.label}（${c.count}）`),
            h('div', { class: 'v' }, `${fmtBytes(c.bytes)} · ${Math.round((c.bytes / total) * 100)}%`)
          )
        )
    );

    const extTags = h(
      'div',
      { class: 'tags', style: 'margin:12px 0' },
      ...(data.byExtension || []).map((e) =>
        h('span', { class: 'tag' }, `.${e.ext} · ${e.count} 个 · ${fmtBytes(e.bytes)}`)
      )
    );

    const largestRows = (data.largest || []).map((f) => {
      const recBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-danger-ghost btn-sm',
          onClick: async () => {
            if (!window.confirm(`确定将 "${f.relPath}"（${fmtBytes(f.size)}）移入回收目录吗？`)) return;
            await withBusy(recBtn, async () => {
              try {
                await post('/api/audit/recycle', { files: [f.absPath] });
                toast('已安全移入回收目录', 'ok');
                recBtn.closest('tr')?.remove();
              } catch (err) {
                toast(err.message || '操作失败', 'error');
              }
            });
          },
        },
        '移入回收目录'
      );
      const openBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onClick: () => post('/api/fs/open', { path: f.absPath }).catch(() => {}),
        },
        '定位'
      );
      return h(
        'tr',
        null,
        h('td', { class: 'path', title: f.absPath }, f.relPath),
        h('td', null, h('span', { class: 'badge muted' }, (f.ext || '—').toUpperCase())),
        h('td', { class: 'num' }, fmtBytes(f.size)),
        h('td', null, h('div', { class: 'btn-row' }, openBtn, recBtn))
      );
    });

    spaceHost.append(
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-title' }, h('h2', null, '空间占用分析结果')),
        catStats,
        h('div', { class: 'field-label', style: 'margin-top:14px' }, '按扩展名空间排行（优先压缩最占空间的格式）'),
        extTags,
        h('div', { class: 'field-label', style: 'margin-top:14px;margin-bottom:6px' }, '体积最大的 Top 50 文件'),
        largestRows.length
          ? h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                { class: 'table' },
                h('thead', null, h('tr', null, h('th', null, '文件'), h('th', null, '格式'), h('th', { class: 'num' }, '大小'), h('th', null, '操作'))),
                h('tbody', null, ...largestRows)
              )
            )
          : h('div', { class: 'empty-state' }, '目录为空')
      )
    );
  }

  function renderDuplicates(data) {
    clear(dupHost);
    const selected = new Set();
    const allGroups = [...(data.exactGroups || []), ...(data.similarGroups || [])];

    for (const g of allGroups) {
      for (const it of g.items) {
        if (!it.keep) selected.add(it.absPath);
      }
    }

    const cleanBtn = h('button', { type: 'button', class: 'btn btn-danger-ghost' }, '');
    const updateCleanBtn = () => {
      cleanBtn.textContent = `将已勾选的 ${selected.size} 个重复文件安全移入回收目录`;
      cleanBtn.disabled = selected.size === 0;
    };
    updateCleanBtn();

    cleanBtn.addEventListener('click', async () => {
      if (!selected.size) return;
      if (!window.confirm(`确定将勾选的 ${selected.size} 个重复/相似文件移入回收目录吗？（不会永久删除，可在回收目录找回）`)) return;
      await withBusy(cleanBtn, async () => {
        try {
          const r = await post('/api/audit/recycle', { files: [...selected] });
          toast(`已移入回收目录 ${r.moved} 个文件，释放 ${fmtBytes(r.freedBytes)}`, 'ok');
          dupBtn.click();
        } catch (err) {
          toast(err.message || '移入回收目录失败', 'error');
        }
      });
    });

    if (!allGroups.length) {
      dupHost.append(
        h('section', { class: 'card' }, h('div', { class: 'empty-state' }, `共扫描 ${data.totalScanned} 个文件，未发现重复或相似图片！`))
      );
      return;
    }

    const groupNodes = allGroups.map((g) => {
      const badge =
        g.kind === 'exact'
          ? h('span', { class: 'badge danger' }, '100% 精确重复')
          : h('span', { class: 'badge warn' }, '视觉相似图片');

      const rows = g.items.map((it) => {
        const chk = h('input', {
          type: 'checkbox',
          checked: selected.has(it.absPath),
          onChange: (e) => {
            if (e.target.checked) selected.add(it.absPath);
            else selected.delete(it.absPath);
            updateCleanBtn();
          },
        });
        const thumbUrl = it.thumb || g.thumb;
        return h(
          'tr',
          null,
          h('td', null, chk),
          h('td', null, thumbUrl ? h('img', { src: thumbUrl, style: 'width:52px;height:52px;object-fit:cover;border-radius:6px;display:block' }) : '—'),
          h('td', { class: 'path', title: it.absPath }, it.relPath),
          h('td', { class: 'num' }, fmtBytes(it.size)),
          h('td', { class: 'num' }, it.width && it.height ? `${it.width}×${it.height}` : '—'),
          h('td', null, it.keep ? h('span', { class: 'badge ok' }, '建议保留') : h('span', { class: 'badge muted' }, '可清理'))
        );
      });

      return h(
        'div',
        { style: 'margin-top:14px;padding-top:12px;border-top:1px solid var(--border)' },
        h(
          'div',
          { class: 'tags', style: 'margin-bottom:8px' },
          badge,
          h('span', { class: 'tag' }, `${g.count} 个文件`),
          h('span', { class: 'tag good' }, `可释放约 ${fmtBytes(g.wasteBytes)}`)
        ),
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h('thead', null, h('tr', null, h('th', null, '清理'), h('th', null, '预览'), h('th', null, '路径'), h('th', { class: 'num' }, '大小'), h('th', { class: 'num' }, '分辨率'), h('th', null, '建议'))),
            h('tbody', null, ...rows)
          )
        )
      );
    });

    dupHost.append(
      h(
        'section',
        { class: 'card' },
        h(
          'div',
          { class: 'card-title' },
          h('h2', null, `查重结果：${data.exactGroups.length} 组精确重复 · ${data.similarGroups.length} 组相似图片（可省 ${fmtBytes(data.reclaimableBytes)}）`),
          cleanBtn
        ),
        h('div', { class: 'card-desc' }, '系统已自动勾选每组中体积较小/路径较长的副本，保留分辨率最高或首个文件；清理前可手动调整勾选。'),
        ...groupNodes
      )
    );
  }

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '空间体检 & 查重'), h('p', null, '扫描大文件与格式占比，找出 100% 重复文件与连拍/网页保存的相似图片，安全移入回收目录释放硬盘空间。'))
  );

  const scanCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '扫描目标')),
    h(
      'div',
      { class: 'grid-fields' },
      field('目标文件夹', folderInput.el, null, 'span-2'),
      field('查重模式', dupModeSel.el),
      field('相似图片灵敏度', distSel.el),
      h('div', { class: 'field' }, recursiveChk.el),
      h('div', { class: 'field' }, h('div', { class: 'btn-row' }, spaceBtn, dupBtn))
    )
  );

  container.append(h('div', null, head, errBox, scanCard, spaceHost, dupHost));
  return () => {};
}
