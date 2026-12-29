import {
  h,
  clear,
  withBusy,
  toast,
  fmtBytes,
  fmtTime,
  fmtDuration,
  pctText,
  savedEl,
  savedInfo,
  statusBadge,
} from '../dom.js';
import { get, post } from '../api.js';
import { store, onUpdate } from '../store.js';

function progressClass(status) {
  if (status === 'done') return 'done';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'running') return 'pulse';
  return '';
}

function buildProgress(progress, status) {
  const bar = h('span');
  bar.style.width = pctText(progress || 0);
  return h('div', { class: `progress ${progressClass(status)}` }, bar);
}

function statBox(k, v, extraCls = '') {
  return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: `v ${extraCls}` }, v));
}

function describeOptions(s) {
  const o = s.options || {};
  if (s.type === 'image') {
    const parts = [
      `格式 ${o.format === 'keep' ? '保持原格式' : o.format ? String(o.format).toUpperCase() : '—'}`,
      `质量 ${o.quality}`,
      o.targetKb > 0 ? `目标大小 ${o.targetKb} KB` : null,
      o.lossless ? '无损' : null,
      o.keepMetadata ? '保留元数据' : null,
      o.maxWidth || o.maxHeight ? `最大尺寸 ${o.maxWidth || '不限'}×${o.maxHeight || '不限'}` : null,
      o.outputMode === 'folder' ? `输出到 ${o.outputDir || '指定文件夹'}` : '原地覆盖',
      o.outputMode === 'inplace' || o.deleteOriginal
        ? o.recycle
          ? '删除原文件→回收目录'
          : '永久删除原文件'
        : '保留原文件',
      o.outputMode === 'folder' ? `命名模板 ${o.template || '{name}'}` : null,
      o.recursive === false ? '不递归' : null,
      o.minSizeKb > 0 ? `跳过 <${o.minSizeKb}KB` : null,
      `并发 ${o.concurrency || 1}`,
    ];
    return parts.filter(Boolean).join(' · ');
  }
  const parts = [
    `编码器 ${s.encoder || o.encoder || '—'}`,
    o.targetMb > 0 ? `目标大小 ${o.targetMb} MB` : `CRF ${o.crf}`,
    `预设 ${o.preset}`,
    o.maxWidth || o.maxHeight ? `最大尺寸 ${o.maxWidth || '不限'}×${o.maxHeight || '不限'}` : null,
    o.fps > 0 ? `${o.fps} fps` : null,
    o.audio === 'none' ? '移除音频' : o.audio === 'copy' ? '复制音频' : `音频 ${o.audio} kbps`,
    o.outputMode === 'folder' ? `输出到 ${o.outputDir || '指定文件夹'}` : '原地覆盖',
    o.outputMode === 'inplace' || o.deleteOriginal
      ? o.recycle
        ? '删除原文件→回收目录'
        : '永久删除原文件'
      : '保留原文件',
    o.outputMode === 'folder' ? `命名模板 ${o.template || '{name}'}` : null,
    o.recursive === false ? '不递归' : null,
    o.minSizeKb > 0 ? `跳过 <${o.minSizeKb}KB` : null,
    `并发 ${o.concurrency || 1}`,
  ];
  return parts.filter(Boolean).join(' · ');
}

export function viewJobs(container, jobId) {
  if (jobId) return renderDetail(container, jobId);
  return renderList(container);
}

/* ------------------------------ job list ------------------------------ */

function renderList(container) {
  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, '任务'), h('p', null, '压缩任务按创建时间排列，点击查看逐文件结果；同一时间只执行一个任务，文件内部并发处理。'))
  );
  const listHost = h('div', { class: 'job-list' });
  container.append(h('div', null, head, listHost));

  function render() {
    clear(listHost);
    const list = [...store.jobs].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!list.length) {
      listHost.append(
        h('div', { class: 'empty-state' }, '还没有任务。到“图片压缩”或“视频压缩”页面选择文件夹并开始压缩。')
      );
      return;
    }
    for (const job of list.slice(0, 100)) {
      listHost.append(buildJobCard(job));
    }
    if (list.length > 100) {
      listHost.append(h('div', { class: 'note-line' }, `仅显示最近 100 个任务，共 ${list.length} 个。`));
    }
  }

  function buildJobCard(job) {
    const saved = savedInfo(job.bytesBefore, job.bytesAfter);
    const typeLabel = job.type === 'video' ? '视频' : '图片';
    return h(
      'a',
      { class: 'job-item', href: `#/jobs/${job.id}` },
      h(
        'div',
        { class: 'job-top' },
        h('span', { class: `job-type ${job.type === 'video' ? 'video' : ''}` }, typeLabel),
        h('span', { class: 'job-title' }, job.title || job.folder || '（未知文件夹）'),
        statusBadge(job.status),
        job.finishedAt ? h('span', { class: 'badge muted' }, fmtTime(job.finishedAt)) : null
      ),
      buildProgress(job.progress, job.status),
      h(
        'div',
        { class: 'job-meta' },
        h('span', null, `${job.done || 0} / ${job.total || 0} 个文件`),
        h('span', null, `成功 ${job.succeeded || 0}`),
        job.failed ? h('span', null, `失败 ${job.failed}`) : null,
        job.bytesBefore ? h('span', null, `${fmtBytes(job.bytesBefore)} → ${fmtBytes(job.bytesAfter)}`) : null,
        saved.cls ? h('span', { class: saved.cls }, saved.text) : null,
        job.backend ? h('span', null, `后端：${job.backend}`) : null,
        job.encoder ? h('span', null, `编码器：${job.encoder}`) : null
      ),
      job.status === 'running' && job.current
        ? h(
            'div',
            { class: 'job-current' },
            `正在处理：${job.current.name}（${pctText(job.current.progress || 0)}）`
          )
        : null,
      job.error ? h('div', { class: 'err-text', style: 'margin-top:6px' }, job.error) : null
    );
  }

  render();
  const off = onUpdate((detail) => {
    if (detail.type === 'jobs' || detail.type === 'job') render();
  });
  return off;
}

/* ------------------------------ job detail ------------------------------ */

function renderDetail(container, jobId) {
  let detail = null;
  let summary = null;
  let cancelling = false;
  let tbodyEl = null;
  const itemMap = new Map();
  const bufferedItems = new Map();

  const errBox = h('div');
  const showError = (msg) => {
    clear(errBox);
    if (msg) errBox.append(h('div', { class: 'banner error' }, msg));
  };

  const titleText = h('h1', null, '任务详情');
  const subText = h('p', null, '');
  const backLink = h('a', { class: 'btn btn-ghost btn-sm', href: '#/jobs' }, '← 返回任务列表');
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-danger-ghost' }, '取消任务');
  cancelBtn.hidden = true;
  cancelBtn.addEventListener('click', () => doCancel());

  const head = h(
    'div',
    { class: 'page-head' },
    h('div', null, h('div', { class: 'btn-row', style: 'margin-bottom:10px' }, backLink), titleText, subText),
    h('div', { class: 'btn-row' }, cancelBtn)
  );

  const summaryHost = h('div');
  const itemsHost = h('div');
  const itemsCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-title' }, h('h2', null, '文件明细')),
    itemsHost
  );

  container.append(h('div', null, head, errBox, summaryHost, itemsCard));

  function renderSummary() {
    clear(summaryHost);
    if (!summary) return;
    const s = summary;
    const typeLabel = s.type === 'video' ? '视频压缩' : '图片压缩';
    const saved = savedInfo(s.bytesBefore, s.bytesAfter);
    const startedAt = s.startedAt;
    const duration =
      s.finishedAt && s.startedAt ? fmtDuration(s.finishedAt - s.startedAt) : s.status === 'running' ? '进行中' : '—';

    cancelBtn.hidden = !(s.status === 'queued' || s.status === 'running');
    cancelBtn.disabled = cancelling;

    const bar = h('div', { class: `progress ${progressClass(s.status)}`, style: 'margin:12px 0 6px' }, h('span'));
    bar.firstChild.style.width = pctText(s.progress || 0);

    const statusLine = h(
      'div',
      { class: 'job-status-line' },
      h('span', { class: `job-type ${s.type === 'video' ? 'video' : ''}` }, typeLabel),
      statusBadge(s.status),
      s.backend ? h('span', { class: 'badge muted' }, `后端：${s.backend}`) : null,
      s.encoder ? h('span', { class: 'badge muted' }, `编码器：${s.encoder}`) : null,
      h('span', { class: 'badge muted' }, `创建 ${fmtTime(s.createdAt)}`),
      s.finishedAt ? h('span', { class: 'badge muted' }, `结束 ${fmtTime(s.finishedAt)}`) : null
    );

    const currentEl =
      s.status === 'running' && s.current
        ? h('div', { class: 'job-current' }, `正在处理：${s.current.name}（${pctText(s.current.progress || 0)}）`)
        : s.status === 'queued'
          ? h('div', { class: 'job-current' }, '排队中，前一个任务结束后开始…')
          : null;

    const stats = h(
      'div',
      { class: 'stat-strip' },
      statBox('总进度', pctText(s.progress || 0)),
      statBox('已处理 / 总数', `${s.done || 0} / ${s.total || 0}`),
      statBox('成功 / 失败', `${s.succeeded || 0} / ${s.failed || 0}`),
      statBox('处理前', fmtBytes(s.bytesBefore || 0)),
      statBox('处理后', s.bytesAfter ? fmtBytes(s.bytesAfter) : '—'),
      statBox('体积变化', s.bytesAfter ? saved.text : '—', s.bytesAfter ? saved.cls : ''),
      statBox('耗时', duration)
    );

    const cardChildren = [statusLine, bar, currentEl, stats];
    if (s.error) cardChildren.push(h('div', { class: 'banner error', style: 'margin:12px 0 0' }, s.error));
    cardChildren.push(h('div', { class: 'note-line' }, `任务目录：${s.folder || '—'}`));
    cardChildren.push(h('div', { class: 'note-line' }, `任务参数：${describeOptions(s)}`));

    summaryHost.append(h('section', { class: 'card' }, ...cardChildren));
  }

  function buildItemRow(item) {
    const running = item.status === 'running';
    const saved = savedInfo(item.before, item.after);
    return h(
      'tr',
      { class: item.status === 'failed' ? 'row-failed' : '', dataset: { index: String(item.index) } },
      h('td', null, statusBadge(item.status)),
      h(
        'td',
        { class: 'path', title: `${item.relPath}${item.outPath ? ' → ' + item.outPath : ''}` },
        item.relPath
      ),
      h('td', { class: 'num' }, item.before ? fmtBytes(item.before) : '—'),
      h('td', { class: 'num' }, item.after ? fmtBytes(item.after) : '—'),
      h('td', { class: 'num' }, item.after ? h('span', { class: saved.cls }, saved.text) : '—'),
      h('td', { class: 'num' }, item.ms != null ? fmtDuration(item.ms) : '—'),
      h('td', { class: item.error ? 'err' : '' }, item.error || (running ? '处理中…' : ''))
    );
  }

  function renderItems() {
    clear(itemsHost);
    itemMap.clear();
    tbodyEl = null;
    if (!detail) return;
    if (detail.persisted && (!detail.items || !detail.items.length)) {
      itemsHost.append(
        h('div', { class: 'empty-state' }, '该任务为历史记录：服务重启后不保留逐文件明细（汇总数据仍然保留）。')
      );
      return;
    }
    if (!detail.items || !detail.items.length) {
      itemsHost.append(h('div', { class: 'empty-state' }, '暂无文件明细'));
      return;
    }
    tbodyEl = h('tbody');
    for (const item of detail.items) {
      itemMap.set(item.index, item);
      tbodyEl.append(buildItemRow(item));
    }
    itemsHost.append(
      h(
        'div',
        { class: 'table-wrap' },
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
              h('th', null, '文件'),
              h('th', { class: 'num' }, '处理前'),
              h('th', { class: 'num' }, '处理后'),
              h('th', { class: 'num' }, '变化'),
              h('th', { class: 'num' }, '用时'),
              h('th', null, '说明')
            )
          ),
          tbodyEl
        )
      )
    );
    if (detail.itemsTruncated) {
      itemsHost.append(
        h('div', { class: 'note-line' }, `明细仅显示前 ${detail.items.length} 项，共 ${detail.itemsTotal} 项。`)
      );
    }
  }

  function renderAll() {
    if (!summary) return;
    titleText.textContent = summary.type === 'video' ? '视频压缩任务' : '图片压缩任务';
    subText.textContent = summary.folder || summary.title || '';
    renderSummary();
    renderItems();
    flushBufferedItems();
  }

  function updateItemRow(item) {
    const prev = itemMap.get(item.index);
    itemMap.set(item.index, { ...(prev || {}), ...item });
    if (!tbodyEl) return;
    const tr = tbodyEl.querySelector(`tr[data-index="${item.index}"]`);
    if (tr) tr.replaceWith(buildItemRow(itemMap.get(item.index)));
  }

  function flushBufferedItems() {
    if (!tbodyEl) return;
    for (const item of bufferedItems.values()) updateItemRow(item);
    bufferedItems.clear();
  }

  async function refetchDetail() {
    try {
      const res = await get(`/api/jobs/${jobId}`);
      detail = res.job;
      summary = { ...summary, ...res.job };
      renderSummary();
      renderItems();
      flushBufferedItems();
    } catch {
      /* ignore */
    }
  }

  async function doCancel() {
    if (cancelling) return;
    cancelling = true;
    cancelBtn.disabled = true;
    try {
      await post(`/api/jobs/${jobId}/cancel`, {});
      toast('已请求取消任务', 'ok');
    } catch (err) {
      toast(err.message || '取消失败', 'error');
    } finally {
      cancelling = false;
      if (summary) cancelBtn.disabled = !(summary.status === 'queued' || summary.status === 'running');
      if (summary && !['queued', 'running'].includes(summary.status)) cancelBtn.hidden = true;
    }
  }

  detail = (async () => {
    try {
      const res = await get(`/api/jobs/${jobId}`);
      detail = res.job;
      summary = res.job;
      renderAll();
      clear(errBox);
    } catch (err) {
      detail = null;
      summary = null;
      titleText.textContent = '无法加载任务';
      subText.textContent = '';
      showError(err.message || String(err));
      clear(summaryHost);
      clear(itemsHost);
      itemsHost.append(
        h('div', { class: 'empty-state' }, '任务不存在，或服务已重启且历史记录已被清理。可返回任务列表查看其他任务。')
      );
    }
  })();

  const off = onUpdate((ev) => {
    if (ev.type === 'item' && ev.jobId === jobId) {
      bufferedItems.set(ev.item.index, ev.item);
      if (tbodyEl) {
        updateItemRow(ev.item);
        bufferedItems.delete(ev.item.index);
      }
      return;
    }
    if (!summary) return;
    if (ev.type === 'job' && ev.job && ev.job.id === jobId) {
      const prevStatus = summary.status;
      summary = { ...summary, ...ev.job };
      if (detail) detail = { ...detail, ...ev.job };
      renderSummary();
      if (prevStatus !== summary.status && ['cancelled', 'failed', 'done'].includes(summary.status)) {
        refetchDetail();
      }
      return;
    }
    if (ev.type === 'jobs') {
      const found = store.jobs.find((j) => j.id === jobId);
      if (found && found.status !== summary.status) {
        summary = { ...summary, ...found };
        renderSummary();
        if (['cancelled', 'failed', 'done'].includes(summary.status)) refetchDetail();
      }
    }
  });

  return off;
}
