const decodedImages = new Map<string, HTMLImageElement>();
const inflightLoads = new Map<string, Promise<void>>();

function resolveAssetKey(url: string): string {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    return url;
  }
}

export function isImgReady(img: HTMLImageElement): boolean {
  const src = img.getAttribute('src');
  return Boolean(src) && img.complete && img.naturalWidth > 0;
}

export function isUrlDecoded(url: string): boolean {
  const cached = decodedImages.get(resolveAssetKey(url));
  return Boolean(cached && cached.complete && cached.naturalWidth > 0);
}

export function preloadImage(url: string): Promise<void> {
  if (!url) return Promise.resolve();
  const key = resolveAssetKey(url);
  const existing = decodedImages.get(key);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    return Promise.resolve();
  }
  const inflight = inflightLoads.get(key);
  if (inflight) return inflight;

  const prom = (async () => {
    const img = new Image();
    img.decoding = 'async';
    const settled = new Promise<void>((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => resolve();
    });
    img.src = url;
    try {
      if (typeof img.decode === 'function') {
        await img.decode();
      } else {
        await settled;
      }
    } catch {
      await settled;
    }
    if (img.complete && img.naturalWidth > 0) {
      decodedImages.set(key, img);
    }
  })().finally(() => {
    inflightLoads.delete(key);
  });

  inflightLoads.set(key, prom);
  return prom;
}

export async function preloadImages(urls: readonly string[], concurrency = 6): Promise<void> {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const url of urls) {
    if (!url) continue;
    const key = resolveAssetKey(url);
    if (seen.has(key) || isUrlDecoded(url)) continue;
    seen.add(key);
    queue.push(url);
  }
  if (queue.length === 0) return;

  let next = 0;
  const workerCount = Math.min(Math.max(1, concurrency), queue.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < queue.length) {
      const idx = next++;
      await preloadImage(queue[idx]);
    }
  });
  await Promise.all(workers);
}

function activeImgsIn(root: HTMLElement): HTMLImageElement[] {
  const imgs = [...root.querySelectorAll('img')];
  return imgs.filter((img) => {
    const src = img.getAttribute('src');
    if (!src) return false;
    let cur: Element | null = img;
    while (cur && cur !== root) {
      if (cur.classList.contains('hidden')) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

export function areElementImagesReady(root: HTMLElement): boolean {
  const imgs = activeImgsIn(root);
  return imgs.every((img) => isImgReady(img));
}

async function waitLiveImg(img: HTMLImageElement): Promise<void> {
  if (isImgReady(img)) return;
  const src = img.getAttribute('src');
  if (!src) return;
  await preloadImage(src);
  if (isImgReady(img)) return;

  const settled = new Promise<void>((resolve) => {
    const done = () => resolve();
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  });
  try {
    if (typeof img.decode === 'function') {
      await img.decode();
    } else {
      await settled;
    }
  } catch {
    await settled;
  }
}

export async function ensureElementImagesReady(root: HTMLElement): Promise<void> {
  const imgs = activeImgsIn(root);
  if (imgs.length === 0) return;
  await Promise.all(imgs.map((img) => waitLiveImg(img)));
}
