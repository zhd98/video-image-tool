import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { getEnginesState, getSharpModule } from './engines.js';
import { getCpuThreads } from './performance.js';
import { runProcess } from './proc.js';
import { DOC_EXTS } from './scan.js';
import { sanitizeName } from './naming.js';
import { errorMessage, isWindows, logOperation, parallelMap, randomToken, statSafe, tailText, uniquePath } from './util.js';

export { DOC_EXTS };

const OFFICE_EXTS = new Set(['pptx', 'docx', 'xlsx']);
const PDF_PRESETS = ['screen', 'ebook', 'printer', 'prepress'];

function intIn(v, min, max, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function realTmpDir() {
  const t = os.tmpdir();
  return fs.realpathSync.native ? fs.realpathSync.native(t) : t;
}

async function unpackZip(zipPath, outDir, job) {
  await fsp.mkdir(outDir, { recursive: true });
  if (isWindows) {
    const esc = (s) => String(s).replace(/'/g, "''");
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `[System.IO.Compression.ZipFile]::ExtractToDirectory('${esc(zipPath)}', '${esc(outDir)}')`,
    ].join('; ');
    const r = await runProcess('powershell.exe', ['-NoProfile', '-Command', ps], { job, timeoutMs: 120000 });
    if (r.code !== 0) throw new Error(`解包文档失败：${tailText(r.stderr || r.stdout) || r.code}`);
    return;
  }
  const r = await runProcess('unzip', ['-qo', zipPath, '-d', outDir], { job, timeoutMs: 120000 });
  if (r.code !== 0) throw new Error(`解包文档失败：${tailText(r.stderr || r.stdout) || r.code}`);
}

async function packZip(srcDir, zipOutPath, job) {
  await fsp.rm(zipOutPath, { force: true }).catch(() => {});
  if (isWindows) {
    const esc = (s) => String(s).replace(/'/g, "''");
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `[System.IO.Compression.ZipFile]::CreateFromDirectory('${esc(srcDir)}', '${esc(zipOutPath)}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
    ].join('; ');
    const r = await runProcess('powershell.exe', ['-NoProfile', '-Command', ps], { job, timeoutMs: 120000 });
    if (r.code !== 0) throw new Error(`封包文档失败：${tailText(r.stderr || r.stdout) || r.code}`);
    return;
  }
  const r = await runProcess('zip', ['-qr', zipOutPath, '.'], { cwd: srcDir, job, timeoutMs: 120000 });
  if (r.code !== 0) throw new Error(`封包文档失败：${tailText(r.stderr || r.stdout) || r.code}`);
}

export function normalizeDocOptions(raw, enginesState) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const options = {
    recursive: input.recursive !== false,
    officeQuality: intIn(input.officeQuality, 30, 95, 78),
    officeMaxDim: intIn(input.officeMaxDim, 0, 8000, 1920),
    pdfPreset: PDF_PRESETS.includes(input.pdfPreset) ? input.pdfPreset : 'ebook',
    skipIfLarger: input.skipIfLarger !== false,
    outputMode: input.outputMode === 'folder' ? 'folder' : 'inplace',
    outputDir: typeof input.outputDir === 'string' ? input.outputDir.trim() : '',
    deleteOriginal: !!input.deleteOriginal,
    recycle: !!input.recycle,
    template:
      typeof input.template === 'string' && input.template.trim()
        ? input.template.trim().slice(0, 200)
        : '{name}',
    minSizeKb: intIn(input.minSizeKb, 0, 10000000, 0),
    concurrency: intIn(input.concurrency, 0, 32, 0),
    sourceFormats: Array.isArray(input.sourceFormats)
      ? [...new Set(input.sourceFormats.map((e) => String(e).toLowerCase().replace(/^\./, '')).filter((e) => DOC_EXTS.includes(e)))]
      : [],
  };

  const gsOk = !!(enginesState && enginesState.engines && enginesState.engines.gs && enginesState.engines.gs.available);
  const sharpOk = !!(enginesState && enginesState.engines && enginesState.engines.sharp && enginesState.engines.sharp.available);

  let scanExts = options.sourceFormats.length ? options.sourceFormats : [...DOC_EXTS];
  if (!gsOk && scanExts.every((e) => e === 'pdf')) {
    return {
      ok: false,
      error: '压缩 PDF 需要安装 Ghostscript（gswin64c / gs），请到“引擎与设置”下载配置；压缩 PPTX/DOCX/XLSX 无需 Ghostscript',
    };
  }
  if (!gsOk) {
    scanExts = scanExts.filter((e) => e !== 'pdf');
  }
  if (!sharpOk && scanExts.some((e) => OFFICE_EXTS.has(e))) {
    return { ok: false, error: '压缩 Office 文档内嵌图片需要内置 sharp 依赖' };
  }
  if (!scanExts.length) {
    return { ok: false, error: '没有可处理的文档格式（请检查源格式过滤或 Ghostscript 安装状态）' };
  }

  return { ok: true, options, scanExts, gsOk };
}

export async function compressOfficeDoc({ input, output, options, job, policy }) {
  const sharp = getSharpModule();
  if (!sharp) throw new Error('sharp 不可用');
  if (policy && Number.isFinite(policy.sharpConcurrency)) {
    try {
      sharp.concurrency(policy.sharpConcurrency);
    } catch {
      /* ignore */
    }
  }

  const tmpDir = await fsp.mkdtemp(path.join(realTmpDir(), 'ffw-office-'));
  const workDir = path.join(tmpDir, 'unpacked');
  try {
    await unpackZip(input, workDir, job);
    const mediaDirs = ['ppt/media', 'word/media', 'xl/media'].map((rel) => path.join(workDir, ...rel.split('/')));
    const imageJobs = [];
    for (const mDir of mediaDirs) {
      const entries = await fsp.readdir(mDir, { withFileTypes: true }).catch(() => []);
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).slice(1).toLowerCase();
        if (!['jpg', 'jpeg', 'png'].includes(ext)) continue;
        imageJobs.push({ imgPath: path.join(mDir, ent.name), ext });
      }
    }

    const innerConc = Math.max(1, Math.min(32, (policy && policy.threadsPerWorker) || getCpuThreads()));
    if (innerConc >= 4) {
      try {
        sharp.concurrency(1);
      } catch {
        /* ignore */
      }
    }

    let imagesCompressed = 0;
    await parallelMap(imageJobs, innerConc, async ({ imgPath, ext }) => {
      if (job && job.cancelled) return;
      const origSt = await statSafe(imgPath);
      if (!origSt || origSt.size < 8192) return;

      const tmpImg = `${imgPath}.ffw-tmp`;
      try {
        let img = sharp(imgPath, { failOn: 'none', animated: false }).autoOrient();
        if (options.officeMaxDim > 0) {
          img = img.resize({
            width: options.officeMaxDim,
            height: options.officeMaxDim,
            fit: 'inside',
            withoutEnlargement: true,
          });
        }
        if (ext === 'jpg' || ext === 'jpeg') {
          img = img.jpeg({ quality: options.officeQuality, mozjpeg: true, chromaSubsampling: '4:2:0' });
        } else {
          img = img.png({ compressionLevel: 9, palette: true, quality: options.officeQuality });
        }
        await img.toFile(tmpImg);
        const newSt = await statSafe(tmpImg);
        if (newSt && newSt.size > 0 && newSt.size < origSt.size) {
          await fsp.rm(imgPath, { force: true });
          await fsp.rename(tmpImg, imgPath);
          imagesCompressed++;
        } else {
          await fsp.rm(tmpImg, { force: true }).catch(() => {});
        }
      } catch {
        await fsp.rm(tmpImg, { force: true }).catch(() => {});
      }
    });
    if (job && job.cancelled) throw Object.assign(new Error('已取消'), { cancelled: true });

    await packZip(workDir, output, job);
    const outSt = await statSafe(output);
    if (!outSt || !outSt.size) throw new Error('封包后的 Office 文档为空');
    return { size: outSt.size, imagesCompressed };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function compressPdfDoc({ enginesState, input, output, options, job, policy }) {
  const gs = enginesState && enginesState.engines && enginesState.engines.gs;
  if (!gs || !gs.available) {
    throw new Error('未检测到 Ghostscript（gswin64c / gs），无法压缩 PDF');
  }
  const preset = PDF_PRESETS.includes(options.pdfPreset) ? options.pdfPreset : 'ebook';
  const args = [
    '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.4',
    `-dPDFSETTINGS=/${preset}`,
    '-dNOPAUSE',
    '-dQUIET',
    '-dBATCH',
    '-dDetectDuplicateImages=true',
    `-sOutputFile=${output}`,
    input,
  ];
  const r = await runProcess(gs.path, args, { job, priority: policy && policy.priority });
  if (r.killed || (job && job.cancelled)) throw Object.assign(new Error('已取消'), { cancelled: true });
  if (r.code !== 0) {
    throw new Error(`Ghostscript 压缩 PDF 失败：${tailText(r.stderr || r.stdout) || `退出码 ${r.code}`}`);
  }
  const st = await statSafe(output);
  if (!st || !st.size) throw new Error('PDF 输出为空');
  return { size: st.size };
}

export async function compressDocument({ enginesState, options, input, output, job, policy }) {
  const ext = path.extname(input).slice(1).toLowerCase();
  if (ext === 'pdf') {
    return await compressPdfDoc({ enginesState, input, output, options, job, policy });
  }
  if (OFFICE_EXTS.has(ext)) {
    return await compressOfficeDoc({ input, output, options, job, policy });
  }
  throw new Error(`不支持的文档格式：${ext || '无后缀'}`);
}

/**
 * Pure-Node PDF 1.4 writer embedding sharp-compressed JPEG images (zero external deps).
 */
export async function buildPdfFromImages(jpegPages) {
  // Objects:
  // 1: Catalog
  // 2: Pages
  // For each page i (0-based):
  //   pageObjId  = 3 + i*3
  //   imgObjId   = 4 + i*3
  //   contentId  = 5 + i*3
  const chunks = [];
  const offsets = [0]; // object 0
  let bytePos = 0;

  const push = (bufOrStr) => {
    const b = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(bufOrStr, 'latin1');
    chunks.push(b);
    bytePos += b.length;
  };

  push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const writeObj = (id, bodyParts) => {
    offsets[id] = bytePos;
    push(`${id} 0 obj\n`);
    for (const part of bodyParts) push(part);
    push('\nendobj\n');
  };

  const pageIds = jpegPages.map((_, i) => 3 + i * 3);
  writeObj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  writeObj(2, [`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`]);

  for (let i = 0; i < jpegPages.length; i++) {
    const { jpeg, width, height } = jpegPages[i];
    const pageId = 3 + i * 3;
    const imgId = 4 + i * 3;
    const contentId = 5 + i * 3;

    // Fit cleanly onto A4 width (595.28 pt) while keeping exact image aspect ratio
    const ptW = 595.28;
    const ptH = Math.round(((ptW * height) / Math.max(1, width)) * 100) / 100;

    writeObj(pageId, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    ]);

    writeObj(imgId, [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      '\nendstream',
    ]);

    const streamStr = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n/Im0 Do\nQ\n`;
    writeObj(contentId, [`<< /Length ${Buffer.byteLength(streamStr, 'latin1')} >>\nstream\n${streamStr}endstream`]);
  }

  const xrefPos = bytePos;
  const totalObjs = 3 + jpegPages.length * 3;
  push(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let id = 1; id < totalObjs; id++) {
    push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

export async function toolImagesToPdf(body) {
  const sharp = getSharpModule();
  if (!sharp) return { ok: false, error: 'sharp 不可用，无法合并图片为 PDF' };

  const files = Array.isArray(body && body.files)
    ? body.files.map((f) => path.resolve(String(f || '').trim())).filter(Boolean)
    : [];
  if (!files.length) return { ok: false, error: '请至少选择 1 张图片' };

  const quality = intIn(body.quality, 30, 95, 80);
  const maxDim = intIn(body.maxDim, 0, 6000, 1920);
  const rawOutDir = typeof body.outputDir === 'string' ? body.outputDir.trim() : '';
  const outDir = rawOutDir ? path.resolve(rawOutDir) : path.dirname(files[0]);
  await fsp.mkdir(outDir, { recursive: true });
  const rawName = sanitizeName(String(body.outputName || 'images-merged').trim() || 'images-merged');
  const outPath = uniquePath(path.join(outDir, `${rawName}.pdf`));

  const t0 = Date.now();
  const conc = Math.max(1, Math.min(32, getCpuThreads()));
  if (conc >= 4) {
    try {
      sharp.concurrency(1);
    } catch {
      /* ignore */
    }
  }
  const encoded = await parallelMap(files, conc, async (f) => {
    const st = await statSafe(f);
    if (!st || !st.isFile()) return null;
    try {
      let img = sharp(f, { failOn: 'none', animated: false }).autoOrient().flatten({ background: '#ffffff' });
      if (maxDim > 0) {
        img = img.resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true });
      }
      const { data, info } = await img.jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:2:0' }).toBuffer({ resolveWithObject: true });
      return { jpeg: data, width: info.width, height: info.height };
    } catch (err) {
      throw new Error(`处理图片 ${path.basename(f)} 失败：${errorMessage(err)}`);
    }
  });
  const pages = encoded.filter(Boolean);
  if (!pages.length) return { ok: false, error: '没有可合并的有效图片' };

  const pdfBuf = await buildPdfFromImages(pages);
  await fsp.writeFile(outPath, pdfBuf);
  logOperation({ action: 'tool-images-to-pdf', count: pages.length, out: outPath, size: pdfBuf.length });
  return { ok: true, output: outPath, pages: pages.length, size: pdfBuf.length, ms: Date.now() - t0 };
}
