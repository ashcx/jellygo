import type { LifetimeStats, LevelStats } from './types';

export type AchievementKind = 'cumulative' | 'perLevel' | 'campaign';

export interface AchievementDef {
  id: string;
  kind: AchievementKind;
  field?: keyof LifetimeStats;
  threshold?: number;
  campaignLevel?: string;
  hatId?: string;
  requirement: string;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'Student', kind: 'campaign', campaignLevel: 'l10', hatId: 'student', requirement: 'Beat Level 10' },
  { id: 'King', kind: 'campaign', campaignLevel: 'l45', hatId: 'king', requirement: 'Beat Level 45' },
  { id: 'Hero', kind: 'campaign', campaignLevel: 'l75', requirement: 'Beat Level 75' },
  { id: 'Builder', kind: 'cumulative', field: 'created_barracks', threshold: 30, hatId: 'america', requirement: 'Create 30 barracks' },
  { id: 'Defender', kind: 'cumulative', field: 'created_forts', threshold: 5, hatId: 'helmet', requirement: 'Create 5 forts' },
  { id: 'Scientist', kind: 'cumulative', field: 'created_labs', threshold: 10, hatId: 'wizard', requirement: 'Create 10 labs' },
  { id: 'Factory', kind: 'perLevel', field: 'maxed_barracks', threshold: 5, requirement: 'Max out 5 barracks in one level' },
  { id: 'Stronghold', kind: 'perLevel', field: 'maxed_forts', threshold: 3, requirement: 'Max out 3 forts in one level' },
  { id: 'Mass destruction', kind: 'perLevel', field: 'maxed_labs', threshold: 2, requirement: 'Max out 2 labs in one level' },
  { id: 'Marksman', kind: 'cumulative', field: 'jellies_killed_fort', threshold: 1000, hatId: 'headband', requirement: 'Kill 1,000 enemy jellies with forts' },
  { id: 'Capturer', kind: 'cumulative', field: 'lab_captures', threshold: 20, hatId: 'pirate', requirement: 'Capture 20 buildings with labs' },
  { id: 'Ice age', kind: 'cumulative', field: 'lab_freezes', threshold: 10, requirement: 'Freeze 10 times with labs' },
  { id: 'Pandemic', kind: 'cumulative', field: 'lab_infects', threshold: 15, requirement: 'Infect 15 times with labs' },
  { id: 'Warrior', kind: 'cumulative', field: 'captured_total', threshold: 300, hatId: 'viking', requirement: 'Capture 300 buildings' },
  { id: 'Commander', kind: 'cumulative', field: 'jellies_produced', threshold: 30000, hatId: 'comrad', requirement: 'Produce 30,000 jellies' },
  { id: 'Architect', kind: 'cumulative', field: 'upgrades_cost', threshold: 5000, hatId: 'gentleman', requirement: 'Spend 5,000 jellies on upgrades' },
  { id: 'Conqueror', kind: 'cumulative', field: 'captured_neutral', threshold: 70, hatId: 'napoleon', requirement: 'Capture 70 neutral buildings' },
  { id: 'Lucky', kind: 'cumulative', field: 'bonuses', threshold: 3, hatId: 'cowboy', requirement: 'Activate 3 bonuses' },
];

export const HAT_ACHIEVEMENT: Record<string, string> = {
  student: 'Student',
  headband: 'Marksman',
  gentleman: 'Architect',
  viking: 'Warrior',
  comrad: 'Commander',
  pirate: 'Capturer',
  king: 'King',
  napoleon: 'Conqueror',
  america: 'Builder',
  wizard: 'Scientist',
  cowboy: 'Lucky',
  helmet: 'Defender',
};

export const STANDARD_HATS: string[] = ['horns', 'angel', 'emo', 'fbi'];

export function achievementById(id: string): AchievementDef | undefined {
  return ACHIEVEMENTS.find((a) => a.id === id);
}

export function hatForAchievement(id: string): string | undefined {
  return achievementById(id)?.hatId;
}

export function campaignAchievementFor(levelId: string): string | null {
  if (levelId === 'l10') return 'Student';
  if (levelId === 'l45') return 'King';
  if (levelId === 'l75') return 'Hero';
  return null;
}

export function endingForVictory(levelId: string, unlockedBefore: readonly string[]): boolean {
  if (levelId !== 'l45' && levelId !== 'l75') return false;
  const campaign = campaignAchievementFor(levelId);
  return campaign !== null && !unlockedBefore.includes(campaign);
}

export interface AchievementEvalInput {
  lifetime: LifetimeStats;
  levelStats: LevelStats;
  unlocked: readonly string[];
  campaignLevelId?: string | null;
}

export function evaluateUnlocks(input: AchievementEvalInput): string[] {
  const unlocked = new Set(input.unlocked);
  const fresh: string[] = [];
  for (const def of ACHIEVEMENTS) {
    if (unlocked.has(def.id)) continue;
    let earned = false;
    if (def.kind === 'cumulative' && def.field && def.threshold !== undefined) {
      earned = input.lifetime[def.field] >= def.threshold;
    } else if (def.kind === 'perLevel' && def.field && def.threshold !== undefined) {
      earned = input.levelStats[def.field as keyof LevelStats] >= def.threshold;
    } else if (def.kind === 'campaign') {
      earned = input.campaignLevelId === def.campaignLevel;
    }
    if (earned) fresh.push(def.id);
  }
  return fresh;
}
