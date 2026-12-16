import { db } from './database/database.js';

export const WEEKLY_QUESTS = [
  { id: 'quest_messages', title: '20 Nachrichten schreiben', target: 20, reward: 50, icon: 'fa-comment' },
  { id: 'quest_voice', title: '30 Minuten im Voice', target: 30, reward: 75, icon: 'fa-headphones' },
  { id: 'quest_blackjack', title: '3 Runden Blackjack spielen', target: 3, reward: 100, icon: 'fa-dice' }
];

export const ACHIEVEMENTS = [
  { id: 'first_giveaway', title: 'Erstes Giveaway', desc: 'An mindestens 1 Giveaway teilgenommen.', icon: 'fa-gift' },
  { id: 'voice_100h', title: '100 Stunden Voice', desc: 'Insgesamt 100 Stunden im Voice verbracht.', icon: 'fa-headphones' },
  { id: 'blackjack_natural', title: 'Blackjack-Natural', desc: 'Ein echtes 21er-Blackjack auf der Starthand geholt.', icon: 'fa-spade' },
  { id: 'level_4', title: 'Grid-Legende', desc: 'Grid Level 4 erreicht.', icon: 'fa-layer-group' },
  { id: 'first_store_buy', title: 'Erster Einkauf', desc: 'Etwas im Frogi Store gekauft.', icon: 'fa-bag-shopping' },
  { id: 'quest_hunter', title: 'Quest-Jäger', desc: '5 wöchentliche Quests abgeschlossen.', icon: 'fa-list-check' },
  { id: 'generous_frog', title: 'Spendabel', desc: 'Frogis per /gift verschenkt.', icon: 'fa-hand-holding-heart' },
  { id: 'weekly_streak_4', title: 'Stammgast', desc: '4 Wochen am Stück /weekly abgeholt.', icon: 'fa-fire' }
];

export async function getUserWeeklyQuests(userId) {
  const { weekKey, map } = await db.getWeeklyQuestProgress(userId);
  const quests = WEEKLY_QUESTS.map(q => {
    const state = map[q.id] || { progress: 0, claimed: false };
    const progress = Math.min(q.target, state.progress);
    return {
      ...q,
      progress,
      claimed: state.claimed,
      completed: progress >= q.target,
      percent: Math.min(100, Math.round((progress / q.target) * 100))
    };
  });
  return { weekKey, quests };
}

export async function claimUserWeeklyQuest(userId, questId) {
  const q = WEEKLY_QUESTS.find(item => item.id === questId);
  if (!q) return { ok: false, error: 'Quest nicht gefunden.' };
  return db.claimWeeklyQuest(userId, q.id, q.target, q.reward);
}

export async function syncAndGetUserAchievements(userId) {
  const dbConn = await db.dbPromise;
  const existing = await db.getUserAchievements(userId);
  const unlockedSet = new Set(existing.map(a => a.achievementId));

  const [userRow, voiceRow, giveawayRow, storeRow, giftRow, questRow] = await Promise.all([
    dbConn.get('SELECT level, COALESCE(weekly_streak, 0) as weekly_streak FROM users WHERE id = ?', [userId]),
    dbConn.get('SELECT COALESCE(SUM(voice_minutes), 0) as mins FROM wrapped_user_yearly WHERE userId = ?', [userId]),
    dbConn.get('SELECT COUNT(*) as c FROM giveaway_entries WHERE userId = ?', [userId]),
    dbConn.get('SELECT COUNT(*) as c FROM store_purchases WHERE userId = ?', [userId]),
    dbConn.get('SELECT COUNT(*) as c FROM frogi_gifts WHERE senderId = ?', [userId]),
    dbConn.get('SELECT COUNT(*) as c FROM user_weekly_quests WHERE userId = ? AND claimed = 1', [userId])
  ]);

  const checks = [
    ['first_giveaway', (giveawayRow?.c || 0) >= 1],
    ['voice_100h', (voiceRow?.mins || 0) >= 6000],
    ['level_4', (userRow?.level || 0) >= 4],
    ['first_store_buy', (storeRow?.c || 0) >= 1],
    ['quest_hunter', (questRow?.c || 0) >= 5],
    ['generous_frog', (giftRow?.c || 0) >= 1],
    ['weekly_streak_4', (userRow?.weekly_streak || 0) >= 4]
  ];

  for (const [id, met] of checks) {
    if (met && !unlockedSet.has(id)) {
      await db.unlockAchievement(userId, id);
      unlockedSet.add(id);
    }
  }

  const finalRows = await db.getUserAchievements(userId);
  const finalMap = new Map(finalRows.map(r => [r.achievementId, r.unlocked_at]));

  return ACHIEVEMENTS.map(a => ({
    ...a,
    unlocked: finalMap.has(a.id),
    unlockedAt: finalMap.get(a.id) || null
  }));
}
