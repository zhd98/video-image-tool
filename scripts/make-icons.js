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

// Generate Windows .ico (PNG-in-ICO with 256x256 & 48x48)
const icoEntries = [];
for (const size of [48, 256]) {
  const buf = await sharp(svg, { density: 384 }).resize(size, size).png().toBuffer();
  icoEntries.push({ size, buf });
}

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type = ICO
header.writeUInt16LE(icoEntries.length, 4);

const dirEntries = [];
let offset = 6 + icoEntries.length * 16;
for (const { size, buf } of icoEntries) {
  const dir = Buffer.alloc(16);
  dir.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 means 256)
  dir.writeUInt8(size >= 256 ? 0 : size, 1); // height
  dir.writeUInt8(0, 2); // color palette
  dir.writeUInt8(0, 3); // reserved
  dir.writeUInt16LE(1, 4); // planes
  dir.writeUInt16LE(32, 6); // bpp
  dir.writeUInt32LE(buf.length, 8);
  dir.writeUInt32LE(offset, 12);
  dirEntries.push(dir);
  offset += buf.length;
}

const icoBuffer = Buffer.concat([header, ...dirEntries, ...icoEntries.map((e) => e.buf)]);
fs.writeFileSync(path.join(iconsDir, 'app.ico'), icoBuffer);
console.log('已生成 web/icons/app.ico');
