/**
 * Session-only developer mode flags parsed from the URL query string.
 *
 * `?dev=1` turns on the dev overlay and defaults `fps` and `unlockAll` on.
 * Legacy `?fps=1` and `?unlockAll=1` keep working without `dev=1`.
 * `cheat` can only ever be on when `dev=1`.
 */
export type DevFlag = 'fps' | 'unlockAll' | 'cheat';

export interface DevState {
  readonly dev: boolean;
  readonly fps: boolean;
  readonly unlockAll: boolean;
  readonly cheat: boolean;
}

export const DEV_FLAGS: readonly DevFlag[] = ['fps', 'unlockAll', 'cheat'];

function queryParams(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
}

/** Pure parse of the URL search string. No globals, safe to unit test. */
export function parseDevFlags(search: string): DevState {
  const params = queryParams(search);
  const dev = params.get('dev') === '1';
  const fps = params.has('fps') ? params.get('fps') === '1' : dev;
  const unlockAll = params.has('unlockAll') ? params.get('unlockAll') === '1' : dev;
  const cheat = dev && params.get('cheat') === '1';
  return { dev, fps, unlockAll, cheat };
}

/**
 * Live dev state. Flags are session-only and never written to save state or localStorage.
 */
export class DevModeController {
  public readonly enabled: boolean;
  private readonly state: { fps: boolean; unlockAll: boolean; cheat: boolean };
  private readonly listeners = new Set<(state: DevState) => void>();

  constructor(search: string) {
    const parsed = parseDevFlags(search);
    this.enabled = parsed.dev;
    this.state = { fps: parsed.fps, unlockAll: parsed.unlockAll, cheat: parsed.cheat };
  }

  public get fps(): boolean {
    return this.state.fps;
  }

  public get unlockAll(): boolean {
    return this.state.unlockAll;
  }

  public get cheat(): boolean {
    return this.state.cheat;
  }

  public getState(): DevState {
    return { dev: this.enabled, fps: this.state.fps, unlockAll: this.state.unlockAll, cheat: this.state.cheat };
  }

  public getFlag(flag: DevFlag): boolean {
    return this.state[flag];
  }

  public setFlag(flag: DevFlag, value: boolean): boolean {
    if (!DEV_FLAGS.includes(flag)) return false;
    if (flag === 'cheat' && value && !this.enabled) return false;
    if (this.state[flag] === value) return true;
    this.state[flag] = value;
    const snapshot = this.getState();
    for (const listener of this.listeners) listener(snapshot);
    return true;
  }

  public toggleFlag(flag: DevFlag): boolean {
    return this.setFlag(flag, !this.state[flag]);
  }

  public subscribe(listener: (state: DevState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
