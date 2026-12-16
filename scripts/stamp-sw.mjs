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

const assetSizes = {};
for (const [i, rel] of rels.entries()) {
  if (/\.(js|mp3|css)$/i.test(rel) || rel === 'index.html') {
    assetSizes[`/${rel}`] = (await fs.stat(files[i])).size;
  }
}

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

// Prewarm story (bg_1389) + L1 (bg_559) + HUD dock/radial SVGs alongside core atlas & UI.
// Non-559/1389 level backgrounds (~3.2MB across 44 files) are intentionally excluded from eager
// SHELL_ASSETS warmup and cached on demand via the SW fetch handler when those levels are loaded.
const shellSet = new Set([
  ...bootSet,
  ...rels
    .filter(
      (r) =>
        r.startsWith('assets/atlas/') ||
        r === 'assets/backgrounds/bg_559.webp' ||
        r === 'assets/backgrounds/bg_1389.webp' ||
        r.startsWith('assets/previews/') ||
        [
          'assets/tutorial/strip-blueprint.png',
          'assets/tutorial/professor-1.png',
          'assets/tutorial/good_badge.svg',
        ].includes(r) ||
        /^assets\/sprites\/(icon_|bonus_icon_).+\.svg$/i.test(r) ||
        (r.startsWith('assets/ui/') &&
          !/^assets\/ui\/(menu_bg|level_screen_bg)\.svg$/i.test(r) &&
          /\.(webp|svg|png)$/i.test(r)),
    )
    .map((r) => `./${r}`),
]);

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
  .replace('__SHELL_ASSETS__', JSON.stringify([...shellSet]))
  .replace('__ASSET_SIZES__', JSON.stringify(assetSizes));

await fs.writeFile(swPath, next);
console.log(
  `stamp-sw: CACHE_NAME=jellygo-${stamp} (${files.length} hashed, boot=${bootSet.size}, shell=${shellSet.size}, sizes=${Object.keys(assetSizes).length})`,
);
