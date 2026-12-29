import path from 'node:path';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { runProcess } from './proc.js';
import { isWindows, isMac, statSafe, parallelMap } from './util.js';

export const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'jxl', 'gif', 'heic', 'heif', 'bmp', 'tif', 'tiff'];
export const VIDEO_EXTS = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'ts', 'flv', 'wmv', 'mpg', 'mpeg', '3gp'];
export const AUDIO_EXTS = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'aif', 'amr', 'ape', 'mka'];
export const DOC_EXTS = ['pdf', 'pptx', 'docx', 'xlsx'];

export const FORMAT_TO_EXTS = {
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  webp: ['webp'],
  avif: ['avif'],
  jxl: ['jxl'],
  gif: ['gif'],
  heic: ['heic', 'heif'],
  bmp: ['bmp'],
  tiff: ['tif', 'tiff'],
};

export const EXT_TO_FORMAT = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  avif: 'avif',
  jxl: 'jxl',
  gif: 'gif',
  heic: 'heic',
  heif: 'heic',
  bmp: 'bmp',
  tif: 'tiff',
  tiff: 'tiff',
};

export function formatFromExt(ext) {
  return EXT_TO_FORMAT[String(ext || '').replace(/^\./, '').toLowerCase()] || null;
}

export function canonicalExt(format) {
  return format === 'jpeg' ? 'jpg' : format;
}

export function extsForFormats(formats) {
  const out = [];
  for (const f of formats) {
    const exts = FORMAT_TO_EXTS[f];
    if (exts) out.push(...exts);
  }
  return [...new Set(out)];
}

function pathIsInside(child, parent) {
  const c = process.platform === 'linux' ? child : child.toLowerCase();
  const p = process.platform === 'linux' ? parent : parent.toLowerCase();
  return c === p || c.startsWith(p + path.sep);
}

function isExcludedPath(fullPath, excludeKeys) {
  if (!excludeKeys.length) return false;
  const fullKey = isWindows || isMac ? fullPath.toLowerCase() : fullPath;
  for (const ex of excludeKeys) {
    if (fullKey === ex) return true;
    if (fullKey.startsWith(ex + path.sep)) return true;
  }
  return false;
}

/**
 * Recursively scan a folder for files.
 * @param {object} opts
 * @param {string} opts.folder absolute folder path
 * @param {boolean} [opts.recursive=true]
 * @param {string[]|null} opts.extensions lowercase extensions without dot; null = all files
 * @param {number} [opts.minSizeKb=0]
 * @param {string[]} [opts.excludePaths]
 */
export async function scanFolder(opts) {
  const root = path.resolve(opts.folder);
  const recursive = opts.recursive !== false;
  const extensions = opts.extensions == null ? null : new Set(opts.extensions.map((e) => String(e).toLowerCase().replace(/^\./, '')));
  const minBytes = Math.max(0, Number(opts.minSizeKb) || 0) * 1024;
  const excludes = (opts.excludePaths || []).filter(Boolean).map((p) => path.resolve(p));
  const excludeKeys = excludes.map((p) => (isWindows || isMac ? p.toLowerCase() : p));

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const files = [];
  let totalSize = 0;
  let unreadable = 0;

  if (isExcludedPath(root, excludeKeys)) {
    return { folder: root, files, totalSize, count: 0 };
  }

  async function walk(dir, relParts) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (relParts.length === 0) {
        throw new Error(`无法读取文件夹：${err.message}`);
      }
      unreadable++;
      return;
    }
    const subDirs = [];
    const fileCandidates = [];
    for (const ent of entries) {
      const name = ent.name;
      if (ent.isSymbolicLink()) continue;
      if (name.includes('.ffw-')) continue;
      const full = path.join(dir, name);
      if (ent.isDirectory()) {
        if (!recursive) continue;
        if (name === 'node_modules' || name === '.git') continue;
        if (isExcludedPath(full, excludeKeys)) continue;
        subDirs.push({ full, nextRel: [...relParts, name] });
      } else if (ent.isFile()) {
        let ext = '';
        if (extensions !== null) {
          const idx = name.lastIndexOf('.');
          ext = idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
          if (!extensions.has(ext)) continue;
        } else if (name.includes('.')) {
          ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
        }
        fileCandidates.push({ name, full, ext });
      }
    }

    if (fileCandidates.length) {
      const stats = await parallelMap(fileCandidates, 32, (c) => statSafe(c.full));
      for (let i = 0; i < fileCandidates.length; i++) {
        const st = stats[i];
        if (!st || !st.isFile() || st.size < minBytes) continue;
        const c = fileCandidates[i];
        files.push({
          relPath: [...relParts, c.name].join('/'),
          absPath: c.full,
          size: st.size,
          ext: c.ext,
        });
        totalSize += st.size;
      }
    }

    for (const sub of subDirs) {
      await walk(sub.full, sub.nextRel);
    }
  }

  await walk(root, []);
  files.sort((a, b) => collator.compare(a.relPath, b.relPath));
  return { folder: root, files, totalSize, count: files.length, unreadable };
}

export async function listDirectory(rawPath) {
  const home = os.homedir();
  const roots = await getRoots();
  const requested = typeof rawPath === 'string' ? rawPath.trim() : '';
  let target = requested ? path.resolve(requested) : home;
  let error = null;
  let fallback = false;

  let st = await statSafe(target);
  if (!st || !st.isDirectory()) {
    error = st ? '该路径不是文件夹' : '文件夹不存在或无权限访问';
    fallback = true;
    target = home;
    st = await statSafe(target);
  }

  let dirs = [];
  if (st && st.isDirectory()) {
    try {
      const entries = await fsp.readdir(target, { withFileTypes: true });
      dirs = entries
        .filter((e) => e.isDirectory() && !e.isSymbolicLink())
        .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    } catch (err) {
      error = `无法读取文件夹内容：${err.message}`;
    }
  }

  const parentDir = path.dirname(target);
  const parent = parentDir !== target ? parentDir : null;

  return {
    path: target,
    parent,
    dirs,
    home,
    roots,
    error,
    fallback,
    platform: process.platform,
  };
}

async function getRoots() {
  if (!isWindows) return [{ name: '/', path: '/' }];
  const out = [];
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    try {
      await fsp.access(root);
      out.push({ name: `${letter}:`, path: root });
    } catch {
      /* skip */
    }
  }
  return out;
}

export function buildExcludePaths(opts, sourceFolder) {
  const list = [];
  const source = path.resolve(sourceFolder);
  if (opts.outputMode === 'folder' && opts.outputDir) {
    const outDir = path.resolve(opts.outputDir);
    if (!pathIsInside(source, outDir)) list.push(outDir);
  }
  if (opts.recycleDirAbs) {
    const rec = path.resolve(opts.recycleDirAbs);
    if (!pathIsInside(source, rec)) list.push(rec);
  }
  if (opts.dataDirAbs) {
    const data = path.resolve(opts.dataDirAbs);
    if (!pathIsInside(source, data)) list.push(data);
  }
  return list;
}

/**
 * Open the native OS folder picker dialog and return the chosen absolute path.
 */
export async function pickNativeFolder({ initial = '', title = '选择文件夹' } = {}) {
  let initDir = typeof initial === 'string' ? initial.trim() : '';
  if (initDir) {
    const st = await statSafe(initDir);
    if (!st || !st.isDirectory()) initDir = '';
  }

  if (isWindows) {
    const safeTitle = String(title || '选择文件夹').replace(/'/g, "''");
    const safeInit = initDir.replace(/'/g, "''");
    // Use standard WinForms OpenFileDialog in folder-selection mode to display
    // the modern Windows Explorer dialog (with address bar and Quick Access).
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
      '$owner.Size = New-Object System.Drawing.Size(1, 1)',
      '$owner.Opacity = 0',
      '$owner.ShowInTaskbar = $false',
      '$owner.Show()',
      '$owner.Activate()',
      '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
      `$dlg.Title = '${safeTitle}'`,
      '$dlg.ValidateNames = $false',
      '$dlg.CheckFileExists = $false',
      '$dlg.CheckPathExists = $true',
      "$dlg.FileName = 'Folder Selection.'",
      "$dlg.Filter = 'Folders|*.this_extension_does_not_exist'",
      safeInit ? `$dlg.InitialDirectory = '${safeInit}'` : '',
      '$res = $dlg.ShowDialog($owner)',
      '$owner.Close()',
      '$owner.Dispose()',
      'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output ([System.IO.Path]::GetDirectoryName($dlg.FileName)) }',
    ]
      .filter(Boolean)
      .join('; ');

    const r = await runProcess('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
      timeoutMs: 120000,
    });
    if (r.spawnError || (r.code !== 0 && !r.stdout.trim())) {
      return { ok: false, fallback: true, error: r.spawnError || r.stderr || '无法打开系统文件夹选择器' };
    }
    const chosen = r.stdout.trim();
    if (!chosen) return { ok: true, cancelled: true, path: null };
    return { ok: true, cancelled: false, path: path.resolve(chosen) };
  }

  if (isMac) {
    const safeTitle = String(title || '选择文件夹').replace(/"/g, '\\"');
    const locPart = initDir ? ` default location POSIX file "${initDir.replace(/"/g, '\\"')}"` : '';
    const script = `POSIX path of (choose folder with prompt "${safeTitle}"${locPart})`;
    const r = await runProcess('osascript', ['-e', script], { timeoutMs: 120000 });
    if (r.spawnError) return { ok: false, fallback: true, error: r.spawnError };
    if (r.code !== 0) {
      if (/User canceled|-128/i.test(r.stderr)) return { ok: true, cancelled: true, path: null };
      return { ok: false, fallback: true, error: r.stderr || '无法打开系统文件夹选择器' };
    }
    const chosen = r.stdout.trim().replace(/\/+$/, '') || '/';
    return { ok: true, cancelled: false, path: chosen };
  }

  // Linux: try zenity, then kdialog
  const zenityArgs = ['--file-selection', '--directory', `--title=${title || '选择文件夹'}`];
  if (initDir) zenityArgs.push(`--filename=${initDir.endsWith('/') ? initDir : initDir + '/'}`);
  let r = await runProcess('zenity', zenityArgs, { timeoutMs: 120000 });
  if (!r.spawnError) {
    if (r.code === 0 && r.stdout.trim()) {
      return { ok: true, cancelled: false, path: path.resolve(r.stdout.trim()) };
    }
    if (r.code === 1) return { ok: true, cancelled: true, path: null };
  }

  const kArgs = ['--getexistingdirectory', initDir || os.homedir(), '--title', title || '选择文件夹'];
  r = await runProcess('kdialog', kArgs, { timeoutMs: 120000 });
  if (!r.spawnError) {
    if (r.code === 0 && r.stdout.trim()) {
      return { ok: true, cancelled: false, path: path.resolve(r.stdout.trim()) };
    }
    if (r.code === 1) return { ok: true, cancelled: true, path: null };
  }

  return { ok: false, fallback: true, error: '未找到 zenity 或 kdialog，已回退到网页目录浏览器' };
}

/**
 * Open native OS file picker (single or multi-select) and return absolute paths.
 */
export async function pickNativeFiles({ initial = '', title = '选择文件', multiple = true, filter = 'all' } = {}) {
  let initDir = typeof initial === 'string' ? initial.trim() : '';
  if (initDir) {
    const st = await statSafe(initDir);
    if (st && st.isFile()) initDir = path.dirname(initDir);
    else if (!st || !st.isDirectory()) initDir = '';
  }

  const filterMap = {
    image: 'Image Files|*.jpg;*.jpeg;*.png;*.webp;*.avif;*.gif;*.heic;*.heif;*.bmp;*.tif;*.tiff|All Files|*.*',
    video: 'Video Files|*.mp4;*.mkv;*.mov;*.avi;*.webm;*.m4v;*.ts;*.flv;*.wmv;*.mpg;*.mpeg;*.3gp|All Files|*.*',
    all: 'All Files|*.*',
  };
  const winFilter = filterMap[filter] || filterMap.all;

  if (isWindows) {
    const safeTitle = String(title || '选择文件').replace(/'/g, "''");
    const safeInit = initDir.replace(/'/g, "''");
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
      '$owner.Size = New-Object System.Drawing.Size(1, 1)',
      '$owner.Opacity = 0',
      '$owner.ShowInTaskbar = $false',
      '$owner.Show()',
      '$owner.Activate()',
      '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
      `$dlg.Title = '${safeTitle}'`,
      `$dlg.Multiselect = ${multiple ? '$true' : '$false'}`,
      `$dlg.Filter = '${winFilter}'`,
      safeInit ? `$dlg.InitialDirectory = '${safeInit}'` : '',
      '$res = $dlg.ShowDialog($owner)',
      '$owner.Close()',
      '$owner.Dispose()',
      'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { $dlg.FileNames | ForEach-Object { Write-Output $_ } }',
    ]
      .filter(Boolean)
      .join('; ');

    const r = await runProcess('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
      timeoutMs: 120000,
    });
    if (r.spawnError || (r.code !== 0 && !r.stdout.trim())) {
      return { ok: false, error: r.spawnError || r.stderr || '无法打开系统文件选择器' };
    }
    const paths = r.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((p) => path.resolve(p));
    if (!paths.length) return { ok: true, cancelled: true, paths: [] };
    return { ok: true, cancelled: false, paths };
  }

  if (isMac) {
    const safeTitle = String(title || '选择文件').replace(/"/g, '\\"');
    const mult = multiple ? ' with multiple selections allowed' : '';
    const script = `
      set picked to choose file with prompt "${safeTitle}"${mult}
      if class of picked is list then
        set out to ""
        repeat with f in picked
          set out to out & POSIX path of f & linefeed
        end repeat
        return out
      else
        return POSIX path of picked
      end if
    `;
    const r = await runProcess('osascript', ['-e', script], { timeoutMs: 120000 });
    if (r.spawnError) return { ok: false, error: r.spawnError };
    if (r.code !== 0) {
      if (/User canceled|-128/i.test(r.stderr)) return { ok: true, cancelled: true, paths: [] };
      return { ok: false, error: r.stderr || '无法打开系统文件选择器' };
    }
    const paths = r.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return { ok: true, cancelled: !paths.length, paths };
  }

  const args = ['--file-selection', `--title=${title || '选择文件'}`];
  if (multiple) args.push('--multiple', '--separator=\n');
  const r = await runProcess('zenity', args, { timeoutMs: 120000 });
  if (!r.spawnError) {
    if (r.code === 1) return { ok: true, cancelled: true, paths: [] };
    if (r.code === 0) {
      const paths = r.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((p) => path.resolve(p));
      return { ok: true, cancelled: !paths.length, paths };
    }
  }
  return { ok: false, error: '当前系统不支持原生文件选择器' };
}

/**
 * Open a directory in the OS file manager (Explorer / Finder / xdg-open).
 */
export async function openFolderInOs(dirPath) {
  const abs = path.resolve(String(dirPath || '').trim());
  const st = await statSafe(abs);
  if (!st) return { ok: false, error: '路径不存在' };
  const target = st.isDirectory() ? abs : path.dirname(abs);
  if (isWindows) {
    await runProcess('explorer.exe', [target], { timeoutMs: 5000 }).catch(() => {});
    return { ok: true };
  }
  if (isMac) {
    await runProcess('open', [target], { timeoutMs: 5000 }).catch(() => {});
    return { ok: true };
  }
  await runProcess('xdg-open', [target], { timeoutMs: 5000 }).catch(() => {});
  return { ok: true };
}

/**
 * Compute recursive file count and byte size of a directory.
 */
export async function getDirStats(dirPath) {
  const root = path.resolve(dirPath);
  let files = 0;
  let bytes = 0;
  async function walk(d) {
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    const filePaths = [];
    const subDirs = [];
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) subDirs.push(full);
      else if (ent.isFile()) filePaths.push(full);
    }
    if (filePaths.length) {
      const stats = await parallelMap(filePaths, 32, (p) => statSafe(p));
      for (const st of stats) {
        if (st) {
          files++;
          bytes += st.size;
        }
      }
    }
    for (const sub of subDirs) await walk(sub);
  }
  await walk(root);
  return { path: root, files, bytes };
}

/**
 * Check available disk space (bytes) at a given path using Node's fs.statfs (Node >= 18.15).
 */
export async function getDiskFreeBytes(targetPath) {
  try {
    let check = path.resolve(targetPath);
    while (!(await statSafe(check))) {
      const parent = path.dirname(check);
      if (parent === check) break;
      check = parent;
    }
    if (typeof fsp.statfs === 'function') {
      const s = await fsp.statfs(check);
      return Number(s.bavail) * Number(s.bsize);
    }
  } catch {
    /* ignore */
  }
  return null;
}

let cachedSystemFonts = null;

/**
 * List installed system font family names (cached in memory).
 */
export async function listSystemFonts() {
  if (cachedSystemFonts) return cachedSystemFonts;

  let names = [];
  if (isWindows) {
    const ps = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Drawing',
      '(New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }',
    ].join('; ');
    const r = await runProcess('powershell.exe', ['-NoProfile', '-Command', ps], { timeoutMs: 12000 });
    if (r.code === 0 && r.stdout) {
      names = r.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith('@'));
    }
  } else if (isMac) {
    const r = await runProcess('sh', ['-c', 'fc-list : family 2>/dev/null || ls /System/Library/Fonts /Library/Fonts "$HOME/Library/Fonts" 2>/dev/null'], { timeoutMs: 8000 });
    if (r.stdout) {
      names = r.stdout
        .split(/\r?\n/)
        .flatMap((line) => line.split(','))
        .map((s) => s.trim().replace(/\.(ttf|otf|ttc|dfont)$/i, ''))
        .filter(Boolean);
    }
  } else {
    const r = await runProcess('fc-list', [':', 'family'], { timeoutMs: 8000 });
    if (r.code === 0 && r.stdout) {
      names = r.stdout
        .split(/\r?\n/)
        .flatMap((line) => line.split(','))
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  const unique = [...new Set(names)].sort((a, b) => a.localeCompare(b, 'zh-CN', { sensitivity: 'base' }));

  const PREFERRED_RE = [
    /^HarmonyOS Sans/i,
    /^MiSans/i,
    /^OPPO Sans/i,
    /^PingFang/i,
    /^Noto Sans (SC|CJK)/i,
    /^Source Han Sans/i,
    /^思源黑体/,
    /^LXGW WenKai/i,
    /^霞鹜文楷/,
    /^Sarasa/i,
    /^更纱黑体/,
    /^Microsoft YaHei UI$/i,
    /^Microsoft YaHei$/i,
    /^微软雅黑/,
    /^Segoe UI Variable/i,
    /^Segoe UI$/i,
    /^Inter$/i,
    /^DengXian$/i,
    /^等线/,
  ];
  const recommended = [];
  const others = [];
  for (const f of unique) {
    if (PREFERRED_RE.some((re) => re.test(f))) recommended.push(f);
    else others.push(f);
  }

  cachedSystemFonts = { recommended, all: unique, others };
  return cachedSystemFonts;
}
