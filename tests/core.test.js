import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { applyTemplate, sanitizeName } from '../server/naming.js';
import { isNightTime, getEffectivePolicy, getHardwareInfo } from '../server/performance.js';
import { parallelMap } from '../server/util.js';
import { scanFolder, getDirStats, getDiskFreeBytes, listSystemFonts } from '../server/scan.js';
import { normalizeRenameOptions, buildRenamePlan, applyRename, undoLastRename } from '../server/rename.js';
import { normalizeImageOptions } from '../server/image.js';
import { normalizeDocOptions, toolImagesToPdf } from '../server/docs.js';
import { analyzeFolderSpace, findDuplicates, buildOrganizePlan, applyOrganize, undoLastOrganize } from '../server/audit.js';
import { detectEngines } from '../server/engines.js';
import { DEFAULT_CONFIG } from '../server/config.js';

test('naming: template tokens & sanitizeName', () => {
  const out = applyTemplate('{mtime_date}_{name}_{res}_{codec}_{index:3}', {
    mtime_date: '20261230',
    name: 'clip',
    width: 1920,
    height: 1080,
    codec: 'h264',
    index: 7,
  });
  assert.equal(out, '20261230_clip_1920x1080_h264_007');
  assert.equal(sanitizeName('a:b*c?d<e>f'), 'a_b_c_d_e_f');
  if (process.platform === 'win32') {
    assert.equal(sanitizeName('CON'), '_CON');
  }
});

test('performance: overnight detection and policy switching', () => {
  const at2330 = new Date(2026, 0, 1, 23, 30, 0);
  const at0300 = new Date(2026, 0, 1, 3, 0, 0);
  const at1400 = new Date(2026, 0, 1, 14, 0, 0);

  assert.equal(isNightTime('23:00', '07:00', at2330), true);
  assert.equal(isNightTime('23:00', '07:00', at0300), true);
  assert.equal(isNightTime('23:00', '07:00', at1400), false);

  const dayPolicy = getEffectivePolicy(DEFAULT_CONFIG, { taskType: 'image', backendId: 'sharp' }, at1400);
  assert.equal(dayPolicy.activeProfile, 'low');
  assert.equal(dayPolicy.priority, 'below_normal');
  assert.ok(dayPolicy.concurrencyLimit >= 1);

  const nightPolicy = getEffectivePolicy(DEFAULT_CONFIG, { taskType: 'image', backendId: 'sharp' }, at0300);
  assert.equal(nightPolicy.activeProfile, 'high');
  assert.equal(nightPolicy.priority, 'normal');
  assert.ok(nightPolicy.concurrencyLimit >= dayPolicy.concurrencyLimit);
  if (nightPolicy.concurrencyLimit >= 4) {
    assert.equal(nightPolicy.sharpConcurrency, 1, 'libvips should use 1 thread per image under high concurrency');
  }

  const hw = getHardwareInfo();
  assert.ok(hw.cpuThreads >= 1);

  const videoNight = getEffectivePolicy(DEFAULT_CONFIG, { taskType: 'video', isGpu: false }, at0300);
  assert.ok(videoNight.concurrencyLimit * videoNight.ffmpegThreads <= hw.cpuThreads + videoNight.concurrencyLimit);
});

test('util: parallelMap preserves order with bounded concurrency', async () => {
  const input = [1, 2, 3, 4, 5, 6, 7, 8];
  const out = await parallelMap(input, 3, async (x) => {
    await new Promise((r) => setTimeout(r, (9 - x) * 2));
    return x * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70, 80]);
});

test('scan: format filtering, natural sort, ignore .ffw- temp files, dir stats & disk space', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ffw-test-scan-'));
  try {
    await fsp.writeFile(path.join(tmp, '10.png'), 'aaa');
    await fsp.writeFile(path.join(tmp, '2.png'), 'bb');
    await fsp.writeFile(path.join(tmp, 'photo.jpg'), 'cccc');
    await fsp.writeFile(path.join(tmp, '.hidden.ffw-tmp-1234.png'), 'ddd');

    const pngOnly = await scanFolder({ folder: tmp, extensions: ['png'] });
    assert.equal(pngOnly.count, 2);
    assert.deepEqual(
      pngOnly.files.map((f) => f.relPath),
      ['2.png', '10.png']
    );

    const stats = await getDirStats(tmp);
    assert.equal(stats.files, 4);
    assert.ok(stats.bytes > 0);

    const free = await getDiskFreeBytes(tmp);
    assert.ok(free === null || free > 0);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('rename: swap/chain rename and one-click undo round-trip', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ffw-test-ren-'));
  try {
    await fsp.writeFile(path.join(tmp, 'a.txt'), 'FILE_A');
    await fsp.writeFile(path.join(tmp, 'b.txt'), 'FILE_B');

    const norm = normalizeRenameOptions({
      folder: tmp,
      recursive: false,
      kind: 'all',
      template: 'item_{index:2}',
      startIndex: 1,
      step: 1,
    });
    assert.equal(norm.ok, true);

    const plan = await buildRenamePlan(norm.options);
    assert.equal(plan.ok, true);
    assert.equal(plan.counts.changed, 2);
    assert.equal(plan.counts.conflicts, 0);

    const applied = await applyRename(norm.options);
    assert.equal(applied.ok, true);
    assert.equal(applied.renamedCount, 2);
    assert.equal(fs.existsSync(path.join(tmp, 'item_01.txt')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'item_02.txt')), true);
    assert.equal(await fsp.readFile(path.join(tmp, 'item_01.txt'), 'utf8'), 'FILE_A');

    const undone = await undoLastRename();
    assert.equal(undone.ok, true);
    assert.equal(undone.restored, 2);
    assert.equal(fs.existsSync(path.join(tmp, 'a.txt')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'b.txt')), true);
    assert.equal(await fsp.readFile(path.join(tmp, 'a.txt'), 'utf8'), 'FILE_A');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('image options: sourceFormats filtering & skipIfLarger validation', async () => {
  const state = await detectEngines(DEFAULT_CONFIG);
  const res = normalizeImageOptions(
    {
      format: 'webp',
      sourceFormats: ['png'],
      skipIfLarger: true,
    },
    state
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.scanExts, ['png']);
  assert.equal(res.options.skipIfLarger, true);

  const bad = normalizeImageOptions({ lossless: true, targetKb: 100 }, state);
  assert.equal(bad.ok, false);

  for (const key of ['oxipng', 'cjpegli', 'cjxl', 'avifenc']) {
    assert.ok(state.engines[key], `missing engine entry ${key}`);
    assert.ok(
      state.imageBackends.some((b) => b.id === key),
      `missing image backend ${key}`
    );
  }
});

test('system fonts: enumerates installed OS fonts', async () => {
  const fonts = await listSystemFonts();
  assert.ok(Array.isArray(fonts.all));
  assert.ok(Array.isArray(fonts.recommended));
  assert.ok(fonts.all.length > 0, 'should detect at least one system font');
});

test('docs: normalizeDocOptions & pure-Node images-to-PDF generation', async () => {
  const state = await detectEngines(DEFAULT_CONFIG);
  assert.ok(state.engines.gs, 'missing gs engine entry');
  const docNorm = normalizeDocOptions({ officeQuality: 80, sourceFormats: ['pptx', 'docx'] }, state);
  assert.equal(docNorm.ok, true);
  assert.deepEqual(docNorm.scanExts, ['pptx', 'docx']);

  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ffw-test-pdf-'));
  try {
    const icon = path.resolve('web/icons/icon-192.png');
    const res = await toolImagesToPdf({
      files: [icon, icon],
      outputDir: tmp,
      outputName: 'merged-test',
      quality: 80,
      maxDim: 1000,
    });
    assert.equal(res.ok, true);
    assert.equal(res.pages, 2);
    assert.ok(res.size > 1000);
    const head = (await fsp.readFile(res.output)).subarray(0, 8).toString('latin1');
    assert.ok(head.startsWith('%PDF-1.4'));
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('audit: space analysis, exact/similar duplicate detection, and organize + undo', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ffw-test-audit-'));
  try {
    const icon = path.resolve('web/icons/icon-192.png');
    await fsp.copyFile(icon, path.join(tmp, 'a.png'));
    await fsp.copyFile(icon, path.join(tmp, 'b.png'));
    await fsp.writeFile(path.join(tmp, 'note.txt'), 'hello world');

    const space = await analyzeFolderSpace({ folder: tmp, recursive: true });
    assert.equal(space.ok, true);
    assert.equal(space.totalFiles, 3);
    assert.ok(space.largest.length === 3);

    const dups = await findDuplicates({ folder: tmp, recursive: true, mode: 'both', maxDistance: 6 });
    assert.equal(dups.ok, true);
    assert.equal(dups.exactGroups.length, 1);
    assert.equal(dups.exactGroups[0].count, 2);

    const plan = await buildOrganizePlan({ folder: tmp, recursive: false, scheme: 'type', kind: 'all' });
    assert.equal(plan.ok, true);
    assert.equal(plan.counts.changed, 3);

    const applied = await applyOrganize({ folder: tmp, recursive: false, scheme: 'type', kind: 'all' });
    assert.equal(applied.ok, true);
    assert.equal(applied.moved, 3);
    assert.equal(fs.existsSync(path.join(tmp, '图片', 'a.png')), true);

    const undone = await undoLastOrganize();
    assert.equal(undone.ok, true);
    assert.equal(undone.restored, 3);
    assert.equal(fs.existsSync(path.join(tmp, 'a.png')), true);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});
