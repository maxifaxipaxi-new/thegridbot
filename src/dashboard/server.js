import express from 'express';
import session from 'express-session';
import axios from 'axios';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { db } from '../database/database.js';
import { deleteTicketChannel, createSupportPanel } from '../tickets.js';
import { createLobbyPanel, getOrCreateLobbyThread } from '../lobby-system.js';
import { updateUserXPFromDashboard, checkGridBoost, getRequiredXP, LEVEL_THRESHOLDS, LEVEL_ROLES } from '../leveling.js';
import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import multer from 'multer';
import { startRadio, stopRadio } from '../radio.js';
import { checkServerStatus, getExpirationInfo } from '../server-ping.js';
import { buildWrappedViewData, buildWrappedShareData, getLiveGuildSnapshot, formatVoiceDuration } from '../wrapped.js';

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
          level: userData.level || 0
        });
      }

      res.render('leaderboard', { leaderboard: leaderboardData });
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
      res.render('servers_public', { servers: enrichedServers });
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
              if (member.permissions.has(PermissionFlagsBits.Administrator)) {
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
      let weeklyNextText = 'Jetzt in Discord mit /weekly abholbar!';
      if (!weeklyClaimable) {
        const left = sevenDaysMs - weeklyDiff;
        const d = Math.floor(left / (1000 * 60 * 60 * 24));
        const h = Math.floor((left % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        weeklyNextText = `Wieder verfügbar in ${d} Tagen, ${h} Std.`;
      }

      const alerts = await db.getUserAlerts(userId);
      const dataSummary = await db.getUserDataSummary(userId);
      const wrappedEnabled = await db.isWrappedEnabled();
      const wrappedData = wrappedEnabled ? await buildWrappedViewData(client, GUILD_ID, userId) : null;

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

  app.post('/dashboard/delete-data', checkUser, handleDeleteUserData);
  app.post('/user/delete-data', checkUser, handleDeleteUserData);

  // ==========================================
  // THE GRID WRAPPED (Personal + Community + Share)
  // ==========================================

  app.post('/api/wrapped/share', checkUser, async (req, res) => {
    try {
      const wrappedEnabled = await db.isWrappedEnabled();
      const canAccessAdmin = Boolean(req.session.user.isOwner || req.session.user.isAdmin || req.session.user.isTeam);
      if (!wrappedEnabled && !canAccessAdmin) {
        return res.status(403).json({ error: 'Wrapped ist aktuell nicht freigeschaltet.' });
      }
      const year = parseInt(req.body?.year, 10) || db._getBerlinDateParts(Date.now()).year;
      const share = await db.getOrCreateWrappedShare(req.session.user.id, year);
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      res.json({
        shareId: share.shareId,
        sharePath: `/wrapped/share/${share.shareId}`,
        shareUrl: `${baseUrl}/wrapped/share/${share.shareId}`
      });
    } catch (err) {
      console.error('Fehler beim Erstellen des Wrapped Share-Links:', err);
      res.status(500).json({ error: 'Share-Link konnte nicht erstellt werden.' });
    }
  });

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

  app.get('/wrapped/share/:shareId', async (req, res) => {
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
      const shareUrl = `${req.protocol}://${req.get('host')}/wrapped/share/${share.shareId}`;

      res.render('wrapped_share', {
        share,
        shareCard,
        user: req.session.user || null,
        canAccessAdmin,
        shareUrl
      });
    } catch (err) {
      console.error('Fehler beim Laden des Shared Wrapped:', err);
      res.status(500).send('Fehler beim Laden der Wrapped-Karte.');
    }
  });

  const renderWrappedPage = async (req, res, requestedYear) => {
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
          existingShare = `${req.protocol}://${req.get('host')}/wrapped/share/${existingRow.shareId}`;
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
      console.error('Fehler beim Laden der Wrapped-Seite:', err);
      res.status(500).send('Fehler beim Laden der Wrapped-Seite.');
    }
  };

  app.get('/wrapped', (req, res) => renderWrappedPage(req, res, req.query.year));
  app.get('/wrapped/:year', (req, res) => renderWrappedPage(req, res, req.params.year));

  app.get('/admin', checkAuth, (req, res) => res.redirect('/management'));

  app.get('/management', checkAuth, async (req, res) => {
    // Determine Bot Status and Member count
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
      // Optionally fetch member count via REST if bot is offline
      try {
        const guildRes = await axios.get(`https://discord.com/api/guilds/${GUILD_ID}?with_counts=true`, {
          headers: { Authorization: `Bot ${BOT_TOKEN}` }
        });
        targetGuildMemberCount = guildRes.data.approximate_member_count || 'N/A';
      } catch (e) {
        // Ignore
      }
    }

    const stats = {
      guilds: totalGuilds,
      users: totalUsers,
      ping: botPing,
      botStatus: botStatus,
      targetGuildMembers: targetGuildMemberCount
    };

    const wrappedEnabled = await db.isWrappedEnabled();
    
    res.render('dashboard', { user: req.session.user, stats, wrappedEnabled, error: req.query.error, success: req.query.success });
  });

  app.get('/management/status', checkAuth, async (req, res) => {
    try {
      const live = getLiveGuildSnapshot(client, GUILD_ID);
      const history = await db.getStatusBoardStats();
      res.render('status_board', {
        user: req.session.user,
        live,
        history,
        formatVoiceDuration
      });
    } catch (err) {
      console.error('Fehler beim Laden des Live-Status-Boards:', err);
      res.redirect('/management?error=Fehler beim Laden des Live-Status-Boards');
    }
  });

  app.get('/api/management/status', checkAuth, async (req, res) => {
    try {
      const live = getLiveGuildSnapshot(client, GUILD_ID);
      const history = await db.getStatusBoardStats();
      res.json({ live, history });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/dashboard/wrapped/toggle', checkAdmin, async (req, res) => {
    try {
      const current = await db.isWrappedEnabled();
      await db.setWrappedEnabled(!current);
      const msg = !current
        ? 'the grid. Wrapped ist jetzt für alle User sichtbar!'
        : 'the grid. Wrapped wurde wieder für normale User verborgen.';
      res.redirect('/management?success=' + encodeURIComponent(msg));
    } catch (err) {
      console.error('Fehler beim Umschalten von Wrapped:', err);
      res.redirect('/management?error=' + encodeURIComponent('Fehler beim Ändern der Wrapped-Freischaltung.'));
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
    const tickets = await db.getTickets();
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

  // Ban Management Routes (Mods/Team)
  app.get('/dashboard/bans', checkAuth, async (req, res) => {
    let bans = [];
    if (client.isReady()) {
      try {
        const guild = await client.guilds.fetch(GUILD_ID);
        const fetchedBans = await guild.bans.fetch();
        bans = fetchedBans.map(ban => ({
          user: ban.user, // Passing the full user object so bans.ejs can access ban.user.tag and ban.user.displayAvatarURL
          userId: ban.user.id,
          reason: ban.reason || 'Kein Grund angegeben'
        }));
      } catch (err) {
        console.error('Fehler beim Abrufen der Bans:', err);
      }
    }
    
    // Pagination
    const page = parseInt(req.query.page) || 1;
    const limit = 10;
    const startIndex = (page - 1) * limit;
    const endIndex = page * limit;
    const totalPages = Math.ceil(bans.length / limit) || 1;
    const paginatedBans = bans.slice(startIndex, endIndex);

    res.render('bans', { user: req.session.user, bans: paginatedBans, currentPage: page, totalPages, errorMsg: req.query.error, successMsg: req.query.success });
  });

   // ==========================================
  // CREATOR PROGRAM (Redeem Codes)
  // ==========================================

  app.get('/dashboard/creator-program', checkAuth, async (req, res) => {
    try {
      const codes = await db.getAllRedeemCodes();
      res.render('creator_admin', { user: req.session.user, codes });
    } catch (err) {
      res.render('creator_admin', { user: req.session.user, codes: [], error: 'Fehler beim Laden der Codes.' });
    }
  });

  app.post('/api/creator-program/codes', checkAuth, async (req, res) => {
    try {
      let { code, xp } = req.body;
      if (!code) {
        // Generate random 8 chars
        code = Math.random().toString(36).substring(2, 10).toUpperCase();
      }
      if (!xp || isNaN(xp)) xp = 100;
      
      await db.createRedeemCode(code, parseInt(xp, 10));
      res.redirect('/dashboard/creator-program');
    } catch (err) {
      console.error(err);
      res.status(500).send('Fehler beim Erstellen des Codes');
    }
  });

  app.post('/api/creator-program/codes/:code/update', checkAuth, async (req, res) => {
    try {
      const code = req.params.code;
      const active = req.body.active === 'on' ? 1 : 0;
      const show_in_stream = req.body.show_in_stream === 'on' ? 1 : 0;
      
      // If setting show_in_stream to 1, deactivate others from stream
      if (show_in_stream === 1) {
        const dbInstance = await db.dbPromise;
        await dbInstance.run(`UPDATE redeem_codes SET show_in_stream = 0`);
      }
      
      await db.updateRedeemCode(code, active, show_in_stream);
      res.redirect('/dashboard/creator-program');
    } catch (err) {
      console.error(err);
      res.status(500).send('Fehler beim Aktualisieren des Codes');
    }
  });

  app.post('/api/creator-program/codes/:code/delete', checkAuth, async (req, res) => {
    try {
      await db.deleteRedeemCode(req.params.code);
      res.redirect('/dashboard/creator-program');
    } catch (err) {
      console.error(err);
      res.status(500).send('Fehler beim Löschen des Codes');
    }
  });

  // OBS Overlay View (No auth required)
  app.get('/creator-program/overlay', (req, res) => {
    res.render('creator_overlay');
  });

  // API for OBS Overlay polling
  app.get('/api/creator-program/redeem/current', async (req, res) => {
    try {
      const codes = await db.getAllRedeemCodes();
      // Find the first code that is both active and show_in_stream
      const currentCode = codes.find(c => c.active === 1 && c.show_in_stream === 1);
      
      if (currentCode) {
        res.json({ active: true, code: currentCode.code });
      } else {
        res.json({ active: false });
      }
    } catch (err) {
      res.status(500).json({ active: false });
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

  // XP Management Routes (Mods/Team)
  app.get('/dashboard/xp', checkAuth, async (req, res) => {
    let rawUsersList = [];
    try {
      const allUsers = await db.getAllUsers();
      
      for (const [userId, userData] of Object.entries(allUsers)) {
        rawUsersList.push({ 
          id: userId, 
          xp: userData.xp, 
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

  app.post('/dashboard/xp/edit', checkAuth, async (req, res) => {
    const { userId, newXp } = req.body;
    if (!userId || newXp === undefined) return res.redirect('/dashboard/xp?error=Bitte alle Felder ausfüllen');
    
    try {
      await updateUserXPFromDashboard(client, userId, newXp);
      res.redirect('/dashboard/xp?success=XP und Level erfolgreich aktualisiert');
    } catch(err) {
      console.error('Fehler beim Aktualisieren der XP:', err);
      res.redirect('/dashboard/xp?error=Fehler beim Aktualisieren');
    }
  });

  app.post('/dashboard/xp/delete', checkAuth, async (req, res) => {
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
  app.get('/dashboard/giveaways', checkAuth, async (req, res) => {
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

  app.post('/dashboard/giveaways/create', checkAuth, async (req, res) => {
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

  app.post('/dashboard/giveaways/:id/end', checkAuth, async (req, res) => {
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

  app.post('/dashboard/giveaways/:id/delete', checkAuth, async (req, res) => {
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
