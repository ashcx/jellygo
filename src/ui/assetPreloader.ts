export const DEFAULT_IMG_TIMEOUT_MS = 6000;
const MAX_DECODED_IMAGES = 128;

const decodedImages = new Map<string, HTMLImageElement>();
const pinnedKeys = new Set<string>();

interface InflightLoad {
  promise: Promise<void>;
  deadline: number;
}

const inflightLoads = new Map<string, InflightLoad>();

function resolveAssetKey(url: string): string {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    return url;
  }
}

function recordDecodedImage(key: string, img: HTMLImageElement, pin: boolean): void {
  if (pin) pinnedKeys.add(key);
  decodedImages.delete(key);
  decodedImages.set(key, img);
  if (decodedImages.size <= MAX_DECODED_IMAGES) return;
  for (const [oldKey, oldImg] of decodedImages) {
    if (decodedImages.size <= MAX_DECODED_IMAGES) break;
    if (pinnedKeys.has(oldKey)) continue;
    decodedImages.delete(oldKey);
    oldImg.src = '';
  }
}

export function isImgReady(img: HTMLImageElement): boolean {
  const src = img.getAttribute('src');
  return Boolean(src) && img.complete && img.naturalWidth > 0;
}

export function isUrlDecoded(url: string): boolean {
  const key = resolveAssetKey(url);
  const cached = decodedImages.get(key);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    decodedImages.delete(key);
    decodedImages.set(key, cached);
    return true;
  }
  return false;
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

export async function awaitImgElement(img: HTMLImageElement, timeoutMs = DEFAULT_IMG_TIMEOUT_MS): Promise<void> {
  if (isImgReady(img)) return;
  if (img.complete && img.naturalWidth === 0) return;

  const deadline = performance.now() + timeoutMs;
  await new Promise<void>((resolve) => {
    let doneFlag = false;
    const done = () => {
      if (doneFlag) return;
      doneFlag = true;
      if (timer !== null) window.clearTimeout(timer);
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      resolve();
    };
    const timer = timeoutMs > 0 ? window.setTimeout(done, timeoutMs) : null;
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
    if (img.complete) done();
  });

  if (img.complete && img.naturalWidth > 0 && typeof img.decode === 'function') {
    const remaining = timeoutMs > 0 ? Math.max(0, deadline - performance.now()) : DEFAULT_IMG_TIMEOUT_MS;
    if (remaining > 0) {
      await raceTimeout(img.decode(), remaining);
    }
  }
}

export function preloadImage(url: string, timeoutMs = DEFAULT_IMG_TIMEOUT_MS, pin = false): Promise<void> {
  if (!url) return Promise.resolve();
  const key = resolveAssetKey(url);
  const existing = decodedImages.get(key);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    recordDecodedImage(key, existing, pin);
    return Promise.resolve();
  }
  const inflight = inflightLoads.get(key);
  if (inflight) {
    const remaining = inflight.deadline - performance.now();
    if (remaining <= 0) {
      inflightLoads.delete(key);
    } else {
      if (pin) pinnedKeys.add(key);
      return raceTimeout(inflight.promise, remaining);
    }
  }

  const budgetMs = timeoutMs > 0 ? timeoutMs : DEFAULT_IMG_TIMEOUT_MS;
  const entry: InflightLoad = { deadline: performance.now() + budgetMs, promise: Promise.resolve() };
  const prom = (async () => {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await awaitImgElement(img, budgetMs);
    if (img.complete && img.naturalWidth > 0) {
      recordDecodedImage(key, img, pin || pinnedKeys.has(key));
    }
  })().finally(() => {
    if (inflightLoads.get(key) === entry) inflightLoads.delete(key);
  });
  entry.promise = prom;
  inflightLoads.set(key, entry);
  return raceTimeout(prom, budgetMs);
}

export async function preloadImages(
  urls: readonly string[],
  concurrency = 6,
  opts?: { pin?: boolean; perItemTimeoutMs?: number },
): Promise<void> {
  const seen = new Set<string>();
  const queue: string[] = [];
  const pin = Boolean(opts?.pin);
  for (const url of urls) {
    if (!url) continue;
    const key = resolveAssetKey(url);
    if (pin) pinnedKeys.add(key);
    if (seen.has(key) || isUrlDecoded(url)) continue;
    seen.add(key);
    queue.push(url);
  }
  if (queue.length === 0) return;

  const perItemMs = opts?.perItemTimeoutMs ?? DEFAULT_IMG_TIMEOUT_MS;
  let next = 0;
  const workerCount = Math.min(Math.max(1, concurrency), queue.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < queue.length) {
      const idx = next++;
      await preloadImage(queue[idx], perItemMs, pin);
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

async function waitLiveImg(img: HTMLImageElement, batchDeadline: number): Promise<void> {
  if (isImgReady(img)) return;
  const src = img.getAttribute('src');
  if (!src) return;
  const inflight = inflightLoads.get(resolveAssetKey(src));
  const deadline = inflight ? Math.min(inflight.deadline, batchDeadline) : batchDeadline;
  const remaining = () => Math.max(0, deadline - performance.now());
  if (img.complete && img.naturalWidth === 0) {
    img.removeAttribute('src');
    img.src = src;
    if (remaining() > 0) await awaitImgElement(img, remaining());
  } else {
    if (remaining() > 0) await preloadImage(src, remaining());
    if (isImgReady(img)) return;
    const nextSrc = img.getAttribute('src');
    if (!nextSrc) return;
    if (nextSrc !== src) {
      if (remaining() > 0) await awaitImgElement(img, remaining());
      return;
    }
    if (img.complete && img.naturalWidth === 0 && !img.dataset.fallbackSrc) return;
    if (!img.complete && remaining() > 0) await awaitImgElement(img, remaining());
  }
  if (isImgReady(img)) return;
  const fallback = img.dataset.fallbackSrc;
  if (fallback && img.dataset.fallbackTried !== '1') {
    img.dataset.fallbackTried = '1';
    img.src = fallback;
    if (remaining() > 0) await awaitImgElement(img, remaining());
  }
}

export async function ensureElementImagesReady(root: HTMLElement, timeoutMs = DEFAULT_IMG_TIMEOUT_MS): Promise<void> {
  const imgs = activeImgsIn(root);
  if (imgs.length === 0) return;
  const deadline = performance.now() + timeoutMs;
  await Promise.all(imgs.map((img) => waitLiveImg(img, deadline)));
}
