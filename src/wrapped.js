import { ActivityType } from 'discord.js';
import axios from 'axios';
import { db } from './database/database.js';
import { getTitleById } from './store.js';

const TARGET_GUILD_ID = '1294669609349283925';
let isPresenceTrackerStarted = false;

const MONTH_NAMES = [
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'
];

// ==========================================
// LIVE EVENT TRACKERS (non-blocking & safe)
// ==========================================

export async function trackChatMessage(userId, hasBonus = false) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(
        userId,
        { messages_count: 1, bonus_messages: hasBonus ? 1 : 0 },
        { timestamp: now, trackActivity: true, activityWeight: 1 }
      ),
      db.incrementWrappedServer(
        { total_messages: 1 },
        { timestamp: now, trackMonthly: true, activityWeight: 1 }
      )
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackChatMessage:', err.message);
  }
}

export async function trackChatXP(userId, xp) {
  if (!xp || xp <= 0) return;
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { xp_earned_chat: xp }, { timestamp: now, trackActivity: false }),
      db.incrementWrappedServer({ total_xp_earned: xp }, { timestamp: now })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackChatXP:', err.message);
  }
}

export async function trackVoiceMinute(userId, xpAdded = 0) {
  try {
    const now = Date.now();
    const userInc = { voice_minutes: 1 };
    const serverInc = { total_voice_minutes: 1 };
    if (xpAdded > 0) {
      userInc.xp_earned_voice = xpAdded;
      serverInc.total_xp_earned = xpAdded;
    }
    await Promise.all([
      db.incrementWrappedUser(userId, userInc, { timestamp: now, trackActivity: true, activityWeight: 1 }),
      db.incrementWrappedServer(serverInc, { timestamp: now, trackMonthly: true, activityWeight: 1 })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackVoiceMinute:', err.message);
  }
}

export async function trackWeeklyClaim(userId, xp = 100) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { weekly_claims: 1, xp_earned_weekly: xp }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_xp_earned: xp }, { timestamp: now })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackWeeklyClaim:', err.message);
  }
}

export async function trackCodeRedeem(userId, xp = 0) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { codes_redeemed: 1, xp_earned_codes: xp }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_codes_redeemed: 1, total_xp_earned: xp }, { timestamp: now, trackMonthly: true })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackCodeRedeem:', err.message);
  }
}

export async function trackGiveawayJoin(userId) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { giveaways_joined: 1 }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_giveaway_entries: 1 }, { timestamp: now })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackGiveawayJoin:', err.message);
  }
}

export async function trackGiveawayEnd(winnerIds = []) {
  try {
    const now = Date.now();
    await db.incrementWrappedServer({ total_giveaways_ended: 1 }, { timestamp: now, trackMonthly: true });
    for (const wId of winnerIds) {
      await db.incrementWrappedUser(wId, { giveaways_won: 1 }, { timestamp: now, trackActivity: false });
    }
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackGiveawayEnd:', err.message);
  }
}

export async function trackLfgCreated(userId) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { lfg_created: 1 }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_lfg_created: 1 }, { timestamp: now, trackMonthly: true })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackLfgCreated:', err.message);
  }
}

export async function trackLobbyCodeShared(userId) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { lobby_codes_shared: 1 }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_lobby_codes: 1 }, { timestamp: now, trackMonthly: true })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackLobbyCodeShared:', err.message);
  }
}

function extractPlayingGames(presence) {
  const games = new Set();
  if (!presence || !presence.activities) return games;
  for (const act of presence.activities) {
    if (act.type === ActivityType.Playing && act.name) {
      const clean = db.normalizeGameName(act.name);
      if (clean) games.add(clean);
    }
  }
  return games;
}

export function getLiveGuildSnapshot(client, guildId = TARGET_GUILD_ID) {
  const empty = {
    botReady: false,
    totalMembers: 0,
    onlineCount: 0,
    idleCount: 0,
    dndCount: 0,
    activeOnline: 0,
    offlineCount: 0,
    voiceCount: 0,
    playingCount: 0,
    voiceChannels: [],
    liveGames: []
  };

  if (!client || !client.isReady()) return empty;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return empty;

  let onlineCount = 0;
  let idleCount = 0;
  let dndCount = 0;
  const playingUsers = new Set();
  const gameMap = new Map();

  for (const [userId, presence] of guild.presences.cache) {
    const member = guild.members.cache.get(userId);
    if (presence.user?.bot || member?.user?.bot) continue;

    if (presence.status === 'online') onlineCount++;
    else if (presence.status === 'idle') idleCount++;
    else if (presence.status === 'dnd') dndCount++;

    const games = extractPlayingGames(presence);
    if (games.size > 0) {
      playingUsers.add(userId);
      const displayName = member?.displayName || presence.user?.globalName || presence.user?.username || `User ${userId.slice(-4)}`;
      for (const gName of games) {
        if (!gameMap.has(gName)) gameMap.set(gName, []);
        gameMap.get(gName).push({ id: userId, username: displayName });
      }
    }
  }

  const voiceChannels = [];
  let voiceCount = 0;
  for (const channel of guild.channels.cache.values()) {
    if (!channel.isVoiceBased()) continue;
    const humanMembers = channel.members.filter(m => !m.user.bot);
    if (humanMembers.size > 0) {
      voiceCount += humanMembers.size;
      voiceChannels.push({
        id: channel.id,
        name: channel.name,
        isAfk: channel.id === guild.afkChannelId,
        members: humanMembers.map(m => ({
          id: m.id,
          username: m.displayName || m.user.globalName || m.user.username,
          avatarUrl: m.user.displayAvatarURL({ size: 64 })
        }))
      });
    }
  }
  voiceChannels.sort((a, b) => b.members.length - a.members.length);

  const liveGames = Array.from(gameMap.entries())
    .map(([gameName, players]) => ({ gameName, players }))
    .sort((a, b) => b.players.length - a.players.length);

  const activeOnline = onlineCount + idleCount + dndCount;
  const totalMembers = guild.memberCount || guild.members.cache.size;

  return {
    botReady: true,
    totalMembers,
    onlineCount,
    idleCount,
    dndCount,
    activeOnline,
    offlineCount: Math.max(0, totalMembers - activeOnline),
    voiceCount,
    playingCount: playingUsers.size,
    voiceChannels,
    liveGames
  };
}

export function setupPresenceGameTracker(client) {
  if (isPresenceTrackerStarted) return;
  isPresenceTrackerStarted = true;

  // Detect newly started game sessions immediately
  client.on('presenceUpdate', async (oldPresence, newPresence) => {
    try {
      const presence = newPresence || oldPresence;
      if (!presence || presence.guild?.id !== TARGET_GUILD_ID) return;
      if (presence.user?.bot) return;

      const userId = presence.userId;
      if (!userId) return;

      const oldGames = extractPlayingGames(oldPresence);
      const newGames = extractPlayingGames(newPresence);

      for (const gameName of newGames) {
        if (!oldGames.has(gameName)) {
          await db.recordWrappedGamePlay(userId, gameName, { sessions: 1 });
        }
      }
    } catch (err) {
      console.error('[Wrapped] Fehler bei presenceUpdate:', err.message);
    }
  });

  // Track active playtime & online/voice presence every minute
  setInterval(async () => {
    try {
      if (!client.isReady()) return;
      const guild = client.guilds.cache.get(TARGET_GUILD_ID);
      if (!guild) return;

      const now = Date.now();
      const userTicks = new Map();

      for (const [userId, presence] of guild.presences.cache) {
        const member = guild.members.cache.get(userId);
        if (presence.user?.bot || member?.user?.bot) continue;

        const isOnline = presence.status === 'online' || presence.status === 'idle' || presence.status === 'dnd';
        const games = extractPlayingGames(presence);
        for (const gameName of games) {
          await db.recordWrappedGamePlay(userId, gameName, { playMinutes: 1 }, now);
        }

        if (isOnline || games.size > 0) {
          userTicks.set(userId, { userId, isOnline, inVoice: false, isPlaying: games.size > 0 });
        }
      }

      for (const vs of guild.voiceStates.cache.values()) {
        if (!vs.channelId || vs.member?.user?.bot) continue;
        const existing = userTicks.get(vs.id) || { userId: vs.id, isOnline: true, inVoice: false, isPlaying: false };
        existing.inVoice = true;
        existing.isOnline = true;
        userTicks.set(vs.id, existing);
      }

      if (userTicks.size > 0) {
        await db.recordUserPresenceTick(Array.from(userTicks.values()));
      }
    } catch (err) {
      console.error('[Wrapped] Fehler im Presence/Playtime Interval:', err.message);
    }
  }, 60 * 1000);

  // Record initial snapshot shortly after startup, then every 5 minutes
  setTimeout(async () => {
    try {
      const snap = getLiveGuildSnapshot(client, TARGET_GUILD_ID);
      if (snap.botReady) await db.recordStatusSnapshot(snap);
    } catch (e) {}
  }, 5000);

  setInterval(async () => {
    try {
      const snap = getLiveGuildSnapshot(client, TARGET_GUILD_ID);
      if (snap.botReady) await db.recordStatusSnapshot(snap);
    } catch (err) {
      console.error('[StatusBoard] Fehler beim Speichern des Snapshots:', err.message);
    }
  }, 5 * 60 * 1000);

  console.log('[Wrapped & StatusBoard] Live Presence-, Voice- & Game-Tracker gestartet.');
}

export async function trackDynamicVcCreated(userId) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { dynamic_vcs_created: 1 }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_dynamic_vcs: 1 }, { timestamp: now })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackDynamicVcCreated:', err.message);
  }
}

export async function trackTicketOpened(userId) {
  try {
    const now = Date.now();
    await Promise.all([
      db.incrementWrappedUser(userId, { tickets_opened: 1 }, { timestamp: now, trackActivity: true }),
      db.incrementWrappedServer({ total_tickets_opened: 1 }, { timestamp: now })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackTicketOpened:', err.message);
  }
}

export async function trackCommandUsed(userId) {
  try {
    await db.incrementWrappedUser(userId, { commands_used: 1 }, { timestamp: Date.now(), trackActivity: false });
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackCommandUsed:', err.message);
  }
}

export async function trackNewMember() {
  try {
    await db.incrementWrappedServer({ total_new_members: 1 }, { timestamp: Date.now(), trackMonthly: true });
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackNewMember:', err.message);
  }
}

export async function trackTwitchStreamDetected(username, gameName = '') {
  try {
    const now = Date.now();
    await Promise.all([
      db.recordWrappedTwitch(username, { detected: 1, gameName, timestamp: now }),
      db.incrementWrappedServer({ total_streams_detected: 1 }, { timestamp: now, trackMonthly: true })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackTwitchStreamDetected:', err.message);
  }
}

export async function trackTwitchStreamAnnounced(username, gameName = '') {
  try {
    const now = Date.now();
    await Promise.all([
      db.recordWrappedTwitch(username, { announced: 1, gameName, timestamp: now }),
      db.incrementWrappedServer({ total_streams_announced: 1 }, { timestamp: now })
    ]);
  } catch (err) {
    console.error('[Wrapped] Fehler bei trackTwitchStreamAnnounced:', err.message);
  }
}

// ==========================================
// WRAPPED DATA AGGREGATION FOR VIEW
// ==========================================

function safeParseJson(str) {
  try {
    return str ? JSON.parse(str) : {};
  } catch {
    return {};
  }
}

export function formatVoiceDuration(minutes) {
  const mins = Math.max(0, Math.floor(minutes || 0));
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours === 0) return `${rem} Min.`;
  return `${hours} Std. ${rem} Min.`;
}

function getPeakEntry(obj) {
  const entries = Object.entries(obj || {});
  if (entries.length === 0) return null;
  entries.sort((a, b) => b[1] - a[1]);
  return { key: parseInt(entries[0][0], 10), count: entries[0][1] };
}

function determinePersona(stats, totalXp) {
  if (!stats) {
    return { title: 'Neuer Entdecker', emoji: '🧭', desc: 'Deine Reise auf the grid. fängt gerade erst an!' };
  }
  const peakHour = getPeakEntry(safeParseJson(stats.peak_hour_counts));
  if (stats.voice_minutes >= 600) {
    return { title: 'Voice-Stammgast', emoji: '🎙️', desc: 'Du bist praktisch im Talk zuhause!' };
  }
  if (stats.lfg_created >= 3 || stats.lobby_codes_shared >= 3) {
    return { title: 'Squad-Organisator', emoji: '🎮', desc: 'Ohne dich kommt keine Lobby zustande!' };
  }
  if (stats.codes_redeemed >= 3) {
    return { title: 'Code-Jäger', emoji: '🔑', desc: 'Kein Stream-Code entkommt dir!' };
  }
  if (peakHour && (peakHour.key >= 22 || peakHour.key <= 4)) {
    return { title: 'Nachteule', emoji: '🦉', desc: 'Wenn andere schlafen, drehst du erst richtig auf!' };
  }
  if (stats.bonus_messages >= 20) {
    return { title: 'Grid Supporter', emoji: '🧡', desc: 'Du repräsentierst den Server-Tag mit Stolz!' };
  }
  if (totalXp >= 15000) {
    return { title: 'Grid Legende', emoji: '👑', desc: 'Du gehörst zur absoluten Spitze der Community!' };
  }
  if (totalXp >= 3000) {
    return { title: 'Aktiver Stammspieler', emoji: '🔥', desc: 'Immer am Start, wenn in der Community etwas geht!' };
  }
  return { title: 'Grid Mitglied', emoji: '🫵', desc: 'Schön, dass du ein Teil von the grid. bist!' };
}

async function resolveDiscordUsers(client, userIds) {
  const map = new Map();
  for (const id of userIds) {
    let username = `User ${id.slice(-4)}`;
    let avatarUrl = 'https://cdn.discordapp.com/embed/avatars/0.png';
    if (client && client.isReady()) {
      try {
        const user = await client.users.fetch(id);
        if (user) {
          username = user.globalName || user.username;
          avatarUrl = user.displayAvatarURL();
        }
      } catch {}
    }
    map.set(id, { username, avatarUrl });
  }
  return map;
}

function formatSharePct(part, total) {
  if (!total || total <= 0 || !part || part <= 0) return '0,0000 %';
  const pct = Math.min(100, (part / total) * 100);
  return `${pct.toFixed(4).replace('.', ',')} %`;
}

export async function buildWrappedViewData(client, guildId, userId, requestedYear) {
  const isEnabled = await db.isWrappedEnabled();
  const availableYears = await db.getWrappedYears();
  const parsedYear = parseInt(requestedYear, 10);
  const year = availableYears.includes(parsedYear) ? parsedYear : availableYears[0];

  const communityRaw = await db.getCommunityWrapped(year);
  const userRaw = userId ? await db.getUserWrapped(userId, year) : null;

  // Resolve top users & voice users Discord info
  const idsToResolve = new Set([
    ...communityRaw.topUsers.map(u => u.userId),
    ...communityRaw.topVoiceUsers.map(u => u.userId)
  ]);
  const userProfiles = await resolveDiscordUsers(client, Array.from(idsToResolve));

  const topUsers = communityRaw.topUsers.map((u, idx) => ({
    ...u,
    rank: idx + 1,
    ...(userProfiles.get(u.userId) || { username: 'Unbekannt', avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png' })
  }));

  const topVoiceUsers = communityRaw.topVoiceUsers.map((u, idx) => ({
    ...u,
    rank: idx + 1,
    voiceFormatted: formatVoiceDuration(u.voice_minutes),
    ...(userProfiles.get(u.userId) || { username: 'Unbekannt', avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png' })
  }));

  // Monthly activity arrays (1..12)
  const serverMonthlyObj = safeParseJson(communityRaw.serverStats?.monthly_activity);
  const serverMonthly = MONTH_NAMES.map((name, idx) => ({
    month: idx + 1,
    name,
    short: name.slice(0, 3),
    count: serverMonthlyObj[String(idx + 1)] || 0
  }));
  const serverPeakMonth = getPeakEntry(serverMonthlyObj);

  // Merge topGames case-insensitively for clean display (only actually played games)
  const mergedGamesMap = new Map();
  for (const g of communityRaw.topGames) {
    const key = g.gameName.trim().toLowerCase();
    if (!mergedGamesMap.has(key)) {
      mergedGamesMap.set(key, {
        gameName: g.gameName,
        play_minutes: 0,
        sessions_count: 0,
        players_count: 0
      });
    }
    const target = mergedGamesMap.get(key);
    target.play_minutes += g.play_minutes || 0;
    target.sessions_count += g.sessions_count || 0;
    target.players_count = Math.max(target.players_count, g.players_count || 0);
  }
  const topGames = Array.from(mergedGamesMap.values())
    .sort((a, b) => (b.play_minutes - a.play_minutes) || (b.sessions_count - a.sessions_count))
    .slice(0, 8)
    .map(g => ({ ...g, playFormatted: formatVoiceDuration(g.play_minutes) }));

  // Live guild members joined in `year` (if bot ready)
  let membersJoinedInYear = communityRaw.serverStats?.total_new_members || 0;
  if (client && client.isReady()) {
    try {
      const guild = client.guilds.cache.get(guildId);
      if (guild) {
        let count = 0;
        for (const m of guild.members.cache.values()) {
          if (m.joinedTimestamp && db._getBerlinDateParts(m.joinedTimestamp).year === year) {
            count++;
          }
        }
        if (count > membersJoinedInYear) membersJoinedInYear = count;
      }
    } catch {}
  }

  const allServers = await db.getAllServers(true);
  const announcementsConfig = await db.getAnnouncementsConfig();

  let personal = null;
  if (userId) {
    const s = userRaw?.stats;
    const totalXp = s
      ? (s.xp_imported + s.xp_earned_chat + s.xp_earned_voice + s.xp_earned_codes + s.xp_earned_weekly)
      : 0;
    const peakHour = getPeakEntry(safeParseJson(s?.peak_hour_counts));
    const userMonthlyObj = safeParseJson(s?.monthly_activity);
    const userMonthly = MONTH_NAMES.map((name, idx) => ({
      month: idx + 1,
      name,
      short: name.slice(0, 3),
      count: userMonthlyObj[String(idx + 1)] || 0
    }));
    const userPeakMonth = getPeakEntry(userMonthlyObj);
    const persona = determinePersona(s, totalXp);

    // Merge user's played games case-insensitively
    const userGameMap = new Map();
    for (const g of (userRaw?.games || [])) {
      const key = g.gameName.trim().toLowerCase();
      if (!userGameMap.has(key)) {
        userGameMap.set(key, {
          gameName: g.gameName,
          play_minutes: 0,
          sessions_count: 0
        });
      }
      const target = userGameMap.get(key);
      target.play_minutes += g.play_minutes || 0;
      target.sessions_count += g.sessions_count || 0;
    }
    const personalGames = Array.from(userGameMap.values())
      .sort((a, b) => (b.play_minutes - a.play_minutes) || (b.sessions_count - a.sessions_count))
      .map(g => ({ ...g, playFormatted: formatVoiceDuration(g.play_minutes) }));

    const totalPlayMinutes = personalGames.reduce((sum, g) => sum + (g.play_minutes || 0), 0);

    personal = {
      hasData: !!s,
      totalXp,
      messagesCount: s?.messages_count || 0,
      bonusMessages: s?.bonus_messages || 0,
      voiceMinutes: s?.voice_minutes || 0,
      voiceFormatted: formatVoiceDuration(s?.voice_minutes || 0),
      voiceSharePct: formatSharePct(s?.voice_minutes || 0, communityRaw.serverStats?.total_voice_minutes || 0),
      xpSharePct: formatSharePct(totalXp, communityRaw.serverStats?.total_xp_earned || 0),
      messagesSharePct: formatSharePct(s?.messages_count || 0, communityRaw.serverStats?.total_messages || 0),
      onlineMinutes: s?.online_minutes || 0,
      onlineFormatted: formatVoiceDuration(s?.online_minutes || 0),
      totalPlayMinutes,
      totalPlayFormatted: formatVoiceDuration(totalPlayMinutes),
      codesRedeemed: s?.codes_redeemed || 0,
      weeklyClaims: s?.weekly_claims || 0,
      giveawaysJoined: s?.giveaways_joined || 0,
      giveawaysWon: s?.giveaways_won || 0,
      lfgCreated: s?.lfg_created || 0,
      lobbyCodesShared: s?.lobby_codes_shared || 0,
      dynamicVcsCreated: s?.dynamic_vcs_created || 0,
      ticketsOpened: s?.tickets_opened || 0,
      commandsUsed: s?.commands_used || 0,
      blackjackGames: s?.blackjack_games || 0,
      blackjackWins: s?.blackjack_wins || 0,
      blackjackLosses: s?.blackjack_losses || 0,
      blackjackPushes: s?.blackjack_pushes || 0,
      blackjackWagered: s?.blackjack_wagered || 0,
      blackjackNetFrogis: s?.blackjack_net_frogis || 0,
      yearRank: userRaw?.yearRank || null,
      totalRankedUsers: userRaw?.totalRankedUsers || 0,
      peakHour: peakHour ? `${String(peakHour.key).padStart(2, '0')}:00 Uhr` : 'Noch keine Daten',
      peakMonth: userPeakMonth ? MONTH_NAMES[userPeakMonth.key - 1] : 'Noch keine Daten',
      monthly: userMonthly,
      games: personalGames,
      topGame: personalGames[0]?.gameName || null,
      persona
    };
  }

  return {
    isEnabled,
    year,
    availableYears,
    personal,
    community: {
      totalXp: communityRaw.serverStats?.total_xp_earned || 0,
      totalMessages: communityRaw.serverStats?.total_messages || 0,
      totalVoiceMinutes: communityRaw.serverStats?.total_voice_minutes || 0,
      totalVoiceFormatted: formatVoiceDuration(communityRaw.serverStats?.total_voice_minutes || 0),
      totalStreamsDetected: communityRaw.serverStats?.total_streams_detected || 0,
      totalStreamsAnnounced: communityRaw.serverStats?.total_streams_announced || 0,
      totalGiveawaysEnded: communityRaw.serverStats?.total_giveaways_ended || 0,
      totalGiveawayEntries: communityRaw.serverStats?.total_giveaway_entries || 0,
      totalLfgCreated: communityRaw.serverStats?.total_lfg_created || 0,
      totalLobbyCodes: communityRaw.serverStats?.total_lobby_codes || 0,
      totalDynamicVcs: communityRaw.serverStats?.total_dynamic_vcs || 0,
      totalCodesRedeemed: communityRaw.serverStats?.total_codes_redeemed || 0,
      totalTicketsOpened: communityRaw.serverStats?.total_tickets_opened || 0,
      membersJoinedInYear,
      activeUsersCount: communityRaw.activeUsersCount || 0,
      activeGameserverCount: allServers.length,
      trackedStreamersCount: announcementsConfig.twitch?.length || 0,
      peakMonth: serverPeakMonth ? MONTH_NAMES[serverPeakMonth.key - 1] : 'Noch keine Daten',
      peakOnlineUsers: communityRaw.serverStats?.peak_online_users || 0,
      peakVoiceUsers: communityRaw.serverStats?.peak_voice_users || 0,
      totalBlackjackGames: communityRaw.serverStats?.total_blackjack_games || 0,
      totalBlackjackWagered: communityRaw.serverStats?.total_blackjack_wagered || 0,
      monthly: serverMonthly,
      topUsers,
      topVoiceUsers,
      topStreamers: communityRaw.topStreamers,
      topGames
    }
  };
}

export async function buildWrappedShareData(client, userId, requestedYear, botToken = '') {
  const year = parseInt(requestedYear, 10) || db._getBerlinDateParts(Date.now()).year;
  const userRaw = await db.getUserWrapped(userId, year);
  const userProfile = await db.getUserProfile(userId);

  let displayName = `User ${userId.slice(-4)}`;
  let username = displayName;
  let avatarUrl = 'https://cdn.discordapp.com/embed/avatars/0.png';

  if (client && client.isReady()) {
    try {
      const u = await client.users.fetch(userId);
      if (u) {
        displayName = u.globalName || u.username;
        username = u.username;
        avatarUrl = u.displayAvatarURL({ extension: 'png', size: 256 });
      }
    } catch {}
  } else if (botToken) {
    try {
      const res = await axios.get(`https://discord.com/api/users/${userId}`, {
        headers: { Authorization: `Bot ${botToken}` }
      });
      const u = res.data;
      if (u) {
        displayName = u.global_name || u.username;
        username = u.username;
        avatarUrl = u.avatar
          ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=256`
          : 'https://cdn.discordapp.com/embed/avatars/0.png';
      }
    } catch {}
  }

  const s = userRaw?.stats;
  const totalXp = s
    ? (s.xp_imported + s.xp_earned_chat + s.xp_earned_voice + s.xp_earned_codes + s.xp_earned_weekly)
    : 0;
  const persona = determinePersona(s, totalXp);
  const peakHour = getPeakEntry(safeParseJson(s?.peak_hour_counts));
  const userPeakMonth = getPeakEntry(safeParseJson(s?.monthly_activity));

  const userGameMap = new Map();
  for (const g of (userRaw?.games || [])) {
    const key = g.gameName.trim().toLowerCase();
    if (!userGameMap.has(key)) {
      userGameMap.set(key, { gameName: g.gameName, play_minutes: 0, sessions_count: 0 });
    }
    const target = userGameMap.get(key);
    target.play_minutes += g.play_minutes || 0;
    target.sessions_count += g.sessions_count || 0;
  }
  const games = Array.from(userGameMap.values())
    .sort((a, b) => (b.play_minutes - a.play_minutes) || (b.sessions_count - a.sessions_count));
  const totalPlayMinutes = games.reduce((sum, g) => sum + (g.play_minutes || 0), 0);
  const cosmetics = await db.getUserCosmetics(userId);
  const customTitleObj = cosmetics.activeTitle ? getTitleById(cosmetics.activeTitle) : null;

  return {
    userId,
    year,
    displayName,
    username,
    avatarUrl,
    customTitle: customTitleObj ? `${customTitleObj.emoji} ${customTitleObj.label}` : null,
    customAccent: cosmetics.activeAccent || null,
    level: userProfile?.level || 0,
    totalXp,
    yearRank: userRaw?.yearRank || null,
    totalRankedUsers: userRaw?.totalRankedUsers || 0,
    voiceFormatted: formatVoiceDuration(s?.voice_minutes || 0),
    messagesCount: s?.messages_count || 0,
    totalPlayFormatted: formatVoiceDuration(totalPlayMinutes),
    topGame: games[0]?.gameName || null,
    topGameFormatted: games[0] ? formatVoiceDuration(games[0].play_minutes) : null,
    peakMonth: userPeakMonth ? MONTH_NAMES[userPeakMonth.key - 1] : null,
    peakHour: peakHour ? `${String(peakHour.key).padStart(2, '0')}:00 Uhr` : null,
    persona
  };
}
