import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { scanFolder, IMAGE_EXTS, VIDEO_EXTS, AUDIO_EXTS, DOC_EXTS } from './scan.js';
import { getSharpModule } from './engines.js';
import { getCpuThreads } from './performance.js';
import { getRecycleDir } from './config.js';
import {
  DATA_DIR,
  errorMessage,
  isDirectory,
  logOperation,
  parallelMap,
  pathKey,
  readJsonSafe,
  samePath,
  statSafe,
  uniquePath,
  writeJsonAtomic,
} from './util.js';

const IMG_SET = new Set(IMAGE_EXTS);
const VID_SET = new Set(VIDEO_EXTS);
const AUD_SET = new Set(AUDIO_EXTS);
const DOC_SET = new Set(DOC_EXTS);

const ORGANIZE_UNDO_FILE = path.join(DATA_DIR, 'organize-undo.json');

function categoryOf(ext) {
  const e = String(ext || '').toLowerCase();
  if (VID_SET.has(e)) return 'video';
  if (IMG_SET.has(e)) return 'image';
  if (AUD_SET.has(e)) return 'audio';
  if (DOC_SET.has(e)) return 'document';
  return 'other';
}

const CAT_CN = {
  video: '视频',
  image: '图片',
  audio: '音频',
  document: '文档',
  other: '其他',
};

export async function analyzeFolderSpace({ folder, recursive = true }) {
  const root = path.resolve(String(folder || '').trim());
  if (!folder || !(await isDirectory(root))) {
    return { ok: false, error: '请选择有效的文件夹' };
  }

  const scan = await scanFolder({
    folder: root,
    recursive: recursive !== false,
    extensions: null,
    excludePaths: [DATA_DIR],
  });

  const categories = {
    video: { key: 'video', label: '视频', count: 0, bytes: 0 },
    image: { key: 'image', label: '图片', count: 0, bytes: 0 },
    audio: { key: 'audio', label: '音频', count: 0, bytes: 0 },
    document: { key: 'document', label: '文档', count: 0, bytes: 0 },
    other: { key: 'other', label: '其他', count: 0, bytes: 0 },
  };
  const extMap = new Map();

  for (const f of scan.files) {
    const ext = f.ext || '(无后缀)';
    const cat = categoryOf(f.ext);
    categories[cat].count++;
    categories[cat].bytes += f.size;

    let entry = extMap.get(ext);
    if (!entry) {
      entry = { ext, category: cat, count: 0, bytes: 0 };
      extMap.set(ext, entry);
    }
    entry.count++;
    entry.bytes += f.size;
  }

  const byExtension = [...extMap.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 25);
  const largest = [...scan.files]
    .sort((a, b) => b.size - a.size)
    .slice(0, 50)
    .map((f) => ({
      relPath: f.relPath,
      absPath: f.absPath,
      size: f.size,
      ext: f.ext || '',
      category: categoryOf(f.ext),
    }));

  return {
    ok: true,
    folder: root,
    totalFiles: scan.count,
    totalBytes: scan.totalSize,
    categories: Object.values(categories).sort((a, b) => b.bytes - a.bytes),
    byExtension,
    largest,
  };
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function computeImageDHash(sharp, filePath) {
  const { data } = await sharp(filePath, { failOn: 'none', animated: false })
    .autoOrient()
    .grayscale()
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let bits = 0n;
  let pos = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (data[y * 9 + x] > data[y * 9 + x + 1]) {
        bits |= 1n << pos;
      }
      pos++;
    }
  }
  const meta = await sharp(filePath, { failOn: 'none' }).metadata().catch(() => ({}));
  return { hash: bits, width: meta.width || 0, height: meta.height || 0 };
}

function hammingDistance64(a, b) {
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    x &= x - 1n;
    dist++;
  }
  return dist;
}

async function makeThumbDataUrl(sharp, filePath) {
  if (!sharp) return null;
  try {
    const buf = await sharp(filePath, { failOn: 'none', animated: false })
      .autoOrient()
      .resize(120, 120, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 70 })
      .toBuffer();
    return `data:image/webp;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function findDuplicates({ folder, recursive = true, mode = 'both', maxDistance = 6 }) {
  const root = path.resolve(String(folder || '').trim());
  if (!folder || !(await isDirectory(root))) {
    return { ok: false, error: '请选择有效的文件夹' };
  }

  const scan = await scanFolder({
    folder: root,
    recursive: recursive !== false,
    extensions: null,
    excludePaths: [DATA_DIR],
  });

  const sharp = getSharpModule();
  const exactGroups = [];
  const exactDupPaths = new Set();
  let reclaimableBytes = 0;

  const cpuConc = Math.max(2, Math.min(32, getCpuThreads()));

  if (mode === 'exact' || mode === 'both') {
    const bySize = new Map();
    for (const f of scan.files) {
      if (f.size <= 0) continue;
      if (!bySize.has(f.size)) bySize.set(f.size, []);
      bySize.get(f.size).push(f);
    }
    const candidates = [];
    for (const group of bySize.values()) {
      if (group.length >= 2) candidates.push(...group);
    }
    const hashedExact = await parallelMap(candidates, Math.min(16, cpuConc), async (f) => {
      try {
        return { f, hash: await sha256File(f.absPath) };
      } catch {
        return null;
      }
    });
    const byHash = new Map();
    for (const entry of hashedExact) {
      if (!entry) continue;
      if (!byHash.has(entry.hash)) byHash.set(entry.hash, []);
      byHash.get(entry.hash).push(entry.f);
    }

    const dupHashEntries = [...byHash.entries()].filter(([, files]) => files.length >= 2);
    const builtExact = await parallelMap(dupHashEntries, Math.min(16, cpuConc), async ([hash, files]) => {
      files.sort((a, b) => a.relPath.length - b.relPath.length || a.relPath.localeCompare(b.relPath));
      const thumb = IMG_SET.has(files[0].ext) ? await makeThumbDataUrl(sharp, files[0].absPath) : null;
      const items = files.map((f, i) => ({
        relPath: f.relPath,
        absPath: f.absPath,
        size: f.size,
        ext: f.ext,
        keep: i === 0,
      }));
      return {
        id: `exact-${hash.slice(0, 10)}`,
        kind: 'exact',
        thumb,
        count: items.length,
        wasteBytes: items.slice(1).reduce((s, x) => s + x.size, 0),
        items,
      };
    });
    for (const g of builtExact) {
      for (let i = 0; i < g.items.length; i++) {
        exactDupPaths.add(pathKey(g.items[i].absPath));
        if (i > 0) reclaimableBytes += g.items[i].size;
      }
      exactGroups.push(g);
    }
    exactGroups.sort((a, b) => b.wasteBytes - a.wasteBytes);
  }

  const similarGroups = [];
  if ((mode === 'similar' || mode === 'both') && sharp) {
    const threshold = Math.max(0, Math.min(16, Number(maxDistance) || 6));
    const imgFiles = scan.files.filter((f) => IMG_SET.has(f.ext) && !exactDupPaths.has(pathKey(f.absPath)));
    const MAX_SIMILAR_IMAGES = 6000;
    const targetImgs = imgFiles.slice(0, MAX_SIMILAR_IMAGES);

    // Avoid libvips thread oversubscription while hashing many images concurrently
    try {
      sharp.concurrency(1);
    } catch {
      /* ignore */
    }
    const rawHashed = await parallelMap(targetImgs, cpuConc, async (f) => {
      try {
        const info = await computeImageDHash(sharp, f.absPath);
        return { ...f, ...info };
      } catch {
        return null;
      }
    });
    const hashed = rawHashed.filter(Boolean);

    const visited = new Uint8Array(hashed.length);
    const rawClusters = [];
    for (let i = 0; i < hashed.length; i++) {
      if (visited[i]) continue;
      const cluster = [hashed[i]];
      for (let j = i + 1; j < hashed.length; j++) {
        if (visited[j]) continue;
        const dist = hammingDistance64(hashed[i].hash, hashed[j].hash);
        if (dist <= threshold) {
          visited[j] = 1;
          cluster.push({ ...hashed[j], distance: dist });
        }
      }
      if (cluster.length >= 2) {
        visited[i] = 1;
        cluster.sort((a, b) => b.width * b.height - a.width * a.height || b.size - a.size);
        rawClusters.push({ id: `sim-${i}`, cluster });
      }
    }

    const builtSim = await parallelMap(rawClusters.slice(0, 150), Math.min(16, cpuConc), async ({ id, cluster }) => {
      const items = await parallelMap(cluster, Math.min(8, cpuConc), async (c, k) => {
        const thumb = await makeThumbDataUrl(sharp, c.absPath);
        return {
          relPath: c.relPath,
          absPath: c.absPath,
          size: c.size,
          ext: c.ext,
          width: c.width,
          height: c.height,
          distance: c.distance || 0,
          thumb,
          keep: k === 0,
        };
      });
      return {
        id,
        kind: 'similar',
        count: items.length,
        wasteBytes: items.slice(1).reduce((s, x) => s + x.size, 0),
        items,
      };
    });
    for (const g of builtSim) {
      reclaimableBytes += g.wasteBytes;
      similarGroups.push(g);
    }
    similarGroups.sort((a, b) => b.wasteBytes - a.wasteBytes);
  }

  return {
    ok: true,
    folder: root,
    totalScanned: scan.count,
    exactGroups: exactGroups.slice(0, 200),
    similarGroups: similarGroups.slice(0, 150),
    reclaimableBytes,
  };
}

export async function recycleSelectedFiles({ files, config }) {
  const list = Array.isArray(files) ? files.map((f) => path.resolve(String(f || '').trim())).filter(Boolean) : [];
  if (!list.length) return { ok: false, error: '请选择要移入回收目录的文件' };

  const recycleRoot = path.resolve(getRecycleDir(config));
  const batchDir = path.join(recycleRoot, `cleanup-${Date.now().toString(36)}`);
  await fsp.mkdir(batchDir, { recursive: true });

  let moved = 0;
  let freedBytes = 0;
  const failed = [];

  for (const src of list) {
    const st = await statSafe(src);
    if (!st || !st.isFile()) {
      failed.push({ file: src, error: '文件不存在' });
      continue;
    }
    const dest = uniquePath(path.join(batchDir, path.basename(src)));
    try {
      try {
        await fsp.rename(src, dest);
      } catch (err) {
        if (err && err.code === 'EXDEV') {
          await fsp.copyFile(src, dest);
          await fsp.unlink(src);
        } else {
          throw err;
        }
      }
      moved++;
      freedBytes += st.size;
      logOperation({ action: 'audit-recycle', src, dest, size: st.size });
    } catch (err) {
      failed.push({ file: src, error: errorMessage(err) });
    }
  }

  return { ok: true, moved, freedBytes, batchDir, failed };
}

/* -------------------- Auto-organize by Date / Category -------------------- */

export async function buildOrganizePlan({ folder, recursive = false, scheme = 'y-ym', kind = 'all' }) {
  const root = path.resolve(String(folder || '').trim());
  if (!folder || !(await isDirectory(root))) {
    return { ok: false, error: '请选择要整理归档的文件夹' };
  }

  let exts = null;
  if (kind === 'media') exts = [...IMAGE_EXTS, ...VIDEO_EXTS];
  else if (kind === 'image') exts = IMAGE_EXTS;
  else if (kind === 'video') exts = VIDEO_EXTS;
  else if (kind === 'audio') exts = AUDIO_EXTS;
  else if (kind === 'document') exts = DOC_EXTS;

  const scan = await scanFolder({
    folder: root,
    recursive: !!recursive,
    extensions: exts,
    excludePaths: [DATA_DIR],
  });

  const claimed = new Set();
  const items = [];

  for (const f of scan.files) {
    const st = await statSafe(f.absPath);
    if (!st) continue;
    const d = st.mtime || new Date();
    const yyyy = String(d.getFullYear());
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const ym = `${yyyy}-${mm}`;
    const cat = CAT_CN[categoryOf(f.ext)] || '其他';

    let subDir;
    if (scheme === 'ym') subDir = ym;
    else if (scheme === 'type-ym') subDir = path.join(cat, ym);
    else if (scheme === 'type') subDir = cat;
    else subDir = path.join(yyyy, ym);

    const fileName = path.basename(f.absPath);
    let destPath = path.join(root, subDir, fileName);
    const same = samePath(f.absPath, destPath);

    if (!same) {
      let candidate = destPath;
      let i = 1;
      const ext = path.extname(destPath);
      const base = path.basename(destPath, ext);
      while (claimed.has(pathKey(candidate)) || (fs.existsSync(candidate) && !samePath(candidate, f.absPath))) {
        candidate = path.join(path.dirname(destPath), `${base}-${i}${ext}`);
        i++;
      }
      destPath = candidate;
      claimed.add(pathKey(destPath));
    }

    items.push({
      srcPath: f.absPath,
      destPath,
      relPath: f.relPath,
      newRelPath: path.relative(root, destPath).split(path.sep).join('/'),
      size: f.size,
      status: same ? 'unchanged' : 'ok',
    });
  }

  return {
    ok: true,
    folder: root,
    counts: {
      total: items.length,
      changed: items.filter((x) => x.status === 'ok').length,
      unchanged: items.filter((x) => x.status === 'unchanged').length,
    },
    items,
  };
}

export async function applyOrganize(opts) {
  const plan = await buildOrganizePlan(opts);
  if (!plan.ok) return plan;
  const toMove = plan.items.filter((x) => x.status === 'ok');
  if (!toMove.length) return { ok: false, error: '没有需要移动整理的文件' };

  const undoPairs = [];
  const failed = [];
  for (const it of toMove) {
    try {
      await fsp.mkdir(path.dirname(it.destPath), { recursive: true });
      await fsp.rename(it.srcPath, it.destPath);
      undoPairs.push({ from: it.srcPath, to: it.destPath });
      logOperation({ action: 'organize', from: it.srcPath, to: it.destPath });
    } catch (err) {
      failed.push({ file: it.relPath, error: errorMessage(err) });
    }
  }

  if (undoPairs.length) {
    await writeJsonAtomic(ORGANIZE_UNDO_FILE, {
      time: Date.now(),
      folder: plan.folder,
      count: undoPairs.length,
      pairs: undoPairs,
    }).catch(() => {});
  }

  return { ok: true, moved: undoPairs.length, failedCount: failed.length, failed, canUndo: undoPairs.length > 0 };
}

export async function getLastOrganizeUndo() {
  const data = await readJsonSafe(ORGANIZE_UNDO_FILE, null);
  if (!data || !Array.isArray(data.pairs) || !data.pairs.length) return null;
  return { time: data.time, folder: data.folder, count: data.pairs.length };
}

export async function undoLastOrganize() {
  const data = await readJsonSafe(ORGANIZE_UNDO_FILE, null);
  if (!data || !Array.isArray(data.pairs) || !data.pairs.length) {
    return { ok: false, error: '没有可撤销的归档整理记录' };
  }
  let restored = 0;
  const failed = [];
  for (const p of data.pairs) {
    try {
      if (!fs.existsSync(p.to)) {
        failed.push({ file: path.basename(p.to), error: '目标文件已不存在' });
        continue;
      }
      await fsp.mkdir(path.dirname(p.from), { recursive: true });
      await fsp.rename(p.to, p.from);
      restored++;
      logOperation({ action: 'organize-undo', from: p.to, to: p.from });
    } catch (err) {
      failed.push({ file: path.basename(p.to), error: errorMessage(err) });
    }
  }
  await fsp.rm(ORGANIZE_UNDO_FILE, { force: true }).catch(() => {});
  return { ok: true, restored, failedCount: failed.length, failed };
}
