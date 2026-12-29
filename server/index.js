import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, saveConfig } from './config.js';
import { detectEngines, getEnginesState } from './engines.js';
import { listDirectory } from './scan.js';
import * as jobs from './jobs.js';
import { normalizeRenameOptions, buildRenamePlan, applyRename } from './rename.js';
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
  return {
    ok: true,
    app: 'ffmpeg-web',
    version: '1.0.0',
    platform: state.platform,
    arch: state.arch,
    node: state.node,
    engines: state.engines,
    imageBackends: state.imageBackends,
    config: {
      engines: { ...config.engines },
      recycleDir: config.recycleDir,
      defaultRecycleDir: DEFAULT_RECYCLE_DIR,
    },
    renameTokens: ['{name}', '{ext}', '{index}', '{index:3}', '{date}', '{parent}'],
  };
}

async function handleConfigSave(body) {
  const input = body && typeof body === 'object' ? body : {};
  const next = {
    port: config.port,
    engines: { ...config.engines },
    recycleDir: config.recycleDir,
  };
  if (input.engines && typeof input.engines === 'object') {
    for (const key of ['ffmpeg', 'ffprobe', 'magick', 'cwebp', 'pngquant']) {
      if (typeof input.engines[key] === 'string') {
        next.engines[key] = input.engines[key].trim();
      }
    }
  }
  if (typeof input.recycleDir === 'string') {
    next.recycleDir = input.recycleDir.trim();
  }
  config = await saveConfig(next);
  await detectEngines(config);
  appendServerLog('引擎配置已保存并重新检测');
  return await statusPayload();
}

const clients = new Set();

function broadcast(payload) {
  for (const send of clients) send(payload);
}

jobs.jobEvents.on('jobs', (list) => broadcast({ type: 'jobs', jobs: list }));
jobs.jobEvents.on('job', (summary) => broadcast({ type: 'job', job: summary }));
jobs.jobEvents.on('item', (payload) => broadcast({ type: 'item', ...payload }));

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
    // consume body if any
    await readJsonBody(req).catch(() => {});
    const r = jobs.cancelJob(cancelMatch[1]);
    if (!r.ok) {
      sendJson(res, r.status || 400, { error: r.error });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'POST') {
    const body = await readJsonBody(req);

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

  config = await loadConfig();
  const state = await detectEngines(config);
  await jobs.initializeJobs();

  const port = Number(process.env.PORT) || config.port || 4780;
  const server = http.createServer(handleRequest);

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

  let stopping = false;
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
}

main().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});
