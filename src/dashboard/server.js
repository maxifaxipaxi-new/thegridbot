import express from 'express';
import session from 'express-session';
import axios from 'axios';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { db } from '../database/database.js';
import { deleteTicketChannel, createSupportPanel } from '../tickets.js';
import { createLobbyPanel, getOrCreateLobbyThread } from '../lobby-system.js';
import { updateUserXPFromDashboard, checkGridBoost, getRequiredXP, LEVEL_THRESHOLDS, LEVEL_ROLES, checkLevelUp } from '../leveling.js';
import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import multer from 'multer';
import { startRadio, stopRadio } from '../radio.js';
import { checkServerStatus, getExpirationInfo } from '../server-ping.js';
import { buildWrappedViewData, buildWrappedShareData, getLiveGuildSnapshot, formatVoiceDuration, trackWeeklyClaim } from '../wrapped.js';
import { startBlackjackGame, playBlackjackAction, getActiveBlackjackGame } from '../play.js';
import { getStoreRotation, getTitleById, purchaseStoreItem, getAllRedeemableStoreItems, redeemCodeForStore, STORE_TITLES, STORE_ACCENTS, STORE_CARD_THEMES, STORE_CORE_ITEMS } from '../store.js';
import { ADVENT_DOORS, EASTER_EGG_IDS, getActiveAdventDay, openAdventDoor } from '../seasons.js';
import { getUserWeeklyQuests, claimUserWeeklyQuest, syncAndGetUserAchievements } from '../progression.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dbPath = path.join(__dirname, '..', 'database', 'db.sqlite');

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, path.join(__dirname, '..', 'database'));
  },
  filename: function (req, file, cb) {
    cb(null, 'db.sqlite'); // Overwrite db.sqlite
  }
});
const upload = multer({ storage: storage });

export function startDashboard(client) {
  const app = express();
  const PORT = process.env.DASHBOARD_PORT || 3000;

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use('/public', express.static(path.join(__dirname, 'public')));

  app.use(session({
    secret: process.env.SESSION_SECRET || 'fallback_secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24 // 1 day
    }
  }));

  const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
  const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
  const REDIRECT_URI = process.env.OAUTH_CALLBACK_URL;
  const OWNER_ID = process.env.OWNER_ID;
  const BOT_TOKEN = process.env.DISCORD_TOKEN;
  const TEAM_ROLE_ID = process.env.TEAM_ROLE_ID; // The role ID that is allowed to view
  const GUILD_ID = '1294669609349283925';

  app.use(async (req, res, next) => {
    res.locals.userAccent = '#f97316';
    res.locals.seasonConfig = { year: 2027, adventEnabled: false, adventTestDay: 0, newyearEnabled: false, easterEnabled: false, recapEnabled: false };
    res.locals.claimedEggs = [];
    try {
      const cfg = await db.getSeasonConfig();
      res.locals.seasonConfig = cfg;
      if (req.session?.user?.id) {
        const cos = await db.getUserCosmetics(req.session.user.id);
        if (cos?.activeAccent) res.locals.userAccent = cos.activeAccent;
        if (cfg.easterEnabled) {
          res.locals.claimedEggs = await db.getUserEasterClaims(req.session.user.id, cfg.year);
        }
      }
    } catch {}
    next();
  });

  const checkUser = (req, res, next) => {
    if (req.session.user) {
      return next();
    }
    res.redirect('/');
  };

  const checkAuth = (req, res, next) => {
    if (req.session.user && (req.session.user.isOwner || req.session.user.isTeam || req.session.user.isAdmin)) {
      return next();
    }
    if (req.session.user) {
      return res.redirect('/error');
    }
    res.redirect('/');
  };

  const checkOwner = (req, res, next) => {
    if (req.session.user && req.session.user.isOwner) {
      return next();
    }
    res.redirect('/error');
  };

  const checkAdmin = (req, res, next) => {
    if (req.session.user && (req.session.user.isOwner || req.session.user.isAdmin)) {
      return next();
    }
    res.redirect('/error');
  };

  app.get('/', (req, res) => {
    if (req.session.user) {
      return res.redirect('/dashboard');
    }
    res.render('index', {
      clientId: CLIENT_ID,
      redirectUri: encodeURIComponent(REDIRECT_URI),
      deleted: req.query.deleted === '1',
      error: req.query.error || null
    });
  });

  app.get('/leaderboard', async (req, res) => {
    try {
      const allUsers = await db.getAllUsers();
      const sortedUsers = Object.entries(allUsers)
        .sort((a, b) => b[1].xp - a[1].xp)
        .slice(0, 10);

      const highlights = await db.getActiveLeaderboardHighlights();

      // Try to fetch usernames and avatars from client cache
      const leaderboardData = [];
      for (const [userId, userData] of sortedUsers) {
        let username = 'Unbekannt';
        let avatarUrl = 'https://cdn.discordapp.com/embed/avatars/0.png';

        if (client.isReady()) {
          try {
            const user = await client.users.fetch(userId);
            if (user) {
              username = user.username;
              avatarUrl = user.displayAvatarURL();
            }
          } catch (e) {
            // Ignore error if user is not found
          }
        }
        
        leaderboardData.push({
          id: userId,
          username,
          avatarUrl,
          xp: userData.xp,
          level: userData.level || 0,
          highlighted: highlights.has(userId)
        });
      }

      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user && (req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam));
      res.render('leaderboard', {
        leaderboard: leaderboardData,
        user: req.session.user || null,
        wrappedEnabled,
        canAccessAdmin
      });
    } catch (err) {
      console.error('Fehler beim Laden des Leaderboards:', err);
      res.status(500).send('Interner Serverfehler beim Laden des Leaderboards.');
    }
  });

  // --- Public Gameserver Page (No login required) ---
  app.get('/server', async (req, res) => {
    try {
      const servers = await db.getAllServers(true);
      const enrichedServers = await Promise.all(
        servers.map(async (s) => {
          const status = await checkServerStatus(s);
          if (s.id) {
            await db.recordServerStatus(s.id, status.online, status.latency);
          }
          const expiration = getExpirationInfo(s.expires_at);
          const uptimeHistory = await db.getServerUptimeHistory(s.id, 24);
          return { ...s, status, expiration, uptimeHistory };
        })
      );
      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user && (req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam));
      res.render('servers_public', {
        servers: enrichedServers,
        user: req.session.user || null,
        wrappedEnabled,
        canAccessAdmin
      });
    } catch (err) {
      console.error('Fehler beim Laden der Gameserver-Seite:', err);
      res.status(500).send('Interner Serverfehler beim Laden der Gameserver-Übersicht.');
    }
  });

  app.get('/servers', (req, res) => {
    res.redirect('/server');
  });

  // API to fetch or force-refresh single server status
  app.get('/api/server-status/:id', async (req, res) => {
    try {
      const id = req.params.id;
      const server = await db.getServer(id);
      if (!server) return res.status(404).json({ error: 'Server nicht gefunden' });
      const forceRefresh = req.query.refresh === '1';
      const status = await checkServerStatus(server, forceRefresh);
      if (server.id) {
        await db.recordServerStatus(server.id, status.online, status.latency);
      }
      const uptimeHistory = await db.getServerUptimeHistory(server.id, 24);
      res.json({ ...status, uptimeHistory });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Background interval: Keep uptime history updated every 5 minutes
  setInterval(async () => {
    try {
      const activeServers = await db.getAllServers(true);
      for (const s of activeServers) {
        const res = await checkServerStatus(s, true);
        if (s.id) {
          await db.recordServerStatus(s.id, res.online, res.latency);
        }
      }
    } catch (e) {}
  }, 5 * 60 * 1000);

  app.get('/auth/discord', (req, res) => {
    const url = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=identify`;
    res.redirect(url);
  });

  app.get('/auth/discord/callback', async (req, res) => {
    const code = req.query.code;
    if (!code) {
      return res.redirect('/?error=NoCodeProvided');
    }

    try {
      // Token Exchange
      const params = new URLSearchParams();
      params.append('client_id', CLIENT_ID);
      params.append('client_secret', CLIENT_SECRET);
      params.append('grant_type', 'authorization_code');
      params.append('code', code);
      params.append('redirect_uri', REDIRECT_URI);

      const tokenResponse = await axios.post('https://discord.com/api/oauth2/token', params.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      });

      const accessToken = tokenResponse.data.access_token;

      // Get user info
      const userResponse = await axios.get('https://discord.com/api/users/@me', {
        headers: { authorization: `Bearer ${accessToken}` }
      });
      const userData = userResponse.data;

      // Verify guild membership, join date, role and permissions in the specific guild using Bot API
      const ADMIN_ROLE_ID = '1524788496345075762';
      let isTeam = false;
      let isOwner = (userData.id === OWNER_ID);
      let isAdmin = isOwner;
      let inGuild = false;
      let joinedAt = null;

      try {
        const guildMemberResponse = await axios.get(`https://discord.com/api/guilds/${GUILD_ID}/members/${userData.id}`, {
          headers: { Authorization: `Bot ${BOT_TOKEN}` }
        });
        inGuild = true;
        joinedAt = guildMemberResponse.data.joined_at || null;
        const roles = guildMemberResponse.data.roles || [];
        if (TEAM_ROLE_ID && roles.includes(TEAM_ROLE_ID)) {
          isTeam = true;
        }
        if (roles.includes(ADMIN_ROLE_ID)) {
          isAdmin = true;
        }
      } catch (err) {
        console.error('Error fetching guild member (User might not be in the server or Bot lacks permissions):', err.response?.status);
      }

      if (client.isReady()) {
        try {
          const guild = client.guilds.cache.get(GUILD_ID);
          if (guild) {
            const member = await guild.members.fetch(userData.id).catch(() => null);
            if (member) {
              inGuild = true;
              if (!joinedAt && member.joinedAt) {
                joinedAt = member.joinedAt.toISOString();
              }
              if (member.roles.cache.has(ADMIN_ROLE_ID)) {
                isAdmin = true;
              }
              if (TEAM_ROLE_ID && member.roles.cache.has(TEAM_ROLE_ID)) {
                isTeam = true;
              }
            }
          }
        } catch (e) {}
      }

      // Allow login for all Discord users (User Dashboard is open to everyone; Admins get extra button)
      userData.isOwner = isOwner;
      userData.isTeam = isTeam;
      userData.isAdmin = isAdmin;
      userData.inGuild = inGuild;
      userData.joinedAt = joinedAt;
      req.session.user = userData;
      res.redirect('/dashboard');
    } catch (error) {
      console.error('Error during Discord OAuth callback:', error.response?.data || error.message);
      res.redirect('/?error=OAuthFailed');
    }
  });

  // ==========================================
  // USER DASHBOARD (For all logged-in users at /dashboard)
  // ==========================================

  app.get('/me', checkUser, (req, res) => res.redirect('/dashboard'));
  app.get('/user', checkUser, (req, res) => res.redirect('/dashboard'));

  app.get('/dashboard', checkUser, async (req, res) => {
    try {
      const sessionUser = req.session.user;
      const userId = sessionUser.id;

      let inGuild = Boolean(sessionUser.inGuild);
      let joinedAt = sessionUser.joinedAt || null;
      let hasBonus = false;

      if (client.isReady()) {
        try {
          const guild = client.guilds.cache.get(GUILD_ID);
          if (guild) {
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member) {
              inGuild = true;
              if (member.joinedAt) {
                joinedAt = member.joinedAt.toISOString();
                sessionUser.joinedAt = joinedAt;
              }
              sessionUser.inGuild = true;
            }
          }
          hasBonus = await checkGridBoost(client, userId);
        } catch (e) {}
      } else if (!joinedAt) {
        try {
          const guildMemberResponse = await axios.get(`https://discord.com/api/guilds/${GUILD_ID}/members/${userId}`, {
            headers: { Authorization: `Bot ${BOT_TOKEN}` }
          });
          inGuild = true;
          joinedAt = guildMemberResponse.data.joined_at || null;
        } catch (e) {}
      }

      const userProfile = await db.getUserProfile(userId);
      if (!client.isReady() && userProfile) {
        hasBonus = userProfile.hasBonus === 1;
      }

      const xp = userProfile?.xp || 0;
      const frogis = userProfile?.frogis || 0;
      const level = userProfile?.level || 0;
      const nextXp = getRequiredXP(level);
      const prevXp = level > 0 ? (LEVEL_THRESHOLDS[level] || 0) : 0;

      let progressPercent = 0;
      let xpRemaining = 0;
      if (nextXp === 'MAX') {
        progressPercent = 100;
      } else {
        const xpInLevel = Math.max(0, xp - prevXp);
        const xpNeeded = Math.max(1, nextXp - prevXp);
        progressPercent = Math.min(100, Math.round((xpInLevel / xpNeeded) * 100));
        xpRemaining = Math.max(0, nextXp - xp);
      }

      const allUsers = await db.getAllUsers();
      const sortedUsers = Object.entries(allUsers).sort((a, b) => b[1].xp - a[1].xp);
      const rankIndex = sortedUsers.findIndex(u => u[0] === userId);
      const rank = rankIndex !== -1 ? rankIndex + 1 : null;

      const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
      const lastWeekly = userProfile?.lastWeeklyTimestamp || 0;
      const weeklyDiff = Date.now() - lastWeekly;
      const weeklyClaimable = weeklyDiff >= sevenDaysMs;
      let weeklyNextText = 'Jetzt abholbar!';
      if (!weeklyClaimable) {
        const left = sevenDaysMs - weeklyDiff;
        const d = Math.floor(left / (1000 * 60 * 60 * 24));
        const h = Math.floor((left % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const m = Math.max(1, Math.ceil((left % (1000 * 60 * 60)) / (1000 * 60)));
        weeklyNextText = (d === 0 && h === 0)
          ? `Wieder verfügbar in ${m} Min.`
          : `Wieder verfügbar in ${d}T ${h}Std`;
      }

      const alerts = await db.getUserAlerts(userId);
      const dataSummary = await db.getUserDataSummary(userId);
      const rawHistory = await db.getUserXpHistory(userId, 30);
      const xpHistory = [];
      if (rawHistory.length === 0) {
        xpHistory.push({
          dateKey: db._getBerlinDateKey(Date.now()),
          label: 'Heute',
          xp,
          frogis,
          deltaXp: 0,
          deltaFrogis: 0
        });
      } else {
        let runXp = xp;
        let runFrogis = frogis;
        for (let i = rawHistory.length - 1; i >= 0; i--) {
          const entry = rawHistory[i];
          xpHistory.unshift({
            dateKey: entry.dateKey,
            label: entry.label,
            xp: runXp,
            frogis: runFrogis,
            deltaXp: entry.xp,
            deltaFrogis: entry.frogis
          });
          runXp = Math.max(0, runXp - entry.xp);
          runFrogis = Math.max(0, runFrogis - entry.frogis);
        }
        if (xpHistory.length === 1) {
          xpHistory.unshift({
            dateKey: 'start',
            label: 'Start',
            xp: runXp,
            frogis: runFrogis,
            deltaXp: 0,
            deltaFrogis: 0
          });
        }
      }
      const wrappedEnabled = await db.isWrappedEnabled();
      const wrappedData = wrappedEnabled ? await buildWrappedViewData(client, GUILD_ID, userId) : null;
      const cosmetics = await db.getUserCosmetics(userId);
      const activeTitleObj = cosmetics.activeTitle ? getTitleById(cosmetics.activeTitle) : null;
      const newYearClaimed = res.locals.seasonConfig?.newyearEnabled
        ? await db.hasClaimedNewYear(userId, res.locals.seasonConfig.year)
        : false;
      const weeklyQuests = await getUserWeeklyQuests(userId);
      const achievements = await syncAndGetUserAchievements(userId);

      // Compute join duration
      let joinedFormatted = null;
      let memberSinceDays = null;
      if (joinedAt) {
        const joinDate = new Date(joinedAt);
        if (!isNaN(joinDate.getTime())) {
          joinedFormatted = joinDate.toLocaleDateString('de-DE', {
            day: '2-digit',
            month: 'long',
            year: 'numeric'
          });
          memberSinceDays = Math.max(0, Math.floor((Date.now() - joinDate.getTime()) / (1000 * 60 * 60 * 24)));
        }
      }

      const canAccessAdmin = Boolean(sessionUser.isOwner || sessionUser.isAdmin || sessionUser.isTeam);

      res.render('user_dashboard', {
        user: sessionUser,
        inGuild,
        joinedFormatted,
        memberSinceDays,
        xp,
        frogis,
        level,
        nextXp,
        progressPercent,
        xpRemaining,
        rank,
        totalRankedUsers: sortedUsers.length,
        hasBonus,
        weeklyClaimable,
        weeklyNextText,
        lastMessageTimestamp: userProfile?.lastMessageTimestamp || 0,
        alerts,
        dataSummary,
        xpHistory,
        cosmetics,
        activeTitleObj,
        newYearClaimed,
        weeklyStreak: userProfile?.weekly_streak || 0,
        weeklyQuests,
        achievements,
        wrappedEnabled,
        wrapped: wrappedData,
        canAccessAdmin,
        error: req.query.error || null,
        success: req.query.success || null
      });
    } catch (err) {
      console.error('Fehler beim Laden des User-Dashboards:', err);
      res.status(500).send('Fehler beim Laden deines Dashboards.');
    }
  });

  const handleDeleteUserData = async (req, res) => {
    try {
      const userId = req.session.user.id;
      const confirmText = (req.body.confirm || '').trim().toUpperCase();
      if (confirmText !== 'LÖSCHEN' && confirmText !== 'LOESCHEN' && confirmText !== 'DELETE') {
        return res.redirect('/dashboard?error=' + encodeURIComponent('Bitte gib zur Bestätigung LÖSCHEN ein.'));
      }

      await db.deleteAllUserData(userId);

      // Remove level roles on Discord if bot is ready
      if (client.isReady()) {
        try {
          const guild = client.guilds.cache.get(GUILD_ID);
          if (guild) {
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member) {
              for (const roleId of Object.values(LEVEL_ROLES)) {
                if (member.roles.cache.has(roleId)) {
                  await member.roles.remove(roleId).catch(() => {});
                }
              }
            }
          }
        } catch (e) {}
      }

      req.session.destroy(() => {
        res.redirect('/?deleted=1');
      });
    } catch (err) {
      console.error('Fehler beim Löschen der User-Daten:', err);
      res.redirect('/dashboard?error=' + encodeURIComponent('Fehler beim Löschen deiner Daten. Bitte versuche es erneut.'));
    }
  };

  app.post('/dashboard/weekly', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const now = Date.now();
      const resClaim = await db.claimWeeklyWithStreak(userId, now);

      if (!resClaim.ok) {
        const left = resClaim.waitMs;
        const d = Math.floor(left / (1000 * 60 * 60 * 24));
        const h = Math.floor((left % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const m = Math.max(1, Math.ceil((left % (1000 * 60 * 60)) / (1000 * 60)));
        const waitText = (d === 0 && h === 0) ? `${m} Minuten` : `${d} Tagen, ${h} Std.`;
        return res.redirect('/dashboard?error=' + encodeURIComponent(`Weekly noch nicht verfügbar (noch ${waitText}).`));
      }

      if (client.isReady()) {
        const guild = client.guilds.cache.get(GUILD_ID);
        if (guild) {
          const member = await guild.members.fetch(userId).catch(() => null);
          await checkLevelUp(client, guild, member, resClaim.user);
        }
      }

      await trackWeeklyClaim(userId, 100);
      const streakTxt = resClaim.streak > 1 ? ` · 🔥 Streak ${resClaim.streak} (+${resClaim.streakBonus} Bonus)` : '';
      res.redirect('/dashboard?success=' + encodeURIComponent(`Wöchentlicher Bonus (+100 XP, +${resClaim.earnedFrogis} Frogis${streakTxt}) abgeholt!`));
    } catch (err) {
      console.error('Fehler beim Abholen des Weekly-Bonus im Dashboard:', err);
      res.redirect('/dashboard?error=' + encodeURIComponent('Fehler beim Abholen des Weekly-Bonus.'));
    }
  });

  app.post('/dashboard/quests/claim', checkUser, async (req, res) => {
    try {
      const result = await claimUserWeeklyQuest(req.session.user.id, req.body?.questId);
      if (!result.ok) {
        return res.redirect('/dashboard?error=' + encodeURIComponent(result.error));
      }
      res.redirect('/dashboard?success=' + encodeURIComponent(`Quest abgeschlossen! +${result.reward} Frogis gutgeschrieben.`));
    } catch (err) {
      res.redirect('/dashboard?error=' + encodeURIComponent('Fehler beim Abholen der Quest-Belohnung.'));
    }
  });

  app.post('/dashboard/delete-data', checkUser, handleDeleteUserData);
  app.post('/user/delete-data', checkUser, handleDeleteUserData);

  // ==========================================
  // PLAY (Frogi Blackjack)
  // ==========================================

  app.get('/play', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const userProfile = await db.getUserProfile(userId);
      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      const activeGame = await getActiveBlackjackGame(userId);
      const currentYear = db._getBerlinDateParts(Date.now()).year;
      const recapRaw = await db.getUserWrapped(userId, currentYear);

      const cosmetics = await db.getUserCosmetics(userId);

      res.render('play', {
        user: req.session.user,
        frogis: userProfile?.frogis || 0,
        disclaimerAccepted: Boolean(userProfile?.play_disclaimer_accepted),
        cardTheme: cosmetics?.activeCardTheme || null,
        activeGame,
        playStats: {
          games: recapRaw?.stats?.blackjack_games || 0,
          wins: recapRaw?.stats?.blackjack_wins || 0,
          losses: recapRaw?.stats?.blackjack_losses || 0,
          netFrogis: recapRaw?.stats?.blackjack_net_frogis || 0
        },
        wrappedEnabled,
        canAccessAdmin,
        error: req.query.error || null
      });
    } catch (err) {
      console.error('Fehler beim Laden von /play:', err);
      res.redirect('/dashboard?error=Fehler beim Laden von Play');
    }
  });

  app.post('/play/accept-terms', checkUser, async (req, res) => {
    try {
      if (req.body.confirmAge !== '1' || req.body.confirmNoGambling !== '1') {
        return res.redirect('/play?error=' + encodeURIComponent('Bitte bestätige beide Hinweise (Ü18 & kein Echtgeld-Glücksspiel).'));
      }
      await db.setPlayDisclaimerAccepted(req.session.user.id);
      res.redirect('/play');
    } catch (err) {
      res.redirect('/play?error=' + encodeURIComponent('Fehler beim Speichern der Bestätigung.'));
    }
  });

  app.post('/api/play/blackjack/start', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const profile = await db.getUserProfile(userId);
      if (!profile?.play_disclaimer_accepted) {
        return res.status(403).json({ error: 'Bitte bestätige zuerst den Ü18- und Hinweis-Dialog.' });
      }
      const result = await startBlackjackGame(userId, req.body?.bet);
      if (result.error && !result.state) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Interner Fehler beim Starten der Runde.' });
    }
  });

  app.post('/api/play/blackjack/action', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const profile = await db.getUserProfile(userId);
      if (!profile?.play_disclaimer_accepted) {
        return res.status(403).json({ error: 'Bitte bestätige zuerst den Ü18- und Hinweis-Dialog.' });
      }
      const result = await playBlackjackAction(userId, req.body?.action);
      if (result.error) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Interner Fehler bei der Spielaktion.' });
    }
  });

  // ==========================================
  // FROGI STORE
  // ==========================================

  app.get('/store', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const profile = await db.getUserProfile(userId);
      const cosmetics = await db.getUserCosmetics(userId);
      const rotation = getStoreRotation();
      const rawGiveaways = await db.getActiveGiveaways();
      const now = Date.now();
      const activeGiveaways = [];
      for (const g of rawGiveaways) {
        if (g.endsAt > now) {
          const hasExtra = await db.hasGiveawayExtraTicket(g.id, userId);
          activeGiveaways.push({ ...g, hasExtra });
        }
      }

      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      const soundboardRequests = await db.getUserSoundboardRequests(userId);

      res.render('store', {
        user: req.session.user,
        frogis: profile?.frogis || 0,
        cosmetics,
        rotation,
        allTitles: STORE_TITLES,
        allAccents: STORE_ACCENTS,
        allCardThemes: STORE_CARD_THEMES,
        coreItems: STORE_CORE_ITEMS,
        activeGiveaways,
        soundboardRequests,
        wrappedEnabled,
        canAccessAdmin,
        error: req.query.error || null,
        success: req.query.success || null
      });
    } catch (err) {
      console.error('Fehler beim Laden des Frogi Store:', err);
      res.status(500).send('Interner Serverfehler beim Laden des Frogi Store.');
    }
  });

  app.post('/store/buy', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const { itemId, colorHex, giveawayId } = req.body || {};
      const result = await purchaseStoreItem(client, GUILD_ID, userId, itemId, { colorHex, giveawayId });
      if (!result.ok) {
        return res.redirect('/store?error=' + encodeURIComponent(result.error || 'Kauf fehlgeschlagen.'));
      }
      res.redirect('/store?success=' + encodeURIComponent(result.message || 'Kauf erfolgreich!'));
    } catch (err) {
      console.error('Fehler beim Kauf im Frogi Store:', err);
      res.redirect('/store?error=' + encodeURIComponent('Interner Fehler beim Kauf.'));
    }
  });

  app.post('/store/equip', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const { type, value } = req.body || {};
      const cosmetics = await db.getUserCosmetics(userId);

      if (type === 'resetAll') {
        await db.resetUserCosmetics(userId);
        return res.redirect('/store?success=' + encodeURIComponent('Alle visuellen Anpassungen auf Standard zurückgesetzt!'));
      }

      if (type === 'title') {
        if (!value) {
          await db.equipUserCosmetic(userId, { title: null });
          return res.redirect('/store?success=' + encodeURIComponent('Titel abgelegt.'));
        }
        if (!cosmetics.unlocks.includes(value)) {
          return res.redirect('/store?error=' + encodeURIComponent('Diesen Titel hast du noch nicht freigeschaltet.'));
        }
        await db.equipUserCosmetic(userId, { title: value });
        return res.redirect('/store?success=' + encodeURIComponent('Titel ausgerüstet!'));
      }

      if (type === 'accent') {
        if (!value) {
          await db.equipUserCosmetic(userId, { accent: null });
          return res.redirect('/store?success=' + encodeURIComponent('Standard-Akzentfarbe aktiviert.'));
        }
        const matched = STORE_ACCENTS.find(a => a.hex.toLowerCase() === String(value).toLowerCase());
        if (!matched || !cosmetics.unlocks.includes(matched.id)) {
          return res.redirect('/store?error=' + encodeURIComponent('Diese Akzentfarbe hast du noch nicht freigeschaltet.'));
        }
        await db.equipUserCosmetic(userId, { accent: matched.hex });
        return res.redirect('/store?success=' + encodeURIComponent(`Akzentfarbe „${matched.label}“ aktiviert!`));
      }

      if (type === 'cardTheme') {
        if (!value) {
          await db.equipUserCosmetic(userId, { cardTheme: null });
          return res.redirect('/store?success=' + encodeURIComponent('Standard-Kartenrücken aktiviert.'));
        }
        const matched = STORE_CARD_THEMES.find(c => c.id === value);
        if (!matched || !cosmetics.unlocks.includes(matched.id)) {
          return res.redirect('/store?error=' + encodeURIComponent('Diesen Kartenrücken hast du noch nicht freigeschaltet.'));
        }
        await db.equipUserCosmetic(userId, { cardTheme: matched.id });
        return res.redirect('/store?success=' + encodeURIComponent(`Kartenrücken „${matched.label}“ aktiviert!`));
      }

      if (type === 'leaderboardHighlight') {
        const enable = value === '1';
        await db.equipUserCosmetic(userId, { leaderboardHighlightEnabled: enable });
        return res.redirect('/store?success=' + encodeURIComponent(enable ? 'Leaderboard-Highlight aktiviert.' : 'Leaderboard-Highlight ausgeblendet.'));
      }

      if (type === 'statusQuote') {
        if (!cosmetics.unlocks.includes('status_quote_unlock')) {
          return res.redirect('/store?error=' + encodeURIComponent('Status-Quote ist noch nicht freigeschaltet.'));
        }
        const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
        await db.equipUserCosmetic(userId, { statusQuote: clean || null });
        return res.redirect('/store?success=' + encodeURIComponent(clean ? 'Status-Quote gespeichert!' : 'Status-Quote entfernt.'));
      }

      if (type === 'vcPresetTemplate') {
        if ((cosmetics.vcBoostExpiresAt || 0) <= Date.now()) {
          return res.redirect('/store?error=' + encodeURIComponent('Dein Dynamic-VC Preset ist nicht aktiv.'));
        }
        const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
        await db.equipUserCosmetic(userId, { vcPresetTemplate: clean || null });
        return res.redirect('/store?success=' + encodeURIComponent(clean ? 'Dynamic-VC Vorlage gespeichert!' : 'Standard-VC-Name wiederhergestellt.'));
      }

      res.redirect('/store');
    } catch (err) {
      res.redirect('/store?error=' + encodeURIComponent('Fehler beim Ausrüsten.'));
    }
  });

  app.post('/store/soundboard', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const soundName = String(req.body?.soundName || '').trim().slice(0, 40);
      const soundUrl = String(req.body?.soundUrl || '').trim().slice(0, 240);
      if (!soundName || !soundUrl) {
        return res.redirect('/store?error=' + encodeURIComponent('Bitte Sound-Name und Link/Hinweis angeben.'));
      }
      const result = await db.submitSoundboardRequest(userId, soundName, soundUrl);
      if (!result.ok) {
        return res.redirect('/store?error=' + encodeURIComponent(result.error));
      }
      res.redirect('/store?success=' + encodeURIComponent('Soundboard-Vorschlag eingereicht! Das Team prüft ihn.'));
    } catch (err) {
      res.redirect('/store?error=' + encodeURIComponent('Fehler beim Einreichen des Sounds.'));
    }
  });

  app.post('/api/store/redeem', checkUser, async (req, res) => {
    try {
      const result = await redeemCodeForStore(req.session.user.id, req.body?.code);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Fehler beim Einlösen des Codes.' });
    }
  });

  app.post('/management/soundboard/review', checkAdmin, async (req, res) => {
    try {
      const { id, decision } = req.body || {};
      const status = decision === 'approve' ? 'approved' : 'rejected';
      await db.reviewSoundboardRequest(parseInt(id, 10), status, req.session.user.id);
      res.redirect('/management/recap?success=' + encodeURIComponent(`Soundboard-Antrag ${status === 'approved' ? 'genehmigt' : 'abgelehnt'}.`));
    } catch (err) {
      res.redirect('/management/recap?error=' + encodeURIComponent('Fehler beim Bewerten.'));
    }
  });

  // ==========================================
  // SAISONS (Adventskalender, Neujahr, Ostern)
  // ==========================================

  app.get('/advent', checkUser, async (req, res) => {
    try {
      const userId = req.session.user.id;
      const config = await db.getSeasonConfig();
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      if (!config.adventEnabled && !canAccessAdmin) {
        return res.redirect('/dashboard');
      }

      const activeDay = getActiveAdventDay(config, canAccessAdmin);
      const claims = await db.getUserAdventClaims(userId, config.year);
      const claimedMap = new Map(claims.map(c => [c.day, c]));
      const profile = await db.getUserProfile(userId);
      const wrappedEnabled = await db.isWrappedEnabled();

      const doors = ADVENT_DOORS.map(d => {
        const claim = claimedMap.get(d.day);
        return {
          day: d.day,
          opened: Boolean(claim),
          canOpen: !claim && activeDay === d.day,
          rewardLabel: claim ? claim.reward_label : null,
          icon: d.icon
        };
      });

      res.render('advent', {
        user: req.session.user,
        frogis: profile?.frogis || 0,
        config,
        activeDay,
        doors,
        wrappedEnabled,
        canAccessAdmin
      });
    } catch (err) {
      console.error('Fehler beim Laden des Adventskalenders:', err);
      res.redirect('/dashboard');
    }
  });

  app.post('/api/seasons/advent/open', checkUser, async (req, res) => {
    try {
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      const result = await openAdventDoor(req.session.user.id, req.body?.day, canAccessAdmin);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Interner Fehler beim Öffnen.' });
    }
  });

  app.post('/api/seasons/newyear/launch', checkUser, async (req, res) => {
    try {
      const config = await db.getSeasonConfig();
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      if (!config.newyearEnabled && !canAccessAdmin) {
        return res.status(403).json({ ok: false, error: 'Neujahr ist aktuell nicht aktiv.' });
      }
      const result = await db.claimNewYearRocket(req.session.user.id, config.year, 500);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Fehler beim Raketen-Start.' });
    }
  });

  app.post('/api/seasons/easter/claim', checkUser, async (req, res) => {
    try {
      const config = await db.getSeasonConfig();
      if (!config.easterEnabled) {
        return res.status(403).json({ ok: false, error: 'Ostern ist aktuell nicht aktiv.' });
      }
      const eggId = String(req.body?.eggId || '');
      if (!EASTER_EGG_IDS.includes(eggId)) {
        return res.status(400).json({ ok: false, error: 'Ungültiges Osterei.' });
      }
      const result = await db.claimEasterEgg(req.session.user.id, config.year, eggId, 100);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Fehler beim Einsammeln.' });
    }
  });

  // ==========================================
  // THE GRID RECAP (Personal + Community + Share)
  // ==========================================

  const handleCreateRecapShare = async (req, res) => {
    try {
      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      if (!wrappedEnabled && !canAccessAdmin) {
        return res.status(403).json({ error: 'Recap ist aktuell nicht freigeschaltet.' });
      }
      const year = parseInt(req.body?.year, 10) || db._getBerlinDateParts(Date.now()).year;
      const share = await db.getOrCreateWrappedShare(req.session.user.id, year);
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      res.json({
        shareId: share.shareId,
        sharePath: `/recap/share/${share.shareId}`,
        shareUrl: `${baseUrl}/recap/share/${share.shareId}`
      });
    } catch (err) {
      console.error('Fehler beim Erstellen des Recap Share-Links:', err);
      res.status(500).json({ error: 'Share-Link konnte nicht erstellt werden.' });
    }
  };

  app.post('/api/recap/share', checkUser, handleCreateRecapShare);
  app.post('/api/wrapped/share', checkUser, handleCreateRecapShare);

  app.get('/api/wrapped/avatar/:userId', async (req, res) => {
    try {
      const targetUserId = req.params.userId;
      let avatarUrl = 'https://cdn.discordapp.com/embed/avatars/0.png';

      if (req.session.user && req.session.user.id === targetUserId && req.session.user.avatar) {
        avatarUrl = `https://cdn.discordapp.com/avatars/${targetUserId}/${req.session.user.avatar}.png?size=256`;
      } else if (client.isReady()) {
        const u = await client.users.fetch(targetUserId).catch(() => null);
        if (u) avatarUrl = u.displayAvatarURL({ extension: 'png', size: 256 });
      } else if (BOT_TOKEN) {
        const uRes = await axios.get(`https://discord.com/api/users/${targetUserId}`, {
          headers: { Authorization: `Bot ${BOT_TOKEN}` }
        }).catch(() => null);
        if (uRes?.data?.avatar) {
          avatarUrl = `https://cdn.discordapp.com/avatars/${targetUserId}/${uRes.data.avatar}.png?size=256`;
        }
      }

      const imgRes = await axios.get(avatarUrl, { responseType: 'arraybuffer', timeout: 5000 });
      res.set('Content-Type', imgRes.headers['content-type'] || 'image/png');
      res.set('Cache-Control', 'public, max-age=3600');
      res.send(Buffer.from(imgRes.data));
    } catch (err) {
      res.status(404).end();
    }
  });

  const handleRecapShareView = async (req, res) => {
    try {
      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user && (req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam));
      if (!wrappedEnabled && !canAccessAdmin) {
        return res.redirect(req.session.user ? '/dashboard' : '/');
      }

      const share = await db.getWrappedShare(req.params.shareId);
      if (!share) {
        return res.status(404).render('wrapped_share', {
          share: null,
          shareCard: null,
          user: req.session.user || null,
          canAccessAdmin,
          shareUrl: ''
        });
      }

      const shareCard = await buildWrappedShareData(client, share.userId, share.year, BOT_TOKEN);
      const shareUrl = `${req.protocol}://${req.get('host')}/recap/share/${share.shareId}`;

      res.render('wrapped_share', {
        share,
        shareCard,
        user: req.session.user || null,
        canAccessAdmin,
        shareUrl
      });
    } catch (err) {
      console.error('Fehler beim Laden des Shared Recap:', err);
      res.status(500).send('Fehler beim Laden der Recap-Karte.');
    }
  };

  app.get('/recap/share/:shareId', handleRecapShareView);
  app.get('/wrapped/share/:shareId', (req, res) => res.redirect(`/recap/share/${req.params.shareId}`));

  const renderRecapPage = async (req, res, requestedYear) => {
    try {
      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user && (req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam));
      if (!wrappedEnabled && !canAccessAdmin) {
        return res.redirect(req.session.user ? '/dashboard' : '/');
      }
      const userId = req.session.user?.id || null;
      const wrappedData = await buildWrappedViewData(client, GUILD_ID, userId, requestedYear);
      let shareCard = null;
      let existingShare = null;
      if (userId) {
        shareCard = await buildWrappedShareData(client, userId, wrappedData.year, BOT_TOKEN);
        const existingRow = await db.getWrappedShareByUser(userId, wrappedData.year);
        if (existingRow) {
          existingShare = `${req.protocol}://${req.get('host')}/recap/share/${existingRow.shareId}`;
        }
      }
      res.render('wrapped', {
        user: req.session.user || null,
        wrapped: wrappedData,
        shareCard,
        existingShare,
        wrappedEnabled,
        canAccessAdmin
      });
    } catch (err) {
      console.error('Fehler beim Laden der Recap-Seite:', err);
      res.status(500).send('Fehler beim Laden der Recap-Seite.');
    }
  };

  app.get('/recap', (req, res) => renderRecapPage(req, res, req.query.year));
  app.get('/recap/:year', (req, res) => renderRecapPage(req, res, req.params.year));
  app.get('/wrapped', (req, res) => res.redirect('/recap'));
  app.get('/wrapped/:year', (req, res) => res.redirect(`/recap/${req.params.year}`));

  app.get('/admin', checkAuth, (req, res) => res.redirect('/management'));

  app.get('/management', checkAuth, async (req, res) => {
    let botStatus = client.isReady() ? 'Online' : 'Offline';
    let targetGuildMemberCount = 'N/A';
    let totalGuilds = client.guilds.cache.size;
    let totalUsers = client.users.cache.size;
    let botPing = client.ws.ping;

    if (client.isReady()) {
      const targetGuild = client.guilds.cache.get(GUILD_ID);
      if (targetGuild) {
        targetGuildMemberCount = targetGuild.memberCount;
      }
    } else {
      botPing = 0;
    }

    const stats = {
      guilds: totalGuilds,
      users: totalUsers,
      ping: botPing,
      botStatus: botStatus,
      targetGuildMembers: targetGuildMemberCount
    };

    const period = ['24h', '7d', '30d', '90d'].includes(req.query.period) ? req.query.period : '24h';
    const live = await getLiveGuildSnapshot(client, GUILD_ID);
    const history = await db.getStatusBoardStats(period);

    res.render('dashboard', {
      user: req.session.user,
      stats,
      live,
      history,
      formatVoiceDuration,
      error: req.query.error,
      success: req.query.success
    });
  });

  app.get('/management/status', checkAuth, (req, res) => res.redirect('/management'));

  app.get('/api/management/status', checkAuth, async (req, res) => {
    try {
      const period = ['24h', '7d', '30d', '90d'].includes(req.query.period) ? req.query.period : '24h';
      const live = getLiveGuildSnapshot(client, GUILD_ID);
      const history = await db.getStatusBoardStats(period);
      res.json({ live, history });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/management/economy', checkAdmin, async (req, res) => {
    try {
      const economy = await db.getEconomyStats();
      for (const h of economy.topHolders) {
        let username = h.id;
        if (client.isReady()) {
          const u = await client.users.fetch(h.id).catch(() => null);
          if (u) username = u.username;
        }
        h.username = username;
      }
      res.render('economy', { user: req.session.user, economy });
    } catch (err) {
      console.error('Fehler beim Laden des Wirtschafts-Monitors:', err);
      res.redirect('/management?error=Fehler beim Laden des Wirtschafts-Monitors');
    }
  });

  app.get('/management/saisons', checkAdmin, async (req, res) => {
    try {
      const config = await db.getSeasonConfig();
      const selectedYear = parseInt(req.query.year, 10) || config.year;
      const wrappedEnabled = await db.isWrappedEnabled();
      const years = await db.getWrappedYears();
      const soundboardRequests = await db.getAllSoundboardRequests();
      const adventStats = await db.getAdventStatsByYear(selectedYear);
      const newYearStats = await db.getNewYearStatsByYear(selectedYear);
      const easterStats = await db.getEasterStatsByYear(selectedYear);

      res.render('wrapped_admin', {
        user: req.session.user,
        config,
        selectedYear,
        wrappedEnabled,
        years,
        soundboardRequests,
        adventDoors: ADVENT_DOORS,
        adventStats,
        newYearStats,
        easterStats,
        error: req.query.error || null,
        success: req.query.success || null
      });
    } catch (err) {
      console.error('Fehler beim Laden von Saisons:', err);
      res.redirect('/management?error=Fehler beim Laden der Saison-Verwaltung');
    }
  });

  app.get('/management/recap', checkAuth, (req, res) => res.redirect('/management/saisons'));
  app.get('/management/wrapped', checkAuth, (req, res) => res.redirect('/management/saisons'));

  app.post('/management/saisons/config', checkAdmin, async (req, res) => {
    try {
      const { year, adventEnabled, adventTestDay, newyearEnabled, easterEnabled } = req.body || {};
      const partial = {};
      if (year !== undefined) partial.year = year;
      if (adventEnabled !== undefined) partial.adventEnabled = adventEnabled === '1';
      if (adventTestDay !== undefined) partial.adventTestDay = adventTestDay;
      if (newyearEnabled !== undefined) partial.newyearEnabled = newyearEnabled === '1';
      if (easterEnabled !== undefined) partial.easterEnabled = easterEnabled === '1';
      await db.setSeasonConfig(partial);
      res.redirect('/management/saisons?success=' + encodeURIComponent('Saison-Einstellungen gespeichert.'));
    } catch (err) {
      res.redirect('/management/saisons?error=' + encodeURIComponent('Fehler beim Speichern.'));
    }
  });

  app.post('/management/saisons/reset', checkAdmin, async (req, res) => {
    try {
      const { seasonType, year } = req.body || {};
      if (!['advent', 'newyear', 'easter'].includes(seasonType)) {
        return res.redirect('/management/saisons?error=Ungültige Saison.');
      }
      await db.resetSeasonYear(seasonType, year);
      res.redirect(`/management/saisons?year=${encodeURIComponent(year)}&success=${encodeURIComponent(`Daten für ${seasonType} (${year}) zurückgesetzt!`)}`);
    } catch (err) {
      res.redirect('/management/saisons?error=Fehler beim Zurücksetzen.');
    }
  });

  app.post('/dashboard/wrapped/toggle', checkAdmin, async (req, res) => {
    try {
      const current = await db.isWrappedEnabled();
      await db.setWrappedEnabled(!current);
      const msg = !current
        ? 'the grid. Recap ist jetzt für alle User sichtbar!'
        : 'the grid. Recap wurde wieder für normale User verborgen.';
      res.redirect('/management/saisons?success=' + encodeURIComponent(msg));
    } catch (err) {
      console.error('Fehler beim Umschalten von Recap:', err);
      res.redirect('/management/saisons?error=' + encodeURIComponent('Fehler beim Ändern der Recap-Freischaltung.'));
    }
  });

  // DB Editor Routes (Owner Only)
  app.get('/dashboard/db', checkOwner, async (req, res) => {
    res.render('db_editor', { user: req.session.user, error: req.query.error, success: req.query.success });
  });

  app.get('/dashboard/db/download', checkOwner, (req, res) => {
    res.download(dbPath, 'db.sqlite', (err) => {
      if (err) console.error('Fehler beim Download:', err);
    });
  });

  app.post('/dashboard/db', checkOwner, upload.single('dbFile'), async (req, res) => {
    try {
      if (!req.file) {
        return res.redirect('/dashboard/db?error=Keine Datei ausgewählt.');
      }
      res.redirect('/dashboard/db?success=Datenbank hochgeladen! Bitte starte den Bot neu, um die neue Datenbank zu laden.');
    } catch (err) {
      res.redirect('/dashboard/db?error=Fehler beim Hochladen der Datenbank.');
    }
  });

  // Announcements Routes (Mods/Team)
  app.get('/dashboard/announcements', checkAuth, async (req, res) => {
    const config = await db.getAnnouncementsConfig();
    const errorMsg = req.query.error;
    res.render('announcements', { user: req.session.user, config, errorMsg });
  });

  app.post('/dashboard/announcements/add', checkAuth, async (req, res) => {
    const type = req.body.type;
    const id = req.body.id?.trim();
    const discordUserId = req.body.discordUserId?.trim();
    if (id && type === 'twitch' && discordUserId) {
      await db.addTwitchStreamer(id, discordUserId);
    }
    res.redirect('/dashboard/announcements');
  });

  app.post('/dashboard/announcements/remove', checkAuth, async (req, res) => {
    const type = req.body.type;
    const id = req.body.id;
    if (id && type === 'twitch') {
      await db.removeTwitchStreamer(id);
    }
    res.redirect('/dashboard/announcements');
  });

  // Ticket Management Routes (Mods/Team)
  app.get('/dashboard/tickets', checkAuth, async (req, res) => {
    const q = String(req.query.q || '').trim();
    const matchedRows = await db.searchTickets(q);
    const tickets = {};
    for (const r of matchedRows) {
      tickets[r.channelId] = {
        userId: r.userId,
        username: r.username,
        createdAt: r.createdAt,
        status: r.status,
        closedByTag: r.closed_by_tag || null,
        hasTranscript: Boolean(r.transcript && r.transcript.length > 0)
      };
    }
    const modStats = await db.getTicketModeratorStats();
    if (client.isReady()) {
      for (const m of modStats) {
        if (!m.modTag || m.modTag === m.modId) {
          const u = await client.users.fetch(m.modId).catch(() => null);
          if (u) m.modTag = u.username;
        }
      }
    }

    let channels = [];
    if (client.isReady()) {
      const guild = client.guilds.cache.get(GUILD_ID);
      if (guild) {
        channels = guild.channels.cache
          .filter(c => c.type === 0 || c.type === 5)
          .map(c => ({ id: c.id, name: c.name }))
          .sort((a,b) => a.name.localeCompare(b.name));
      }
    }
    res.render('tickets', { 
      user: req.session.user, 
      tickets, 
      channels,
      searchQuery: q,
      modStats,
      errorMsg: req.query.error,
      successMsg: req.query.success 
    });
  });

  app.post('/dashboard/tickets/post-panel', checkAuth, async (req, res) => {
    const { channelId } = req.body;
    if (!channelId) {
      return res.redirect('/dashboard/tickets?error=Bitte einen gültigen Kanal auswählen');
    }

    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) {
        return res.redirect('/dashboard/tickets?error=Kanal nicht gefunden oder nicht beschreibbar');
      }

      const panelData = createSupportPanel();
      const sentMsg = await channel.send(panelData);
      await sentMsg.pin().catch(() => {});

      return res.redirect(`/dashboard/tickets?success=Support-Ticket Panel erfolgreich in #${encodeURIComponent(channel.name)} gesendet & angepinnt!`);
    } catch (err) {
      console.error('Fehler beim Senden des Ticket-Panels:', err);
      return res.redirect(`/dashboard/tickets?error=Fehler beim Senden: ${encodeURIComponent(err.message)}`);
    }
  });

  app.get('/dashboard/tickets/:id', checkAuth, async (req, res) => {
    const ticketId = req.params.id;
    const tickets = await db.getTickets();
    const ticketData = tickets[ticketId];

    if (!ticketData) {
      return res.redirect('/dashboard/tickets');
    }

    let messages = [];
    let channel = null;

    if (client.isReady()) {
      channel = client.channels.cache.get(ticketId);
      if (channel) {
        try {
          const fetched = await channel.messages.fetch({ limit: 50 });
          messages = Array.from(fetched.values()).reverse();
        } catch (err) {
          console.error('Fehler beim Laden der Ticket-Nachrichten:', err);
        }
      }
    }

    res.render('ticket_view', { user: req.session.user, ticket: ticketData, ticketId, messages, channelExists: !!channel });
  });

  app.post('/dashboard/tickets/:id/reply', checkAuth, async (req, res) => {
    const ticketId = req.params.id;
    const { content } = req.body;
    
    if (client.isReady() && content) {
      const channel = client.channels.cache.get(ticketId);
      if (channel) {
        const embed = new EmbedBuilder()
          .setDescription(content)
          .setColor('#FFA500')
          .setFooter({ 
            text: `🫵 | the grid. | Geantwortet von: ${req.session.user.username}`, 
            iconURL: 'https://my.thegridcom.org/public/logo.png'
          });
        
        await channel.send({ embeds: [embed] }).catch(err => console.error('Fehler beim Senden in Ticket:', err));
      }
    }
    res.redirect(`/dashboard/tickets/${ticketId}`);
  });

  app.post('/dashboard/tickets/:id/close', checkAuth, async (req, res) => {
    const ticketId = req.params.id;
    const tickets = await db.getTickets();
    const ticketData = tickets[ticketId];

    if (ticketData) {
      if (client.isReady()) {
        const channel = client.channels.cache.get(ticketId);
        if (channel) {
           try {
             const fetched = await channel.messages.fetch({ limit: 100 });
             const transcript = Array.from(fetched.values())
               .reverse()
               .map(m => `[${new Date(m.createdTimestamp).toLocaleString('de-DE')}] ${m.author?.tag || m.author?.id}: ${m.content || (m.embeds?.length ? '[Embed]' : '')}`)
               .join('\n');
             await db.saveTicketTranscript(ticketId, transcript, req.session.user.id, req.session.user.username);
           } catch {}
           await channel.permissionOverwrites.edit(ticketData.userId, { SendMessages: false }).catch(() => {});
           
           const closeEmbed = new EmbedBuilder()
             .setDescription(`🔒 Dieses Ticket wurde von Moderator ${req.session.user.username} (via Dashboard) geschlossen. Es kann nun gelöscht werden.`)
             .setColor('#ef4444');
             
           await channel.send({ embeds: [closeEmbed] }).catch(() => {});
        }
      }
      await db.closeTicket(ticketId);
    }
    res.redirect(`/dashboard/tickets/${ticketId}`);
  });

  app.post('/dashboard/tickets/:id/reopen', checkAuth, async (req, res) => {
    const ticketId = req.params.id;
    const tickets = await db.getTickets();
    const ticketData = tickets[ticketId];

    if (ticketData) {
      if (client.isReady()) {
        const channel = client.channels.cache.get(ticketId);
        if (channel) {
           await channel.permissionOverwrites.edit(ticketData.userId, { SendMessages: true }).catch(() => {});
           
           const reopenEmbed = new EmbedBuilder()
             .setDescription(`🔓 Dieses Ticket wurde von Moderator ${req.session.user.username} (via Dashboard) wieder geöffnet.`)
             .setColor('#10b981');
             
           await channel.send({ embeds: [reopenEmbed] }).catch(() => {});
        }
      }
      await db.reopenTicket(ticketId);
    }
    res.redirect(`/dashboard/tickets/${ticketId}`);
  });

  app.post('/dashboard/tickets/:id/delete', checkAuth, async (req, res) => {
    const ticketId = req.params.id;
    
    if (client.isReady()) {
      const channel = client.channels.cache.get(ticketId);
      if (channel) {
        await deleteTicketChannel(channel, req.session.user.username, client);
      } else {
        await db.deleteTicket(ticketId);
      }
    } else {
      await db.deleteTicket(ticketId);
    }
    
    res.redirect('/dashboard/tickets');
  });

  // Moderation & Ban Management Routes (Mods/Team)
  app.get('/dashboard/bans', checkAuth, async (req, res) => {
    let bans = [];
    let members = [];
    if (client.isReady()) {
      try {
        const guild = await client.guilds.fetch(GUILD_ID);
        const fetchedBans = await guild.bans.fetch();
        bans = fetchedBans.map(ban => ({
          user: ban.user,
          userId: ban.user.id,
          reason: ban.reason || 'Kein Grund angegeben'
        }));
        const fetchedMembers = await guild.members.fetch().catch(() => guild.members.cache);
        members = Array.from(fetchedMembers.values())
          .filter(m => !m.user.bot)
          .map(m => ({
            id: m.id,
            tag: m.user.tag,
            displayName: m.displayName,
            inVoice: Boolean(m.voice?.channelId),
            voiceMuted: Boolean(m.voice?.serverMute),
            timedOut: Boolean(m.communicationDisabledUntilTimestamp && m.communicationDisabledUntilTimestamp > Date.now())
          }))
          .sort((a, b) => a.displayName.localeCompare(b.displayName));
      } catch (err) {
        console.error('Fehler beim Abrufen der Moderation-Daten:', err);
      }
    }

    const page = parseInt(req.query.page, 10) || 1;
    const limit = 10;
    const totalPages = Math.ceil(bans.length / limit) || 1;
    const paginatedBans = bans.slice((page - 1) * limit, page * limit);
    const modLogs = await db.getModActionLogs(60);
    const warnings = await db.getRecentWarnings(40);

    res.render('bans', {
      user: req.session.user,
      bans: paginatedBans,
      members,
      modLogs,
      warnings,
      currentPage: page,
      totalPages,
      errorMsg: req.query.error,
      successMsg: req.query.success
    });
  });

  app.post('/dashboard/moderation/action', checkAuth, async (req, res) => {
    const userId = String(req.body?.userId || '').trim();
    const action = String(req.body?.action || '').trim();
    const reason = String(req.body?.reason || '').trim() || 'Über Dashboard Moderation';
    const durationMin = Math.max(1, Math.min(40320, parseInt(req.body?.duration, 10) || 10));
    const mod = req.session.user;
    const modTag = mod.username || mod.id;

    if (!userId || !action) {
      return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Bitte User und Aktion auswählen.'));
    }
    if (!client.isReady()) {
      return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Bot ist offline.'));
    }

    try {
      const guild = await client.guilds.fetch(GUILD_ID);
      const member = await guild.members.fetch(userId).catch(() => null);
      const targetTag = member?.user?.tag || userId;

      if (action === 'warn') {
        if (!member) return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Mitglied nicht auf dem Server gefunden.'));
        let dmSent = false;
        try {
          const warnEmbed = new EmbedBuilder()
            .setTitle('⚠️ Verwarnung auf the grid.')
            .setDescription(`Du wurdest von einem Teammitglied verwarnt.\n\n**Begründung:** ${reason}`)
            .setColor('#ef4444')
            .setTimestamp()
            .setFooter({ text: 'the grid. Moderation' });
          await member.user.send({ embeds: [warnEmbed] });
          dmSent = true;
        } catch {}
        await db.addUserWarning(userId, mod.id, modTag, reason);
        await db.addModActionLog({
          action: 'Verwarnung',
          targetUserId: userId,
          targetTag,
          moderatorId: mod.id,
          moderatorTag: modTag,
          details: dmSent ? 'DM zugestellt' : 'DM blockiert',
          reason
        });
        return res.redirect('/dashboard/bans?success=' + encodeURIComponent(`${targetTag} verwarnt (${dmSent ? 'DM gesendet' : 'DM nicht zustellbar'}).`));
      }

      if (action === 'timeout') {
        if (!member) return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Mitglied nicht gefunden.'));
        await member.timeout(durationMin * 60 * 1000, `${reason} (Mod: ${modTag})`);
        await db.addModActionLog({
          action: 'Timeout',
          targetUserId: userId,
          targetTag,
          moderatorId: mod.id,
          moderatorTag: modTag,
          details: `${durationMin} Min.`,
          reason
        });
        return res.redirect('/dashboard/bans?success=' + encodeURIComponent(`${targetTag} für ${durationMin} Min. getimeoutet.`));
      }

      if (action === 'untimeout') {
        if (!member) return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Mitglied nicht gefunden.'));
        await member.timeout(null, `Timeout aufgehoben (Mod: ${modTag})`);
        await db.addModActionLog({
          action: 'Timeout aufgehoben',
          targetUserId: userId,
          targetTag,
          moderatorId: mod.id,
          moderatorTag: modTag,
          details: '',
          reason
        });
        return res.redirect('/dashboard/bans?success=' + encodeURIComponent(`Timeout für ${targetTag} aufgehoben.`));
      }

      if (action === 'vc_mute' || action === 'vc_unmute') {
        if (!member || !member.voice?.channelId) {
          return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Mitglied befindet sich aktuell in keinem Voice-Channel.'));
        }
        const mute = action === 'vc_mute';
        await member.voice.setMute(mute, `${reason} (Mod: ${modTag})`);
        await db.addModActionLog({
          action: mute ? 'Voice-Mute' : 'Voice-Unmute',
          targetUserId: userId,
          targetTag,
          moderatorId: mod.id,
          moderatorTag: modTag,
          details: member.voice.channel?.name || '',
          reason
        });
        return res.redirect('/dashboard/bans?success=' + encodeURIComponent(`${targetTag} im Voice ${mute ? 'gemutet' : 'entmutet'}.`));
      }

      if (action === 'vc_kick') {
        if (!member || !member.voice?.channelId) {
          return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Mitglied befindet sich aktuell in keinem Voice-Channel.'));
        }
        const chName = member.voice.channel?.name || '';
        await member.voice.disconnect(`${reason} (Mod: ${modTag})`);
        await db.addModActionLog({
          action: 'Voice-Kick',
          targetUserId: userId,
          targetTag,
          moderatorId: mod.id,
          moderatorTag: modTag,
          details: chName,
          reason
        });
        return res.redirect('/dashboard/bans?success=' + encodeURIComponent(`${targetTag} aus dem Voice gekickt.`));
      }

      if (action === 'kick') {
        if (!member) return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Mitglied nicht gefunden.'));
        await member.kick(`${reason} (Mod: ${modTag})`);
        await db.addModActionLog({
          action: 'Server-Kick',
          targetUserId: userId,
          targetTag,
          moderatorId: mod.id,
          moderatorTag: modTag,
          details: '',
          reason
        });
        return res.redirect('/dashboard/bans?success=' + encodeURIComponent(`${targetTag} vom Server gekickt.`));
      }

      return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Unbekannte Aktion.'));
    } catch (err) {
      console.error('Fehler bei Moderation-Aktion:', err);
      return res.redirect('/dashboard/bans?error=' + encodeURIComponent('Aktion fehlgeschlagen (evtl. fehlende Rechte oder höhere Rolle).'));
    }
  });

  // ==========================================
  // REDEEM CODES (Admin Only)
  // ==========================================

  app.get('/management/codes', checkAdmin, async (req, res) => {
    try {
      const codes = await db.getAllRedeemCodes();
      const storeItems = getAllRedeemableStoreItems();
      res.render('creator_admin', {
        user: req.session.user,
        codes,
        storeItems,
        error: req.query.error || null,
        success: req.query.success || null
      });
    } catch (err) {
      res.render('creator_admin', { user: req.session.user, codes: [], storeItems: [], error: 'Fehler beim Laden der Codes.', success: null });
    }
  });

  app.post('/api/codes/create', checkAdmin, async (req, res) => {
    try {
      let { code, rewardType, frogisAmount, itemId, maxUses } = req.body || {};
      if (!code || !String(code).trim()) {
        code = Math.random().toString(36).substring(2, 10).toUpperCase();
      }
      await db.createRedeemCode(code, { rewardType, frogisAmount, itemId, maxUses });
      res.redirect('/management/codes?success=' + encodeURIComponent(`Code ${String(code).trim().toUpperCase()} erstellt.`));
    } catch (err) {
      console.error(err);
      res.redirect('/management/codes?error=' + encodeURIComponent('Code konnte nicht erstellt werden (evtl. existiert er bereits).'));
    }
  });

  app.post('/api/codes/:code/toggle', checkAdmin, async (req, res) => {
    try {
      const existing = await db.getRedeemCode(req.params.code);
      if (!existing) return res.redirect('/management/codes?error=Code nicht gefunden.');
      await db.updateRedeemCode(req.params.code, existing.active === 1 ? 0 : 1, 0);
      res.redirect('/management/codes?success=Status aktualisiert.');
    } catch (err) {
      res.redirect('/management/codes?error=Fehler beim Aktualisieren.');
    }
  });

  app.post('/api/codes/:code/delete', checkAdmin, async (req, res) => {
    try {
      await db.deleteRedeemCode(req.params.code);
      res.redirect('/management/codes?success=Code gelöscht.');
    } catch (err) {
      res.redirect('/management/codes?error=Fehler beim Löschen.');
    }
  });

  // ==========================================
  // LEVELING / XP
  // ==========================================
  app.get('/dashboard/leveling', checkAuth, async (req, res) => {
    let bans = [];
    if (client.isReady()) {
      try {
        const guild = client.guilds.cache.get(GUILD_ID);
        if (guild) {
          const fetchedBans = await guild.bans.fetch();
          bans = fetchedBans.map(ban => ({
            user: ban.user,
            reason: ban.reason || 'Kein Grund angegeben'
          }));
        }
      } catch (err) {
        console.error('Fehler beim Laden der Bans:', err);
      }
    }
    res.render('bans', { user: req.session.user, bans, errorMsg: req.query.error, successMsg: req.query.success });
  });

  app.post('/dashboard/bans/ban', checkAuth, async (req, res) => {
    const userId = req.body.userId?.trim();
    const reason = req.body.reason?.trim() || 'Über Dashboard gebannt';
    if (!userId) return res.redirect('/dashboard/bans?error=Bitte eine User-ID eingeben');
    if (client.isReady()) {
      try {
        const guild = client.guilds.cache.get(GUILD_ID);
        if (guild) {
          await guild.members.ban(userId, { reason });
          await db.addModActionLog({
            action: 'Ban',
            targetUserId: userId,
            targetTag: userId,
            moderatorId: req.session.user.id,
            moderatorTag: req.session.user.username,
            details: '',
            reason
          });
          return res.redirect('/dashboard/bans?success=User erfolgreich gebannt');
        }
      } catch (err) {
        console.error('Fehler beim Bannen:', err);
        return res.redirect('/dashboard/bans?error=Fehler beim Bannen (Evtl. ungültige ID oder fehlende Rechte)');
      }
    }
    res.redirect('/dashboard/bans?error=Bot ist offline');
  });

  app.post('/dashboard/bans/unban', checkAuth, async (req, res) => {
    const userId = req.body.userId?.trim();
    if (client.isReady() && userId) {
      try {
        const guild = client.guilds.cache.get(GUILD_ID);
        if (guild) {
          await guild.bans.remove(userId);
          await db.addModActionLog({
            action: 'Entbannen',
            targetUserId: userId,
            targetTag: userId,
            moderatorId: req.session.user.id,
            moderatorTag: req.session.user.username,
            details: '',
            reason: 'Über Dashboard entbannt'
          });
          return res.redirect('/dashboard/bans?success=User erfolgreich entbannt');
        }
      } catch (err) {
        console.error('Fehler beim Entbannen:', err);
        return res.redirect('/dashboard/bans?error=Fehler beim Entbannen');
      }
    }
    res.redirect('/dashboard/bans');
  });

  // Audit Logs (Mods/Team)
  app.get('/dashboard/audit', checkAuth, async (req, res) => {
    let logs = [];
    if (client.isReady()) {
      try {
        const guild = client.guilds.cache.get(GUILD_ID);
        if (guild) {
          const auditLogs = await guild.fetchAuditLogs({ limit: 10 });
          logs = auditLogs.entries.map(entry => ({
            action: entry.actionType,
            executor: entry.executor,
            target: entry.target,
            reason: entry.reason,
            date: entry.createdAt
          }));
        }
      } catch (err) {
        console.error('Fehler beim Laden des Audit Logs:', err);
      }
    }
    res.render('audit', { user: req.session.user, logs });
  });

  // XP Management Routes (Admin Only)
  app.get('/dashboard/xp', checkAdmin, async (req, res) => {
    let rawUsersList = [];
    try {
      const allUsers = await db.getAllUsers();
      
      for (const [userId, userData] of Object.entries(allUsers)) {
        rawUsersList.push({ 
          id: userId, 
          xp: userData.xp, 
          frogis: userData.frogis || 0,
          level: userData.level || 0, 
          hasBonus: userData.hasBonus === 1 
        });
      }
      
      rawUsersList.sort((a, b) => b.xp - a.xp);
      
      // Pagination First
      const page = parseInt(req.query.page) || 1;
      const limit = 10;
      const startIndex = (page - 1) * limit;
      const endIndex = page * limit;
      const totalPages = Math.ceil(rawUsersList.length / limit) || 1;
      
      const paginatedRawUsers = rawUsersList.slice(startIndex, endIndex);
      
      // Fetch Usernames only for the paginated slice
      const usersList = [];
      for (const userData of paginatedRawUsers) {
        let username = 'Unbekannt';
        if (client.isReady()) {
          try {
            const u = await client.users.fetch(userData.id);
            if (u) username = u.username;
          } catch(e) {}
        }
        usersList.push({ ...userData, username });
      }

      res.render('xp_editor', { user: req.session.user, usersList, currentPage: page, totalPages, errorMsg: req.query.error, successMsg: req.query.success });
    } catch(err) {
      console.error('Fehler beim Laden der XP Liste:', err);
      res.redirect('/dashboard?error=Fehler beim Laden der XP Liste');
    }
  });

  app.post('/dashboard/xp/edit', checkAdmin, async (req, res) => {
    const { userId, newXp, newFrogis } = req.body;
    if (!userId || newXp === undefined) return res.redirect('/dashboard/xp?error=Bitte alle Felder ausfüllen');
    
    try {
      await updateUserXPFromDashboard(client, userId, newXp);
      if (newFrogis !== undefined && newFrogis !== '') {
        await db.setUserFrogis(userId, newFrogis);
      }
      res.redirect('/dashboard/xp?success=XP, Frogis und Level erfolgreich aktualisiert');
    } catch(err) {
      console.error('Fehler beim Aktualisieren der XP:', err);
      res.redirect('/dashboard/xp?error=Fehler beim Aktualisieren');
    }
  });

  app.post('/dashboard/xp/delete', checkAdmin, async (req, res) => {
    const { userId } = req.body;
    if (!userId) return res.redirect('/dashboard/xp?error=Keine User ID angegeben');
    try {
      await db.deleteUser(userId);
      res.redirect('/dashboard/xp?success=User erfolgreich aus der XP-Rangliste gelöscht');
    } catch(err) {
      console.error('Fehler beim Löschen des Users aus XP:', err);
      res.redirect('/dashboard/xp?error=Fehler beim Löschen');
    }
  });

  // Partner Management Routes (Admin Only)
  app.get('/dashboard/partners', checkAdmin, async (req, res) => {
    try {
      const partners = await db.getPartners();
      res.render('partners', {
        user: req.session.user,
        partners,
        successMsg: req.query.success,
        errorMsg: req.query.error
      });
    } catch (err) {
      console.error('Fehler beim Laden der Partner:', err);
      res.redirect('/dashboard?error=Fehler beim Laden der Partner');
    }
  });

  app.post('/dashboard/partners/add', checkAdmin, async (req, res) => {
    let { name, description, link } = req.body;
    if (!name || !description || !link) {
      return res.redirect('/dashboard/partners?error=Bitte alle Pflichtfelder ausfüllen');
    }
    name = name.trim();
    description = description.trim();
    link = link.trim();
    if (!link.startsWith('http://') && !link.startsWith('https://')) {
      link = 'https://' + link;
    }
    try {
      await db.addPartner(name, description, link);
      res.redirect('/dashboard/partners?success=Partner erfolgreich hinzugefügt');
    } catch (err) {
      console.error('Fehler beim Hinzufügen des Partners:', err);
      res.redirect('/dashboard/partners?error=Fehler beim Speichern');
    }
  });

  app.post('/dashboard/partners/edit', checkAdmin, async (req, res) => {
    let { id, name, description, link } = req.body;
    if (!id || !name || !description || !link) {
      return res.redirect('/dashboard/partners?error=Bitte alle Pflichtfelder ausfüllen');
    }
    name = name.trim();
    description = description.trim();
    link = link.trim();
    if (!link.startsWith('http://') && !link.startsWith('https://')) {
      link = 'https://' + link;
    }
    try {
      await db.updatePartner(id, name, description, link);
      res.redirect('/dashboard/partners?success=Partner erfolgreich aktualisiert');
    } catch (err) {
      console.error('Fehler beim Aktualisieren des Partners:', err);
      res.redirect('/dashboard/partners?error=Fehler beim Bearbeiten');
    }
  });

  app.post('/dashboard/partners/delete', checkAdmin, async (req, res) => {
    const { id } = req.body;
    if (!id) return res.redirect('/dashboard/partners?error=Ungültige Anfrage');
    try {
      await db.deletePartner(id);
      res.redirect('/dashboard/partners?success=Partner erfolgreich gelöscht');
    } catch (err) {
      console.error('Fehler beim Löschen des Partners:', err);
      res.redirect('/dashboard/partners?error=Fehler beim Löschen');
    }
  });

  // --- Gameserver Management (Admin Only) ---
  app.get('/server-settings', checkAdmin, async (req, res) => {
    try {
      const servers = await db.getAllServers(false); // all servers (active + inactive)
      const enrichedServers = await Promise.all(
        servers.map(async (s) => {
          const status = await checkServerStatus(s);
          const expiration = getExpirationInfo(s.expires_at);
          return { ...s, status, expiration };
        })
      );
      res.render('server_settings', {
        user: req.session.user,
        servers: enrichedServers,
        successMsg: req.query.success,
        errorMsg: req.query.error
      });
    } catch (err) {
      console.error('Fehler beim Laden der Server-Settings:', err);
      res.redirect('/dashboard?error=Fehler beim Laden der Gameserver-Verwaltung');
    }
  });

  app.get('/dashboard/server-settings', checkAdmin, (req, res) => {
    res.redirect('/server-settings');
  });

  app.post('/server-settings/add', checkAdmin, async (req, res) => {
    try {
      let { name, game_type, host, port, password, is_permanent, expires_date, expires_time, description, additional_info, is_active } = req.body;
      if (!name || !game_type || !host) {
        return res.redirect('/server-settings?error=Bitte Name, Spiel und Hostname ausfüllen');
      }

      let expires_at = null;
      if (!is_permanent && expires_date) {
        const timeStr = expires_time || '23:59';
        const expDate = new Date(`${expires_date}T${timeStr}:00`);
        if (!isNaN(expDate.getTime())) {
          expires_at = expDate.getTime();
        }
      }

      await db.addServer({
        name: name.trim(),
        game_type: game_type.trim(),
        host: host.trim(),
        port: port ? parseInt(port, 10) : null,
        password: password ? password.trim() : '',
        expires_at,
        description: description ? description.trim() : '',
        additional_info: additional_info ? additional_info.trim() : '',
        is_active: is_active ? 1 : 0
      });

      res.redirect('/server-settings?success=Gameserver erfolgreich hinzugefügt');
    } catch (err) {
      console.error('Fehler beim Hinzufügen des Gameservers:', err);
      res.redirect('/server-settings?error=Fehler beim Speichern des Gameservers');
    }
  });

  app.post('/server-settings/edit', checkAdmin, async (req, res) => {
    try {
      let { id, name, game_type, host, port, password, is_permanent, expires_date, expires_time, description, additional_info, is_active } = req.body;
      if (!id || !name || !game_type || !host) {
        return res.redirect('/server-settings?error=Bitte alle Pflichtfelder ausfüllen');
      }

      let expires_at = null;
      if (!is_permanent && expires_date) {
        const timeStr = expires_time || '23:59';
        const expDate = new Date(`${expires_date}T${timeStr}:00`);
        if (!isNaN(expDate.getTime())) {
          expires_at = expDate.getTime();
        }
      }

      await db.updateServer(id, {
        name: name.trim(),
        game_type: game_type.trim(),
        host: host.trim(),
        port: port ? parseInt(port, 10) : null,
        password: password ? password.trim() : '',
        expires_at,
        description: description ? description.trim() : '',
        additional_info: additional_info ? additional_info.trim() : '',
        is_active: is_active ? 1 : 0
      });

      res.redirect('/server-settings?success=Gameserver erfolgreich aktualisiert');
    } catch (err) {
      console.error('Fehler beim Bearbeiten des Gameservers:', err);
      res.redirect('/server-settings?error=Fehler beim Bearbeiten');
    }
  });

  app.post('/server-settings/delete', checkAdmin, async (req, res) => {
    const { id } = req.body;
    if (!id) return res.redirect('/server-settings?error=Ungültige Anfrage');
    try {
      await db.deleteServer(id);
      res.redirect('/server-settings?success=Gameserver erfolgreich gelöscht');
    } catch (err) {
      console.error('Fehler beim Löschen des Gameservers:', err);
      res.redirect('/server-settings?error=Fehler beim Löschen');
    }
  });

  app.post('/server-settings/toggle', checkAdmin, async (req, res) => {
    const { id } = req.body;
    if (!id) return res.redirect('/server-settings?error=Ungültige Anfrage');
    try {
      await db.toggleServerActive(id);
      res.redirect('/server-settings?success=Serverstatus erfolgreich umgeschaltet');
    } catch (err) {
      console.error('Fehler beim Umschalten des Serverstatus:', err);
      res.redirect('/server-settings?error=Fehler beim Umschalten');
    }
  });

  // --- Lobbys & Games Management (Team & Admins) ---
  app.get('/dashboard/lobbys', checkAuth, async (req, res) => {
    try {
      const games = await db.getAllGames();
      const suggestions = await db.getAllSuggestions();
      let channels = [];
      if (client.isReady()) {
        const guild = client.guilds.cache.get(GUILD_ID);
        if (guild) {
          channels = guild.channels.cache
            .filter(c => c.type === 0 || c.type === 5)
            .map(c => ({ id: c.id, name: c.name }))
            .sort((a,b) => a.name.localeCompare(b.name));
        }
      }
      const currentLobbyChannelId = await db.getLobbyConfig('lobby_channel_id');
      res.render('lobbys', {
        user: req.session.user,
        games,
        suggestions,
        channels,
        currentLobbyChannelId,
        successMsg: req.query.success,
        errorMsg: req.query.error
      });
    } catch (err) {
      console.error('Fehler beim Laden der Lobbys & Games:', err);
      res.redirect('/management?error=Fehler beim Laden');
    }
  });

  app.post('/dashboard/lobbys/post-panel', checkAuth, async (req, res) => {
    const { channelId } = req.body;
    if (!channelId) {
      return res.redirect('/dashboard/lobbys?error=Bitte einen gültigen Kanal auswählen');
    }

    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) {
        return res.redirect('/dashboard/lobbys?error=Kanal nicht gefunden oder nicht beschreibbar');
      }

      await db.setLobbyConfig('lobby_channel_id', channelId);

      const panelData = createLobbyPanel();
      const sentMsg = await channel.send(panelData);
      await db.setLobbyConfig('lobby_panel_message_id', sentMsg.id);

      // Pinne die Nachricht
      await sentMsg.pin().catch(() => {});

      // Pin-Systemnachricht sofort entfernen, damit der Kanal absolut sauber bleibt
      setTimeout(async () => {
        try {
          const recentMsgs = await channel.messages.fetch({ limit: 5 });
          const pinMsg = recentMsgs.find(m => (m.type === 6 || m.system) && m.reference?.messageId === sentMsg.id);
          if (pinMsg) await pinMsg.delete().catch(() => {});
        } catch (e) {}
      }, 1000);

      // Erstelle den Thread direkt auf der Hauptnachricht!
      await getOrCreateLobbyThread(client, channelId, sentMsg);

      return res.redirect(`/dashboard/lobbys?success=Lobby-Panel erfolgreich in #${encodeURIComponent(channel.name)} gesendet & angepinnt!`);
    } catch (err) {
      console.error('Fehler beim Senden des Lobby-Panels:', err);
      return res.redirect(`/dashboard/lobbys?error=Fehler beim Senden: ${encodeURIComponent(err.message)}`);
    }
  });

  app.post('/dashboard/lobbys/games/add', checkAuth, async (req, res) => {
    let { name, platform } = req.body;
    if (!name) return res.redirect('/dashboard/lobbys?error=Bitte einen Spielnamen eingeben');
    name = name.trim();
    platform = platform ? platform.trim() : 'Allgemein';
    try {
      await db.addGame(name, platform, req.session.user.username);
      res.redirect('/dashboard/lobbys?success=Spiel erfolgreich zum Katalog hinzugefügt');
    } catch (err) {
      console.error('Fehler beim Hinzufügen des Spiels:', err);
      res.redirect('/dashboard/lobbys?error=Spiel existiert bereits oder Fehler beim Speichern');
    }
  });

  app.post('/dashboard/lobbys/games/edit', checkAuth, async (req, res) => {
    let { id, name, platform } = req.body;
    if (!id || !name) return res.redirect('/dashboard/lobbys?error=Bitte alle Felder ausfüllen');
    name = name.trim();
    platform = platform ? platform.trim() : 'Allgemein';
    try {
      await db.updateGame(id, name, platform);
      res.redirect('/dashboard/lobbys?success=Spiel erfolgreich aktualisiert');
    } catch (err) {
      console.error('Fehler beim Aktualisieren des Spiels:', err);
      res.redirect('/dashboard/lobbys?error=Fehler beim Bearbeiten');
    }
  });

  app.post('/dashboard/lobbys/games/delete', checkAuth, async (req, res) => {
    const { id } = req.body;
    if (!id) return res.redirect('/dashboard/lobbys?error=Ungültige Anfrage');
    try {
      await db.deleteGame(id);
      res.redirect('/dashboard/lobbys?success=Spiel erfolgreich entfernt');
    } catch (err) {
      console.error('Fehler beim Löschen des Spiels:', err);
      res.redirect('/dashboard/lobbys?error=Fehler beim Löschen');
    }
  });

  app.post('/dashboard/lobbys/suggestions/approve', checkAuth, async (req, res) => {
    const { id, name, platform } = req.body;
    if (!id || !name) return res.redirect('/dashboard/lobbys?error=Ungültige Anfrage');
    try {
      await db.addGame(name.trim(), platform ? platform.trim() : 'Allgemein', 'Community-Vorschlag');
      await db.updateSuggestionStatus(id, 'approved');
      res.redirect('/dashboard/lobbys?success=Vorschlag angenommen und Spiel freigeschaltet');
    } catch (err) {
      console.error('Fehler beim Annehmen des Vorschlags:', err);
      res.redirect('/dashboard/lobbys?error=Fehler beim Freischalten');
    }
  });

  app.post('/dashboard/lobbys/suggestions/reject', checkAuth, async (req, res) => {
    const { id } = req.body;
    if (!id) return res.redirect('/dashboard/lobbys?error=Ungültige Anfrage');
    try {
      await db.updateSuggestionStatus(id, 'rejected');
      res.redirect('/dashboard/lobbys?success=Vorschlag abgelehnt');
    } catch (err) {
      console.error('Fehler beim Ablehnen des Vorschlags:', err);
      res.redirect('/dashboard/lobbys?error=Fehler beim Ablehnen');
    }
  });

  app.post('/dashboard/lobbys/suggestions/delete', checkAuth, async (req, res) => {
    const { id } = req.body;
    if (!id) return res.redirect('/dashboard/lobbys?error=Ungültige Anfrage');
    try {
      await db.deleteSuggestion(id);
      res.redirect('/dashboard/lobbys?success=Vorschlag gelöscht');
    } catch (err) {
      console.error('Fehler beim Löschen des Vorschlags:', err);
      res.redirect('/dashboard/lobbys?error=Fehler beim Löschen');
    }
  });


  // Bot Management Routes (Owner Only)
  app.post('/api/bot/start', checkOwner, async (req, res) => {
    if (!client.isReady()) {
      try {
        await client.login(BOT_TOKEN);
        for (let i = 0; i < 50; i++) {
          if (client.isReady()) break;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        res.redirect('/management?success=Bot gestartet');
      } catch (err) {
        res.redirect('/management?error=Fehler beim Starten');
      }
    } else {
      res.redirect('/management?error=Bot ist bereits online');
    }
  });

  app.post('/api/bot/stop', checkOwner, async (req, res) => {
    if (client.isReady()) {
      client.destroy();
      res.redirect('/management?success=Bot gestoppt');
    } else {
      res.redirect('/management?error=Bot ist bereits offline');
    }
  });

  app.get('/error', (req, res) => {
    res.render('error', { user: req.session.user || null });
  });

  app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
  });

  // Public Legal Pages
  app.get('/impressum', (req, res) => {
    res.render('impressum');
  });

  app.get('/datenschutzerklaerung', (req, res) => {
    res.render('datenschutz');
  });

  app.get('/datenschutz', (req, res) => {
    res.render('datenschutz');
  });

  app.get('/tos', (req, res) => {
    res.render('tos');
  });

  // --- RADIO MANAGEMENT ---
  app.get('/dashboard/radio', checkOwner, async (req, res) => {
    const guild = client.guilds.cache.get('1294669609349283925');
    let voiceChannels = [];
    if (guild) {
      voiceChannels = guild.channels.cache
        .filter(c => c.isVoiceBased())
        .map(c => ({ id: c.id, name: c.name }));
    }
    const currentRadioChannelId = await db.getRadioChannel('1294669609349283925');
    
    res.render('radio', { 
      user: req.session.user, 
      voiceChannels, 
      currentRadioChannelId,
      errorMsg: req.query.error, 
      successMsg: req.query.success 
    });
  });

  app.post('/dashboard/radio', checkOwner, async (req, res) => {
    const { action, channelId } = req.body;
    const guildId = '1294669609349283925';

    try {
      if (action === 'connect') {
        if (!channelId) return res.redirect('/dashboard/radio?error=Bitte wähle einen Kanal aus.');
        
        // Save to DB and Start
        await db.setRadioChannel(guildId, channelId);
        await startRadio(client, guildId, channelId);
        
        return res.redirect('/dashboard/radio?success=Bot erfolgreich verbunden und spielt Radio!');
      } else if (action === 'disconnect') {
        // Remove from DB and Stop
        await db.setRadioChannel(guildId, null);
        stopRadio(guildId);
        
        return res.redirect('/dashboard/radio?success=Bot erfolgreich vom Voice getrennt.');
      }
    } catch (err) {
      console.error('Fehler beim Radio:', err);
      return res.redirect('/dashboard/radio?error=Es gab einen Fehler bei der Aktion.');
    }
  });

  // --- GIVEAWAYS ---
  app.get('/dashboard/giveaways', checkAdmin, async (req, res) => {
    try {
      const allGiveaways = await db.getAllGiveaways();
      
      let channels = [];
      if (client.isReady()) {
         const guild = client.guilds.cache.get('1294669609349283925');
         if (guild) {
            channels = guild.channels.cache
              .filter(c => c.type === 0 || c.type === 5) // GuildText or GuildAnnouncement
              .map(c => ({ id: c.id, name: c.name }))
              .sort((a,b) => a.name.localeCompare(b.name));
         }
      }

      res.render('giveaways', { 
        user: req.session.user, 
        giveaways: allGiveaways,
        channels,
        errorMsg: req.query.error, 
        successMsg: req.query.success 
      });
    } catch(err) {
      console.error('Fehler beim Laden der Giveaways:', err);
      res.redirect('/dashboard?error=Fehler beim Laden der Giveaways');
    }
  });

  app.post('/dashboard/giveaways/create', checkAdmin, async (req, res) => {
    const { channelId, title, description, banner, hostedBy, hours, winnerCount, minXp } = req.body;
    
    if (!channelId || !title || !description || !hours) {
      return res.redirect('/dashboard/giveaways?error=Bitte alle Pflichtfelder ausfüllen');
    }

    try {
      const endsAt = Date.now() + (parseFloat(hours) * 60 * 60 * 1000);
      
      const giveawayId = await db.createGiveaway({
        channelId,
        messageId: 'pending',
        title,
        description,
        banner: banner || '',
        hostedBy: hostedBy || '',
        endsAt,
        winnerCount: parseInt(winnerCount) || 1,
        minXp: parseInt(minXp) || 0
      });

      // Send to discord
      if (client.isReady()) {
         const channel = client.channels.cache.get(channelId);
         if (channel) {
            let desc = description;
            if (hostedBy) desc += `\n\n**Gestiftet von:** ${hostedBy}`;
            desc += `\n**Endet:** <t:${Math.floor(endsAt/1000)}:R>`;
            desc += `\n**Gewinner:** ${parseInt(winnerCount) || 1}`;
            
            const embed = new EmbedBuilder()
              .setTitle(`🎉 ${title}`)
              .setDescription(desc)
              .setColor('#8b5cf6')
              .setFooter({ text: 'Klicke auf den Button, um teilzunehmen!' });
              
            if (banner) embed.setImage(banner);

            const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js');
            const row = new ActionRowBuilder().addComponents(
               new ButtonBuilder()
                 .setCustomId(`giveaway_join_${giveawayId}`)
                 .setLabel('🎉 Teilnehmen')
                 .setStyle(ButtonStyle.Primary)
            );

            const msg = await channel.send({ embeds: [embed], components: [row] });
            await db.updateGiveawayMessageId(giveawayId, msg.id);
         }
      }
      
      res.redirect('/dashboard/giveaways?success=Giveaway erfolgreich erstellt!');
    } catch(err) {
      console.error('Fehler beim Erstellen des Giveaways:', err);
      res.redirect('/dashboard/giveaways?error=Fehler beim Erstellen des Giveaways');
    }
  });

  app.post('/dashboard/giveaways/:id/end', checkAdmin, async (req, res) => {
    try {
      const id = req.params.id;
      const giveaway = await db.getGiveaway(id);
      if (!giveaway || giveaway.status !== 'active') {
        return res.redirect('/dashboard/giveaways?error=Giveaway nicht gefunden oder bereits beendet.');
      }

      const { endGiveaway } = await import('../giveaways.js');
      await endGiveaway(client, giveaway);

      res.redirect('/dashboard/giveaways?success=Giveaway wurde erfolgreich vorzeitig beendet und ausgelost!');
    } catch (err) {
      console.error(err);
      res.redirect('/dashboard/giveaways?error=Fehler beim Beenden.');
    }
  });

  app.post('/dashboard/giveaways/:id/delete', checkAdmin, async (req, res) => {
    try {
      const id = req.params.id;
      const giveaway = await db.getGiveaway(id);
      if (!giveaway) {
        return res.redirect('/dashboard/giveaways?error=Giveaway nicht gefunden.');
      }
      
      // Optionally delete the message on discord
      if (client.isReady() && giveaway.messageId !== 'pending') {
        try {
          const channel = client.channels.cache.get(giveaway.channelId);
          if (channel) {
            const message = await channel.messages.fetch(giveaway.messageId);
            if (message) await message.delete();
          }
        } catch (e) {
          // Ignore if message already deleted or missing perms
        }
      }

      await db.deleteGiveaway(id);

      res.redirect('/dashboard/giveaways?success=Giveaway wurde gelöscht.');
    } catch (err) {
      console.error(err);
      res.redirect('/dashboard/giveaways?error=Fehler beim Löschen.');
    }
  });

  // Server Start
  app.listen(PORT, () => {
    console.log(`Dashboard Web Server läuft auf Port ${PORT}`);
  });
}
