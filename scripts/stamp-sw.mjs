import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const swPath = path.join(dist, 'sw.js');

// Drop any bundle from a previous build (Vite cleans dist, but be idempotent).
for (const entry of await fs.readdir(dist).catch(() => [])) {
  if (/^bundle-[0-9a-f]{8}\.tar\.gz$/.test(entry)) await fs.rm(path.join(dist, entry), { force: true });
}

const files = [];
async function walk(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (full !== swPath) files.push(full);
  }
}
await walk(dist);
files.sort();

const hash = createHash('sha256');
for (const file of files) {
  hash.update(path.relative(dist, file));
  hash.update(await fs.readFile(file));
}
const stamp = hash.digest('hex').slice(0, 8);

const rels = files.map((f) => path.relative(dist, f).replaceAll(path.sep, '/'));

const assetSizes = {};
for (const [i, rel] of rels.entries()) {
  if (/\.(js|mp3|css)$/i.test(rel) || rel === 'index.html') {
    assetSizes[`/${rel}`] = (await fs.stat(files[i])).size;
  }
}

const isRuntimeChunk = (rel) => /^assets\/[^/]+\.(js|css)$/.test(rel);

// Boot set: fetched/cached individually before the tail bundle. Includes the
// atlas and L1 background, which preloadCore/prewarm fetch before WARM_BUNDLE.
const bootSet = new Set([
  './',
  './manifest.webmanifest',
  ...rels
    .filter(
      (r) =>
        isRuntimeChunk(r) ||
        r.startsWith('assets/fonts/') ||
        [
          'assets/ui/menu_bg.webp',
          'assets/ui/btn_menu_start.svg',
          'assets/ui/btn_menu_credits.svg',
          'assets/ui/btn_audio_sound.svg',
          'assets/ui/btn_audio_music.svg',
          'assets/icons/icon.svg',
          'assets/icons/icon-192.png',
          'assets/atlas/core-atlas.json',
          'assets/atlas/core-atlas-0.webp',
          'assets/backgrounds/bg_559.webp',
        ].includes(r),
    )
    .map((r) => `./${r}`),
]);

const bootRelSet = new Set([...bootSet].filter((u) => u !== './' && u !== './manifest.webmanifest').map((u) => u.slice(2)));

// Offline-complete: shell warm covers every shipped base file (fallback path).
const shellSet = new Set([...bootSet, ...rels.map((r) => `./${r}`)]);

// Tail bundle: every non-boot file, ordered by gameplay priority so streaming
// unpack makes the most useful assets available first.
const rank = (rel) => {
  const prefixes = ['assets/backgrounds/', 'assets/sounds/', 'assets/previews/', 'assets/ui/', 'assets/tutorial/', 'assets/hats/', 'assets/sprites/', 'assets/icons/'];
  for (let i = 0; i < prefixes.length; i++) if (rel.startsWith(prefixes[i])) return i;
  return 99;
};
const tailRel = rels.filter((r) => !bootRelSet.has(r)).sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));

function writeOctal(buf, off, value, len) {
  buf.write(value.toString(8).padStart(len - 1, '0') + '\0', off, len, 'ascii');
}
let pos = 0;
async function appendTarHeader(name, size) {
  const hdr = Buffer.alloc(512);
  if (Buffer.byteLength(name) > 100) throw new Error(`tar path too long: ${name}`);
  hdr.write(name, 0, 100, 'utf8');
  writeOctal(hdr, 100, 0o644, 8);
  writeOctal(hdr, 108, 0, 8);
  writeOctal(hdr, 116, 0, 8);
  writeOctal(hdr, 124, size, 12);
  writeOctal(hdr, 136, 0, 12);
  hdr.write('        ', 148, 8, 'ascii');
  hdr[156] = 0x30; // regular file
  hdr.write('ustar\0', 257, 6, 'ascii');
  hdr.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  chunks.push(hdr);
}
const chunks = [];
for (const rel of tailRel) {
  const data = await fs.readFile(path.join(dist, rel));
  await appendTarHeader(rel, data.length);
  chunks.push(data);
  const pad = (512 - (data.length % 512)) % 512;
  if (pad) chunks.push(Buffer.alloc(pad));
}
chunks.push(Buffer.alloc(1024)); // two zero blocks terminate a tar archive
const tarBuf = Buffer.concat(chunks);
const bundleName = `bundle-${stamp}.tar.gz`;
const bundleBuf = gzipSync(tarBuf, { level: 9 });
await fs.writeFile(path.join(dist, bundleName), bundleBuf);

const sw = await fs.readFile(swPath, 'utf8');
let next;
if (sw.includes('__BUILD_HASH__')) {
  next = sw.replaceAll('__BUILD_HASH__', stamp);
} else if (/jellygo-[0-9a-f]{8}/.test(sw)) {
  next = sw.replace(/jellygo-[0-9a-f]{8}/, `jellygo-${stamp}`);
} else {
  throw new Error('stamp-sw: no cache-name placeholder found in dist/sw.js');
}
next = next
  .replace('__BOOT_ASSETS__', JSON.stringify([...bootSet]))
  .replace('__SHELL_ASSETS__', JSON.stringify([...shellSet]))
  .replace('__BUNDLE_URL__', JSON.stringify(`./${bundleName}`))
  .replace('__TAIL_COUNT__', String(tailRel.length))
  .replace('__ASSET_SIZES__', JSON.stringify(assetSizes));

await fs.writeFile(swPath, next);
console.log(
  `stamp-sw: CACHE_NAME=jellygo-${stamp} (${files.length} hashed, boot=${bootSet.size}, shell=${shellSet.size}, sizes=${Object.keys(assetSizes).length}, bundle=${bundleName} ${bundleBuf.length}B, tail=${tailRel.length})`,
);
