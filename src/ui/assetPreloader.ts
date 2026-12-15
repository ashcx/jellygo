const DEFAULT_IMG_TIMEOUT_MS = 6000;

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

function raceTimeout(prom: Promise<unknown>, timeoutMs: number): Promise<void> {
  if (timeoutMs <= 0) return prom.then(() => undefined, () => undefined);
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    prom.then(finish, finish);
  });
}

async function awaitImgElement(img: HTMLImageElement, timeoutMs = DEFAULT_IMG_TIMEOUT_MS): Promise<void> {
  if (isImgReady(img)) return;
  if (img.complete && img.naturalWidth === 0) return;

  const deadline = performance.now() + timeoutMs;
  await new Promise<void>((resolve) => {
    let doneFlag = false;
    const done = () => {
      if (doneFlag) return;
      doneFlag = true;
      window.clearTimeout(timer);
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
    // Re-check after attaching listeners in case load/error completed before registration.
    if (img.complete) done();
  });

  if (img.complete && img.naturalWidth > 0 && typeof img.decode === 'function') {
    const remaining = Math.max(0, deadline - performance.now());
    if (remaining > 0) {
      await raceTimeout(img.decode(), remaining);
    }
  }
}

export function preloadImage(url: string, timeoutMs = DEFAULT_IMG_TIMEOUT_MS): Promise<void> {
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
    img.src = url;
    await awaitImgElement(img, timeoutMs);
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

async function waitLiveImg(img: HTMLImageElement, timeoutMs = DEFAULT_IMG_TIMEOUT_MS): Promise<void> {
  if (isImgReady(img)) return;
  if (img.complete && img.naturalWidth === 0) return;
  const src = img.getAttribute('src');
  if (!src) return;
  const deadline = performance.now() + timeoutMs;
  await preloadImage(src, timeoutMs);
  if (isImgReady(img)) return;
  if (img.complete && img.naturalWidth === 0) return;
  const nextSrc = img.getAttribute('src');
  if (!nextSrc) return;
  const remaining = nextSrc !== src ? timeoutMs : Math.max(1, deadline - performance.now());
  await awaitImgElement(img, remaining);
}

export async function ensureElementImagesReady(root: HTMLElement): Promise<void> {
  const imgs = activeImgsIn(root);
  if (imgs.length === 0) return;
  await Promise.all(imgs.map((img) => waitLiveImg(img)));
}
