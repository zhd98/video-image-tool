import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = path.join(root, 'web', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });
const svg = fs.readFileSync(path.join(iconsDir, 'icon.svg'));

const targets = [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
];

for (const [name, size] of targets) {
  await sharp(svg, { density: 384 }).resize(size, size).png().toFile(path.join(iconsDir, name));
  console.log(`已生成 web/icons/${name}`);
}
