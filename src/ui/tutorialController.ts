import tutorialsRaw from '../data/tutorials.json';
import type { GameSimulation } from '../game/simulation';
import type { BuildingEntity, SimEvent } from '../game/types';
import type { HudController } from './hud';
import type { InputController } from './inputController';

export interface TutorialStep {
  id: string;
  textMouse: string;
  textTouch: string;
  trigger: string;
  highlight: string | null;
  lockSelection: boolean;
  stripFrame?: number;
  completeSound?: string;
  clearSelectionOnEnter?: boolean;
  hideSkip?: boolean;
  hoverUpgradeGlow?: boolean;
  inset?: string;
  lockInfoTarget?: string;
  showRangeTarget?: string;
  jumpOnTrigger?: { trigger: string; targetStepId: string };
}

export interface TutorialLevel {
  stripMouse: string[];
  stripTouch: string[];
  steps: TutorialStep[];
}

const TUTORIALS = tutorialsRaw as Record<string, TutorialLevel>;
const GOOD_BUBBLE_MS = 900;

export class TutorialController {
  private sim: GameSimulation | null = null;
  private stepIndex = 0;
  private stripFrame = 0;
  private finished = false;
  private skipped = false;
  private initialType = new Map<string, string>();
  private initialOwner = new Map<string, string>();
  private levelAtStepEnter = new Map<string, number>();
  private stepEnteredSimMs = 0;
  private enemyFortFired = false;
  private weaponsFired: Array<{ weapon: string; stepIndex: number }> = [];
  private lastWeaponTargetId: string | null = null;
  private pinnedBlueLabId: string | null = null;
  private lastDispatch: { sourceIds: string[]; targetId: string; fraction: number } | null = null;

  constructor(
    private readonly hud: HudController,
    private readonly input: InputController,
    private readonly cb: { onGoodSound: () => void },
  ) {}

  public attach(sim: GameSimulation): void {
    this.sim = sim;
    this.stepIndex = 0;
    this.stripFrame = 0;
    this.finished = false;
    this.skipped = false;
    this.levelAtStepEnter.clear();
    this.stepEnteredSimMs = sim.elapsedTime * 1000;
    this.enemyFortFired = false;
    this.weaponsFired = [];
    this.lastWeaponTargetId = null;
    this.pinnedBlueLabId = sim.buildings.find((b) => b.owner === 'blue' && b.type === 'lab')?.id ?? null;
    this.lastDispatch = null;
    this.initialType.clear();
    this.initialOwner.clear();
    for (const def of sim.level.buildings) {
      this.initialType.set(def.id, def.type);
      this.initialOwner.set(def.id, def.owner);
    }
    if (!TUTORIALS[sim.level.id]) {
      this.input.setTutorialLock(false, null);
      this.hud.hideTutorial(false);
      return;
    }
    this.captureBaselines();
    this.update();
  }

  public isActive(): boolean {
    return Boolean(this.sim && TUTORIALS[this.sim.level.id] && !this.finished && !this.skipped);
  }

  public skip(): void {
    if (!this.isActive()) return;
    this.skipped = true;
    this.input.setTutorialLock(false, null);
    this.hud.hideTutorial(false);
  }

  public observeEvents(events: SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'fort_shoot' && ev.owner && ev.owner !== 'blue' && ev.owner !== 'neutral') {
        this.enemyFortFired = true;
      }
      if (ev.type === 'weapon_fired' && ev.owner === 'blue' && ev.weapon) {
        this.weaponsFired.push({ weapon: ev.weapon, stepIndex: this.stepIndex });
        if (ev.buildingId) this.lastWeaponTargetId = ev.buildingId;
      }
    }
  }

  public onDispatch(sourceIds: string[], targetId: string, fraction: number): void {
    this.lastDispatch = { sourceIds, targetId, fraction };
    this.update();
  }

  public getAllowedTransformFor(buildingId: string): 'barracks' | 'fort' | 'lab' | null {
    const sim = this.sim;
    if (!sim || !this.isActive()) return null;
    const def = TUTORIALS[sim.level.id];
    const step = def?.steps[this.stepIndex];
    if (!step) return null;
    const [name, arg] = step.trigger.split(':');
    if (name !== 'transformed' || (arg !== 'barracks' && arg !== 'fort' && arg !== 'lab')) return null;
    const highlighted = step.highlight ? this.resolveHighlight(step.highlight) : null;
    return highlighted?.id === buildingId ? arg : null;
  }

  public shouldGlowUpgradeButton(b: BuildingEntity): boolean {
    const sim = this.sim;
    if (!sim || !this.isActive()) return false;
    const step = TUTORIALS[sim.level.id]?.steps[this.stepIndex];
    return Boolean(step?.hoverUpgradeGlow && b.owner === 'blue' && sim.canUpgrade(b));
  }

  public getLockedInfoTarget(): BuildingEntity | null {
    const sim = this.sim;
    if (!sim || !this.isActive()) return null;
    const step = TUTORIALS[sim.level.id]?.steps[this.stepIndex];
    return step?.lockInfoTarget ? this.resolveHighlight(step.lockInfoTarget) : null;
  }

  public getForcedRangeTargetId(): string | null {
    const sim = this.sim;
    if (!sim || !this.isActive()) return null;
    const step = TUTORIALS[sim.level.id]?.steps[this.stepIndex];
    return step?.showRangeTarget ? (this.resolveHighlight(step.showRangeTarget)?.id ?? null) : null;
  }

  public update(): void {
    const sim = this.sim;
    if (!sim) return;
    if (sim.status === 'playing' && this.hud.isModalOpen()) return;
    if (sim.status !== 'playing') {
      if (this.isActive()) {
        const def = TUTORIALS[sim.level.id];
        let guard = 0;
        while (this.stepIndex < def.steps.length && guard++ < 12) {
          const step = def.steps[this.stepIndex];
          if (!this.triggerTrue(step.trigger, step)) break;
          this.completeStep(step, this.stepIndex + 1, false);
          if (!this.isActive()) break;
        }
      }
      this.input.setTutorialLock(false, null);
      this.hud.hideTutorial(false);
      return;
    }
    if (!this.isActive()) return;
    const def = TUTORIALS[sim.level.id];

    let guard = 0;
    while (this.stepIndex < def.steps.length && guard++ < 12) {
      const step = def.steps[this.stepIndex];
      if (step.jumpOnTrigger && this.triggerTrue(step.jumpOnTrigger.trigger, step)) {
        const targetIdx = def.steps.findIndex((s) => s.id === step.jumpOnTrigger!.targetStepId);
        if (targetIdx > this.stepIndex) {
          this.completeStep(step, targetIdx, true);
          if (!this.isActive()) return;
          continue;
        }
      }
      if (!this.triggerTrue(step.trigger, step)) break;
      this.completeStep(step, this.stepIndex + 1, true);
      if (!this.isActive()) return;
    }

    const step = def.steps[this.stepIndex];
    if (!step) return;
    const highlight = step.highlight ? this.resolveHighlight(step.highlight) : null;
    this.input.setTutorialLock(step.lockSelection, highlight?.id ?? null, step.trigger);

    const touch = this.input.lastInputMode === 'touch';
    const stripArr = touch ? def.stripTouch : def.stripMouse;
    const stripText = stripArr.length > 0 ? stripArr[Math.min(this.stripFrame, stripArr.length - 1)] : null;
    this.hud.showTutorialStrip(stripText, Boolean(step.hideSkip));
    this.hud.setTutorialBubble(touch ? step.textTouch : step.textMouse, highlight);
    this.hud.setTutorialInset(step.inset ?? null, highlight);
  }

  public debugState(): {
    active: boolean;
    stepId: string | null;
    stepIndex: number;
    stripFrame: number;
    inset: string | null;
    finished: boolean;
    skipped: boolean;
    lock: { active: boolean; buildingId: string | null };
    highlightId: string | null;
    stripText: string | null;
    bubbleText: string;
  } {
    const sim = this.sim;
    const def = sim ? TUTORIALS[sim.level.id] : undefined;
    const step = def && this.stepIndex < def.steps.length ? def.steps[this.stepIndex] : undefined;
    const touch = this.input.lastInputMode === 'touch';
    const stripArr = def ? (touch ? def.stripTouch : def.stripMouse) : [];
    return {
      active: this.isActive(),
      stepId: step?.id ?? null,
      stepIndex: this.stepIndex,
      stripFrame: this.stripFrame,
      inset: step?.inset ?? null,
      finished: this.finished,
      skipped: this.skipped,
      lock: this.input.getTutorialLock(),
      highlightId: step?.highlight ? (this.resolveHighlight(step.highlight)?.id ?? null) : null,
      stripText:
        stripArr.length > 0 ? (stripArr[Math.min(this.stripFrame, stripArr.length - 1)] ?? null) : null,
      bubbleText: step ? (touch ? step.textTouch : step.textMouse) : '',
    };
  }

  private completeStep(step: TutorialStep, nextIndex = this.stepIndex + 1, allowGood = true): void {
    const showGood = allowGood && step.completeSound === 'good';
    const goodTarget = step.highlight ? this.resolveHighlight(step.highlight) : null;
    if (showGood) {
      this.cb.onGoodSound();
      this.hud.showTutorialGood(goodTarget, GOOD_BUBBLE_MS);
    }
    this.stepIndex = nextIndex;
    this.lastDispatch = null;
    const sim = this.sim;
    const def = sim ? TUTORIALS[sim.level.id] : undefined;
    if (!def || this.stepIndex >= def.steps.length) {
      this.finished = true;
      this.input.setTutorialLock(false, null);
      this.hud.hideTutorial(showGood);
      return;
    }
    const next = def.steps[this.stepIndex];
    if (next.stripFrame !== undefined) this.stripFrame = next.stripFrame;
    if (next.clearSelectionOnEnter) this.input.clearSelection();
    this.captureBaselines();
  }

  private captureBaselines(): void {
    const sim = this.sim;
    if (!sim) return;
    const def = TUTORIALS[sim.level.id];
    const step = def?.steps[this.stepIndex];
    this.levelAtStepEnter.clear();
    this.stepEnteredSimMs = sim.elapsedTime * 1000;
    if (!step) return;
    const hl = step.highlight ? this.resolveHighlight(step.highlight) : null;
    if (hl) this.levelAtStepEnter.set(hl.id, hl.level);
  }

  private expectedWeaponForChargingStep(stepIndex: number): string | null {
    const sim = this.sim;
    const def = sim ? TUTORIALS[sim.level.id] : undefined;
    if (!def) return null;
    for (let i = stepIndex + 1; i < def.steps.length; i++) {
      const [name, arg] = def.steps[i].trigger.split(':');
      if (name === 'weapon-used') return arg ?? null;
    }
    return null;
  }

  private chargingStepIndexForWeapon(weapon: string, shootStepIndex: number): number {
    const sim = this.sim;
    const def = sim ? TUTORIALS[sim.level.id] : undefined;
    if (!def) return -1;
    let found = -1;
    for (let i = 0; i < shootStepIndex && i < def.steps.length; i++) {
      if (!def.steps[i].trigger.startsWith('lab-charging')) continue;
      const expected = this.expectedWeaponForChargingStep(i);
      if (expected === null || expected === weapon) found = i;
    }
    return found;
  }

  private buildings(): BuildingEntity[] {
    return this.sim?.buildings ?? [];
  }

  private resolveHighlight(name: string): BuildingEntity | null {
    const bs = this.buildings();
    const blue = bs.filter((b) => b.owner === 'blue');
    const red = bs.filter((b) => b.owner === 'red');
    const firstBlueProducer = blue.find((b) => b.type === 'house' || b.type === 'barracks') ?? blue[0] ?? null;
    const firstBlueLab = this.pinnedBlueLabId ? (bs.find((b) => b.id === this.pinnedBlueLabId) ?? null) : null;
    switch (name) {
      case 'first-blue-producer':
        return firstBlueProducer;
      case 'first-enemy':
        return red[0] ?? bs.find((b) => b.owner !== 'blue' && b.owner !== 'neutral') ?? null;
      case 'first-blue-lab':
        return firstBlueLab;
      case 'first-enemy-fort':
        return red.find((b) => b.type === 'fort') ?? null;
      case 'nearest-neutral': {
        if (!firstBlueProducer) return null;
        let best: BuildingEntity | null = null;
        let bestD = Number.POSITIVE_INFINITY;
        for (const b of bs) {
          if (b.owner !== 'neutral') continue;
          const d = Math.hypot(b.x - firstBlueProducer.x, b.y - firstBlueProducer.y);
          if (d < bestD) {
            bestD = d;
            best = b;
          }
        }
        return best;
      }
      case 'nearest-enemy-fort': {
        if (!firstBlueLab) return null;
        let best: BuildingEntity | null = null;
        let bestD = Number.POSITIVE_INFINITY;
        for (const b of red) {
          if (b.type !== 'fort') continue;
          const d = Math.hypot(b.x - firstBlueLab.x, b.y - firstBlueLab.y);
          if (d < bestD) {
            bestD = d;
            best = b;
          }
        }
        return best;
      }
      case 'second-enemy-fort': {
        const remaining = red.filter((b) => b.type === 'fort' && b.id !== this.lastWeaponTargetId);
        if (remaining.length > 0) return remaining[0];
        if (!firstBlueLab) return red.find((b) => b.type === 'fort') ?? null;
        let best: BuildingEntity | null = null;
        let bestD = -1;
        for (const b of red) {
          if (b.type !== 'fort') continue;
          const d = Math.hypot(b.x - firstBlueLab.x, b.y - firstBlueLab.y);
          if (d > bestD) {
            bestD = d;
            best = b;
          }
        }
        return best;
      }
      case 'strongest-enemy': {
        let best: BuildingEntity | null = null;
        for (const b of red) {
          if (!best || b.n > best.n) best = b;
        }
        return best;
      }
      case 'first-upgradable-blue':
        return blue.find((b) => this.sim?.canUpgrade(b)) ?? firstBlueProducer;
      default: {
        const m = /^house-position-(\d+)$/.exec(name);
        if (m) return blue[Number(m[1])] ?? null;
        return null;
      }
    }
  }

  private triggerTrue(expr: string, step?: TutorialStep): boolean {
    const sim = this.sim;
    if (!sim) return false;
    if (expr.includes('|')) {
      return expr.split('|').some((part) => this.triggerTrue(part.trim(), step));
    }
    const [name, arg, arg2] = expr.split(':');
    const hl = arg ? this.resolveHighlight(arg) : null;
    switch (name) {
      case 'selected':
        return Boolean(hl && this.input.selectedIds.includes(hl.id));
      case 'selected-or-chained':
        return Boolean(
          hl &&
            (this.input.selectedIds.includes(hl.id) ||
              this.input.getPreviewState().chainIds.includes(hl.id) ||
              this.lastDispatch?.sourceIds.includes(hl.id)),
        );
      case 'sent-to':
        return Boolean(hl && this.lastDispatch && this.lastDispatch.targetId === hl.id);
      case 'sent-full-to':
        return Boolean(
          hl && this.lastDispatch && this.lastDispatch.targetId === hl.id && this.lastDispatch.fraction >= 1,
        );
      case 'sent-full-to-enemy': {
        if (!this.lastDispatch || this.lastDispatch.fraction < 1) return false;
        const target = sim.buildingMap.get(this.lastDispatch.targetId);
        return Boolean(target && target.owner !== 'blue');
      }
      case 'captured-neutral':
        return this.buildings().some((b) => this.initialOwner.get(b.id) === 'neutral' && b.owner === 'blue');
      case 'any-blue-has-jellies':
        return this.buildings().some((b) => b.owner === 'blue' && b.n > 0);
      case 'selected-all-producers': {
        const producers = this.buildings().filter(
          (b) => b.owner === 'blue' && (b.type === 'house' || b.type === 'barracks') && !sim.isBusy(b),
        );
        return producers.length > 0 && producers.every((b) => this.input.selectedIds.includes(b.id));
      }
      case 'has-upgradable':
        return Boolean(hl && sim.canUpgrade(hl));
      case 'upgrades-at-least':
        return sim.upgrades >= Number(arg);
      case 'upgraded': {
        if (arg === 'any-blue') return sim.upgrades > 0;
        if (!hl) return false;
        const base = this.levelAtStepEnter.get(hl.id);
        return base !== undefined && hl.level > base;
      }
      case 'elapsed-after-step':
        return sim.elapsedTime * 1000 - this.stepEnteredSimMs >= Number(arg);
      case 'blue-jelly-sum-greater-than-enemy': {
        let blueSum = 0;
        let redSum = 0;
        for (const b of this.buildings()) {
          if (b.owner === 'blue') blueSum += b.n;
          else if (b.owner === 'red') redSum += b.n;
        }
        return blueSum > redSum;
      }
      case 'enemy-fort-fired':
        return this.enemyFortFired;
      case 'lab-hover-or-selected':
        return Boolean(
          hl &&
            (this.input.selectedIds.includes(hl.id) || this.input.getHoveredBuilding()?.id === hl.id),
        );
      case 'lab-charging': {
        if (hl?.labState !== 'charging') return false;
        const expected = arg2 ?? this.expectedWeaponForChargingStep(this.stepIndex);
        return expected === null || hl.labWeapon === expected;
      }
      case 'lab-loaded':
        return Boolean(hl?.labState === 'loaded' && (!arg2 || hl.labWeapon === arg2));
      case 'jellies-at-least':
        return Boolean(hl && hl.n >= Number(arg2));
      case 'lab-level-at-least':
        return Boolean(hl && hl.level >= Number(arg2));
      case 'weapon-used': {
        const sinceCharging = this.chargingStepIndexForWeapon(arg, this.stepIndex);
        return this.weaponsFired.some(
          (r) => r.weapon === arg && (sinceCharging < 0 || r.stepIndex >= sinceCharging),
        );
      }
      case 'transformed': {
        const highlighted = step?.highlight ? this.resolveHighlight(step.highlight) : null;
        return Boolean(
          highlighted &&
            this.initialType.get(highlighted.id) === 'house' &&
            this.initialOwner.get(highlighted.id) === 'blue' &&
            highlighted.type === arg,
        );
      }
      case 'no-empty-blue-buildings': {
        const blue = this.buildings().filter((b) => b.owner === 'blue');
        return blue.length > 0 && blue.every((b) => b.n > 0.01);
      }
      case 'level-complete':
        return sim.status !== 'playing';
      default:
        return false;
    }
  }
}
