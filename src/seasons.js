import { db } from './database/database.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const EASTER_EGG_IDS = ['egg_1', 'egg_2', 'egg_3', 'egg_4', 'egg_5'];

export const ADVENT_DOORS = [
  { day: 1, type: 'frogis', amount: 100, label: '+100 Frogis', icon: 'fa-frog' },
  { day: 2, type: 'xp_boost', durationMs: DAY_MS, label: '2x XP-Boost (24h)', icon: 'fa-angles-up' },
  { day: 3, type: 'frogis', amount: 150, label: '+150 Frogis', icon: 'fa-frog' },
  { day: 4, type: 'leaderboard_hl', durationMs: 7 * DAY_MS, label: 'Leaderboard-Highlight (7 Tage)', icon: 'fa-crown' },
  { day: 5, type: 'frogis', amount: 120, label: '+120 Frogis', icon: 'fa-frog' },
  { day: 6, type: 'frogis', amount: 250, label: 'Nikolaus-Bonus: +250 Frogis', icon: 'fa-gift' },
  { day: 7, type: 'vc_boost', durationMs: 7 * DAY_MS, label: 'VC-Bitrate & Preset (7 Tage)', icon: 'fa-headphones' },
  { day: 8, type: 'xp_boost', durationMs: DAY_MS, label: '2x XP-Boost (24h)', icon: 'fa-angles-up' },
  { day: 9, type: 'frogis', amount: 150, label: '+150 Frogis', icon: 'fa-frog' },
  { day: 10, type: 'stream_hl', durationMs: 7 * DAY_MS, label: 'Stream-Highlight (7 Tage)', icon: 'fa-tower-broadcast' },
  { day: 11, type: 'frogis', amount: 180, label: '+180 Frogis', icon: 'fa-frog' },
  { day: 12, type: 'xp_boost', durationMs: 2 * DAY_MS, label: '2x XP-Boost (48h)', icon: 'fa-angles-up' },
  { day: 13, type: 'frogis', amount: 200, label: '+200 Frogis', icon: 'fa-frog' },
  { day: 14, type: 'leaderboard_hl', durationMs: 14 * DAY_MS, label: 'Leaderboard-Highlight (14 Tage)', icon: 'fa-crown' },
  { day: 15, type: 'frogis', amount: 200, label: '+200 Frogis', icon: 'fa-frog' },
  { day: 16, type: 'vc_boost', durationMs: 14 * DAY_MS, label: 'VC-Bitrate & Preset (14 Tage)', icon: 'fa-headphones' },
  { day: 17, type: 'frogis', amount: 220, label: '+220 Frogis', icon: 'fa-frog' },
  { day: 18, type: 'xp_boost', durationMs: 2 * DAY_MS, label: '2x XP-Boost (48h)', icon: 'fa-angles-up' },
  { day: 19, type: 'frogis', amount: 250, label: '+250 Frogis', icon: 'fa-frog' },
  { day: 20, type: 'stream_hl', durationMs: 14 * DAY_MS, label: 'Stream-Highlight (14 Tage)', icon: 'fa-tower-broadcast' },
  { day: 21, type: 'frogis', amount: 300, label: '+300 Frogis', icon: 'fa-frog' },
  { day: 22, type: 'xp_boost', durationMs: 2 * DAY_MS, label: '2x XP-Boost (48h)', icon: 'fa-angles-up' },
  { day: 23, type: 'frogis', amount: 350, label: '+350 Frogis', icon: 'fa-frog' },
  { day: 24, type: 'grand_finale', amount: 500, durationMs: 2 * DAY_MS, label: '+500 Frogis & 2x XP-Boost (48h)', icon: 'fa-tree' }
];

export function getActiveAdventDay(config, isAdmin = false) {
  if (isAdmin && config.adventTestDay >= 1 && config.adventTestDay <= 24) {
    return config.adventTestDay;
  }
  const parts = db._getBerlinDateParts(Date.now());
  if (parts.month === 12 && parts.day >= 1 && parts.day <= 24) {
    return parts.day;
  }
  return 0;
}

export async function openAdventDoor(userId, rawDay, isAdmin = false) {
  const day = parseInt(rawDay, 10);
  if (!Number.isInteger(day) || day < 1 || day > 24) {
    return { ok: false, error: 'Ungültiges Türchen.' };
  }

  const config = await db.getSeasonConfig();
  if (!config.adventEnabled && !isAdmin) {
    return { ok: false, error: 'Der Adventskalender ist aktuell nicht freigeschaltet.' };
  }

  const activeDay = getActiveAdventDay(config, isAdmin);
  if (activeDay !== day) {
    return {
      ok: false,
      error: activeDay === 0
        ? 'Türchen können nur vom 1. bis 24. Dezember am jeweiligen Tag geöffnet werden.'
        : `Heute ist Tag ${activeDay} – du kannst nur das Türchen für den heutigen Tag öffnen.`
    };
  }

  const reward = ADVENT_DOORS.find(d => d.day === day);
  if (!reward) return { ok: false, error: 'Türchen nicht gefunden.' };

  const inserted = await db.tryInsertAdventClaim(userId, config.year, day, reward.label);
  if (!inserted) {
    return { ok: false, error: `Du hast Türchen #${day} bereits geöffnet!` };
  }

  let newFrogis = null;
  if (reward.type === 'frogis') {
    const res = await db.adjustUserFrogisAtomic(userId, reward.amount);
    newFrogis = res.frogis;
  } else if (reward.type === 'xp_boost') {
    await db.activateXpBoost(userId, reward.durationMs);
  } else if (reward.type === 'leaderboard_hl') {
    await db.activateLeaderboardHighlight(userId, reward.durationMs);
  } else if (reward.type === 'vc_boost') {
    await db.activateTimedPerk(userId, 'vc_boost_expires_at', reward.durationMs);
  } else if (reward.type === 'stream_hl') {
    await db.activateTimedPerk(userId, 'stream_highlight_expires_at', reward.durationMs);
  } else if (reward.type === 'grand_finale') {
    const res = await db.adjustUserFrogisAtomic(userId, reward.amount);
    newFrogis = res.frogis;
    await db.activateXpBoost(userId, reward.durationMs);
  }

  if (newFrogis === null) {
    const profile = await db.getUserProfile(userId);
    newFrogis = profile?.frogis || 0;
  }

  return { ok: true, day, reward, frogis: newFrogis };
}
