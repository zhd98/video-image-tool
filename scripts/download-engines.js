import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = path.join(root, 'engines', 'win32');

const args = new Set(process.argv.slice(2));
const wantAll = args.has('--all') || args.has('--with-ffmpeg');
const wantFfmpegOnly = args.has('--ffmpeg') && !args.has('--images') && !wantAll;
const wantImages = !wantFfmpegOnly;
const wantFfmpeg = wantAll || args.has('--ffmpeg');
const force = args.has('--force');

if (process.platform !== 'win32') {
  console.error('scripts/download-engines.js 目前仅针对 Windows x64；macOS/Linux 建议使用 Homebrew 或 apt 安装。');
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });

function ghHeaders() {
  const headers = {
    'User-Agent': 'ffmpeg-web-engine-downloader',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

async function fetchGithubAssetUrl(repo, pattern) {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: ghHeaders() });
  if (!res.ok) throw new Error(`GitHub API ${repo} 返回 HTTP ${res.status}`);
  const data = await res.json();
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const hit = assets.find((a) => pattern.test(a.name));
  if (!hit || !hit.browser_download_url) {
    throw new Error(`未在 ${repo} 最新 Release 中找到匹配 ${pattern} 的 Windows 资源`);
  }
  return { url: hit.browser_download_url, name: hit.name, tag: data.tag_name || '' };
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { headers: { 'User-Agent': 'ffmpeg-web-engine-downloader' } });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}: ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(destPath, buf);
}

function expandZip(zipPath, outDir) {
  const esc = (s) => String(s).replace(/'/g, "''");
  const ps = `Expand-Archive -Path '${esc(zipPath)}' -DestinationPath '${esc(outDir)}' -Force`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`解压失败：${r.stderr || r.stdout}`);
  }
}

async function findFilesRecursive(dir, namesLower) {
  const found = new Map();
  async function walk(d) {
    const entries = await fsp.readdir(d, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (namesLower.has(lower) && !found.has(lower)) {
          found.set(lower, full);
        }
      }
    }
  }
  await walk(dir);
  return found;
}

async function installZipTask({ label, resolveUrl, files }) {
  const lowerSet = new Set(files.map((f) => f.toLowerCase()));
  if (!force && files.every((f) => fs.existsSync(path.join(targetDir, f)))) {
    console.log(`[跳过] ${label} 已存在于 engines/win32/`);
    return { label, status: 'skipped', files };
  }

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ffw-dl-'));
  try {
    const info = await resolveUrl();
    console.log(`[下载] ${label} (${info.tag || info.name || info.url}) ...`);
    const zipPath = path.join(tmpDir, 'archive.zip');
    const extractDir = path.join(tmpDir, 'extract');
    await downloadFile(info.url, zipPath);
    expandZip(zipPath, extractDir);

    const found = await findFilesRecursive(extractDir, lowerSet);
    const copied = [];
    for (const name of files) {
      const src = found.get(name.toLowerCase());
      if (!src) {
        console.warn(`[警告] ${label} 压缩包中未找到 ${name}`);
        continue;
      }
      await fsp.copyFile(src, path.join(targetDir, name));
      copied.push(name);
      // Copy companion DLLs if any exist next to the exe
      const srcDir = path.dirname(src);
      const siblings = await fsp.readdir(srcDir).catch(() => []);
      for (const sib of siblings) {
        if (sib.toLowerCase().endsWith('.dll')) {
          await fsp.copyFile(path.join(srcDir, sib), path.join(targetDir, sib)).catch(() => {});
        }
      }
    }
    if (!copied.length) throw new Error(`${label} 未提取到任何目标可执行文件`);
    console.log(`[完成] ${label} -> ${copied.join(', ')}`);
    return { label, status: 'ok', files: copied };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

const IMAGE_TASKS = [
  {
    label: 'oxipng',
    files: ['oxipng.exe'],
    resolveUrl: () => fetchGithubAssetUrl('shssoichiro/oxipng', /x86_64-pc-windows-msvc\.zip$/i),
  },
  {
    label: 'libjxl (cjpegli + cjxl)',
    files: ['cjpegli.exe', 'cjxl.exe'],
    resolveUrl: () => fetchGithubAssetUrl('libjxl/libjxl', /jxl-x64-windows-static\.zip$/i),
  },
  {
    label: 'libavif (avifenc)',
    files: ['avifenc.exe'],
    resolveUrl: () => fetchGithubAssetUrl('AOMediaCodec/libavif', /windows-artifacts\.zip$/i),
  },
  {
    label: 'cwebp (libwebp)',
    files: ['cwebp.exe'],
    resolveUrl: async () => ({
      url: 'https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.5.0-windows-x64.zip',
      tag: '1.5.0',
    }),
  },
  {
    label: 'pngquant',
    files: ['pngquant.exe'],
    resolveUrl: async () => ({
      url: 'https://pngquant.org/pngquant-windows.zip',
      tag: 'official',
    }),
  },
];

const FFMPEG_TASKS = [
  {
    label: 'FFmpeg + ffprobe (BtbN GPL)',
    files: ['ffmpeg.exe', 'ffprobe.exe'],
    resolveUrl: async () => ({
      url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
      tag: 'latest',
    }),
  },
];

const tasks = [...(wantImages ? IMAGE_TASKS : []), ...(wantFfmpeg ? FFMPEG_TASKS : [])];
const results = [];
let failed = 0;

for (const t of tasks) {
  try {
    results.push(await installZipTask(t));
  } catch (err) {
    failed++;
    console.error(`[失败] ${t.label}: ${err.message || err}`);
    results.push({ label: t.label, status: 'failed', error: err.message || String(err) });
  }
}

console.log('\n下载汇总：', JSON.stringify(results));
if (failed > 0 && results.every((r) => r.status === 'failed')) {
  process.exit(1);
}
