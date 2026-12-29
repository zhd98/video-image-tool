import { spawn } from 'node:child_process';
import { applyProcessPriority } from './performance.js';

/**
 * Run a child process safely (no shell). Registers the child on `job.children`
 * so a job cancellation can terminate it.
 */
export function runProcess(bin, args, opts = {}) {
  const { cwd, job, onStdoutLine, onStderrLine, env, timeoutMs = 0, priority, stdinText } = opts;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        stdio: [stdinText != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
      if (stdinText != null && child.stdin) {
        child.stdin.end(String(stdinText), 'utf8');
      }
    } catch (err) {
      resolve({
        code: -1,
        stdout: '',
        stderr: String(err?.message || err),
        killed: false,
        spawnError: String(err?.message || err),
      });
      return;
    }

    const MAX = 16384;
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let killed = false;
    let settled = false;
    let timer = null;

    if (job) {
      if (!job.children) job.children = new Set();
      job.children.add(child);
    }
    if (priority && child.pid) {
      applyProcessPriority(child.pid, priority);
    }

    const cleanup = () => {
      if (job && job.children) job.children.delete(child);
      if (timer) clearTimeout(timer);
    };

    const emitLines = (buf, chunk, cb) => {
      if (!cb) return buf;
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        try {
          cb(line);
        } catch {
          /* ignore callback errors */
        }
      }
      return buf;
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        killed = true;
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, timeoutMs);
    }

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-MAX);
      outBuf = emitLines(outBuf, chunk, onStdoutLine);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-MAX);
      errBuf = emitLines(errBuf, chunk, onStderrLine);
    });

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(payload);
    };

    child.on('error', (err) => {
      finish({
        code: -1,
        stdout,
        stderr: stderr + String(err?.message || err),
        killed,
        spawnError: String(err?.message || err),
      });
    });

    child.on('close', (code, signal) => {
      finish({
        code: code == null ? -1 : code,
        signal: signal || null,
        stdout,
        stderr,
        killed,
      });
    });
  });
}
