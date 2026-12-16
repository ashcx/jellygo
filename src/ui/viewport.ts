export interface ViewportChange {
  geometryChanged: boolean;
  dprChanged: boolean;
  zoomChanged: boolean;
}

export interface LocalBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Normalizes page/browser zoom and visual-viewport pinch zoom so the entire game
 * (Pixi canvas, HUD chrome, tutorials, modals, and level picker) stays visually
 * invariant to zoom while responding only to genuine window/display changes.
 */
export class ViewportNormalizer {
  private readonly mount: HTMLElement;
  private baseNormW: number;
  private baseNormH: number;
  private baseDpr: number;
  private lastDpr: number;
  private normW: number;
  private normH: number;
  private browserZoom = 1;
  private pinchZoom = 1;
  private totalZoom = 1;
  private invZoom = 1;
  private lastAppliedGeomKey = '';
  private lastAppliedDprKey = 0;
  private lastAppliedZoomKey = '';
  private readonly listeners = new Set<(ev: ViewportChange) => void>();
  private dprMediaQuery: MediaQueryList | null = null;
  private guardsInstalled = false;
  private pendingFlush = false;
  private orientationTimer: number | null = null;

  constructor(mount: HTMLElement) {
    this.mount = mount;
    const iw = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 800);
    const ih = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 600);
    const dpr = Math.max(0.5, window.devicePixelRatio || 1);
    this.baseNormW = iw;
    this.baseNormH = ih;
    this.baseDpr = dpr;
    this.lastDpr = dpr;
    this.normW = iw;
    this.normH = ih;

    this.recompute(true);
    window.addEventListener('resize', this.handleViewportEvent);
    window.addEventListener('orientationchange', this.handleOrientationChange);
    window.visualViewport?.addEventListener('resize', this.handleViewportEvent);
    window.visualViewport?.addEventListener('scroll', this.handleViewportEvent);
    this.armDprListener();
  }

  public get width(): number {
    return this.normW;
  }

  public get height(): number {
    return this.normH;
  }

  public get physicalDpr(): number {
    return this.baseDpr;
  }

  public get zoomScale(): number {
    return this.totalZoom;
  }

  public get inverseZoom(): number {
    return this.invZoom;
  }

  public onChange(fn: (ev: ViewportChange) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  public sync(): ViewportChange {
    this.pendingFlush = false;
    return this.recompute(false);
  }

  public getMountRect(): DOMRect {
    return this.mount.getBoundingClientRect();
  }

  /** Convert an element's viewport rect into un-transformed #app-local normalized coordinates. */
  public toLocalRect(el: Element, mountRect?: DOMRect): LocalBox {
    const r = el.getBoundingClientRect();
    const m = mountRect ?? this.mount.getBoundingClientRect();
    const s = this.invZoom || 1;
    return {
      left: (r.left - m.left) / s,
      top: (r.top - m.top) / s,
      right: (r.right - m.left) / s,
      bottom: (r.bottom - m.top) / s,
      width: r.width / s,
      height: r.height / s,
    };
  }

  /** Install Safari/iPadOS gesture and double-tap zoom guards without breaking send-all double-taps. */
  public installIosZoomGuards(canvas: HTMLCanvasElement): void {
    if (this.guardsInstalled) return;
    this.guardsInstalled = true;

    const preventGesture = (e: Event) => {
      if (e.cancelable) e.preventDefault();
    };
    canvas.addEventListener('gesturestart', preventGesture, { passive: false });
    canvas.addEventListener('gesturechange', preventGesture, { passive: false });
    canvas.addEventListener('gestureend', preventGesture, { passive: false });

    const preventMultiTouch = (e: TouchEvent) => {
      if ((e.touches?.length ?? 0) > 1 && e.cancelable) {
        e.preventDefault();
      }
    };
    canvas.addEventListener('touchstart', preventMultiTouch, { passive: false });
    canvas.addEventListener('touchmove', preventMultiTouch, { passive: false });

    let lastEndAt = 0;
    let lastEndX = 0;
    let lastEndY = 0;
    canvas.addEventListener(
      'touchend',
      (e: TouchEvent) => {
        if (!e.touches || !e.changedTouches || e.touches.length > 0 || e.changedTouches.length !== 1) return;
        const touch = e.changedTouches[0];
        const now = performance.now();
        const dist = Math.hypot(touch.clientX - lastEndX, touch.clientY - lastEndY);
        if (now - lastEndAt < 350 && dist < 44 && e.cancelable) {
          e.preventDefault();
        }
        lastEndAt = now;
        lastEndX = touch.clientX;
        lastEndY = touch.clientY;
      },
      { passive: false },
    );

    canvas.addEventListener('dblclick', (e) => e.preventDefault());
  }

  private armDprListener(): void {
    if (typeof window.matchMedia !== 'function') return;
    this.dprMediaQuery?.removeEventListener('change', this.onDprMediaChange);
    const cur = window.devicePixelRatio || 1;
    this.dprMediaQuery = window.matchMedia(`(resolution: ${cur}dppx)`);
    this.dprMediaQuery.addEventListener('change', this.onDprMediaChange, { once: true });
  }

  private onDprMediaChange = (): void => {
    this.armDprListener();
    this.handleViewportEvent();
  };

  private flushViewportChange = (): void => {
    if (!this.pendingFlush) return;
    this.pendingFlush = false;
    const change = this.recompute(false);
    if (change.geometryChanged || change.dprChanged || change.zoomChanged) {
      for (const fn of this.listeners) fn(change);
    }
  };

  private handleViewportEvent = (): void => {
    if (this.pendingFlush) return;
    this.pendingFlush = true;
    queueMicrotask(this.flushViewportChange);
  };

  private handleOrientationChange = (): void => {
    this.handleViewportEvent();
    if (this.orientationTimer !== null) {
      window.clearTimeout(this.orientationTimer);
    }
    this.orientationTimer = window.setTimeout(() => {
      this.orientationTimer = null;
      this.handleViewportEvent();
    }, 120);
  };

  private recompute(force: boolean): ViewportChange {
    const innerW = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 800);
    const innerH = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 600);
    const dpr = Math.max(0.5, window.devicePixelRatio || 1);
    const vv = window.visualViewport;
    const vvScale = vv && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1;

    const physW = innerW * dpr;
    const physH = innerH * dpr;
    const basePhysW = this.baseNormW * this.baseDpr;
    const basePhysH = this.baseNormH * this.baseDpr;
    const samePhysicalCanvas = Math.abs(physW - basePhysW) <= 24 && Math.abs(physH - basePhysH) <= 24;

    if (Math.abs(dpr - this.baseDpr) > 0.01 && samePhysicalCanvas) {
      this.browserZoom = dpr / this.baseDpr;
    } else if (Math.abs(dpr - this.lastDpr) > 0.01) {
      // Genuine display DPR override / monitor switch / device profile change
      this.baseDpr = dpr;
      this.browserZoom = 1;
      this.baseNormW = innerW;
      this.baseNormH = innerH;
    } else if (!samePhysicalCanvas || Math.abs(innerW * this.browserZoom - this.baseNormW) > 2 || Math.abs(innerH * this.browserZoom - this.baseNormH) > 2) {
      // Genuine window resize / rotation while maintaining current zoom factor
      this.baseNormW = Math.max(1, Math.round(innerW * this.browserZoom));
      this.baseNormH = Math.max(1, Math.round(innerH * this.browserZoom));
    }

    this.lastDpr = dpr;
    this.normW = this.baseNormW;
    this.normH = this.baseNormH;
    this.pinchZoom = vvScale;
    this.totalZoom = Math.max(0.25, this.browserZoom * this.pinchZoom);
    this.invZoom = 1 / this.totalZoom;

    const geomKey = `${this.normW}x${this.normH}`;
    const geometryChanged = !force && geomKey !== this.lastAppliedGeomKey;
    const dprChanged = !force && Math.abs(this.baseDpr - this.lastAppliedDprKey) > 0.005;
    const vvLeft = vv ? vv.offsetLeft : 0;
    const vvTop = vv ? vv.offsetTop : 0;
    const zoomKey = `${this.totalZoom.toFixed(4)}|${vvLeft.toFixed(1)},${vvTop.toFixed(1)}`;
    const zoomChanged = !force && zoomKey !== this.lastAppliedZoomKey;

    this.lastAppliedGeomKey = geomKey;
    this.lastAppliedDprKey = this.baseDpr;
    this.lastAppliedZoomKey = zoomKey;

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--jg-vw', `${this.normW}px`);
    rootStyle.setProperty('--jg-vh', `${this.normH}px`);
    rootStyle.setProperty('--jg-inv-zoom', this.invZoom.toFixed(6));

    this.mount.style.width = `${this.normW}px`;
    this.mount.style.height = `${this.normH}px`;
    if (Math.abs(this.totalZoom - 1) > 0.005 || Math.abs(vvLeft) > 0.5 || Math.abs(vvTop) > 0.5) {
      this.mount.style.position = 'fixed';
      this.mount.style.left = '0';
      this.mount.style.top = '0';
      this.mount.style.transformOrigin = '0 0';
      this.mount.style.transform = `translate(${vvLeft}px, ${vvTop}px) scale(${this.invZoom})`;
    } else {
      this.mount.style.position = '';
      this.mount.style.left = '';
      this.mount.style.top = '';
      this.mount.style.transformOrigin = '';
      this.mount.style.transform = '';
    }

    const cl = document.documentElement.classList;
    const isPortrait = this.normW <= this.normH;
    cl.toggle('jg-portrait', isPortrait && this.normW <= 680);
    cl.toggle('jg-portrait-xs', isPortrait && (this.normW <= 380 || this.normH <= 640));
    cl.toggle('jg-narrow-540', this.normW <= 540);
    cl.toggle('jg-narrow-480', this.normW <= 480);
    cl.toggle('jg-narrow-360', this.normW <= 360);
    cl.toggle('jg-short-480', this.normH <= 480);
    cl.toggle('jg-short-450', this.normH <= 450);
    cl.toggle('jg-compact', this.normW <= 900);

    return { geometryChanged, dprChanged, zoomChanged };
  }
}
