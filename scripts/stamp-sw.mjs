import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const swPath = path.join(dist, 'sw.js');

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

const isRuntimeChunk = (rel) => /^assets\/[^/]+\.(js|css)$/.test(rel);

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
        ].includes(r),
    )
    .map((r) => `./${r}`),
]);

// Offline-complete: the shell warmup precaches every shipped file, so after a
// cold first visit reaches idle the whole game works with the network disabled.
const shellSet = new Set([...bootSet, ...rels.map((r) => `./${r}`)]);

const sw = await fs.readFile(swPath, 'utf8');
const kind = sw.includes('__BUILD_HASH__') ? '__BUILD_HASH__' : null;
let next;
if (kind) {
  next = sw.replaceAll(kind, stamp);
} else if (/jellygo-[0-9a-f]{8}/.test(sw)) {
  next = sw.replace(/jellygo-[0-9a-f]{8}/, `jellygo-${stamp}`);
} else {
  throw new Error('stamp-sw: no cache-name placeholder found in dist/sw.js');
}
next = next
  .replace('__BOOT_ASSETS__', JSON.stringify([...bootSet]))
  .replace('__SHELL_ASSETS__', JSON.stringify([...shellSet]));

await fs.writeFile(swPath, next);
console.log(
  `stamp-sw: CACHE_NAME=jellygo-${stamp} (${files.length} hashed, boot=${bootSet.size}, shell=${shellSet.size})`,
);
