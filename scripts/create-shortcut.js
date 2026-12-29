import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vbsPath = path.join(root, 'start-app.vbs');
const iconPath = path.join(root, 'web', 'icons', 'app.ico');

if (process.platform !== 'win32') {
  console.log('快捷方式脚本仅支持 Windows；macOS/Linux 可使用浏览器 PWA 安装或 start.sh。');
  process.exit(0);
}

if (!fs.existsSync(iconPath)) {
  console.error('未找到 app.ico，请先运行 node scripts/make-icons.js');
  process.exit(1);
}

const tmpLnk = path.join(root, '.ffw-shortcut-tmp.lnk');
const finalLnk = path.join(root, 'FFmpeg 管理台.lnk');
const esc = (s) => String(s).replace(/'/g, "''");

const ps = [
  "$ErrorActionPreference = 'Stop'",
  '$WshShell = New-Object -ComObject WScript.Shell',
  `$Shortcut = $WshShell.CreateShortcut('${esc(tmpLnk)}')`,
  '$Shortcut.TargetPath = "$env:SystemRoot\\System32\\wscript.exe"',
  `$Shortcut.Arguments = '//B "${esc(vbsPath)}"'`,
  `$Shortcut.WorkingDirectory = '${esc(root)}'`,
  `$Shortcut.IconLocation = '${esc(iconPath)},0'`,
  "$Shortcut.Description = 'FFmpeg Web - Local Media Compressor PWA'",
  '$Shortcut.Save()',
].join('; ');

const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });

if (r.status !== 0 || !fs.existsSync(tmpLnk)) {
  if (fs.existsSync(tmpLnk)) fs.rmSync(tmpLnk, { force: true });
  console.error('创建快捷方式失败：', r.stderr || r.stdout || '文件未生成');
  process.exit(1);
}

if (fs.existsSync(finalLnk)) fs.rmSync(finalLnk, { force: true });
fs.renameSync(tmpLnk, finalLnk);

if (!fs.existsSync(finalLnk)) {
  console.error('重命名快捷方式失败');
  process.exit(1);
}

console.log('已创建快捷方式：', finalLnk);
