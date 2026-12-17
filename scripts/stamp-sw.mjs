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
  if (/^bundle-(?:(?:core|story|tail)-)?[0-9a-f]{8}\.tar\.gz$/.test(entry)) {
    await fs.rm(path.join(dist, entry), { force: true });
  }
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

const sw = await fs.readFile(swPath, 'utf8');

const hash = createHash('sha256');
hash.update('sw.js');
hash.update(sw);
for (const file of files) {
  hash.update(path.relative(dist, file));
  hash.update(await fs.readFile(file));
}
const stamp = hash.digest('hex').slice(0, 8);

const rels = files.map((f) => path.relative(dist, f).replaceAll(path.sep, '/'));

const assetSizes = {};
for (const [i, rel] of rels.entries()) {
  if (/\.(js|css|opus|woff2)$/i.test(rel) || rel === 'index.html') {
    assetSizes[`/${rel}`] = (await fs.stat(files[i])).size;
  }
}

const UNUSED_RENDERER_CHUNK_RE = /^assets\/(?:WebGPURenderer|CanvasRenderer|webworkerAll)-[^/]+\.js$/;
const isRuntimeChunk = (rel) => /^assets\/[^/]+\.(js|css)$/.test(rel) && !UNUSED_RENDERER_CHUNK_RE.test(rel);

// Boot set: fetched/cached individually before the tail bundle. Includes the
// atlas and L1/story backgrounds so initial play/story never stalls on the tail bundle.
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
          'assets/backgrounds/bg_1389.webp',
        ].includes(r),
    )
    .map((r) => `./${r}`),
]);

const bootRelSet = new Set([...bootSet].filter((u) => u !== './' && u !== './manifest.webmanifest').map((u) => u.slice(2)));

// Offline-complete: shell warm covers every shipped base file (fallback path).
const shellSet = new Set([...bootSet, ...rels.map((r) => `./${r}`)]);

// Campaign background priority order from src/data/levels.json
const bgPriority = new Map();
try {
  const levels = JSON.parse(await fs.readFile(path.join(root, 'src/data/levels.json'), 'utf8'));
  const list = Array.isArray(levels) ? levels : Object.values(levels);
  list.sort((a, b) => (a.id === 'story' ? -1 : b.id === 'story' ? 1 : (a.index ?? 999) - (b.index ?? 999)));
  for (let i = 0; i < list.length; i++) {
    const bgId = list[i]?.backgroundId;
    if (bgId !== undefined && !bgPriority.has(String(bgId))) {
      bgPriority.set(String(bgId), i);
    }
  }
} catch {}

// Three disjoint bundle tiers after boot:
//   core  (~410 KB): UI chrome, sprites, all 41 SFX, menu music, L1 tutorial & preview
//   story (~1.2 MB): 6 story SVG cards + story_music.opus (prioritized for !storySeen)
//   tail  (~5.2 MB): remaining levels, backgrounds, hats, achievements, music1-3, endings
const STORY_RELS = new Set([
  'assets/ui/story_0.svg',
  'assets/ui/story_1.svg',
  'assets/ui/story_2.svg',
  'assets/ui/story_3.svg',
  'assets/ui/story_4.svg',
  'assets/ui/story_after.svg',
  'assets/sounds/story_music.opus',
]);
const CORE_EXTRA_RELS = new Set([
  'assets/sounds/menu_screen.opus',
  'assets/tutorial/strip-blueprint.webp',
  'assets/tutorial/professor-1.webp',
  'assets/tutorial/good_badge.svg',
  'assets/previews/l1.webp',
]);
const TAIL_ONLY_SOUNDS = new Set([
  'assets/sounds/music1.opus',
  'assets/sounds/music2.opus',
  'assets/sounds/music3.opus',
  'assets/sounds/story_music.opus',
  'assets/sounds/level_screen.opus',
]);

const isStoryRel = (rel) => STORY_RELS.has(rel);
const isCoreRel = (rel) => {
  if (isStoryRel(rel)) return false;
  if (CORE_EXTRA_RELS.has(rel)) return true;
  if (rel.startsWith('assets/sprites/')) return true;
  if (
    rel.startsWith('assets/ui/') &&
    !rel.startsWith('assets/ui/ach/') &&
    !rel.startsWith('assets/ui/story_') &&
    !rel.startsWith('assets/ui/end_')
  ) {
    return true;
  }
  if (rel.startsWith('assets/sounds/') && !TAIL_ONLY_SOUNDS.has(rel)) return true;
  return false;
};

const rank = (rel) => {
  if (rel.startsWith('assets/sprites/')) return 0;
  if (
    rel.startsWith('assets/ui/') &&
    !rel.startsWith('assets/ui/ach/') &&
    !rel.startsWith('assets/ui/story_') &&
    !rel.startsWith('assets/ui/end_')
  ) {
    return 1;
  }
  if (rel.startsWith('assets/tutorial/')) return 2;
  if (rel.startsWith('assets/backgrounds/')) return 3;
  if (rel.startsWith('assets/sounds/')) return 4;
  if (rel.startsWith('assets/previews/')) return 5;
  if (rel.startsWith('assets/hats/')) return 6;
  if (rel.startsWith('assets/ui/')) return 7;
  if (rel.startsWith('assets/icons/')) return 8;
  return 99;
};
const previewNum = (rel) => {
  const m = rel.match(/^assets\/previews\/(?:l)?(\d+)/);
  return m ? Number(m[1]) : 9999;
};
const bgOrder = (rel) => {
  const m = rel.match(/^assets\/backgrounds\/bg_(\d+)/);
  return m ? (bgPriority.get(m[1]) ?? 9999) : 9999;
};
const soundOrder = (rel) => {
  if (rel.endsWith('music1.opus') || rel.endsWith('music2.opus') || rel.endsWith('music3.opus')) return 2;
  if (rel.endsWith('story_music.opus') || rel.endsWith('menu_screen.opus')) return 1;
  return 0;
};
const sortEntries = (list) =>
  list.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 3) return bgOrder(a) - bgOrder(b) || a.localeCompare(b);
    if (ra === 4) return soundOrder(a) - soundOrder(b) || a.localeCompare(b);
    if (ra === 5) return previewNum(a) - previewNum(b) || a.localeCompare(b);
    return a.localeCompare(b);
  });

const nonBootRel = rels.filter((r) => !bootRelSet.has(r));
const coreRel = sortEntries(nonBootRel.filter(isCoreRel));
const storyRel = sortEntries(nonBootRel.filter(isStoryRel));
const tailRel = sortEntries(nonBootRel.filter((r) => !isCoreRel(r) && !isStoryRel(r)));

// Hard build-time invariant: boot + core + story + tail form an exact partition of shipped files.
const unionCheck = new Set([...bootRelSet, ...coreRel, ...storyRel, ...tailRel]);
if (
  coreRel.length + storyRel.length + tailRel.length !== nonBootRel.length ||
  unionCheck.size !== bootRelSet.size + coreRel.length + storyRel.length + tailRel.length ||
  unionCheck.size !== rels.length
) {
  throw new Error(
    `stamp-sw: tier partition invariant failed (rels=${rels.length} union=${unionCheck.size} boot=${bootRelSet.size} core=${coreRel.length} story=${storyRel.length} tail=${tailRel.length})`,
  );
}

function writeOctal(buf, off, value, len) {
  buf.write(value.toString(8).padStart(len - 1, '0') + '\0', off, len, 'ascii');
}
function tarHeader(name, size) {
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
  return hdr;
}
async function buildTarGz(entryRels) {
  const chunks = [];
  for (const rel of entryRels) {
    const data = await fs.readFile(path.join(dist, rel));
    chunks.push(tarHeader(rel, data.length), data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024)); // two zero blocks terminate a tar archive
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

const bundlesMeta = {};
for (const [tier, entryRels] of [
  ['core', coreRel],
  ['story', storyRel],
  ['tail', tailRel],
]) {
  const bundleName = `bundle-${tier}-${stamp}.tar.gz`;
  const bundleBuf = await buildTarGz(entryRels);
  await fs.writeFile(path.join(dist, bundleName), bundleBuf);
  bundlesMeta[tier] = {
    url: `./${bundleName}`,
    count: entryRels.length,
    bytes: bundleBuf.length,
    assets: entryRels.map((r) => `./${r}`),
  };
}

let next;
if (sw.includes('__BUILD_HASH__')) {
  next = sw.replaceAll('__BUILD_HASH__', stamp);
} else if (/jellygo-[0-9a-f]{8}/.test(sw)) {
  next = sw.replace(/jellygo-[0-9a-f]{8}/, `jellygo-${stamp}`);
} else {
  throw new Error('stamp-sw: no cache-name placeholder found in dist/sw.js');
}
const swBundles = Object.fromEntries(
  Object.entries(bundlesMeta).map(([k, v]) => [k, { url: v.url, count: v.count, assets: v.assets }]),
);
next = next
  .replace('__BOOT_ASSETS__', JSON.stringify([...bootSet]))
  .replace('__SHELL_ASSETS__', JSON.stringify([...shellSet]))
  .replace('__BUNDLES__', JSON.stringify(swBundles))
  .replace('__ASSET_SIZES__', JSON.stringify(assetSizes));

await fs.writeFile(swPath, next);
console.log(
  `stamp-sw: CACHE_NAME=jellygo-${stamp} (${files.length} hashed, boot=${bootSet.size}, shell=${shellSet.size}, sizes=${Object.keys(assetSizes).length}, core=${bundlesMeta.core.count}/${bundlesMeta.core.bytes}B, story=${bundlesMeta.story.count}/${bundlesMeta.story.bytes}B, tail=${bundlesMeta.tail.count}/${bundlesMeta.tail.bytes}B)`,
);
