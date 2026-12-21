import { build } from 'esbuild';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DT = 1 / 60;
const CONVERT_TARGETS = ['house', 'barracks', 'fort', 'lab', 'boss'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const failures = [];
function check(name, cond, detail = '') {
  if (!cond) failures.push(detail ? `${name}: ${detail}` : name);
  return cond;
}

async function loadGame() {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'jg-dev-mode-'));
  try {
    const entry = path.join(tmp, 'entry.ts');
    const outfile = path.join(tmp, 'bundle.mjs');
    await fsp.writeFile(
      entry,
      [
        `export { GameSimulation } from ${JSON.stringify(path.join(ROOT, 'src/game/simulation.ts'))};`,
        `export { findDevMenuPlacement } from ${JSON.stringify(path.join(ROOT, 'src/ui/devMenuPlacement.ts'))};`,
        `export { AIManager } from ${JSON.stringify(path.join(ROOT, 'src/game/ai.ts'))};`,
        `export { PathFinder } from ${JSON.stringify(path.join(ROOT, 'src/game/pathfinding.ts'))};`,
        `export { SaveStore } from ${JSON.stringify(path.join(ROOT, 'src/game/save.ts'))};`,
        `export { parseDevFlags, DevModeController } from ${JSON.stringify(path.join(ROOT, 'src/dev/devMode.ts'))};`,
        `export { pruneSelectionState } from ${JSON.stringify(path.join(ROOT, 'src/ui/inputController.ts'))};`,
        '',
      ].join('\n'),
    );
    await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const mod = await import(pathToFileURL(outfile).href);
    const levels = JSON.parse(await fsp.readFile(path.join(ROOT, 'src/data/levels.json'), 'utf8'));
    const buildings = JSON.parse(await fsp.readFile(path.join(ROOT, 'src/data/buildings.json'), 'utf8'));
    return { ...mod, levels, buildings };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
  };
}

function makeSim(G, levelId, seed = 4242) {
  const level = G.levels.find((l) => l.id === levelId);
  if (!level) throw new Error(`unknown level ${levelId}`);
  const sim = new G.GameSimulation(level, G.buildings, '', mulberry32(seed));
  const ai = new G.AIManager(sim, mulberry32(seed + 1));
  return { sim, ai, level };
}

function finalCfg(G, type) {
  return G.buildings[type].reduce((best, cur) => (cur.level > best.level ? cur : best), G.buildings[type][0]);
}

function deepStats(sim) {
  return JSON.stringify(sim.levelStats);
}

function flagsProbe(G) {
  const p = (s) => G.parseDevFlags(s);
  const cases = [
    ['', { dev: false, fps: false, unlockAll: false, cheat: false }],
    ['?fps=1', { dev: false, fps: true, unlockAll: false, cheat: false }],
    ['?fps=0', { dev: false, fps: false, unlockAll: false, cheat: false }],
    ['?unlockAll=1', { dev: false, fps: false, unlockAll: true, cheat: false }],
    ['?cheat=1', { dev: false, fps: false, unlockAll: false, cheat: false }],
    ['?dev=1', { dev: true, fps: true, unlockAll: true, cheat: false }],
    ['?dev=1&fps=0', { dev: true, fps: false, unlockAll: true, cheat: false }],
    ['?dev=1&unlockAll=0', { dev: true, fps: true, unlockAll: false, cheat: false }],
    ['?dev=1&cheat=1', { dev: true, fps: true, unlockAll: true, cheat: true }],
    ['?dev=1&fps=1&unlockAll=1', { dev: true, fps: true, unlockAll: true, cheat: false }],
    ['?dev=1&fps=0&unlockAll=0&cheat=1', { dev: true, fps: false, unlockAll: false, cheat: true }],
    ['?level=l12', { dev: false, fps: false, unlockAll: false, cheat: false }],
    ['?preview=1&level=l9', { dev: false, fps: false, unlockAll: false, cheat: false }],
    ['?fps=1&unlockAll=0', { dev: false, fps: true, unlockAll: false, cheat: false }],
  ];
  const mismatch = cases.filter(([q, want]) => {
    const got = p(q);
    return JSON.stringify(got) !== JSON.stringify(want);
  });
  check('flags.parse', mismatch.length === 0, JSON.stringify(mismatch));

  const dev = new G.DevModeController('?dev=1');
  let notifications = 0;
  let last = null;
  const unsub = dev.subscribe((s) => {
    notifications++;
    last = s;
  });
  check('flags.initial', dev.enabled && dev.fps && dev.unlockAll && !dev.cheat);
  dev.setFlag('fps', false);
  check('flags.setFps', !dev.fps && notifications === 1 && last?.fps === false);
  const same = dev.setFlag('fps', false);
  check('flags.noopNoNotify', same && notifications === 1);
  dev.toggleFlag('cheat');
  check('flags.cheatOn', dev.cheat && last?.cheat === true);
  dev.setFlag('cheat', false);
  dev.setFlag('unlockAll', false);
  check('flags.toggledOff', !dev.cheat && !dev.unlockAll && notifications === 4);
  unsub();
  dev.setFlag('fps', true);
  check('flags.unsub', notifications === 4);

  const noDev = new G.DevModeController('?cheat=1&fps=1');
  check('flags.noDevCheatRefused', noDev.setFlag('cheat', true) === false && noDev.cheat === false);
  check('flags.noDevEnable', !noDev.enabled && noDev.fps && !noDev.unlockAll);

  let live = false;
  const storage = fakeStorage();
  const store = new G.SaveStore({ storage, isUnlockAll: () => live });
  const savedBefore = storage.map.get('jellygo_save_v2');
  check('save.lockedInitially', !store.isSandboxActive() && !store.isUnlocked('l40'));
  live = true;
  check('save.unlockedLive', store.isSandboxActive() && store.isUnlocked('l40') && store.isUnlocked('l76'));
  const savedDuring = storage.map.get('jellygo_save_v2');
  live = false;
  check('save.relockedLive', !store.isSandboxActive() && !store.isUnlocked('l40'));
  check('save.notPersisted', store.state.sandboxUnlock === false && savedBefore === savedDuring);

  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevWindow = globalThis.window;
  try {
    globalThis.window = { location: { search: '?unlockAll=1' } };
    const legacyOn = new G.SaveStore({ storage: fakeStorage() });
    check('save.defaultQueryOn', legacyOn.isSandboxActive() && legacyOn.isUnlocked('l40'));
    globalThis.window = { location: { search: '?level=l3' } };
    const legacyOff = new G.SaveStore({ storage: fakeStorage() });
    check('save.defaultQueryOff', !legacyOff.isSandboxActive() && !legacyOff.isUnlocked('l40'));
  } finally {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  }

  {
    const { sim } = makeSim(G, 'l1');
    const blue = sim.buildings.find((b) => b.owner === 'blue');
    blue.busyTimer = 1;
    const state = { selectedIds: [blue.id], radialTargetId: blue.id, peekTargetId: null, chainIds: [blue.id] };
    const pruned = G.pruneSelectionState(state, sim.buildingMap, (b) => sim.isBusy(b), new Set());
    const kept = G.pruneSelectionState(state, sim.buildingMap, () => false, new Set());
    check('flags.pruneDefault', pruned.selectedIds.length === 0 && pruned.radialTargetId === null && pruned.chainIds.length === 0);
    check('flags.pruneCheat', kept.selectedIds.length === 1 && kept.radialTargetId === blue.id);
  }

  return { cases: cases.length };
}

function transformProbe(G) {
  const sources = [];
  const wanted = new Set(['house', 'barracks', 'fort', 'lab', 'boss']);
  for (const lvl of G.levels) {
    for (const def of lvl.buildings) {
      if (def.owner !== 'blue' || !wanted.has(def.type)) continue;
      if (sources.some((s) => s.type === def.type)) continue;
      sources.push({ levelId: lvl.id, buildingId: def.id, type: def.type });
      if (sources.length === wanted.size) break;
    }
    if (sources.length === wanted.size) break;
  }
  check('transform.sourcesFound', sources.length === 5, JSON.stringify(sources.map((s) => s.type)));
  const expectedFinalLevels = { house: 0, barracks: 4, fort: 4, lab: 2, boss: 0 };
  for (const target of CONVERT_TARGETS) {
    check(
      `transform.finalCfg.${target}`,
      finalCfg(G, target).level === expectedFinalLevels[target],
      `got ${finalCfg(G, target).level}`,
    );
  }

  let cases = 0;
  for (const src of sources) {
    for (const target of CONVERT_TARGETS) {
      const { sim } = makeSim(G, src.levelId, 1000 + cases);
      const b = sim.buildingMap.get(src.buildingId);
      if (!b) {
        check(`transform.source.${src.type}`, false, `missing ${src.buildingId}`);
        continue;
      }
      b.n = 37;
      b.busyTimer = 4.2;
      b.frozen = true;
      b.infected = true;
      b.shootCooldown = 3.1;
      b.prodCarryTime = 2.3;
      b.wasUpgradable = true;
      b.labState = 'loaded';
      b.labWeapon = 'freeze';
      b.labWeaponCost = 25;
      b.labChargeElapsed = 3.5;
      b.labChargeDuration = 15;
      sim.events.length = 0;
      const statsBefore = deepStats(sim);
      const statsVersionBefore = sim.statsVersion;
      const ownerBefore = b.owner;
      const xBefore = b.x;
      const yBefore = b.y;
      const cfg = finalCfg(G, target);

      const ok = sim.devTransformBuilding(b, target);
      check(`transform.return.${src.type}->${target}`, ok === true);
      check(`transform.type.${src.type}->${target}`, b.type === target, b.type);
      check(`transform.level.${src.type}->${target}`, b.level === cfg.level, `${b.level} vs ${cfg.level}`);
      check(`transform.prod.${src.type}->${target}`, b.baseProduction === cfg.production);
      check(`transform.speed.${src.type}->${target}`, b.baseSpeed === cfg.speed);
      check(`transform.def.${src.type}->${target}`, b.baseDefense === cfg.defense);
      check(`transform.cap.${src.type}->${target}`, b.capacity === cfg.capacity);
      check(`transform.fire.${src.type}->${target}`, b.firerate === (cfg.firerate ?? 0));
      check(`transform.kept.${src.type}->${target}`, b.n === 37 && b.owner === ownerBefore && b.x === xBefore && b.y === yBefore);
      check(`transform.busy0.${src.type}->${target}`, b.busyTimer === 0);
      check(`transform.prodCarry0.${src.type}->${target}`, b.prodCarryTime === 0);
      check(`transform.shootCooldown0.${src.type}->${target}`, b.shootCooldown === 0);
      check(`transform.clean.${src.type}->${target}`, !b.frozen && !b.infected && b.wasUpgradable === false);
      check(
        `transform.lab.${src.type}->${target}`,
        b.labState === 'idle' &&
          b.labWeapon === null &&
          b.labWeaponCost === Number.MAX_SAFE_INTEGER &&
          b.labChargeElapsed === 0 &&
          b.labChargeDuration === 15,
      );
      check(`transform.noStats.${src.type}->${target}`, deepStats(sim) === statsBefore && sim.statsVersion === statsVersionBefore);
      const evs = sim.events.filter((e) => e.type === 'transform' && e.buildingId === b.id);
      check(`transform.event.${src.type}->${target}`, sim.events.length === 1 && evs.length === 1);
      cases++;
    }
  }

  {
    const { sim } = makeSim(G, 'l2');
    const red = sim.buildings.find((b) => b.owner !== 'blue' && b.owner !== 'neutral');
    const neutral = sim.buildings.find((b) => b.owner === 'neutral');
    const blue = sim.buildings.find((b) => b.owner === 'blue');
    check('transform.rejectTargetsFound', Boolean(red && neutral && blue));
    for (const bad of [red, neutral]) {
      if (!bad) continue;
      const typeBefore = bad.type;
      const levelBefore = bad.level;
      const nBefore = bad.n;
      sim.events.length = 0;
      check(`transform.reject.${bad.owner}`, sim.devTransformBuilding(bad, 'boss') === false);
      check(
        `transform.rejectUnchanged.${bad.owner}`,
        bad.type === typeBefore && bad.level === levelBefore && bad.n === nBefore && sim.events.length === 0,
      );
    }
    for (let round = 0; round < 2; round++) {
      for (const target of CONVERT_TARGETS) {
        const ok = sim.devTransformBuilding(blue, target);
        const cfg = finalCfg(G, target);
        check(
          `transform.chain.${round}.${target}`,
          ok && blue.type === target && blue.level === cfg.level && blue.busyTimer === 0 && blue.labState === 'idle',
        );
      }
    }
    const cfgBoss = finalCfg(G, 'boss');
    check('transform.chainFinal', blue.type === 'boss' && blue.level === cfgBoss.level);
  }
  return { cases };
}

function bulkTransformProbe(G) {
  const { sim } = makeSim(G, 'l9');
  const targets = ['fort', 'lab', 'boss'];
  const blueBuildings = sim.buildings.filter((b) => b.owner === 'blue');
  const nonBlueBefore = sim.buildings
    .filter((b) => b.owner !== 'blue')
    .map((b) => ({ id: b.id, owner: b.owner, type: b.type, level: b.level, n: b.n }));
  const countsBefore = new Map(blueBuildings.map((b) => [b.id, b.n]));
  const statsBefore = deepStats(sim);
  const statsVersionBefore = sim.statsVersion;
  check('bulk.sourcesFound', blueBuildings.length === 2 && nonBlueBefore.length > 0);
  if (typeof sim.devTransformBlueBuildings !== 'function') {
    check('bulk.operation', false, 'GameSimulation lacks devTransformBlueBuildings');
    return { cases: 0 };
  }

  let cases = 0;
  for (const target of targets) {
    sim.events.length = 0;
    const expectedCount = blueBuildings.filter((b) => b.type !== target).length;
    const converted = sim.devTransformBlueBuildings(target);
    check(`bulk.convert.${target}`, converted === expectedCount, `got ${converted}, expected ${expectedCount}`);
    check(`bulk.types.${target}`, blueBuildings.every((b) => b.type === target));
    check(`bulk.counts.${target}`, blueBuildings.every((b) => b.n === countsBefore.get(b.id)));
    const transformEvents = sim.events.filter((ev) => ev.type === 'transform');
    check(`bulk.events.${target}`, transformEvents.length === expectedCount);
    const eventCount = sim.events.length;
    check(
      `bulk.repeat.${target}`,
      sim.devTransformBlueBuildings(target) === 0 && sim.events.length === eventCount,
    );
    check(
      `bulk.nonBlue.${target}`,
      JSON.stringify(
        sim.buildings
          .filter((b) => b.owner !== 'blue')
          .map((b) => ({ id: b.id, owner: b.owner, type: b.type, level: b.level, n: b.n })),
      ) === JSON.stringify(nonBlueBefore),
    );
    check(`bulk.noStats.${target}`, deepStats(sim) === statsBefore && sim.statsVersion === statsVersionBefore);
    cases++;
  }

  // Active (charging / loaded) labs must be preserved during bulk conversion, while idle labs
  // (including labs that have already fired) convert normally.
  sim.devTransformBlueBuildings('lab');
  const [labA, labB] = blueBuildings;
  labA.n = 100;
  labB.n = 100;

  // 1. Charging lab preserved; idle lab converts.
  check('bulk.lab.startCharging', sim.startLabWeapon(labA, 'freeze') && labA.labState === 'charging');
  sim.update(0.5);
  const chargeElapsedBefore = labA.labChargeElapsed;
  sim.events.length = 0;
  const convertedWithCharging = sim.devTransformBlueBuildings('fort');
  check(
    'bulk.lab.skipCharging',
    convertedWithCharging === 1 &&
      labA.type === 'lab' &&
      labA.labState === 'charging' &&
      labA.labWeapon === 'freeze' &&
      labA.labChargeElapsed === chargeElapsedBefore &&
      labB.type === 'fort' &&
      sim.events.filter((ev) => ev.type === 'transform').length === 1,
    `converted=${convertedWithCharging}, labA=${labA.type}:${labA.labState}, labB=${labB.type}`,
  );

  // 2. Loaded lab preserved; other blue building converts.
  for (let i = 0; i < 400 && labA.labState === 'charging'; i++) sim.update(0.1);
  check('bulk.lab.reachedLoaded', labA.labState === 'loaded');
  sim.events.length = 0;
  const convertedWithLoaded = sim.devTransformBlueBuildings('boss');
  check(
    'bulk.lab.skipLoaded',
    convertedWithLoaded === 1 &&
      labA.type === 'lab' &&
      labA.labState === 'loaded' &&
      labA.labWeapon === 'freeze' &&
      labB.type === 'boss' &&
      sim.events.filter((ev) => ev.type === 'transform').length === 1,
    `converted=${convertedWithLoaded}, labA=${labA.type}:${labA.labState}, labB=${labB.type}`,
  );

  // 3. Fired lab (returned to idle) converts along with other buildings.
  const foe = sim.buildings.find((b) => b.owner !== 'blue' && b.owner !== 'neutral');
  check('bulk.lab.fireLoaded', Boolean(foe) && sim.sendTroops(labA, foe, 0.5) > 0 && labA.labState === 'idle');
  sim.events.length = 0;
  const convertedAfterFire = sim.devTransformBlueBuildings('fort');
  check(
    'bulk.lab.convertAfterFire',
    convertedAfterFire === 2 && labA.type === 'fort' && labB.type === 'fort',
    `converted=${convertedAfterFire}, labA=${labA.type}, labB=${labB.type}`,
  );
  cases += 3;

  return { cases };
}

function devMenuLayoutProbe(G) {
  const base = {
    preferred: { x: 18, y: 70 },
    viewport: { width: 844, height: 390 },
    size: { width: 140, height: 70 },
    circles: [],
    blockers: [],
  };
  const preferred = G.findDevMenuPlacement(base);
  check('devMenu.preferred', preferred?.x === 18 && preferred?.y === 70);

  const crowded = {
    ...base,
    circles: [{ x: 100, y: 100, radius: 42 }],
    blockers: [{ left: 260, top: 64, right: 400, bottom: 150 }],
  };
  const moved = G.findDevMenuPlacement(crowded);
  const overlapsCircle = moved && (() => {
    const dx = Math.max(moved.x - crowded.circles[0].x, 0, crowded.circles[0].x - (moved.x + base.size.width));
    const dy = Math.max(moved.y - crowded.circles[0].y, 0, crowded.circles[0].y - (moved.y + base.size.height));
    return dx * dx + dy * dy < (crowded.circles[0].radius + 8) ** 2;
  })();
  const overlapsBlocker = moved &&
    moved.x < crowded.blockers[0].right + 8 &&
    moved.x + base.size.width > crowded.blockers[0].left - 8 &&
    moved.y < crowded.blockers[0].bottom + 8 &&
    moved.y + base.size.height > crowded.blockers[0].top - 8;
  check('devMenu.avoidsBuildingsAndHud', Boolean(moved) && !overlapsCircle && !overlapsBlocker);

  const noSpace = G.findDevMenuPlacement({
    ...base,
    viewport: { width: 120, height: 90 },
  });
  check('devMenu.noSpace', noSpace === null);

  const viewportCases = [
    {
      name: 'desktop',
      width: 1280,
      height: 720,
      preferred: { x: 18, y: 70 },
      blockers: [
        { left: 1080, top: 8, right: 1272, bottom: 72 },
        { left: 1180, top: 390, right: 1272, bottom: 716 },
        { left: 8, top: 610, right: 110, bottom: 716 },
        { left: 380, top: 680, right: 900, bottom: 718 },
        { left: 560, top: 8, right: 720, bottom: 36 },
      ],
    },
    {
      name: 'landscape',
      width: 844,
      height: 390,
      preferred: { x: 16, y: 66 },
      blockers: [
        { left: 778, top: 8, right: 838, bottom: 98 },
        { left: 756, top: 100, right: 836, bottom: 380 },
        { left: 8, top: 310, right: 82, bottom: 380 },
        { left: 235, top: 358, right: 610, bottom: 390 },
        { left: 352, top: 8, right: 492, bottom: 36 },
      ],
    },
  ];
  let cases = 3;
  for (const viewport of viewportCases) {
    const scale = Math.min(viewport.width / 800, viewport.height / 600);
    const offsetX = (viewport.width - 800 * scale) * 0.5;
    const offsetY = (viewport.height - 600 * scale) * 0.5;
    for (const level of G.levels) {
      const { sim } = makeSim(G, level.id);
      const circles = sim.buildings.map((b) => ({
        x: offsetX + b.x * scale,
        y: offsetY + b.y * scale,
        radius: 68.92 * b.baseScale * 1.3 * scale,
      }));
      const position = G.findDevMenuPlacement({
        preferred: viewport.preferred,
        viewport: { width: viewport.width, height: viewport.height },
        size: { width: 140, height: 70 },
        circles,
        blockers: viewport.blockers,
      });
      check(`devMenu.layout.${viewport.name}.${level.id}`, position !== null);
      cases++;
    }
  }
  return { cases };
}

function finiteSim(sim) {
  const numFields = ['n', 'baseProduction', 'baseSpeed', 'baseDefense', 'capacity', 'firerate', 'busyTimer', 'x', 'y', 'scale'];
  for (const b of sim.buildings) {
    for (const f of numFields) {
      if (!Number.isFinite(b[f])) return `building ${b.id}.${f}=${b[f]}`;
    }
    if (b.n < 0) return `building ${b.id}.n=${b.n}`;
    if (b.type !== 'lab' && (b.labState !== 'idle' || b.labWeapon !== null)) return `non-lab lab state ${b.id}`;
  }
  for (const u of sim.units) {
    if (!Number.isFinite(u.x) || !Number.isFinite(u.y) || !Number.isFinite(u.n) || u.n < 0) return `unit ${u.id}`;
  }
  if (!Number.isFinite(sim.elapsedTime)) return 'elapsedTime';
  if (!['playing', 'victory', 'defeat'].includes(sim.status)) return `status ${sim.status}`;
  return null;
}

function stressProbe(G) {
  const rng = mulberry32(0x5eedc0de);
  const levelIds = sampleCampaignLevels(G, 0x5eedc0de, 24);
  let transforms = 0;
  let bossTransforms = 0;
  let stepsRun = 0;
  const issues = [];
  for (let s = 0; s < levelIds.length; s++) {
    const levelId = levelIds[s];
    const { sim, ai } = makeSim(G, levelId, 3000 + s);
    const blues = sim.buildings.filter((b) => b.owner === 'blue');
    if (blues.length === 0) continue;
    const startElapsed = sim.elapsedTime;
    for (let i = 0; i < 16; i++) {
      if (sim.status !== 'playing') break;
      const pool = sim.buildings.filter((b) => b.owner === 'blue');
      if (pool.length === 0) break;
      const b = pool[Math.floor(rng() * pool.length)];
      const target = CONVERT_TARGETS[Math.floor(rng() * CONVERT_TARGETS.length)];
      try {
        if (!sim.devTransformBuilding(b, target)) {
          issues.push(`${levelId}: transform rejected for blue ${b.id}`);
          break;
        }
        transforms++;
        if (target === 'boss') bossTransforms++;
        for (let k = 0; k < 15; k++) {
          sim.update(DT);
          ai.update(DT);
          if (sim.events.length > 0) sim.events.length = 0;
          stepsRun++;
        }
        const bad = finiteSim(sim);
        if (bad) {
          issues.push(`${levelId}@${i}: ${bad}`);
          break;
        }
      } catch (err) {
        issues.push(`${levelId}@${i}: threw ${err?.stack ?? err}`);
        break;
      }
    }
    if (sim.elapsedTime <= startElapsed) issues.push(`${levelId}: elapsed did not advance`);
  }
  check('stress.clean', issues.length === 0, issues.slice(0, 5).join(' | '));
  check('stress.bossConverted', bossTransforms > 0, `bossTransforms=${bossTransforms}`);
  return { transforms, bossTransforms, stepsRun, issues: issues.length };
}

function proxyWeaponTarget(sim, lab) {
  const foes = sim.buildings.filter((b) => b.owner !== 'blue' && b.type !== 'boss');
  if (foes.length === 0) return null;
  if (lab.labWeapon === 'freeze') {
    const pool = foes.filter((b) => !b.frozen);
    if (pool.length === 0) return null;
    return pool.reduce((best, cur) =>
      cur.n * sim.getEffectiveDefense(cur) > best.n * sim.getEffectiveDefense(best) ? cur : best,
    );
  }
  if (lab.labWeapon === 'infect') {
    const pool = foes.filter((b) => (b.type === 'lab' || b.type === 'barracks') && !b.infected);
    if (pool.length === 0) return null;
    return pool.reduce((best, cur) => (cur.n > best.n ? cur : best));
  }
  return foes.reduce((best, cur) => (cur.n > best.n ? cur : best));
}

function proxyPlayerStep(sim, mode = 0) {
  const fullOnly = mode === 1;
  const neededVs = (src, tgt) => {
    const travel = sim.pathfinder.getDistance(src, tgt) / Math.max(1, sim.getEffectiveSpeed(src));
    const prodGain = tgt.owner === 'neutral' ? 0 : sim.getEffectiveProduction(tgt) * travel;
    return Math.ceil(Math.max(1, tgt.n + Math.floor(prodGain)) * sim.getEffectiveDefense(tgt)) + 2;
  };
  const blues = sim.buildings
    .filter((b) => b.owner === 'blue' && !sim.isBusy(b))
    .sort((a, b) => b.n - a.n);
  const blueHasLab = sim.buildings.some((b) => b.owner === 'blue' && b.type === 'lab');
  for (const b of blues) {
    if (b.type === 'house' && mode === 2 && !blueHasLab) {
      if (b.n >= 10) sim.transformBuilding(b, 'lab');
    } else if (b.type === 'house' && b.n >= 6) {
      sim.transformBuilding(b, 'barracks');
    } else if (sim.canUpgrade(b)) {
      const cost = sim.getUpgradeCost(b.type, b.level + 1);
      if (b.n >= b.capacity * 0.9 || (mode !== 2 && b.n >= cost + 5)) sim.upgradeBuilding(b);
    }
  }
  const producers = () =>
    sim.buildings
      .filter((b) => b.owner === 'blue' && !sim.isBusy(b) && b.type !== 'lab' && b.n >= 5)
      .sort((a, b) => b.n - a.n);
  for (const lab of sim.buildings.filter((b) => b.owner === 'blue' && b.type === 'lab' && b.labState === 'idle' && !sim.isBusy(b))) {
    if (sim.canUpgrade(lab) && (lab.n >= lab.capacity * 0.9 || (mode !== 2 && lab.n >= sim.getUpgradeCost('lab', lab.level + 1) + 5))) continue;
    const weapon = sim.isWeaponAvailable(lab, 'capture') ? 'capture' : 'freeze';
    if (lab.n >= sim.getWeaponSpec(weapon).cost) sim.startLabWeapon(lab, weapon);
  }
  for (const lab of sim.buildings.filter((b) => b.owner === 'blue' && b.type === 'lab' && b.labState === 'loaded')) {
    const tgt = proxyWeaponTarget(sim, lab);
    if (tgt) sim.sendTroops(lab, tgt, 1);
  }
  const own = sim.buildings.filter((b) => b.owner === 'blue');
  for (const b of own) {
    const incoming = sim.units
      .filter((u) => u.targetId === b.id && u.owner !== 'blue')
      .reduce((acc, u) => acc + u.n / sim.getEffectiveDefense(b), 0);
    if (incoming > b.n * 0.7) {
      const src = producers().find((p) => p.id !== b.id && p.n >= 15);
      if (src) sim.sendTroops(src, b, 0.8);
      break;
    }
  }
  const spent = new Set();
  for (const lab of sim.buildings.filter((b) => b.owner === 'blue' && b.type === 'lab' && b.labState !== 'loaded')) {
    if (lab.n >= 50) continue;
    const src = producers().find((p) => !spent.has(p.id) && p.n >= 15);
    if (src && sim.sendTroops(src, lab, 0.5) > 0) spent.add(src.id);
  }
  for (let round = 0; round < 2; round++) {
    const firstSrc = producers().find((p) => !spent.has(p.id));
    if (!firstSrc) break;
    const candidates = sim.buildings
      .filter((b) => b.owner === 'neutral' && b.type !== 'boss')
      .sort(
        (a, b) =>
          neededVs(firstSrc, a) +
          sim.pathfinder.getDistance(firstSrc, a) / 25 -
          (a.type === 'lab' ? 15 : 0) -
          (neededVs(firstSrc, b) + sim.pathfinder.getDistance(firstSrc, b) / 25 - (b.type === 'lab' ? 15 : 0)),
      );
    const tgt = candidates[0];
    if (!tgt) break;
    let cumulative = sim.units
      .filter((u) => u.targetId === tgt.id && u.owner === 'blue')
      .reduce((acc, u) => acc + u.n, 0);
    let sentAny = false;
    const expTotal = producers()
      .filter((q) => !spent.has(q.id))
      .reduce((acc, q) => acc + Math.floor(q.n * (mode === 3 || q.n >= q.capacity * 0.9 ? 1 : 0.8)), 0);
    if (mode === 3 && expTotal + cumulative <= neededVs(firstSrc, tgt) * 1.15) break;
    for (const src of producers()) {
      if (fullOnly && src.n < src.capacity * 0.9) continue;
      if (mode === 3 && src.n < 10) continue;
      if (spent.has(src.id)) continue;
      const needed = neededVs(src, tgt);
      if (cumulative > needed) break;
      const frac = mode === 3 || src.n >= src.capacity * 0.9 ? 1 : 0.8;
      const amt = Math.floor(src.n * frac);
      if ((cumulative + amt > needed || ((mode === 1 || mode === 3) && expTotal + cumulative > needed)) && sim.sendTroops(src, tgt, frac) > 0) {
        spent.add(src.id);
        cumulative += amt;
        sentAny = true;
      }
    }
    if (!sentAny) break;
  }
  const botFoes = sim.buildings.filter((b) => b.owner !== 'blue' && b.owner !== 'neutral' && b.type !== 'boss');
  const bossFoes = sim.buildings.filter((b) => b.owner !== 'blue' && b.owner !== 'neutral' && b.type === 'boss');
  const foesByNeeded = [...botFoes].sort((a, b) => neededVs(producers()[0] ?? a, a) - neededVs(producers()[0] ?? b, b));
  const target = foesByNeeded[0] ?? bossFoes[0] ?? null;
  if (target) {
    let cumulative = sim.units
      .filter((u) => u.targetId === target.id && u.owner === 'blue')
      .reduce((acc, u) => acc + u.n, 0);
    let sentWave = false;
    const offTotal = producers()
      .filter((q) => !spent.has(q.id) && q.n >= 10)
      .reduce((acc, q) => acc + Math.floor(q.n * (mode === 3 || mode === 1 || q.n >= q.capacity * 0.9 ? 1 : 0.8)), 0);
    if (mode === 3) {
      const refSrc = producers()[0] ?? target;
      if (offTotal + cumulative <= neededVs(refSrc, target) * 1.3) cumulative = Number.POSITIVE_INFINITY;
    }
    for (const src of producers()) {
      if (spent.has(src.id)) continue;
      if (fullOnly && src.n < src.capacity * 0.9) continue;
      if (src.n < 10) continue;
      const needed = neededVs(src, target);
      if (cumulative > needed) break;
      const frac = mode === 3 || fullOnly || src.n >= src.capacity * 0.9 ? 1 : 0.8;
      const amt = Math.floor(src.n * frac);
      if ((cumulative + amt > needed || ((mode === 1 || mode === 3) && offTotal + cumulative > needed)) && sim.sendTroops(src, target, frac) > 0) {
        sentWave = true;
        spent.add(src.id);
        cumulative += amt;
      }
    }
    if (!sentWave) {
      const src = producers().find((p) => !spent.has(p.id) && p.n >= p.capacity * 0.9);
      if (src) sim.sendTroops(src, target, 1);
    }
  }
}

function ensureBlueBosses(sim, want = 2) {
  let bosses = sim.buildings.filter((b) => b.owner === 'blue' && b.type === 'boss').length;
  if (bosses >= want) return bosses;
  const eligible = sim.buildings
    .filter((b) => b.owner === 'blue' && b.type !== 'boss')
    .sort((a, b) => {
      const aLab = a.type === 'lab' ? 1 : 0;
      const bLab = b.type === 'lab' ? 1 : 0;
      if (aLab !== bLab) return aLab - bLab;
      return b.n - a.n;
    });
  for (const b of eligible) {
    if (bosses >= want) break;
    if (sim.devTransformBuilding(b, 'boss')) bosses++;
  }
  return bosses;
}

function sampleCampaignLevels(G, seed, count) {
  const rng = mulberry32(seed);
  const ids = G.levels
    .filter((l) => {
      const m = /^l(\d+)$/.exec(l.id);
      return m && Number(m[1]) >= 1 && Number(m[1]) <= 76;
    })
    .map((l) => l.id);
  const picked = [];
  const pool = [...ids];
  while (picked.length < count && pool.length > 0) {
    const idx = Math.floor(rng() * pool.length);
    picked.push(pool[idx]);
    pool.splice(idx, 1);
  }
  return picked;
}

const VICTORY_SAMPLE_SEED = 0xdec0de;
const VICTORY_SAMPLE_SIZE = 10;
const VICTORY_DEADLINE = 300;
const VICTORY_MODES = [0, 1, 2, 3];
const VICTORY_SEEDS = [
  [9101, 9102],
  [999, 1000],
];

function victoryProbe(G) {
  const results = [];
  const sampleIds = sampleCampaignLevels(G, VICTORY_SAMPLE_SEED, VICTORY_SAMPLE_SIZE);
  for (const levelId of sampleIds) {
    const lvl = G.levels.find((l) => l.id === levelId);
    if (!lvl) {
      results.push({ levelId, status: 'missing', detail: 'level missing' });
      continue;
    }
    const blueDefs = lvl.buildings.filter((b) => b.owner === 'blue');
    if (blueDefs.length === 0) {
      results.push({ levelId, status: 'skipped', detail: 'no blue buildings' });
      continue;
    }
    let result = null;
    let lastFailure = null;
    for (const [simSeed, aiSeed] of VICTORY_SEEDS) {
      if (result) break;
      for (const strategy of VICTORY_MODES) {
        if (result) break;
        const { sim } = makeSim(G, levelId, simSeed);
        const ai = new G.AIManager(sim, mulberry32(aiSeed));
        const seeded = ensureBlueBosses(sim, 2);
        const startBosses = sim.buildings.filter((b) => b.owner === 'blue' && b.type === 'boss').length;
        let maxBlueBosses = startBosses;
        let victoryEventSeen = false;
        let error = null;
        const steps = Math.round(VICTORY_DEADLINE / DT);
        try {
          for (let i = 0; i < steps; i++) {
            sim.update(DT);
            if (sim.events.length > 0) {
              if (sim.events.some((e) => e.type === 'victory')) victoryEventSeen = true;
              sim.events.length = 0;
            }
            if (sim.status !== 'playing') break;
            ai.update(DT);
            if (i % 15 === 14) {
              ensureBlueBosses(sim, 2);
              proxyPlayerStep(sim, strategy);
              maxBlueBosses = Math.max(
                maxBlueBosses,
                sim.buildings.filter((b) => b.owner === 'blue' && b.type === 'boss').length,
              );
            }
          }
          const bad = finiteSim(sim);
          if (bad) error = bad;
        } catch (err) {
          error = String(err?.stack ?? err);
        }
        if (error) {
          result = { levelId, status: 'error', strategy, simSeed, detail: error, seeded };
          break;
        }
        if (sim.status === 'victory' && victoryEventSeen && sim.elapsedTime > 0) {
          result = {
            levelId,
            status: 'victory',
            strategy,
            simSeed,
            elapsed: Math.round(sim.elapsedTime * 10) / 10,
            seeded,
            startBosses,
            maxBlueBosses,
            victoryEventSeen,
          };
        } else {
          lastFailure = {
            levelId,
            status: sim.status,
            strategy,
            simSeed,
            elapsed: Math.round(sim.elapsedTime * 10) / 10,
            seeded,
            startBosses,
            maxBlueBosses,
            victoryEventSeen,
          };
        }
      }
    }
    results.push(result ?? lastFailure);
  }
  const bad = results.filter((r) => r.status !== 'victory' && r.status !== 'skipped');
  check('victory.all', bad.length === 0, JSON.stringify(bad));
  const multi = results.filter((r) => r.status === 'victory' && r.maxBlueBosses >= 2);
  check('victory.multiBoss', multi.length > 0, JSON.stringify(results));
  return { results, multiBossVictories: multi.length };
}

async function main() {
  const G = await loadGame();
  const started = Date.now();
  const flags = flagsProbe(G);
  console.log(`flags ok cases=${flags.cases}`);
  const transform = transformProbe(G);
  console.log(`transform ok cases=${transform.cases}`);
  const bulkTransform = bulkTransformProbe(G);
  console.log(`bulk-transform ok cases=${bulkTransform.cases}`);
  const devMenuLayout = devMenuLayoutProbe(G);
  console.log(`dev-menu-layout ok cases=${devMenuLayout.cases}`);
  const stress = stressProbe(G);
  console.log(
    `stress ok transforms=${stress.transforms} bosses=${stress.bossTransforms} steps=${stress.stepsRun} issues=${stress.issues}`,
  );
  const victory = victoryProbe(G);
  for (const r of victory.results) {
    console.log(
      `victory ${r.levelId} status=${r.status}${r.elapsed !== undefined ? ` elapsed=${r.elapsed}` : ''}${r.strategy !== undefined ? ` mode=${r.strategy}` : ''} bosses=${r.startBosses ?? '-'}..${r.maxBlueBosses ?? '-'}${r.detail ? ` detail=${r.detail}` : ''}`,
    );
  }
  console.log(`victory multiBoss=${victory.multiBossVictories}/${victory.results.length} elapsedMs=${Date.now() - started}`);
  if (failures.length > 0) {
    console.log(`FAILURES (${failures.length}):`);
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  console.log(`dev-mode tests passed (${Date.now() - started}ms)`);
}

await main();
