import type { GameSimulation } from '../game/simulation';
import type { BuildingEntity, Point2D, SimEvent } from '../game/types';
import type { AimPreviewState, WorldRenderer } from '../render/worldRenderer';

export type InputMode = 'mouse' | 'touch';

const EMPTY_CAPTURED_IDS: ReadonlySet<string> = new Set();

export interface InputCallbacks {
  onSelectionChanged: (
    selectedIds: string[],
    radialTarget: BuildingEntity | null,
    peekTarget: BuildingEntity | null,
  ) => void;
  onHoverChanged: (hovered: BuildingEntity | null) => void;
  onInputModeChanged: (mode: InputMode) => void;
  onTogglePause: () => void;
  onQuickRestart: () => void;
  onToggleSpeed: () => void;
  onUpgradeSelected: () => void;
  onTapPulse: (x: number, y: number, color: number) => void;
  onUserGesture: () => void;
  onInvalidDispatch: () => void;
  onDispatch?: (sourceIds: string[], targetId: string, fraction: number) => void;
  isModalOpen: () => boolean;
  isGameplayActive?: () => boolean;
  onEscapeModal: () => boolean;
  onStoryAdvance?: () => boolean;
}

export interface SelectionStateSnapshot {
  selectedIds: string[];
  radialTargetId: string | null;
  peekTargetId: string | null;
  chainIds: string[];
}

export function pruneSelectionState(
  state: SelectionStateSnapshot,
  buildings: ReadonlyMap<string, BuildingEntity>,
  isBusy: (b: BuildingEntity) => boolean,
  capturedIds: ReadonlySet<string>,
): SelectionStateSnapshot {
  const staleSelection = (id: string): boolean => {
    const b = buildings.get(id);
    return !b || b.owner !== 'blue' || isBusy(b) || capturedIds.has(id);
  };
  const selectedIds = state.selectedIds.filter((id) => !staleSelection(id));
  const radialTargetId =
    state.radialTargetId && !staleSelection(state.radialTargetId) ? state.radialTargetId : null;
  const peekTargetId =
    state.peekTargetId && buildings.has(state.peekTargetId) && !capturedIds.has(state.peekTargetId)
      ? state.peekTargetId
      : null;
  const chainIds = state.chainIds.filter((id) => !staleSelection(id));
  return { selectedIds, radialTargetId, peekTargetId, chainIds };
}

export class InputController {
  private readonly canvas: HTMLElement;
  private readonly renderer: WorldRenderer;
  private readonly callbacks: InputCallbacks;
  private sim!: GameSimulation;

  public lastInputMode: InputMode = 'mouse';
  public selectedIds: string[] = [];
  public radialTargetId: string | null = null;
  public peekTargetId: string | null = null;
  public sendFraction = 0.5;
  public momentaryFull = false;
  private tutorialLockActive = false;
  private tutorialLockId: string | null = null;
  private tutorialLockTrigger: string | null = null;
  private cheatSelection = false;

  private activePointerId: number | null = null;
  private dragKind: 'none' | 'chain' | 'marquee' = 'none';
  private dragStartWorld: Point2D = { x: 0, y: 0 };
  private prevPointerWorld: Point2D | null = null;
  private pointerWorld: Point2D | null = null;
  private hoveredBuilding: BuildingEntity | null = null;
  private chainIds: string[] = [];
  private chainStartedOnNonProducer = false;
  private shiftHeld = false;
  private dragMoved = false;

  private lastAttack: {
    sourceIds: string[];
    targetId: string;
    time: number;
  } | null = null;

  constructor(canvas: HTMLElement, renderer: WorldRenderer, callbacks: InputCallbacks) {
    this.lastInputMode =
      typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches ? 'touch' : 'mouse';
    this.canvas = canvas;
    this.renderer = renderer;
    this.callbacks = callbacks;

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  public setSimulation(sim: GameSimulation): void {
    this.sim = sim;
    this.resetState();
  }

  public setTutorialLock(active: boolean, buildingId: string | null, trigger?: string | null): void {
    this.tutorialLockActive = active;
    this.tutorialLockId = buildingId;
    this.tutorialLockTrigger = trigger ?? null;
  }

  public getTutorialLock(): { active: boolean; buildingId: string | null; trigger: string | null } {
    return { active: this.tutorialLockActive, buildingId: this.tutorialLockId, trigger: this.tutorialLockTrigger };
  }

  /** Dev cheat: keep busy blue buildings selectable. Off by default; normal rules otherwise. */
  public setCheatSelectionAllowed(on: boolean): void {
    this.cheatSelection = on;
  }

  public getHoveredBuilding(): BuildingEntity | null {
    return this.hoveredBuilding;
  }

  private storyGate = false;

  public setStoryDemoGate(on: boolean): void {
    this.storyGate = on;
    if (on) this.resetState();
  }

  private tutorialAllows(hit: BuildingEntity): boolean {
    return !this.tutorialLockActive || hit.id === this.tutorialLockId;
  }

  private getPeekTarget(): BuildingEntity | null {
    if (!this.sim || !this.peekTargetId) return null;
    return this.sim.buildingMap.get(this.peekTargetId) ?? null;
  }

  private releaseActivePointer(): void {
    if (this.activePointerId !== null) {
      try {
        if (this.canvas.hasPointerCapture?.(this.activePointerId)) {
          this.canvas.releasePointerCapture(this.activePointerId);
        }
      } catch {
        // Ignore synthetic/non-captured pointer ids
      }
    }
    this.activePointerId = null;
    this.prevPointerWorld = null;
    this.dragKind = 'none';
    this.chainIds = [];
  }

  private onWindowBlur = (): void => {
    this.shiftHeld = false;
    this.releaseActivePointer();
    if (this.hoveredBuilding !== null) {
      this.hoveredBuilding = null;
      this.callbacks.onHoverChanged(null);
    }
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) this.onWindowBlur();
  };

  public resetState(): void {
    this.selectedIds = [];
    this.radialTargetId = null;
    this.peekTargetId = null;
    this.releaseActivePointer();
    this.hoveredBuilding = null;
    this.lastAttack = null;
    this.callbacks.onSelectionChanged([], null, null);
    this.callbacks.onHoverChanged(null);
  }

  public pruneStaleSelection(events: SimEvent[] = []): void {
    if (
      !this.sim ||
      (this.selectedIds.length === 0 && !this.radialTargetId && !this.peekTargetId && this.chainIds.length === 0)
    ) {
      return;
    }
    let capturedIds: Set<string> | null = null;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (e.type === 'captured' && e.buildingId) {
        capturedIds ??= new Set();
        capturedIds.add(e.buildingId);
      }
    }
    const next = pruneSelectionState(
      {
        selectedIds: this.selectedIds,
        radialTargetId: this.radialTargetId,
        peekTargetId: this.peekTargetId,
        chainIds: this.chainIds,
      },
      this.sim.buildingMap,
      (b) => !this.cheatSelection && this.sim.isBusy(b),
      capturedIds ?? EMPTY_CAPTURED_IDS,
    );
    const selectionChanged =
      next.selectedIds.length !== this.selectedIds.length ||
      next.radialTargetId !== this.radialTargetId ||
      next.peekTargetId !== this.peekTargetId;
    const chainChanged = next.chainIds.length !== this.chainIds.length;
    if (!selectionChanged && !chainChanged) return;
    this.selectedIds = next.selectedIds;
    this.radialTargetId = next.radialTargetId;
    this.peekTargetId = next.peekTargetId;
    this.chainIds = next.chainIds;
    if (!selectionChanged) return;
    const radial = this.radialTargetId ? (this.sim.buildingMap.get(this.radialTargetId) ?? null) : null;
    this.callbacks.onSelectionChanged([...this.selectedIds], radial, this.getPeekTarget());
  }

  public clearSelection(): void {
    this.selectedIds = [];
    this.radialTargetId = null;
    this.peekTargetId = null;
    this.callbacks.onSelectionChanged([], null, null);
  }

  public getEffectiveSendFraction(): number {
    return this.sendFraction >= 1 || this.momentaryFull || this.shiftHeld ? 1 : 0.5;
  }

  /**
   * Faithful Select All: selects all blue Houses + Barracks (excluding Forts & Labs),
   * falling back to all blue buildings only if player owns zero Houses and zero Barracks.
   */
  public selectAllProducers(): void {
    if (!this.sim || this.tutorialLockActive) return;
    this.selectedIds = this.readyProducerIds();
    this.radialTargetId = null;
    this.peekTargetId = null;
    this.callbacks.onSelectionChanged([...this.selectedIds], null, null);
  }

  private readyProducerIds(): string[] {
    if (!this.sim) return [];
    const blue = this.sim.buildings.filter((b) => b.owner === 'blue' && !this.sim.isBusy(b));
    const producers = blue.filter((b) => b.type === 'house' || b.type === 'barracks');
    const chosen = producers.length > 0 ? producers : blue;
    return chosen.map((b) => b.id);
  }

  public getHoveredTarget(): BuildingEntity | null {
    return this.hoveredBuilding;
  }

  public getPreviewState(): AimPreviewState {
    let marqueeRect: AimPreviewState['marqueeRect'] = null;
    if (this.dragKind === 'marquee' && this.pointerWorld) {
      marqueeRect = {
        x: Math.min(this.dragStartWorld.x, this.pointerWorld.x),
        y: Math.min(this.dragStartWorld.y, this.pointerWorld.y),
        w: Math.abs(this.pointerWorld.x - this.dragStartWorld.x),
        h: Math.abs(this.pointerWorld.y - this.dragStartWorld.y),
      };
    }
    return {
      selectedIds: this.selectedIds,
      chainIds: this.dragKind === 'chain' ? this.chainIds : [],
      pointerWorld: this.pointerWorld,
      hoveredTarget: this.hoveredBuilding,
      marqueeRect,
      sendFraction: this.getEffectiveSendFraction(),
      inputMode: this.lastInputMode,
    };
  }

  private detectInputMode(e: PointerEvent): void {
    const mode: InputMode = e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'mouse';
    if (mode !== this.lastInputMode) {
      this.lastInputMode = mode;
      this.callbacks.onInputModeChanged(mode);
    }
  }

  public hitTestBuilding(worldPt: Point2D): BuildingEntity | null {
    if (!this.sim) return null;
    const touchPad =
      this.lastInputMode === 'touch'
        ? Math.min(20, Math.max(10, 14 / Math.max(0.5, this.renderer.worldScale)))
        : 0;
    let best: BuildingEntity | null = null;
    let bestDist = Number.MAX_VALUE;

    for (const b of this.sim.buildings) {
      const baseRadius = b.type === 'boss' ? 52 : 36;
      const r = baseRadius * Math.max(0.85, b.baseScale) + touchPad;
      const d = Math.hypot(worldPt.x - b.x, worldPt.y - b.y);
      if (d <= r && d < bestDist) {
        best = b;
        bestDist = d;
      }
    }
    return best;
  }

  private collectChainAlongSegment(a: Point2D, bPt: Point2D): void {
    if (!this.sim || this.chainStartedOnNonProducer) return;
    const touchPad =
      this.lastInputMode === 'touch'
        ? Math.min(18, Math.max(8, 12 / Math.max(0.5, this.renderer.worldScale)))
        : 2;
    const dx = bPt.x - a.x;
    const dy = bPt.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const hits: Array<{ id: string; t: number }> = [];

    for (const b of this.sim.buildings) {
      if (b.owner !== 'blue' || (!this.cheatSelection && b.busyTimer > 0) || this.chainIds.includes(b.id)) continue;
      if (!this.tutorialAllows(b)) continue;
      const isProducer = b.type === 'house' || b.type === 'barracks' || b.type === 'boss';
      if (!isProducer) continue;

      const baseRadius = b.type === 'boss' ? 52 : 36;
      const rad = baseRadius * Math.max(0.85, b.baseScale) + touchPad * 0.8;
      const t = lenSq > 0.0001 ? Math.max(0, Math.min(1, ((b.x - a.x) * dx + (b.y - a.y) * dy) / lenSq)) : 0;
      const cx = a.x + dx * t;
      const cy = a.y + dy * t;
      if (Math.hypot(b.x - cx, b.y - cy) <= rad) {
        hits.push({ id: b.id, t });
      }
    }

    hits.sort((u, v) => u.t - v.t);
    for (const h of hits) {
      if (!this.chainIds.includes(h.id)) {
        this.chainIds.push(h.id);
      }
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.sim || this.sim.status !== 'playing' || e.button > 0) return;
    if (this.activePointerId !== null) return;
    this.callbacks.onUserGesture();
    this.detectInputMode(e);
    if (this.callbacks.isModalOpen()) return;
    if (this.storyGate) return;

    this.activePointerId = e.pointerId;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic/non-active pointers in tests */
    }
    const pt = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.pointerWorld = pt;
    this.prevPointerWorld = pt;
    this.dragStartWorld = pt;
    this.dragMoved = false;

    const hit = this.hitTestBuilding(pt);
    this.hoveredBuilding = hit;

    // 1. Shift+click on desktop toggles building in selection
    if (e.shiftKey && hit && hit.owner === 'blue' && this.tutorialAllows(hit)) {
      this.radialTargetId = null;
      this.peekTargetId = null;
      if (this.selectedIds.includes(hit.id)) {
        this.selectedIds = this.selectedIds.filter((id) => id !== hit.id);
      } else if (this.cheatSelection || !this.sim.isBusy(hit)) {
        this.selectedIds = [...this.selectedIds, hit.id];
      }
      this.dragKind = 'none';
      this.callbacks.onSelectionChanged([...this.selectedIds], null, null);
      return;
    }

    // 2. Starting on a friendly blue building begins unified chain-drag (or tap)
    if (hit && hit.owner === 'blue') {
      if (!this.tutorialAllows(hit)) {
        this.releaseActivePointer();
        return;
      }
      this.peekTargetId = null;
      this.dragKind = 'chain';
      this.chainIds = [hit.id];
      this.chainStartedOnNonProducer = hit.type === 'fort' || hit.type === 'lab';
      return;
    }

    // 3. Clicking/tapping directly on an enemy/neutral building when selection is already active,
    //    OR rapid follow-up tap (< 650ms) on the target of an attack just launched for 0ms 100% dump
    if (hit && hit.owner !== 'blue') {
      if (this.selectedIds.length > 0) {
        if (!this.tutorialLockActive) this.dispatchFromIds(this.selectedIds, hit);
        this.releaseActivePointer();
        return;
      }
      const now = performance.now();
      if (this.lastAttack && this.lastAttack.targetId === hit.id && now - this.lastAttack.time < 650) {
        this.followUpDump(this.lastAttack.sourceIds, hit);
        this.lastAttack = null;
        this.releaseActivePointer();
        return;
      }
      if (
        !this.tutorialLockActive &&
        this.tutorialLockId === hit.id &&
        this.tutorialLockTrigger?.startsWith('sent-')
      ) {
        this.dispatchFromIds(this.readyProducerIds(), hit);
        this.releaseActivePointer();
        return;
      }
      if (this.lastInputMode === 'touch') {
        this.peekTargetId = this.peekTargetId === hit.id ? null : hit.id;
        this.releaseActivePointer();
        this.callbacks.onSelectionChanged([...this.selectedIds], null, this.getPeekTarget());
        if (this.peekTargetId) {
          this.callbacks.onTapPulse(hit.x, hit.y, 0x38bdf8);
        }
        return;
      }
    }

    // 4. Starting on empty space -> marquee selection drag (or tap to clear)
    if (this.tutorialLockActive) {
      this.releaseActivePointer();
      return;
    }
    this.peekTargetId = null;
    this.dragKind = 'marquee';
    this.chainIds = [];
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.sim) return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;
    const inactive =
      (this.callbacks.isGameplayActive && !this.callbacks.isGameplayActive()) ||
      this.callbacks.isModalOpen() ||
      this.storyGate;
    if (inactive) {
      if (this.hoveredBuilding !== null) {
        this.hoveredBuilding = null;
        this.callbacks.onHoverChanged(null);
      }
      if (this.activePointerId !== null) this.releaseActivePointer();
      return;
    }

    this.detectInputMode(e);
    const pt = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.pointerWorld = pt;

    if (this.dragKind !== 'marquee') {
      const hit = this.hitTestBuilding(pt);
      if (hit !== this.hoveredBuilding) {
        this.hoveredBuilding = hit;
        this.callbacks.onHoverChanged(this.lastInputMode === 'mouse' && this.dragKind === 'none' ? hit : null);
      }
      if (this.dragKind === 'chain') {
        if (!this.chainStartedOnNonProducer) {
          this.collectChainAlongSegment(this.prevPointerWorld ?? pt, pt);
        }
        if (hit && hit.owner === 'blue' && (this.cheatSelection || !(hit.busyTimer > 0)) && !this.chainIds.includes(hit.id)) {
          const isProducer = hit.type === 'house' || hit.type === 'barracks' || hit.type === 'boss';
          if (isProducer && !this.chainStartedOnNonProducer && this.tutorialAllows(hit)) {
            this.chainIds.push(hit.id);
          }
        }
      }
    } else if (this.hoveredBuilding !== null) {
      this.hoveredBuilding = null;
      this.callbacks.onHoverChanged(null);
    }

    if (this.activePointerId === null) return;
    if (Math.hypot(pt.x - this.dragStartWorld.x, pt.y - this.dragStartWorld.y) > 10) {
      this.dragMoved = true;
    }
    this.prevPointerWorld = pt;
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.sim || this.activePointerId === null || e.pointerId !== this.activePointerId) return;
    if (this.callbacks.isModalOpen()) {
      this.onPointerCancel(e);
      return;
    }
    const pt = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.pointerWorld = pt;
    const target = this.hitTestBuilding(pt);
    this.hoveredBuilding = target;

    if (this.dragKind === 'chain') {
      this.handleChainRelease(target);
    } else if (this.dragKind === 'marquee') {
      this.handleMarqueeRelease(pt);
    }

    this.releaseActivePointer();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (this.activePointerId === e.pointerId) {
      this.releaseActivePointer();
      this.pointerWorld = null;
      this.hoveredBuilding = null;
    }
  };

  private handleChainRelease(target: BuildingEntity | null): void {
    const chain = this.chainIds;
    if (chain.length === 0) return;

    // Case A: Released over ANY building T
    if (target) {
      // Subcase A1: Simple tap/click on single building (started on T, never chained others, released on T)
      if (chain.length === 1 && chain[0] === target.id) {
        const now = performance.now();

        // Zero-latency follow-up dump: rapid second tap on the target of an attack just launched < 650ms ago
        if (
          this.lastAttack &&
          this.lastAttack.targetId === target.id &&
          now - this.lastAttack.time < 650 &&
          !this.lastAttack.sourceIds.includes(target.id)
        ) {
          this.followUpDump(this.lastAttack.sourceIds, target);
          this.lastAttack = null;
          return;
        }

        // Tap-to-select -> Tap-target workflow: if another selection was already active, send to T!
        if (this.selectedIds.length > 0 && !(this.selectedIds.length === 1 && this.selectedIds[0] === target.id)) {
          this.dispatchFromIds(this.selectedIds, target);
          return;
        }

        // Toggle single building selection + radial action ring
        if (this.selectedIds.length === 1 && this.selectedIds[0] === target.id && this.radialTargetId === target.id) {
          this.clearSelection();
        } else {
          this.selectedIds = [target.id];
          this.radialTargetId = target.id;
          this.peekTargetId = null;
          this.callbacks.onSelectionChanged([target.id], target, null);
          this.callbacks.onTapPulse(target.x, target.y, 0x7dd3fc);
        }
        return;
      }

      // Subcase A2: Dragged from A->T OR chained A->B->C->T (including A->B->C->back to B!)
      // Every building in chain EXCEPT T sends to T immediately (0 ms delay)
      const senders = chain.filter((id) => id !== target.id);
      if (
        senders.length > 0 &&
        (!this.tutorialLockActive || this.tutorialLockTrigger?.startsWith('selected-or-chained'))
      ) {
        this.dispatchFromIds(senders, target);
      }
      return;
    }

    // Case B: Released on empty space
    if (chain.length >= 2) {
      // Recommended behavior: keep {A, B, C} selected so user can tap target or toggle 100% next!
      this.selectedIds = [...chain];
      this.radialTargetId = null;
      this.peekTargetId = null;
      this.callbacks.onSelectionChanged([...this.selectedIds], null, null);
    } else {
      // Single drag onto empty space -> clear
      this.clearSelection();
    }
  }

  private handleMarqueeRelease(endPt: Point2D): void {
    if (!this.dragMoved) {
      // Clean tap on empty space clears selection & closes radial menu
      this.clearSelection();
      return;
    }

    const x0 = Math.min(this.dragStartWorld.x, endPt.x);
    const x1 = Math.max(this.dragStartWorld.x, endPt.x);
    const y0 = Math.min(this.dragStartWorld.y, endPt.y);
    const y1 = Math.max(this.dragStartWorld.y, endPt.y);

    const inside = this.sim.buildings.filter(
      (b) =>
        b.owner === 'blue' &&
        (this.cheatSelection || !this.sim.isBusy(b)) &&
        b.x >= x0 &&
        b.x <= x1 &&
        b.y >= y0 &&
        b.y <= y1,
    );
    this.selectedIds = inside.map((b) => b.id);
    this.radialTargetId = inside.length === 1 ? inside[0].id : null;
    this.peekTargetId = null;
    this.callbacks.onSelectionChanged(
      [...this.selectedIds],
      inside.length === 1 ? inside[0] : null,
      null,
    );
  }

  private dispatchFromIds(sourceIds: string[], target: BuildingEntity): void {
    const frac = this.getEffectiveSendFraction();
    const actuallySentFrom: string[] = [];
    let firedLab = false;

    for (const sid of sourceIds) {
      if (sid === target.id) continue;
      const src = this.sim.buildingMap.get(sid);
      if (!src || src.owner !== 'blue') continue;

      if (src.type === 'lab' && src.labState === 'loaded') {
        if (!firedLab && this.sim.sendTroops(src, target, 1) > 0) {
          firedLab = true;
          actuallySentFrom.push(sid);
        }
      } else if (this.sim.sendTroops(src, target, frac) > 0) {
        actuallySentFrom.push(sid);
      }
    }

    if (actuallySentFrom.length === 0 && sourceIds.some((id) => id !== target.id)) {
      this.callbacks.onInvalidDispatch();
      return;
    }

    if (actuallySentFrom.length > 0) {
      this.callbacks.onTapPulse(
        target.x,
        target.y,
        target.owner === 'blue' ? 0x7dd3fc : frac >= 1 ? 0xfacc15 : 0xffffff,
      );
      this.lastAttack =
        frac < 1
          ? { sourceIds: actuallySentFrom, targetId: target.id, time: performance.now() }
          : null;
      this.callbacks.onDispatch?.(actuallySentFrom, target.id, frac);
      this.clearSelection();
    }
  }

  private followUpDump(sourceIds: string[], target: BuildingEntity): void {
    let sent = 0;
    for (const sid of sourceIds) {
      const src = this.sim.buildingMap.get(sid);
      if (src && src.owner === 'blue') {
        sent += this.sim.mergeOrSendRemaining(src, target);
      }
    }
    if (sent > 0) {
      this.callbacks.onTapPulse(target.x, target.y, 0xfacc15);
      this.callbacks.onDispatch?.(sourceIds, target.id, 1);
    }
    this.clearSelection();
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.callbacks.onUserGesture();
    if (e.repeat) return;
    if (e.key === 'Shift') {
      this.shiftHeld = true;
      return;
    }
    if (e.key === 'Escape') {
      if (this.callbacks.onEscapeModal()) {
        e.preventDefault();
      } else if (!this.callbacks.isModalOpen()) {
        this.callbacks.onTogglePause();
      }
      return;
    }
    if (
      (e.code === 'Space' || e.key === 'Enter') &&
      !(e.target instanceof HTMLButtonElement) &&
      this.callbacks.onStoryAdvance?.()
    ) {
      e.preventDefault();
      return;
    }
    if (this.callbacks.isModalOpen()) return;
    if (this.storyGate) return;
    if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      this.selectAllProducers();
    } else if (e.key === 'p' || e.key === 'P') {
      this.callbacks.onTogglePause();
    } else if (e.key === 'r' || e.key === 'R') {
      this.callbacks.onQuickRestart();
    } else if (e.key === 'u' || e.key === 'U') {
      this.callbacks.onUpgradeSelected();
    } else if (e.key === 'f' || e.key === 'F') {
      this.callbacks.onToggleSpeed();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === 'Shift') {
      this.shiftHeld = false;
    }
  };
}
