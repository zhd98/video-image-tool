import os from 'node:os';
if (!process.env.UV_THREADPOOL_SIZE) {
  const cpus =
    typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus() || []).length || 4;
  process.env.UV_THREADPOOL_SIZE = String(Math.min(64, Math.max(8, cpus)));
}
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, saveConfig, getRecycleDir } from './config.js';
import { detectEngines, getEnginesState } from './engines.js';
import { listDirectory, pickNativeFolder, pickNativeFiles, openFolderInOs, getDirStats, listSystemFonts } from './scan.js';
import { runProcess } from './proc.js';
import * as jobs from './jobs.js';
import { getEffectivePolicy, getHardwareInfo } from './performance.js';
import { previewSingleImage } from './image.js';
import { normalizeRenameOptions, buildRenamePlan, applyRename, getLastRenameUndo, undoLastRename } from './rename.js';
import { toolTrimVideo, toolExtractAudio, toolVideoToClip, toolConcatVideos } from './tools.js';
import { toolImagesToPdf } from './docs.js';
import {
  analyzeFolderSpace,
  findDuplicates,
  recycleSelectedFiles,
  buildOrganizePlan,
  applyOrganize,
  getLastOrganizeUndo,
  undoLastOrganize,
} from './audit.js';
import {
  WEB_DIR,
  DATA_DIR,
  LOG_DIR,
  PROJECT_ROOT,
  DEFAULT_RECYCLE_DIR,
  appendServerLog,
  ensureDir,
  errorMessage,
  isWindows,
} from './util.js';

let config = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function isLocalHost(raw) {
  const h = String(raw || '').toLowerCase().trim();
  if (!h) return false;
  let name;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    name = end > 0 ? h.slice(0, end + 1) : h;
  } else {
    name = h.split(':')[0];
  }
  name = name.replace(/^\[|\]$/g, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return isLocalHost(u.host);
  } catch {
    return false;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        tooBig = true;
        reject(new HttpError(413, '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return;
      if (!chunks.length) {
        resolve({});
        return;
      }
      const ct = String(req.headers['content-type'] || '');
      if (ct && !/application\/json/i.test(ct)) {
        reject(new HttpError(415, '仅支持 application/json 请求'));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'JSON 格式错误'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

async function statusPayload() {
  const state = getEnginesState();
  const hardware = getHardwareInfo();
  const imagePolicy = getEffectivePolicy(config, { taskType: 'image', backendId: 'sharp' });
  const videoPolicy = getEffectivePolicy(config, { taskType: 'video' });
  return {
    ok: true,
    app: 'ffmpeg-web',
    version: '1.1.1',
    platform: state.platform,
    arch: state.arch,
    node: state.node,
    hardware,
    engines: state.engines,
    imageBackends: state.imageBackends,
    config: {
      engines: { ...config.engines },
      recycleDir: config.recycleDir,
      defaultRecycleDir: DEFAULT_RECYCLE_DIR,
      autoShutdownOnClose: config.autoShutdownOnClose !== false,
      performance: { ...config.performance },
      presets: Array.isArray(config.presets) ? config.presets : [],
    },
    performanceState: {
      ...imagePolicy,
      imageSummary: `图片 ${imagePolicy.concurrencyLimit} 并发 × ${imagePolicy.sharpConcurrency} 线程`,
      videoSummary: `视频 ${videoPolicy.concurrencyLimit} 并发 × ${videoPolicy.ffmpegThreads} 线程`,
    },
    renameTokens: ['{name}', '{ext}', '{index}', '{index:3}', '{date}', '{mtime_date}', '{width}', '{height}', '{res}', '{codec}', '{parent}'],
  };
}

async function handleConfigSave(body) {
  const input = body && typeof body === 'object' ? body : {};
  const next = {
    port: config.port,
    engines: { ...config.engines },
    recycleDir: config.recycleDir,
    autoShutdownOnClose: config.autoShutdownOnClose,
    performance: { ...config.performance },
    presets: Array.isArray(config.presets) ? config.presets : [],
  };
  if (input.engines && typeof input.engines === 'object') {
    for (const key of ['ffmpeg', 'ffprobe', 'magick', 'cwebp', 'pngquant', 'oxipng', 'cjpegli', 'cjxl', 'avifenc', 'gs']) {
      if (typeof input.engines[key] === 'string') {
        next.engines[key] = input.engines[key].trim();
      }
    }
  }
  if (typeof input.recycleDir === 'string') {
    next.recycleDir = input.recycleDir.trim();
  }
  if (typeof input.autoShutdownOnClose === 'boolean') {
    next.autoShutdownOnClose = input.autoShutdownOnClose;
  }
  if (input.performance && typeof input.performance === 'object') {
    next.performance = { ...next.performance, ...input.performance };
  }
  if (Array.isArray(input.presets)) {
    next.presets = input.presets;
  }
  const enginesChanged = !!(input.engines && typeof input.engines === 'object');
  config = await saveConfig(next);
  jobs.setJobsConfig(config);
  if (!config.autoShutdownOnClose && shutdownTimer) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
  }
  if (enginesChanged || input.redetect) {
    await detectEngines(config);
  }
  appendServerLog('配置已保存');
  return await statusPayload();
}

const clients = new Set();
let hasHadClient = false;
let shutdownTimer = null;
let serverRef = null;
let stopping = false;

function triggerGracefulShutdown(reason, delayMs = 6000) {
  if (stopping) return;
  if (!config || config.autoShutdownOnClose === false) return;
  if (shutdownTimer) clearTimeout(shutdownTimer);
  shutdownTimer = setTimeout(() => {
    shutdownTimer = null;
    if (clients.size > 0 || stopping) return;
    if (!config || config.autoShutdownOnClose === false) return;
    stopping = true;
    appendServerLog(reason || '前端已关闭，自动停止后端服务');
    try {
      jobs.shutdownJobs();
    } catch {
      /* ignore */
    }
    if (serverRef) {
      serverRef.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1500).unref();
    } else {
      process.exit(0);
    }
  }, delayMs);
  if (typeof shutdownTimer.unref === 'function') shutdownTimer.unref();
}

function broadcast(payload) {
  for (const send of clients) send(payload);
}

jobs.jobEvents.on('jobs', (list) => broadcast({ type: 'jobs', jobs: list }));
jobs.jobEvents.on('job', (summary) => broadcast({ type: 'job', job: summary }));
jobs.jobEvents.on('item', (payload) => broadcast({ type: 'item', ...payload }));
jobs.jobEvents.on('items', (payload) => broadcast({ type: 'items', ...payload }));

function handleSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  const send = (payload) => {
    try {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      /* ignore */
    }
  };
  hasHadClient = true;
  if (shutdownTimer) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
  }
  send({ type: 'jobs', jobs: jobs.listSummaries() });
  clients.add(send);

  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 25000);
  if (typeof ping.unref === 'function') ping.unref();

  req.on('close', () => {
    clearInterval(ping);
    clients.delete(send);
    if (clients.size === 0 && hasHadClient) {
      triggerGracefulShutdown('所有前端页面已关闭，自动停止后端与压缩任务', 6000);
    }
  });
}

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;

  if (method === 'GET' && pathname === '/api/events') {
    handleSse(req, res);
    return;
  }

  if (method === 'GET' && pathname === '/api/status') {
    sendJson(res, 200, await statusPayload());
    return;
  }

  if (method === 'GET' && pathname === '/api/fs/list') {
    const data = await listDirectory(url.searchParams.get('path') || '');
    sendJson(res, 200, { ok: true, ...data });
    return;
  }

  if (method === 'GET' && pathname === '/api/system/fonts') {
    const fonts = await listSystemFonts();
    sendJson(res, 200, { ok: true, ...fonts });
    return;
  }

  if (method === 'GET' && pathname === '/api/recycle/info') {
    const recDir = path.resolve(getRecycleDir(config));
    const stats = await getDirStats(recDir);
    sendJson(res, 200, { ok: true, ...stats });
    return;
  }

  if (method === 'GET' && pathname === '/api/rename/undo-info') {
    const info = await getLastRenameUndo();
    sendJson(res, 200, { ok: true, undo: info });
    return;
  }

  if (method === 'GET' && pathname === '/api/organize/undo-info') {
    const info = await getLastOrganizeUndo();
    sendJson(res, 200, { ok: true, undo: info });
    return;
  }

  if (method === 'GET' && pathname === '/api/jobs') {
    sendJson(res, 200, { ok: true, jobs: jobs.listSummaries() });
    return;
  }

  const jobDetailMatch = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)$/);
  if (method === 'GET' && jobDetailMatch) {
    const detail = jobs.getJobDetail(jobDetailMatch[1]);
    if (!detail) {
      sendJson(res, 404, { error: '任务不存在' });
      return;
    }
    sendJson(res, 200, { ok: true, job: detail });
    return;
  }

  const cancelMatch = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/cancel$/);
  if (method === 'POST' && cancelMatch) {
    await readJsonBody(req).catch(() => {});
    const r = jobs.cancelJob(cancelMatch[1]);
    if (!r.ok) {
      sendJson(res, r.status || 400, { error: r.error });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  const pauseMatch = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/pause$/);
  if (method === 'POST' && pauseMatch) {
    await readJsonBody(req).catch(() => {});
    const r = jobs.pauseJob(pauseMatch[1]);
    if (!r.ok) {
      sendJson(res, r.status || 400, { error: r.error });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  const resumeMatch = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/resume$/);
  if (method === 'POST' && resumeMatch) {
    await readJsonBody(req).catch(() => {});
    const r = jobs.resumeJob(resumeMatch[1]);
    if (!r.ok) {
      sendJson(res, r.status || 400, { error: r.error });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  const retryMatch = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/retry$/);
  if (method === 'POST' && retryMatch) {
    await readJsonBody(req).catch(() => {});
    const r = jobs.retryFailedJob(retryMatch[1]);
    if (!r.ok) {
      sendJson(res, r.status || 400, { error: r.error });
      return;
    }
    sendJson(res, 200, r);
    return;
  }

  if (method === 'POST') {
    const body = await readJsonBody(req);

    if (pathname === '/api/fs/pick') {
      const r = await pickNativeFolder({
        initial: typeof body.initial === 'string' ? body.initial : '',
        title: typeof body.title === 'string' ? body.title : '选择文件夹',
      });
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/fs/pick-files') {
      const r = await pickNativeFiles({
        initial: typeof body.initial === 'string' ? body.initial : '',
        title: typeof body.title === 'string' ? body.title : '选择文件',
        multiple: body.multiple !== false,
        filter: typeof body.filter === 'string' ? body.filter : 'all',
      });
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/fs/open') {
      const r = await openFolderInOs(body.path || '');
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '无法打开目录' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/recycle/clear') {
      const recDir = path.resolve(getRecycleDir(config));
      const entries = await fsp.readdir(recDir).catch(() => []);
      for (const name of entries) {
        await fsp.rm(path.join(recDir, name), { recursive: true, force: true }).catch(() => {});
      }
      const stats = await getDirStats(recDir);
      sendJson(res, 200, { ok: true, ...stats });
      return;
    }

    if (pathname === '/api/preview/image') {
      const r = await previewSingleImage({
        enginesState: getEnginesState(),
        rawOptions: body.options || {},
        inputPath: body.inputPath || '',
      });
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '预览失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/rename/undo') {
      const r = await undoLastRename();
      if (!r.ok) {
        sendJson(res, r.status || 400, { error: r.error || '撤销失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/tools/trim') {
      const r = await toolTrimVideo(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/tools/extract-audio') {
      const r = await toolExtractAudio(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '音频提取失败', results: r.results });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/tools/clip') {
      const r = await toolVideoToClip(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/tools/concat') {
      const r = await toolConcatVideos(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/lifecycle/closing') {
      if (clients.size === 0 && hasHadClient) {
        triggerGracefulShutdown('前端窗口关闭，自动停止后端服务', 2500);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/engines/download') {
      const scope = body && body.scope === 'all' ? '--all' : body && body.scope === 'ffmpeg' ? '--ffmpeg' : '--images';
      const r = await runProcess(process.execPath, [path.join(PROJECT_ROOT, 'scripts', 'download-engines.js'), scope], {
        timeoutMs: 300000,
      });
      await detectEngines(config);
      if (r.code !== 0) {
        sendJson(res, 500, { error: r.stderr || r.stdout || '自动下载引擎失败', status: await statusPayload() });
        return;
      }
      sendJson(res, 200, { ok: true, log: r.stdout, status: await statusPayload() });
      return;
    }

    if (pathname === '/api/shortcut') {
      const r = await runProcess(process.execPath, [path.join(PROJECT_ROOT, 'scripts', 'create-shortcut.js')]);
      if (r.code !== 0) {
        sendJson(res, 500, { error: r.stderr || r.stdout || '创建桌面快捷方式失败' });
        return;
      }
      sendJson(res, 200, { ok: true, message: r.stdout.trim() });
      return;
    }

    if (pathname === '/api/scan') {
      const r = await jobs.previewScan(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '扫描失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/jobs/image') {
      const r = await jobs.createImageJob(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '创建任务失败' });
        return;
      }
      sendJson(res, 201, { ok: true, job: r.job });
      return;
    }

    if (pathname === '/api/jobs/video') {
      const r = await jobs.createVideoJob(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '创建任务失败' });
        return;
      }
      sendJson(res, 201, { ok: true, job: r.job });
      return;
    }

    if (pathname === '/api/jobs/audio') {
      const r = await jobs.createAudioJob(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '创建任务失败' });
        return;
      }
      sendJson(res, 201, { ok: true, job: r.job });
      return;
    }

    if (pathname === '/api/jobs/doc') {
      const r = await jobs.createDocJob(body, config);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '创建任务失败' });
        return;
      }
      sendJson(res, 201, { ok: true, job: r.job });
      return;
    }

    if (pathname === '/api/docs/images-to-pdf') {
      const r = await toolImagesToPdf(body);
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '合并 PDF 失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/audit/space') {
      const r = await analyzeFolderSpace(body || {});
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '分析失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/audit/duplicates') {
      const r = await findDuplicates(body || {});
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '查重失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/audit/recycle') {
      const r = await recycleSelectedFiles({ files: body.files, config });
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '移入回收目录失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/organize/preview') {
      const r = await buildOrganizePlan(body || {});
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '预览归档失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/organize/apply') {
      const r = await applyOrganize(body || {});
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '执行归档失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/organize/undo') {
      const r = await undoLastOrganize();
      if (!r.ok) {
        sendJson(res, 400, { error: r.error || '撤销归档失败' });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/rename/preview') {
      const norm = normalizeRenameOptions(body);
      if (!norm.ok) {
        sendJson(res, 400, { error: norm.error });
        return;
      }
      const plan = await buildRenamePlan(norm.options);
      if (!plan.ok) {
        sendJson(res, 400, { error: plan.error || '预览失败' });
        return;
      }
      sendJson(res, 200, { ok: true, ...plan });
      return;
    }

    if (pathname === '/api/rename/apply') {
      const norm = normalizeRenameOptions(body);
      if (!norm.ok) {
        sendJson(res, 400, { error: norm.error });
        return;
      }
      const r = await applyRename(norm.options);
      if (!r.ok) {
        sendJson(res, r.status || 400, {
          error: r.error || '重命名失败',
          ...(r.plan ? { counts: r.plan.counts } : {}),
        });
        return;
      }
      sendJson(res, 200, r);
      return;
    }

    if (pathname === '/api/config') {
      const nextStatus = await handleConfigSave(body);
      sendJson(res, 200, nextStatus);
      return;
    }
  }

  sendJson(res, 404, { error: '未知接口' });
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed');
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(WEB_DIR, rel));
  if (filePath !== WEB_DIR && !filePath.startsWith(WEB_DIR + path.sep)) {
    sendText(res, 404, 'Not Found');
    return;
  }
  let st;
  try {
    st = await fsp.stat(filePath);
  } catch {
    sendText(res, 404, 'Not Found');
    return;
  }
  if (!st.isFile()) {
    sendText(res, 404, 'Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': mime,
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  };
  if (ext === '.png' || ext === '.svg') headers['Cache-Control'] = 'public, max-age=3600';
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  });
  stream.pipe(res);
}

async function handleRequest(req, res) {
  try {
    if (!isLocalHost(req.headers.host)) {
      sendText(res, 403, 'Forbidden');
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (!originAllowed(req)) {
        sendJson(res, 403, { error: '禁止跨域访问' });
        return;
      }
      await handleApi(req, res, url);
      return;
    }

    await serveStatic(req, res, url.pathname);
  } catch (err) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message });
      return;
    }
    appendServerLog(`请求错误：${req.method} ${req.url} -> ${errorMessage(err)}`);
    sendJson(res, 500, { error: `服务器错误：${errorMessage(err)}` });
  }
}

async function main() {
  await ensureDir(DATA_DIR);
  await ensureDir(LOG_DIR);
  await ensureDir(DEFAULT_RECYCLE_DIR);
  await ensureDir(path.join(PROJECT_ROOT, 'engines', process.platform));

  if (isWindows && !fs.existsSync(path.join(PROJECT_ROOT, 'FFmpeg 管理台.lnk'))) {
    runProcess(process.execPath, [path.join(PROJECT_ROOT, 'scripts', 'create-shortcut.js')]).catch(() => {});
  }

  config = await loadConfig();
  jobs.setJobsConfig(config);
  const state = await detectEngines(config);
  await jobs.initializeJobs();

  const port = Number(process.env.PORT) || config.port || 4780;
  const server = http.createServer(handleRequest);
  serverRef = server;

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`端口 ${port} 已被占用。可设置环境变量 PORT 或修改 config/engines.json 中的 port。`);
      process.exit(1);
    }
    console.error('服务启动失败：', err);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    const label = isWindows ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
    console.log(`\nFFmpeg 管理台已启动（${label} / Node ${process.version}）`);
    console.log(`访问地址：http://127.0.0.1:${port}`);
    console.log(
      '引擎状态：' +
        Object.values(state.engines)
          .map((e) => `${e.key}:${e.available ? '可用' : '未找到'}`)
          .join('  ')
    );
    console.log('按 Ctrl+C 退出。\n');
    appendServerLog(`服务启动，端口 ${port}，平台 ${process.platform}`);
  });

  const stop = () => {
    if (stopping) return;
    stopping = true;
    try {
      jobs.shutdownJobs();
    } catch {
      /* ignore */
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('uncaughtException', (err) => {
    appendServerLog(`未捕获异常：${errorMessage(err)}`);
  });
  process.on('unhandledRejection', (reason) => {
    appendServerLog(`未处理 Promise 拒绝：${errorMessage(reason)}`);
  });
}

main().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});
