import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(__dirname, 'db.sqlite');

class Database {
  constructor() {
    this.writeQueue = Promise.resolve();
    this.dbPromise = this.init();
    this.readyPromise = this.dbPromise
      .then(() => this.importExistingWrappedData())
      .then((res) => {
        if (res?.imported) {
          console.log(`[Wrapped] Bestehende Daten erfolgreich importiert:`, res);
        }
      })
      .catch(err => {
        console.error('[Wrapped] Fehler beim Initial-Import:', err);
      });
  }

  withWriteLock(fn) {
    const run = this.writeQueue.then(() => fn());
    this.writeQueue = run.catch(() => {});
    return run;
  }

  async init() {
    const db = await open({
      filename: dbPath,
      driver: sqlite3.Database
    });

    // Create tables
    await db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        xp INTEGER DEFAULT 0,
        level INTEGER DEFAULT 1,
        lastMessageTimestamp INTEGER DEFAULT 0,
        dailyVoicePoints INTEGER DEFAULT 0,
        dailyVoiceReset INTEGER DEFAULT 0,
        hasBonus INTEGER DEFAULT 0,
        lastWeeklyTimestamp INTEGER DEFAULT 0,
        lastPenaltyTimestamp INTEGER DEFAULT 0
      );
      
      CREATE TABLE IF NOT EXISTS guilds (
        id TEXT PRIMARY KEY,
        radioChannelId TEXT
      );
      
      CREATE TABLE IF NOT EXISTS announcements_twitch (
        username TEXT PRIMARY KEY,
        discordUserId TEXT
      );
      
      CREATE TABLE IF NOT EXISTS announcements_posted_streams (
        streamId TEXT PRIMARY KEY,
        timestamp INTEGER
      );
      
      CREATE TABLE IF NOT EXISTS redeem_codes (
        code TEXT PRIMARY KEY,
        xp INTEGER,
        active INTEGER DEFAULT 0,
        show_in_stream INTEGER DEFAULT 0,
        createdAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS redeem_history (
        userId TEXT,
        code TEXT,
        redeemedAt INTEGER,
        PRIMARY KEY (userId, code)
      );

      CREATE TABLE IF NOT EXISTS dynamic_channels (
        channelId TEXT PRIMARY KEY,
        ownerId TEXT
      );
      
      CREATE TABLE IF NOT EXISTS support_tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channelId TEXT UNIQUE,
        userId TEXT,
        status TEXT,
        claimedBy TEXT,
        createdAt INTEGER,
        closedAt INTEGER
      );
      
      CREATE TABLE IF NOT EXISTS giveaways (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channelId TEXT,
        messageId TEXT,
        title TEXT,
        description TEXT,
        banner TEXT,
        hostedBy TEXT,
        endsAt INTEGER,
        winnerCount INTEGER DEFAULT 1,
        minXp INTEGER DEFAULT 0,
        status TEXT DEFAULT 'active'
      );
      
      CREATE TABLE IF NOT EXISTS giveaway_entries (
        giveawayId INTEGER,
        userId TEXT,
        PRIMARY KEY (giveawayId, userId)
      );
      
      CREATE TABLE IF NOT EXISTS tickets (
        channelId TEXT PRIMARY KEY,
        userId TEXT,
        username TEXT,
        createdAt INTEGER,
        status TEXT
      );

      CREATE TABLE IF NOT EXISTS partners (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        link TEXT NOT NULL,
        createdAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS games (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE,
        platform TEXT,
        addedBy TEXT,
        createdAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS game_suggestions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        platform TEXT,
        userId TEXT,
        status TEXT DEFAULT 'pending',
        createdAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS user_lobby_alerts (
        userId TEXT,
        gameId INTEGER,
        noPing INTEGER DEFAULT 0,
        createdAt INTEGER,
        PRIMARY KEY (userId, gameId)
      );

      CREATE TABLE IF NOT EXISTS lobby_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        messageId TEXT UNIQUE,
        channelId TEXT,
        threadId TEXT,
        userId TEXT,
        gameName TEXT,
        code TEXT,
        note TEXT,
        createdAt INTEGER,
        expiresAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS lfg_threads (
        threadId TEXT PRIMARY KEY,
        channelId TEXT,
        creatorId TEXT,
        gameName TEXT,
        createdAt INTEGER,
        expiresAt INTEGER,
        status TEXT DEFAULT 'active'
      );

      CREATE TABLE IF NOT EXISTS lfg_cooldowns (
        userId TEXT PRIMARY KEY,
        lastUsed INTEGER
      );

      CREATE TABLE IF NOT EXISTS lobby_config (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS community_servers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER,
        game_type TEXT NOT NULL,
        description TEXT,
        password TEXT,
        expires_at INTEGER,
        additional_info TEXT,
        is_active INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        createdAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS server_status_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_id INTEGER,
        online INTEGER,
        latency INTEGER,
        checked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_status_logs_server_time ON server_status_logs(server_id, checked_at);

      CREATE TABLE IF NOT EXISTS wrapped_meta (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS wrapped_user_yearly (
        year INTEGER NOT NULL,
        userId TEXT NOT NULL,
        xp_imported INTEGER DEFAULT 0,
        xp_earned_chat INTEGER DEFAULT 0,
        xp_earned_voice INTEGER DEFAULT 0,
        xp_earned_codes INTEGER DEFAULT 0,
        xp_earned_weekly INTEGER DEFAULT 0,
        messages_count INTEGER DEFAULT 0,
        bonus_messages INTEGER DEFAULT 0,
        voice_minutes INTEGER DEFAULT 0,
        codes_redeemed INTEGER DEFAULT 0,
        weekly_claims INTEGER DEFAULT 0,
        giveaways_joined INTEGER DEFAULT 0,
        giveaways_won INTEGER DEFAULT 0,
        lfg_created INTEGER DEFAULT 0,
        lobby_codes_shared INTEGER DEFAULT 0,
        dynamic_vcs_created INTEGER DEFAULT 0,
        tickets_opened INTEGER DEFAULT 0,
        commands_used INTEGER DEFAULT 0,
        peak_hour_counts TEXT DEFAULT '{}',
        monthly_activity TEXT DEFAULT '{}',
        updated_at INTEGER DEFAULT 0,
        PRIMARY KEY (year, userId)
      );
      CREATE INDEX IF NOT EXISTS idx_wrapped_user_year ON wrapped_user_yearly(year);

      CREATE TABLE IF NOT EXISTS wrapped_user_games (
        year INTEGER NOT NULL,
        userId TEXT NOT NULL,
        gameName TEXT NOT NULL,
        play_minutes INTEGER DEFAULT 0,
        sessions_count INTEGER DEFAULT 0,
        lfg_count INTEGER DEFAULT 0,
        lobby_codes_count INTEGER DEFAULT 0,
        alert_subscribed INTEGER DEFAULT 0,
        PRIMARY KEY (year, userId, gameName)
      );

      CREATE TABLE IF NOT EXISTS wrapped_server_yearly (
        year INTEGER PRIMARY KEY,
        total_messages INTEGER DEFAULT 0,
        total_voice_minutes INTEGER DEFAULT 0,
        total_xp_earned INTEGER DEFAULT 0,
        total_streams_detected INTEGER DEFAULT 0,
        total_streams_announced INTEGER DEFAULT 0,
        total_giveaways_ended INTEGER DEFAULT 0,
        total_giveaway_entries INTEGER DEFAULT 0,
        total_lfg_created INTEGER DEFAULT 0,
        total_lobby_codes INTEGER DEFAULT 0,
        total_dynamic_vcs INTEGER DEFAULT 0,
        total_codes_redeemed INTEGER DEFAULT 0,
        total_tickets_opened INTEGER DEFAULT 0,
        total_new_members INTEGER DEFAULT 0,
        monthly_activity TEXT DEFAULT '{}',
        updated_at INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS wrapped_twitch_yearly (
        year INTEGER NOT NULL,
        username TEXT NOT NULL,
        streams_detected INTEGER DEFAULT 0,
        streams_announced INTEGER DEFAULT 0,
        last_game TEXT DEFAULT '',
        games_played TEXT DEFAULT '{}',
        PRIMARY KEY (year, username)
      );

      CREATE TABLE IF NOT EXISTS wrapped_game_yearly (
        year INTEGER NOT NULL,
        gameName TEXT NOT NULL,
        play_minutes INTEGER DEFAULT 0,
        sessions_count INTEGER DEFAULT 0,
        lfg_count INTEGER DEFAULT 0,
        lobby_codes_count INTEGER DEFAULT 0,
        alerts_count INTEGER DEFAULT 0,
        PRIMARY KEY (year, gameName)
      );

      CREATE TABLE IF NOT EXISTS wrapped_shares (
        shareId TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        year INTEGER NOT NULL,
        createdAt INTEGER DEFAULT 0,
        UNIQUE(userId, year)
      );

      CREATE TABLE IF NOT EXISTS status_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        online_count INTEGER DEFAULT 0,
        idle_count INTEGER DEFAULT 0,
        dnd_count INTEGER DEFAULT 0,
        voice_count INTEGER DEFAULT 0,
        playing_count INTEGER DEFAULT 0,
        total_members INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_status_snapshots_ts ON status_snapshots(timestamp);

      CREATE TABLE IF NOT EXISTS user_presence_daily (
        date_key TEXT NOT NULL,
        userId TEXT NOT NULL,
        online_minutes INTEGER DEFAULT 0,
        voice_minutes INTEGER DEFAULT 0,
        playing_minutes INTEGER DEFAULT 0,
        last_seen INTEGER DEFAULT 0,
        last_voice_seen INTEGER DEFAULT 0,
        PRIMARY KEY (date_key, userId)
      );
      CREATE INDEX IF NOT EXISTS idx_user_presence_last_seen ON user_presence_daily(last_seen);

      CREATE TABLE IF NOT EXISTS user_xp_history (
        date_key TEXT NOT NULL,
        userId TEXT NOT NULL,
        xp_earned INTEGER DEFAULT 0,
        frogis_earned INTEGER DEFAULT 0,
        PRIMARY KEY (date_key, userId)
      );
      CREATE INDEX IF NOT EXISTS idx_user_xp_history_user ON user_xp_history(userId, date_key);

      CREATE TABLE IF NOT EXISTS user_store_unlocks (
        userId TEXT NOT NULL,
        itemId TEXT NOT NULL,
        unlocked_at INTEGER NOT NULL,
        PRIMARY KEY (userId, itemId)
      );

      CREATE TABLE IF NOT EXISTS giveaway_extra_tickets (
        giveawayId INTEGER NOT NULL,
        userId TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (giveawayId, userId)
      );

      CREATE TABLE IF NOT EXISTS frogi_gifts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        senderId TEXT NOT NULL,
        recipientId TEXT NOT NULL,
        amount INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_frogi_gifts_sender ON frogi_gifts(senderId, created_at);

      CREATE TABLE IF NOT EXISTS soundboard_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId TEXT NOT NULL,
        sound_name TEXT NOT NULL,
        sound_url TEXT NOT NULL,
        status TEXT DEFAULT 'pending',
        reviewed_by TEXT DEFAULT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS season_advent_claims (
        year INTEGER NOT NULL,
        userId TEXT NOT NULL,
        day INTEGER NOT NULL,
        reward_label TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY (year, userId, day)
      );

      CREATE TABLE IF NOT EXISTS season_newyear_claims (
        year INTEGER NOT NULL,
        userId TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY (year, userId)
      );

      CREATE TABLE IF NOT EXISTS season_easter_claims (
        year INTEGER NOT NULL,
        userId TEXT NOT NULL,
        eggId TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY (year, userId, eggId)
      );

      CREATE TABLE IF NOT EXISTS user_warnings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId TEXT NOT NULL,
        moderatorId TEXT NOT NULL,
        moderatorTag TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mod_action_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        targetUserId TEXT NOT NULL,
        targetTag TEXT NOT NULL,
        moderatorId TEXT NOT NULL,
        moderatorTag TEXT NOT NULL,
        details TEXT DEFAULT '',
        reason TEXT DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS store_purchases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId TEXT NOT NULL,
        itemId TEXT NOT NULL,
        itemName TEXT NOT NULL,
        price INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_store_purchases_ts ON store_purchases(created_at);

      CREATE TABLE IF NOT EXISTS user_achievements (
        userId TEXT NOT NULL,
        achievementId TEXT NOT NULL,
        unlocked_at INTEGER NOT NULL,
        PRIMARY KEY (userId, achievementId)
      );

      CREATE TABLE IF NOT EXISTS user_weekly_quests (
        week_key TEXT NOT NULL,
        userId TEXT NOT NULL,
        questId TEXT NOT NULL,
        progress INTEGER DEFAULT 0,
        claimed INTEGER DEFAULT 0,
        PRIMARY KEY (week_key, userId, questId)
      );
    `);

    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN online_minutes INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN blackjack_games INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN blackjack_wins INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN blackjack_losses INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN blackjack_pushes INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN blackjack_wagered INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_yearly ADD COLUMN blackjack_net_frogis INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_server_yearly ADD COLUMN peak_online_users INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_server_yearly ADD COLUMN peak_voice_users INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_server_yearly ADD COLUMN total_blackjack_games INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_server_yearly ADD COLUMN total_blackjack_wagered INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN play_disclaimer_accepted INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN xp_boost_expires_at INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN color_role_id TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN color_role_hex TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN color_role_expires_at INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN active_title TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN active_accent TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN leaderboard_highlight_expires_at INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN active_card_theme TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN status_quote TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN stream_highlight_expires_at INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN vc_boost_expires_at INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN vc_preset_template TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN leaderboard_highlight_enabled INTEGER DEFAULT 1'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN soundboard_slots INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec("ALTER TABLE redeem_codes ADD COLUMN reward_type TEXT DEFAULT 'frogis'"); } catch (err) {}
    try { await db.exec('ALTER TABLE redeem_codes ADD COLUMN frogis_amount INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE redeem_codes ADD COLUMN item_id TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE redeem_codes ADD COLUMN max_uses INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE redeem_codes ADD COLUMN uses_count INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN weekly_streak INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec("ALTER TABLE tickets ADD COLUMN transcript TEXT DEFAULT ''"); } catch (err) {}
    try { await db.exec('ALTER TABLE tickets ADD COLUMN closed_by TEXT DEFAULT NULL'); } catch (err) {}
    try { await db.exec('ALTER TABLE tickets ADD COLUMN closed_by_tag TEXT DEFAULT NULL'); } catch (err) {}

    try { await db.exec('ALTER TABLE wrapped_user_games ADD COLUMN play_minutes INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_user_games ADD COLUMN sessions_count INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_game_yearly ADD COLUMN play_minutes INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE wrapped_game_yearly ADD COLUMN sessions_count INTEGER DEFAULT 0'); } catch (err) {}

    // Remove lobby-derived game entries so only actually played games appear in Wrapped
    try {
      const cleaned = await db.get('SELECT value FROM wrapped_meta WHERE key = ?', ['wrapped_v2_clean_lobby_games']);
      if (!cleaned || cleaned.value !== '1') {
        await db.run('DELETE FROM wrapped_user_games WHERE COALESCE(play_minutes, 0) = 0 AND COALESCE(sessions_count, 0) = 0');
        await db.run('DELETE FROM wrapped_game_yearly WHERE COALESCE(play_minutes, 0) = 0 AND COALESCE(sessions_count, 0) = 0');
        await db.run('INSERT OR REPLACE INTO wrapped_meta (key, value) VALUES (?, ?)', ['wrapped_v2_clean_lobby_games', '1']);
      }
    } catch (err) {}

    try {
      await db.exec('ALTER TABLE users ADD COLUMN hasBonus INTEGER DEFAULT 0');
    } catch (err) {
      // Column might already exist, ignore error
    }

    try { await db.exec('ALTER TABLE users ADD COLUMN frogis INTEGER DEFAULT 0'); } catch (err) {}
    try { await db.exec('ALTER TABLE users ADD COLUMN frogi_xp_remainder INTEGER DEFAULT 0'); } catch (err) {}

    // One-time backfill: 1 Frogi per 10 XP for all existing users
    try {
      const frogiMigrated = await db.get('SELECT value FROM wrapped_meta WHERE key = ?', ['frogis_v1_backfill']);
      if (!frogiMigrated || frogiMigrated.value !== '1') {
        await db.run('UPDATE users SET frogis = COALESCE(xp, 0) / 10, frogi_xp_remainder = COALESCE(xp, 0) % 10');
        await db.run('INSERT OR REPLACE INTO wrapped_meta (key, value) VALUES (?, ?)', ['frogis_v1_backfill', '1']);
      }
    } catch (err) {}

    try {
      await db.exec('ALTER TABLE users ADD COLUMN lastWeeklyTimestamp INTEGER DEFAULT 0');
    } catch (err) {
      // Column might already exist
    }

    try {
      await db.exec('ALTER TABLE users ADD COLUMN lastPenaltyTimestamp INTEGER DEFAULT 0');
    } catch (err) {
      // Column might already exist
    }

    try {
      await db.exec('ALTER TABLE guilds ADD COLUMN radioChannelId TEXT');
    } catch (err) {}

    try {
      await db.exec('ALTER TABLE announcements_twitch ADD COLUMN discordUserId TEXT');
    } catch (err) {}

    try {
      const partnerCount = await db.get('SELECT COUNT(*) as count FROM partners');
      if (partnerCount && partnerCount.count === 0) {
        await db.run(
          `INSERT INTO partners (name, description, link, createdAt) VALUES (?, ?, ?, ?)`,
          [
            'Frogly Studios',
            'Frogly Studios ist ein innovatives Game- und Softwarestudio, welches durch seinen erstklassigen Support die Entwicklung und den Betrieb dieses Bots (the grid.) maßgeblich ermöglicht.',
            'https://frogly.fun',
            Date.now()
          ]
        );
      }
    } catch (err) {}

    try {
      const serverCount = await db.get('SELECT COUNT(*) as count FROM community_servers');
      if (serverCount && serverCount.count === 0) {
        // Seed default example community servers
        const thirtyDaysFromNow = Date.now() + 30 * 24 * 60 * 60 * 1000;
        await db.run(
          `INSERT INTO community_servers (name, host, port, game_type, description, password, expires_at, additional_info, is_active, sort_order, createdAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            'the grid. Minecraft Survival',
            'mc.thegridcom.org',
            25565,
            'Minecraft',
            'Unser offizieller Vanilla Survival Server mit Grief-Protection und aktiver Community!',
            '',
            thirtyDaysFromNow,
            'Version 1.21.1 Java & Bedrock Support (Port 19132)',
            1,
            1,
            Date.now()
          ]
        );
      }
    } catch (err) {}

    return db;
  }

  // --- Guilds ---
  async setRadioChannel(guildId, channelId) {
    const db = await this.dbPromise;
    if (channelId === null) {
      // Disconnect/Remove radio channel
      await db.run('INSERT INTO guilds (id, radioChannelId) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET radioChannelId = NULL', [guildId, null]);
    } else {
      await db.run('INSERT INTO guilds (id, radioChannelId) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET radioChannelId = excluded.radioChannelId', [guildId, channelId]);
    }
  }

  async getRadioChannel(guildId) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT radioChannelId FROM guilds WHERE id = ?', [guildId]);
    return row ? row.radioChannelId : null;
  }

  async getAllGuildConfigs() {
    const db = await this.dbPromise;
    const rows = await db.all('SELECT id FROM guilds');
    const result = {};
    for (const r of rows) result[r.id] = {};
    return result;
  }

  // --- Announcements ---
  async getAnnouncementsConfig() {
    const db = await this.dbPromise;
    const twitch = await db.all('SELECT username, discordUserId FROM announcements_twitch');
    const streams = await db.all('SELECT streamId FROM announcements_posted_streams ORDER BY timestamp DESC LIMIT 100');
    
    return {
      twitch: twitch,
      postedStreams: streams.map(r => r.streamId)
    };
  }

  async addTwitchStreamer(username, discordUserId) {
    const db = await this.dbPromise;
    await db.run('INSERT OR REPLACE INTO announcements_twitch (username, discordUserId) VALUES (?, ?)', [username, discordUserId]);
  }

  async removeTwitchStreamer(username) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM announcements_twitch WHERE username = ?', [username]);
  }

  async hasPostedStream(streamId) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT 1 FROM announcements_posted_streams WHERE streamId = ?', [streamId]);
    return !!row;
  }

  async markStreamPosted(streamId) {
    const db = await this.dbPromise;
    await db.run('INSERT OR IGNORE INTO announcements_posted_streams (streamId, timestamp) VALUES (?, ?)', [streamId, Date.now()]);
  }

  // --- Dynamic Voice Channels ---
  async addDynamicChannel(channelId, ownerId) {
    const db = await this.dbPromise;
    await db.run('INSERT OR REPLACE INTO dynamic_channels (channelId, ownerId) VALUES (?, ?)', [channelId, ownerId]);
  }

  async removeDynamicChannel(channelId) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM dynamic_channels WHERE channelId = ?', [channelId]);
  }

  async getDynamicChannelOwner(channelId) {
    const db = await this.dbPromise;
    const result = await db.get('SELECT ownerId FROM dynamic_channels WHERE channelId = ?', [channelId]);
    return result ? result.ownerId : null;
  }

  async isDynamicChannel(channelId) {
    const db = await this.dbPromise;
    const result = await db.get('SELECT 1 FROM dynamic_channels WHERE channelId = ?', [channelId]);
    return !!result;
  }

  // --- Giveaways ---
  async createGiveaway(data) {
    const db = await this.dbPromise;
    const result = await db.run(`
      INSERT INTO giveaways (channelId, messageId, title, description, banner, hostedBy, endsAt, winnerCount, minXp, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      data.channelId,
      data.messageId,
      data.title,
      data.description,
      data.banner || '',
      data.hostedBy || '',
      data.endsAt,
      data.winnerCount || 1,
      data.minXp || 0,
      'active'
    ]);
    return result.lastID;
  }

  async getActiveGiveaways() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM giveaways WHERE status = "active"');
  }

  async getAllGiveaways() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM giveaways ORDER BY endsAt DESC');
  }

  async getGiveaway(id) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM giveaways WHERE id = ?', [id]);
  }

  async updateGiveawayMessageId(id, messageId) {
    const db = await this.dbPromise;
    await db.run('UPDATE giveaways SET messageId = ? WHERE id = ?', [messageId, id]);
  }

  async endGiveaway(id) {
    const db = await this.dbPromise;
    await db.run('UPDATE giveaways SET status = "ended" WHERE id = ?', [id]);
  }

  async addGiveawayEntry(giveawayId, userId) {
    const db = await this.dbPromise;
    await db.run('INSERT OR IGNORE INTO giveaway_entries (giveawayId, userId) VALUES (?, ?)', [giveawayId, userId]);
  }

  async getGiveawayEntries(giveawayId) {
    const db = await this.dbPromise;
    const entries = await db.all('SELECT userId FROM giveaway_entries WHERE giveawayId = ?', [giveawayId]);
    return entries.map(e => e.userId);
  }

  async hasUserEnteredGiveaway(giveawayId, userId) {
    const db = await this.dbPromise;
    const result = await db.get('SELECT 1 FROM giveaway_entries WHERE giveawayId = ? AND userId = ?', [giveawayId, userId]);
    return !!result;
  }

  // --- Tickets ---
  async createTicket(channelId, userId, username) {
    const db = await this.dbPromise;
    await db.run('INSERT INTO tickets (channelId, userId, username, createdAt, status) VALUES (?, ?, ?, ?, ?) ON CONFLICT(channelId) DO UPDATE SET userId = excluded.userId, username = excluded.username, createdAt = excluded.createdAt, status = excluded.status', [channelId, userId, username, Date.now(), 'open']);
  }

  async closeTicket(channelId) {
    const db = await this.dbPromise;
    await db.run('UPDATE tickets SET status = ? WHERE channelId = ?', ['closed', channelId]);
  }

  async reopenTicket(channelId) {
    const db = await this.dbPromise;
    await db.run('UPDATE tickets SET status = ? WHERE channelId = ?', ['open', channelId]);
  }

  async deleteTicket(channelId) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM tickets WHERE channelId = ?', [channelId]);
  }

  async getTickets() {
    const db = await this.dbPromise;
    const rows = await db.all('SELECT * FROM tickets');
    const result = {};
    for (const r of rows) {
      result[r.channelId] = {
        userId: r.userId,
        username: r.username,
        createdAt: r.createdAt,
        status: r.status
      };
    }
    return result;
  }

  async getUserProfile(userId) {
    const db = await this.dbPromise;
    return await db.get(
      'SELECT id, xp, level, lastMessageTimestamp, dailyVoicePoints, dailyVoiceReset, hasBonus, lastWeeklyTimestamp, lastPenaltyTimestamp, frogis, frogi_xp_remainder, COALESCE(weekly_streak, 0) as weekly_streak, COALESCE(play_disclaimer_accepted, 0) as play_disclaimer_accepted FROM users WHERE id = ?',
      [userId]
    );
  }

  async getUserDataSummary(userId) {
    const db = await this.dbPromise;
    const [
      userRow,
      redeemCount,
      giveawayCount,
      alertCount,
      suggestionCount,
      dynamicVcCount,
      lobbyCodeCount,
      lfgCount,
      ticketCount,
      supportTicketCount,
      twitchRow,
      wrappedCount
    ] = await Promise.all([
      db.get('SELECT xp, level FROM users WHERE id = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM redeem_history WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM giveaway_entries WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM user_lobby_alerts WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM game_suggestions WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM dynamic_channels WHERE ownerId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM lobby_codes WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM lfg_threads WHERE creatorId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM tickets WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM support_tickets WHERE userId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM announcements_twitch WHERE discordUserId = ?', [userId]),
      db.get('SELECT COUNT(*) as c FROM wrapped_user_yearly WHERE userId = ?', [userId])
    ]);

    return {
      hasUserRecord: !!userRow,
      xp: userRow ? userRow.xp : 0,
      level: userRow ? userRow.level : 0,
      redeemCodes: redeemCount?.c || 0,
      giveawayEntries: giveawayCount?.c || 0,
      lobbyAlerts: alertCount?.c || 0,
      gameSuggestions: suggestionCount?.c || 0,
      dynamicChannels: dynamicVcCount?.c || 0,
      lobbyCodes: lobbyCodeCount?.c || 0,
      lfgThreads: lfgCount?.c || 0,
      tickets: (ticketCount?.c || 0) + (supportTicketCount?.c || 0),
      twitchLinked: (twitchRow?.c || 0) > 0,
      wrappedYears: wrappedCount?.c || 0
    };
  }

  async deleteAllUserData(userId) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await db.run('BEGIN TRANSACTION');
      try {
        const queries = [
          ['DELETE FROM users WHERE id = ?', [userId]],
          ['DELETE FROM redeem_history WHERE userId = ?', [userId]],
          ['DELETE FROM giveaway_entries WHERE userId = ?', [userId]],
          ['DELETE FROM user_lobby_alerts WHERE userId = ?', [userId]],
          ['DELETE FROM lfg_cooldowns WHERE userId = ?', [userId]],
          ['DELETE FROM game_suggestions WHERE userId = ?', [userId]],
          ['DELETE FROM dynamic_channels WHERE ownerId = ?', [userId]],
          ['DELETE FROM lobby_codes WHERE userId = ?', [userId]],
          ['DELETE FROM lfg_threads WHERE creatorId = ?', [userId]],
          ['DELETE FROM tickets WHERE userId = ?', [userId]],
          ['DELETE FROM support_tickets WHERE userId = ?', [userId]],
          ['UPDATE support_tickets SET claimedBy = NULL WHERE claimedBy = ?', [userId]],
          ['DELETE FROM announcements_twitch WHERE discordUserId = ?', [userId]],
          ['DELETE FROM wrapped_user_yearly WHERE userId = ?', [userId]],
          ['DELETE FROM wrapped_user_games WHERE userId = ?', [userId]],
          ['DELETE FROM wrapped_shares WHERE userId = ?', [userId]],
          ['DELETE FROM user_presence_daily WHERE userId = ?', [userId]],
          ['DELETE FROM user_xp_history WHERE userId = ?', [userId]],
          ['DELETE FROM user_store_unlocks WHERE userId = ?', [userId]],
          ['DELETE FROM giveaway_extra_tickets WHERE userId = ?', [userId]],
          ['DELETE FROM frogi_gifts WHERE senderId = ? OR recipientId = ?', [userId, userId]],
          ['DELETE FROM soundboard_requests WHERE userId = ?', [userId]],
          ['DELETE FROM season_advent_claims WHERE userId = ?', [userId]],
          ['DELETE FROM season_newyear_claims WHERE userId = ?', [userId]],
          ['DELETE FROM season_easter_claims WHERE userId = ?', [userId]],
          ['DELETE FROM user_warnings WHERE userId = ?', [userId]],
          ['DELETE FROM store_purchases WHERE userId = ?', [userId]],
          ['DELETE FROM user_achievements WHERE userId = ?', [userId]],
          ['DELETE FROM user_weekly_quests WHERE userId = ?', [userId]]
        ];

        for (const [sql, params] of queries) {
          await db.run(sql, params);
        }

        // Optional legacy tables that might only exist in migrated databases
        try {
          await db.run('DELETE FROM birthdays WHERE userId = ?', [userId]);
        } catch (e) {}

        await db.run('COMMIT');
        return true;
      } catch (err) {
        await db.run('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }

  // --- Leveling & XP & Frogis ---
  applyXpAndFrogis(userData, xpToAdd) {
    const amount = Math.max(0, parseInt(xpToAdd, 10) || 0);
    userData.xp = (userData.xp || 0) + amount;
    const totalRem = (userData.frogi_xp_remainder || 0) + amount;
    const earnedFrogis = Math.floor(totalRem / 10);
    userData.frogi_xp_remainder = totalRem % 10;
    userData.frogis = (userData.frogis || 0) + earnedFrogis;
    return earnedFrogis;
  }

  async getUser(userId) {
    const db = await this.dbPromise;
    let user = await db.get('SELECT xp, level, lastMessageTimestamp, dailyVoicePoints, dailyVoiceReset, hasBonus, lastWeeklyTimestamp, lastPenaltyTimestamp, frogis, frogi_xp_remainder FROM users WHERE id = ?', [userId]);
    if (!user) {
      user = { xp: 0, level: 0, lastMessageTimestamp: 0, dailyVoicePoints: 0, dailyVoiceReset: 0, hasBonus: 0, lastWeeklyTimestamp: 0, lastPenaltyTimestamp: 0, frogis: 0, frogi_xp_remainder: 0 };
      await db.run('INSERT INTO users (id, xp, level, lastMessageTimestamp, dailyVoicePoints, dailyVoiceReset, hasBonus, lastWeeklyTimestamp, lastPenaltyTimestamp, frogis, frogi_xp_remainder) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [userId, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }
    return user;
  }

  async updateUser(userId, userData) {
    const db = await this.dbPromise;
    await db.run(`
      INSERT INTO users (id, xp, level, lastMessageTimestamp, dailyVoicePoints, dailyVoiceReset, hasBonus, lastWeeklyTimestamp, lastPenaltyTimestamp, frogis, frogi_xp_remainder)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        xp = excluded.xp,
        level = excluded.level,
        lastMessageTimestamp = excluded.lastMessageTimestamp,
        dailyVoicePoints = excluded.dailyVoicePoints,
        dailyVoiceReset = excluded.dailyVoiceReset,
        hasBonus = excluded.hasBonus,
        lastWeeklyTimestamp = excluded.lastWeeklyTimestamp,
        lastPenaltyTimestamp = excluded.lastPenaltyTimestamp,
        frogis = excluded.frogis,
        frogi_xp_remainder = excluded.frogi_xp_remainder
    `, [userId, userData.xp, userData.level, userData.lastMessageTimestamp, userData.dailyVoicePoints, userData.dailyVoiceReset, userData.hasBonus || 0, userData.lastWeeklyTimestamp || 0, userData.lastPenaltyTimestamp || 0, userData.frogis || 0, userData.frogi_xp_remainder || 0]);
  }

  async setUserFrogis(userId, newFrogis) {
    const db = await this.dbPromise;
    const val = Math.max(0, parseInt(newFrogis, 10) || 0);
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
      const current = row?.frogis || 0;
      const delta = val - current;
      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [val, userId]);
      if (delta !== 0) {
        await this._recordUserXpHistoryLocked(db, userId, 0, delta);
      }
    });
  }

  async setPlayDisclaimerAccepted(userId) {
    const db = await this.dbPromise;
    await this.getUser(userId);
    await db.run('UPDATE users SET play_disclaimer_accepted = 1 WHERE id = ?', [userId]);
  }

  async getUserCosmetics(userId) {
    const db = await this.dbPromise;
    await this.getUser(userId);
    const row = await db.get(
      `SELECT xp_boost_expires_at, color_role_id, color_role_hex, color_role_expires_at,
              active_title, active_accent, leaderboard_highlight_expires_at,
              active_card_theme, status_quote, stream_highlight_expires_at,
              vc_boost_expires_at, vc_preset_template, leaderboard_highlight_enabled,
              soundboard_slots
       FROM users WHERE id = ?`,
      [userId]
    );
    const unlockRows = await db.all('SELECT itemId FROM user_store_unlocks WHERE userId = ?', [userId]);
    return {
      xpBoostExpiresAt: row?.xp_boost_expires_at || 0,
      colorRoleId: row?.color_role_id || null,
      colorRoleHex: row?.color_role_hex || null,
      colorRoleExpiresAt: row?.color_role_expires_at || 0,
      activeTitle: row?.active_title || null,
      activeAccent: row?.active_accent || null,
      activeCardTheme: row?.active_card_theme || null,
      statusQuote: row?.status_quote || null,
      leaderboardHighlightExpiresAt: row?.leaderboard_highlight_expires_at || 0,
      leaderboardHighlightEnabled: row?.leaderboard_highlight_enabled !== 0,
      streamHighlightExpiresAt: row?.stream_highlight_expires_at || 0,
      vcBoostExpiresAt: row?.vc_boost_expires_at || 0,
      vcPresetTemplate: row?.vc_preset_template || null,
      soundboardSlots: row?.soundboard_slots || 0,
      unlocks: unlockRows.map(r => r.itemId)
    };
  }

  async hasActiveXpBoost(userId) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT xp_boost_expires_at FROM users WHERE id = ?', [userId]);
    return Boolean(row && (row.xp_boost_expires_at || 0) > Date.now());
  }

  async activateXpBoost(userId, durationMs) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get('SELECT xp_boost_expires_at FROM users WHERE id = ?', [userId]);
      const now = Date.now();
      const base = Math.max(now, row?.xp_boost_expires_at || 0);
      const next = base + durationMs;
      await db.run('UPDATE users SET xp_boost_expires_at = ? WHERE id = ?', [next, userId]);
      return next;
    });
  }

  async setUserColorRole(userId, roleId, hexColor, expiresAt) {
    const db = await this.dbPromise;
    await this.getUser(userId);
    await db.run(
      'UPDATE users SET color_role_id = ?, color_role_hex = ?, color_role_expires_at = ? WHERE id = ?',
      [roleId, hexColor, expiresAt, userId]
    );
  }

  async getExpiredColorRoles(now = Date.now()) {
    const db = await this.dbPromise;
    return db.all(
      'SELECT id, color_role_id FROM users WHERE color_role_id IS NOT NULL AND color_role_expires_at > 0 AND color_role_expires_at <= ?',
      [now]
    );
  }

  async clearUserColorRole(userId) {
    const db = await this.dbPromise;
    await db.run(
      'UPDATE users SET color_role_id = NULL, color_role_hex = NULL, color_role_expires_at = 0 WHERE id = ?',
      [userId]
    );
  }

  async unlockStoreItem(userId, itemId) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR IGNORE INTO user_store_unlocks (userId, itemId, unlocked_at) VALUES (?, ?, ?)',
      [userId, itemId, Date.now()]
    );
  }

  async equipUserCosmetic(userId, { title, accent, cardTheme, statusQuote, vcPresetTemplate, leaderboardHighlightEnabled }) {
    const db = await this.dbPromise;
    await this.getUser(userId);
    if (title !== undefined) {
      await db.run('UPDATE users SET active_title = ? WHERE id = ?', [title || null, userId]);
    }
    if (accent !== undefined) {
      await db.run('UPDATE users SET active_accent = ? WHERE id = ?', [accent || null, userId]);
    }
    if (cardTheme !== undefined) {
      await db.run('UPDATE users SET active_card_theme = ? WHERE id = ?', [cardTheme || null, userId]);
    }
    if (statusQuote !== undefined) {
      await db.run('UPDATE users SET status_quote = ? WHERE id = ?', [statusQuote || null, userId]);
    }
    if (vcPresetTemplate !== undefined) {
      await db.run('UPDATE users SET vc_preset_template = ? WHERE id = ?', [vcPresetTemplate || null, userId]);
    }
    if (leaderboardHighlightEnabled !== undefined) {
      await db.run('UPDATE users SET leaderboard_highlight_enabled = ? WHERE id = ?', [leaderboardHighlightEnabled ? 1 : 0, userId]);
    }
  }

  async resetUserCosmetics(userId) {
    const db = await this.dbPromise;
    await this.getUser(userId);
    await db.run(
      `UPDATE users SET active_title = NULL, active_accent = NULL, active_card_theme = NULL,
       status_quote = NULL, vc_preset_template = NULL, leaderboard_highlight_enabled = 0 WHERE id = ?`,
      [userId]
    );
  }

  async activateTimedPerk(userId, column, durationMs) {
    const allowed = new Set(['stream_highlight_expires_at', 'vc_boost_expires_at', 'leaderboard_highlight_expires_at', 'xp_boost_expires_at']);
    if (!allowed.has(column)) throw new Error('Invalid perk column');
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get(`SELECT ${column} as val FROM users WHERE id = ?`, [userId]);
      const now = Date.now();
      const base = Math.max(now, row?.val || 0);
      const next = base + durationMs;
      await db.run(`UPDATE users SET ${column} = ? WHERE id = ?`, [next, userId]);
      return next;
    });
  }

  async incrementSoundboardSlots(userId) {
    const db = await this.dbPromise;
    await this.getUser(userId);
    await db.run('UPDATE users SET soundboard_slots = COALESCE(soundboard_slots, 0) + 1 WHERE id = ?', [userId]);
  }

  async submitSoundboardRequest(userId, soundName, soundUrl) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get('SELECT soundboard_slots FROM users WHERE id = ?', [userId]);
      const slots = row?.soundboard_slots || 0;
      if (slots <= 0) {
        return { ok: false, error: 'Du hast keinen verfügbaren Soundboard-Slot.' };
      }
      await db.run('UPDATE users SET soundboard_slots = soundboard_slots - 1 WHERE id = ?', [userId]);
      await db.run(
        'INSERT INTO soundboard_requests (userId, sound_name, sound_url, status, created_at) VALUES (?, ?, ?, ?, ?)',
        [userId, soundName, soundUrl, 'pending', Date.now()]
      );
      return { ok: true };
    });
  }

  async getUserSoundboardRequests(userId) {
    const db = await this.dbPromise;
    return db.all('SELECT * FROM soundboard_requests WHERE userId = ? ORDER BY created_at DESC', [userId]);
  }

  async getAllSoundboardRequests() {
    const db = await this.dbPromise;
    return db.all('SELECT * FROM soundboard_requests ORDER BY created_at DESC LIMIT 50');
  }

  async reviewSoundboardRequest(id, status, reviewerId) {
    const db = await this.dbPromise;
    await db.run('UPDATE soundboard_requests SET status = ?, reviewed_by = ? WHERE id = ?', [status, reviewerId, id]);
  }

  async getSeasonConfig() {
    const db = await this.dbPromise;
    const rows = await db.all(
      `SELECT key, value FROM wrapped_meta WHERE key IN (
        'season_active_year', 'advent_enabled', 'advent_test_day',
        'newyear_enabled', 'easter_enabled', 'wrapped_enabled'
      )`
    );
    const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
    const defaultYear = Math.max(2027, this._getBerlinDateParts(Date.now()).year);
    return {
      year: parseInt(map.season_active_year, 10) || defaultYear,
      adventEnabled: map.advent_enabled === '1',
      adventTestDay: Math.max(0, Math.min(24, parseInt(map.advent_test_day, 10) || 0)),
      newyearEnabled: map.newyear_enabled === '1',
      easterEnabled: map.easter_enabled === '1',
      recapEnabled: map.wrapped_enabled === '1'
    };
  }

  async setSeasonConfig(partial = {}) {
    const db = await this.dbPromise;
    const entries = [];
    if (partial.year !== undefined) {
      const y = Math.max(2026, Math.min(2100, parseInt(partial.year, 10) || 2027));
      entries.push(['season_active_year', String(y)]);
    }
    if (partial.adventEnabled !== undefined) entries.push(['advent_enabled', partial.adventEnabled ? '1' : '0']);
    if (partial.adventTestDay !== undefined) {
      const d = Math.max(0, Math.min(24, parseInt(partial.adventTestDay, 10) || 0));
      entries.push(['advent_test_day', String(d)]);
    }
    if (partial.newyearEnabled !== undefined) entries.push(['newyear_enabled', partial.newyearEnabled ? '1' : '0']);
    if (partial.easterEnabled !== undefined) entries.push(['easter_enabled', partial.easterEnabled ? '1' : '0']);
    for (const [k, v] of entries) {
      await db.run('INSERT OR REPLACE INTO wrapped_meta (key, value) VALUES (?, ?)', [k, v]);
    }
  }

  async getUserAdventClaims(userId, year) {
    const db = await this.dbPromise;
    return db.all(
      'SELECT day, reward_label, claimed_at FROM season_advent_claims WHERE year = ? AND userId = ? ORDER BY day ASC',
      [year, userId]
    );
  }

  async tryInsertAdventClaim(userId, year, day, rewardLabel) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      const existing = await db.get(
        'SELECT 1 FROM season_advent_claims WHERE year = ? AND userId = ? AND day = ?',
        [year, userId, day]
      );
      if (existing) return false;
      await db.run(
        'INSERT INTO season_advent_claims (year, userId, day, reward_label, claimed_at) VALUES (?, ?, ?, ?, ?)',
        [year, userId, day, rewardLabel, Date.now()]
      );
      return true;
    });
  }

  async getAdventStatsByYear(year) {
    const db = await this.dbPromise;
    const rows = await db.all(
      'SELECT day, COUNT(*) as count FROM season_advent_claims WHERE year = ? GROUP BY day',
      [year]
    );
    const byDay = {};
    let totalClaims = 0;
    for (const r of rows) {
      byDay[r.day] = r.count;
      totalClaims += r.count;
    }
    return { totalClaims, byDay };
  }

  async hasClaimedNewYear(userId, year) {
    const db = await this.dbPromise;
    const row = await db.get(
      'SELECT 1 FROM season_newyear_claims WHERE year = ? AND userId = ?',
      [year, userId]
    );
    return Boolean(row);
  }

  async claimNewYearRocket(userId, year, bonusFrogis = 500) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const existing = await db.get(
        'SELECT 1 FROM season_newyear_claims WHERE year = ? AND userId = ?',
        [year, userId]
      );
      if (existing) {
        return { ok: false, error: 'Du hast deine Neujahrs-Rakete für dieses Jahr bereits gestartet!' };
      }
      const now = Date.now();
      await db.run(
        'INSERT INTO season_newyear_claims (year, userId, claimed_at) VALUES (?, ?, ?)',
        [year, userId, now]
      );
      const row = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
      const next = (row?.frogis || 0) + bonusFrogis;
      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [next, userId]);
      await this._recordUserXpHistoryLocked(db, userId, 0, bonusFrogis, now);
      return { ok: true, frogis: next, bonus: bonusFrogis };
    });
  }

  async getNewYearStatsByYear(year) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT COUNT(*) as count FROM season_newyear_claims WHERE year = ?', [year]);
    return { count: row?.count || 0 };
  }

  async getUserEasterClaims(userId, year) {
    const db = await this.dbPromise;
    const rows = await db.all(
      'SELECT eggId FROM season_easter_claims WHERE year = ? AND userId = ?',
      [year, userId]
    );
    return rows.map(r => r.eggId);
  }

  async claimEasterEgg(userId, year, eggId, bonusFrogis = 100) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const existing = await db.get(
        'SELECT 1 FROM season_easter_claims WHERE year = ? AND userId = ? AND eggId = ?',
        [year, userId, eggId]
      );
      if (existing) {
        return { ok: false, error: 'Dieses Osterei hast du bereits gefunden!' };
      }
      const now = Date.now();
      await db.run(
        'INSERT INTO season_easter_claims (year, userId, eggId, claimed_at) VALUES (?, ?, ?, ?)',
        [year, userId, eggId, now]
      );
      const row = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
      const next = (row?.frogis || 0) + bonusFrogis;
      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [next, userId]);
      await this._recordUserXpHistoryLocked(db, userId, 0, bonusFrogis, now);
      const countRow = await db.get(
        'SELECT COUNT(*) as count FROM season_easter_claims WHERE year = ? AND userId = ?',
        [year, userId]
      );
      return { ok: true, frogis: next, bonus: bonusFrogis, foundCount: countRow?.count || 1 };
    });
  }

  async getEasterStatsByYear(year) {
    const db = await this.dbPromise;
    const row = await db.get(
      'SELECT COUNT(*) as totalClaims, COUNT(DISTINCT userId) as uniqueUsers FROM season_easter_claims WHERE year = ?',
      [year]
    );
    return { totalClaims: row?.totalClaims || 0, uniqueUsers: row?.uniqueUsers || 0 };
  }

  async resetSeasonYear(seasonType, year) {
    const db = await this.dbPromise;
    const y = parseInt(year, 10);
    if (seasonType === 'advent') {
      await db.run('DELETE FROM season_advent_claims WHERE year = ?', [y]);
    } else if (seasonType === 'newyear') {
      await db.run('DELETE FROM season_newyear_claims WHERE year = ?', [y]);
    } else if (seasonType === 'easter') {
      await db.run('DELETE FROM season_easter_claims WHERE year = ?', [y]);
    }
  }

  async hasActiveStreamHighlightByTwitch(twitchLogin) {
    if (!twitchLogin) return false;
    const db = await this.dbPromise;
    const row = await db.get(
      `SELECT u.stream_highlight_expires_at
       FROM announcements_twitch t
       JOIN users u ON u.id = t.discordUserId
       WHERE LOWER(t.username) = LOWER(?) AND u.stream_highlight_expires_at > ?`,
      [twitchLogin, Date.now()]
    );
    return Boolean(row);
  }

  async activateLeaderboardHighlight(userId, durationMs) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get('SELECT leaderboard_highlight_expires_at FROM users WHERE id = ?', [userId]);
      const now = Date.now();
      const base = Math.max(now, row?.leaderboard_highlight_expires_at || 0);
      const next = base + durationMs;
      await db.run('UPDATE users SET leaderboard_highlight_expires_at = ?, leaderboard_highlight_enabled = 1 WHERE id = ?', [next, userId]);
      return next;
    });
  }

  async getActiveLeaderboardHighlights(now = Date.now()) {
    const db = await this.dbPromise;
    const rows = await db.all(
      'SELECT id FROM users WHERE leaderboard_highlight_expires_at > ? AND COALESCE(leaderboard_highlight_enabled, 1) = 1',
      [now]
    );
    return new Set(rows.map(r => r.id));
  }

  async hasGiveawayExtraTicket(giveawayId, userId) {
    const db = await this.dbPromise;
    const row = await db.get(
      'SELECT 1 FROM giveaway_extra_tickets WHERE giveawayId = ? AND userId = ?',
      [giveawayId, userId]
    );
    return Boolean(row);
  }

  async addGiveawayExtraTicket(giveawayId, userId) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR IGNORE INTO giveaway_extra_tickets (giveawayId, userId, created_at) VALUES (?, ?, ?)',
      [giveawayId, userId, Date.now()]
    );
  }

  async getGiveawayExtraTickets(giveawayId) {
    const db = await this.dbPromise;
    const rows = await db.all('SELECT userId FROM giveaway_extra_tickets WHERE giveawayId = ?', [giveawayId]);
    return rows.map(r => r.userId);
  }

  async getGiftSentLast24h(senderId) {
    const db = await this.dbPromise;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const row = await db.get(
      'SELECT COALESCE(SUM(amount), 0) as total FROM frogi_gifts WHERE senderId = ? AND created_at > ?',
      [senderId, cutoff]
    );
    return row?.total || 0;
  }

  async transferFrogisGift(senderId, recipientId, amount) {
    const db = await this.dbPromise;
    const qty = Math.floor(Number(amount));
    if (!senderId || !recipientId || senderId === recipientId || !Number.isInteger(qty) || qty < 1 || qty > 100) {
      return { ok: false, error: 'Ungültige Geschenkmenge (1–100 Frogis).' };
    }
    return this.withWriteLock(async () => {
      await this.getUser(senderId);
      await this.getUser(recipientId);

      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const sentRow = await db.get(
        'SELECT COALESCE(SUM(amount), 0) as total FROM frogi_gifts WHERE senderId = ? AND created_at > ?',
        [senderId, cutoff]
      );
      const sent24h = sentRow?.total || 0;
      if (sent24h + qty > 100) {
        return { ok: false, error: `Tageslimit erreicht: Du kannst in 24h maximal 100 Frogis verschenken (noch ${Math.max(0, 100 - sent24h)} verfügbar).` };
      }

      const senderRow = await db.get('SELECT frogis FROM users WHERE id = ?', [senderId]);
      const senderFrogis = senderRow?.frogis || 0;
      if (senderFrogis < qty) {
        return { ok: false, error: `Nicht genug Frogis (aktuell: ${senderFrogis}).` };
      }

      const recipientRow = await db.get('SELECT frogis FROM users WHERE id = ?', [recipientId]);
      const nextSender = senderFrogis - qty;
      const nextRecipient = (recipientRow?.frogis || 0) + qty;
      const now = Date.now();

      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [nextSender, senderId]);
      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [nextRecipient, recipientId]);
      await db.run(
        'INSERT INTO frogi_gifts (senderId, recipientId, amount, created_at) VALUES (?, ?, ?, ?)',
        [senderId, recipientId, qty, now]
      );
      await this._recordUserXpHistoryLocked(db, senderId, 0, -qty, now);
      await this._recordUserXpHistoryLocked(db, recipientId, 0, qty, now);

      return { ok: true, senderFrogis: nextSender, recipientFrogis: nextRecipient, remaining24h: 100 - (sent24h + qty) };
    });
  }

  async adjustUserFrogisAtomic(userId, delta) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
      const current = row?.frogis || 0;
      if (delta < 0 && current + delta < 0) {
        return { ok: false, frogis: current };
      }
      const next = Math.max(0, current + delta);
      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [next, userId]);
      if (delta !== 0) {
        await this._recordUserXpHistoryLocked(db, userId, 0, delta);
      }
      return { ok: true, frogis: next };
    });
  }

  async _recordUserXpHistoryLocked(db, userId, xpDelta = 0, frogiDelta = 0, timestamp = Date.now()) {
    if (!userId || (xpDelta === 0 && frogiDelta === 0)) return;
    const dateKey = this._getBerlinDateKey(timestamp);
    await db.run(
      `INSERT INTO user_xp_history (date_key, userId, xp_earned, frogis_earned)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(date_key, userId) DO UPDATE SET
         xp_earned = xp_earned + excluded.xp_earned,
         frogis_earned = frogis_earned + excluded.frogis_earned`,
      [dateKey, userId, xpDelta, frogiDelta]
    );
  }

  async recordUserXpHistory(userId, xpDelta = 0, frogiDelta = 0, timestamp = Date.now()) {
    if (!userId || (xpDelta === 0 && frogiDelta === 0)) return;
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await this._recordUserXpHistoryLocked(db, userId, xpDelta, frogiDelta, timestamp);
    });
  }

  async getUserXpHistory(userId, days = 30) {
    const db = await this.dbPromise;
    const sinceTs = Date.now() - (days - 1) * 24 * 60 * 60 * 1000;
    const sinceKey = this._getBerlinDateKey(sinceTs);
    const rows = await db.all(
      'SELECT date_key, xp_earned, frogis_earned FROM user_xp_history WHERE userId = ? AND date_key >= ? ORDER BY date_key ASC',
      [userId, sinceKey]
    );
    return rows.map(r => {
      const [y, m, d] = r.date_key.split('-');
      return {
        dateKey: r.date_key,
        label: `${d}.${m}.`,
        xp: r.xp_earned || 0,
        frogis: r.frogis_earned || 0
      };
    });
  }

  async recordBlackjackRecap(userId, { wagered = 0, netFrogis = 0, outcome = 'loss' }, timestamp = Date.now()) {
    if (!userId) return;
    const db = await this.dbPromise;
    const { year, month, hour } = this._getBerlinDateParts(timestamp);
    const winInc = outcome === 'win' || outcome === 'blackjack' ? 1 : 0;
    const lossInc = outcome === 'loss' ? 1 : 0;
    const pushInc = outcome === 'push' ? 1 : 0;

    return this.withWriteLock(async () => {
      await db.run(
        'INSERT OR IGNORE INTO wrapped_user_yearly (year, userId, updated_at) VALUES (?, ?, ?)',
        [year, userId, Date.now()]
      );
      const row = await db.get(
        'SELECT peak_hour_counts, monthly_activity FROM wrapped_user_yearly WHERE year = ? AND userId = ?',
        [year, userId]
      );
      const newPeak = this._bumpJsonCounter(row?.peak_hour_counts, hour, 1);
      const newMonthly = this._bumpJsonCounter(row?.monthly_activity, month, 1);
      await db.run(
        `UPDATE wrapped_user_yearly
         SET blackjack_games = COALESCE(blackjack_games, 0) + 1,
             blackjack_wins = COALESCE(blackjack_wins, 0) + ?,
             blackjack_losses = COALESCE(blackjack_losses, 0) + ?,
             blackjack_pushes = COALESCE(blackjack_pushes, 0) + ?,
             blackjack_wagered = COALESCE(blackjack_wagered, 0) + ?,
             blackjack_net_frogis = COALESCE(blackjack_net_frogis, 0) + ?,
             peak_hour_counts = ?,
             monthly_activity = ?,
             updated_at = ?
         WHERE year = ? AND userId = ?`,
        [winInc, lossInc, pushInc, wagered, netFrogis, newPeak, newMonthly, Date.now(), year, userId]
      );

      await db.run(
        'INSERT OR IGNORE INTO wrapped_server_yearly (year, updated_at) VALUES (?, ?)',
        [year, Date.now()]
      );
      await db.run(
        `UPDATE wrapped_server_yearly
         SET total_blackjack_games = COALESCE(total_blackjack_games, 0) + 1,
             total_blackjack_wagered = COALESCE(total_blackjack_wagered, 0) + ?,
             updated_at = ?
         WHERE year = ?`,
        [wagered, Date.now(), year]
      );
    });
  }

  async deleteUser(userId) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM users WHERE id = ?', [userId]);
  }

  async getAllUsers() {
    const db = await this.dbPromise;
    const rows = await db.all('SELECT * FROM users');
    const result = {};
    for (const r of rows) {
      result[r.id] = {
        xp: r.xp,
        level: r.level,
        lastMessageTimestamp: r.lastMessageTimestamp,
        dailyVoicePoints: r.dailyVoicePoints,
        dailyVoiceReset: r.dailyVoiceReset,
        hasBonus: r.hasBonus,
        lastWeeklyTimestamp: r.lastWeeklyTimestamp,
        lastPenaltyTimestamp: r.lastPenaltyTimestamp,
        frogis: r.frogis || 0,
        frogi_xp_remainder: r.frogi_xp_remainder || 0
      };
    }
    return result;
  }
  // ==========================================
  // REDEEM CODES (Creator Program)
  // ==========================================

  async createRedeemCode(code, opts = {}) {
    const db = await this.dbPromise;
    const cleanCode = String(code || '').trim().toUpperCase();
    const rewardType = opts.rewardType === 'item' ? 'item' : 'frogis';
    const frogisAmount = rewardType === 'frogis' ? Math.max(1, parseInt(opts.frogisAmount, 10) || 100) : 0;
    const itemId = rewardType === 'item' ? String(opts.itemId || '') : null;
    const maxUses = Math.max(0, parseInt(opts.maxUses, 10) || 0);
    const result = await db.run(
      `INSERT INTO redeem_codes (code, xp, active, show_in_stream, reward_type, frogis_amount, item_id, max_uses, uses_count, createdAt)
       VALUES (?, 0, 1, 0, ?, ?, ?, ?, 0, ?)`,
      [cleanCode, rewardType, frogisAmount, itemId, maxUses, Date.now()]
    );
    return result.lastID;
  }

  async getAllRedeemCodes() {
    const db = await this.dbPromise;
    const rows = await db.all(`SELECT * FROM redeem_codes ORDER BY createdAt DESC`);
    return rows || [];
  }

  async getRedeemCode(code) {
    const db = await this.dbPromise;
    const row = await db.get(`SELECT * FROM redeem_codes WHERE UPPER(code) = UPPER(?)`, [code]);
    return row;
  }

  async updateRedeemCode(code, active, show_in_stream = 0) {
    const db = await this.dbPromise;
    await db.run(
      `UPDATE redeem_codes SET active = ?, show_in_stream = ? WHERE UPPER(code) = UPPER(?)`,
      [active ? 1 : 0, show_in_stream ? 1 : 0, code]
    );
  }

  async deleteRedeemCode(code) {
    const db = await this.dbPromise;
    await db.run(`DELETE FROM redeem_codes WHERE UPPER(code) = UPPER(?)`, [code]);
  }

  async hasUserRedeemedCode(userId, code) {
    const db = await this.dbPromise;
    const row = await db.get(`SELECT * FROM redeem_history WHERE userId = ? AND UPPER(code) = UPPER(?)`, [userId, code]);
    return !!row;
  }

  async tryClaimRedeemCodeAtomic(userId, rawCode) {
    const db = await this.dbPromise;
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return { ok: false, error: 'Bitte gib einen Code ein.' };

    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const codeData = await db.get(`SELECT * FROM redeem_codes WHERE UPPER(code) = UPPER(?)`, [code]);
      if (!codeData) {
        return { ok: false, error: 'Dieser Code existiert nicht oder ist ungültig.' };
      }
      if (codeData.active !== 1) {
        return { ok: false, error: 'Dieser Code ist deaktiviert.' };
      }
      const maxUses = codeData.max_uses || 0;
      const usesCount = codeData.uses_count || 0;
      if (maxUses > 0 && usesCount >= maxUses) {
        return { ok: false, error: 'Dieser Code wurde bereits maximal oft eingelöst.' };
      }
      const already = await db.get(`SELECT 1 FROM redeem_history WHERE userId = ? AND UPPER(code) = UPPER(?)`, [userId, codeData.code]);
      if (already) {
        return { ok: false, error: 'Du hast diesen Code bereits eingelöst.' };
      }

      const now = Date.now();
      await db.run(`INSERT INTO redeem_history (userId, code, redeemedAt) VALUES (?, ?, ?)`, [userId, codeData.code, now]);
      await db.run(`UPDATE redeem_codes SET uses_count = COALESCE(uses_count, 0) + 1 WHERE code = ?`, [codeData.code]);

      const rewardType = codeData.reward_type === 'item' ? 'item' : 'frogis';
      const frogisAmount = rewardType === 'frogis' ? (codeData.frogis_amount || codeData.xp || 0) : 0;

      let nextFrogis = null;
      if (rewardType === 'frogis' && frogisAmount > 0) {
        const uRow = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
        nextFrogis = (uRow?.frogis || 0) + frogisAmount;
        await db.run('UPDATE users SET frogis = ? WHERE id = ?', [nextFrogis, userId]);
        await this._recordUserXpHistoryLocked(db, userId, 0, frogisAmount, now);
      } else {
        const uRow = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
        nextFrogis = uRow?.frogis || 0;
      }

      return {
        ok: true,
        code: codeData.code,
        rewardType,
        frogisAmount,
        itemId: codeData.item_id || null,
        frogis: nextFrogis
      };
    });
  }

  async addUserWarning(userId, moderatorId, moderatorTag, reason) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT INTO user_warnings (userId, moderatorId, moderatorTag, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      [userId, moderatorId, moderatorTag, reason, Date.now()]
    );
  }

  async getRecentWarnings(limit = 50) {
    const db = await this.dbPromise;
    return db.all('SELECT * FROM user_warnings ORDER BY created_at DESC LIMIT ?', [limit]);
  }

  async addModActionLog({ action, targetUserId, targetTag = '', moderatorId, moderatorTag, details = '', reason = '' }) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT INTO mod_action_logs (action, targetUserId, targetTag, moderatorId, moderatorTag, details, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [action, targetUserId, targetTag, moderatorId, moderatorTag, details, reason, Date.now()]
    );
  }

  async getModActionLogs(limit = 100) {
    const db = await this.dbPromise;
    return db.all('SELECT * FROM mod_action_logs ORDER BY created_at DESC LIMIT ?', [limit]);
  }

  _getBerlinWeekKey(timestamp = Date.now()) {
    const { year, month, day } = this._getBerlinDateParts(timestamp);
    const utcDate = new Date(Date.UTC(year, month - 1, day));
    const dayNum = utcDate.getUTCDay() || 7;
    utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((utcDate - yearStart) / 86400000) + 1) / 7);
    return `${utcDate.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  async recordStorePurchase(userId, itemId, itemName, price) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT INTO store_purchases (userId, itemId, itemName, price, created_at) VALUES (?, ?, ?, ?, ?)',
      [userId, itemId, itemName, Math.max(0, price || 0), Date.now()]
    );
  }

  async getEconomyStats() {
    const db = await this.dbPromise;
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000;

    const supplyRow = await db.get(
      'SELECT COALESCE(SUM(frogis), 0) as totalFrogis, COUNT(*) as totalUsers, SUM(CASE WHEN COALESCE(frogis, 0) > 0 THEN 1 ELSE 0 END) as holdersCount FROM users'
    );
    const topHolders = await db.all(
      'SELECT id, xp, level, COALESCE(frogis, 0) as frogis FROM users ORDER BY COALESCE(frogis, 0) DESC LIMIT 10'
    );
    const bjRow = await db.get(
      'SELECT COALESCE(SUM(blackjack_games), 0) as games, COALESCE(SUM(blackjack_wagered), 0) as wagered, COALESCE(SUM(blackjack_net_frogis), 0) as netFrogis FROM wrapped_user_yearly'
    );
    const storeTotals = await db.get(
      'SELECT COUNT(*) as totalCount, COALESCE(SUM(price), 0) as totalSpent FROM store_purchases'
    );
    const storeToday = await db.get(
      'SELECT COUNT(*) as count, COALESCE(SUM(price), 0) as spent FROM store_purchases WHERE created_at >= ?',
      [dayAgo]
    );
    const store7d = await db.get(
      'SELECT COUNT(*) as count, COALESCE(SUM(price), 0) as spent FROM store_purchases WHERE created_at >= ?',
      [weekAgo]
    );
    const topStoreItems = await db.all(
      'SELECT itemId, itemName, COUNT(*) as count, COALESCE(SUM(price), 0) as revenue FROM store_purchases GROUP BY itemId ORDER BY count DESC LIMIT 8'
    );
    const recentPurchases = await db.all(
      'SELECT * FROM store_purchases ORDER BY created_at DESC LIMIT 20'
    );

    const totalFrogis = supplyRow?.totalFrogis || 0;
    const holdersCount = supplyRow?.holdersCount || 0;

    return {
      totalFrogis,
      holdersCount,
      avgFrogis: holdersCount > 0 ? Math.round(totalFrogis / holdersCount) : 0,
      topHolders,
      blackjack: {
        games: bjRow?.games || 0,
        wagered: bjRow?.wagered || 0,
        playerNet: bjRow?.netFrogis || 0
      },
      store: {
        totalCount: storeTotals?.totalCount || 0,
        totalSpent: storeTotals?.totalSpent || 0,
        todayCount: storeToday?.count || 0,
        todaySpent: storeToday?.spent || 0,
        weekCount: store7d?.count || 0,
        weekSpent: store7d?.spent || 0,
        topItems: topStoreItems,
        recent: recentPurchases
      }
    };
  }

  async saveTicketTranscript(channelId, transcript, closedBy = null, closedByTag = null) {
    const db = await this.dbPromise;
    await db.run(
      'UPDATE tickets SET transcript = ?, closed_by = COALESCE(?, closed_by), closed_by_tag = COALESCE(?, closed_by_tag) WHERE channelId = ?',
      [String(transcript || '').slice(0, 50000), closedBy, closedByTag, channelId]
    );
  }

  async searchTickets(query = '') {
    const db = await this.dbPromise;
    const q = String(query || '').trim();
    if (!q) {
      return db.all('SELECT * FROM tickets ORDER BY createdAt DESC');
    }
    const like = `%${q}%`;
    return db.all(
      'SELECT * FROM tickets WHERE username LIKE ? OR userId LIKE ? OR channelId LIKE ? OR COALESCE(transcript, \'\') LIKE ? ORDER BY createdAt DESC',
      [like, like, like, like]
    );
  }

  async getTicketModeratorStats() {
    const db = await this.dbPromise;
    const rows1 = await db.all(
      "SELECT closed_by as modId, closed_by_tag as modTag, COUNT(*) as count FROM tickets WHERE status != 'open' AND closed_by IS NOT NULL GROUP BY closed_by"
    );
    const rows2 = await db.all(
      "SELECT claimedBy as modId, NULL as modTag, COUNT(*) as count FROM support_tickets WHERE status = 'closed' AND claimedBy IS NOT NULL GROUP BY claimedBy"
    );
    const map = new Map();
    for (const r of [...rows1, ...rows2]) {
      if (!r.modId) continue;
      const cur = map.get(r.modId) || { modId: r.modId, modTag: r.modTag || r.modId, count: 0 };
      if (r.modTag) cur.modTag = r.modTag;
      cur.count += r.count || 0;
      map.set(r.modId, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }

  async getUserAchievements(userId) {
    const db = await this.dbPromise;
    return db.all('SELECT achievementId, unlocked_at FROM user_achievements WHERE userId = ?', [userId]);
  }

  async unlockAchievement(userId, achievementId) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR IGNORE INTO user_achievements (userId, achievementId, unlocked_at) VALUES (?, ?, ?)',
      [userId, achievementId, Date.now()]
    );
  }

  async getWeeklyQuestProgress(userId, weekKey = this._getBerlinWeekKey()) {
    const db = await this.dbPromise;
    const rows = await db.all(
      'SELECT questId, progress, claimed FROM user_weekly_quests WHERE week_key = ? AND userId = ?',
      [weekKey, userId]
    );
    const map = {};
    for (const r of rows) {
      map[r.questId] = { progress: r.progress || 0, claimed: Boolean(r.claimed) };
    }
    return { weekKey, map };
  }

  async incrementWeeklyQuestProgress(userId, questId, delta = 1, maxCap = 9999) {
    if (!userId || delta <= 0) return;
    const db = await this.dbPromise;
    const weekKey = this._getBerlinWeekKey();
    await db.run(
      `INSERT INTO user_weekly_quests (week_key, userId, questId, progress, claimed)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(week_key, userId, questId) DO UPDATE SET
         progress = MIN(?, progress + excluded.progress)`,
      [weekKey, userId, questId, Math.min(maxCap, delta), maxCap]
    );
  }

  async claimWeeklyQuest(userId, questId, target, rewardFrogis) {
    const db = await this.dbPromise;
    const weekKey = this._getBerlinWeekKey();
    return this.withWriteLock(async () => {
      await this.getUser(userId);
      const row = await db.get(
        'SELECT progress, claimed FROM user_weekly_quests WHERE week_key = ? AND userId = ? AND questId = ?',
        [weekKey, userId, questId]
      );
      if (!row || (row.progress || 0) < target) {
        return { ok: false, error: 'Quest noch nicht abgeschlossen.' };
      }
      if (row.claimed) {
        return { ok: false, error: 'Belohnung bereits abgeholt.' };
      }
      const now = Date.now();
      await db.run(
        'UPDATE user_weekly_quests SET claimed = 1 WHERE week_key = ? AND userId = ? AND questId = ?',
        [weekKey, userId, questId]
      );
      const uRow = await db.get('SELECT frogis FROM users WHERE id = ?', [userId]);
      const next = (uRow?.frogis || 0) + rewardFrogis;
      await db.run('UPDATE users SET frogis = ? WHERE id = ?', [next, userId]);
      await this._recordUserXpHistoryLocked(db, userId, 0, rewardFrogis, now);
      return { ok: true, frogis: next, reward: rewardFrogis };
    });
  }

  async claimWeeklyWithStreak(userId, now = Date.now()) {
    const db = await this.dbPromise;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const graceMs = 14 * 24 * 60 * 60 * 1000;

    return this.withWriteLock(async () => {
      const user = await this.getUser(userId);
      const lastTs = user.lastWeeklyTimestamp || 0;
      const diff = now - lastTs;
      if (diff < sevenDaysMs) {
        return { ok: false, waitMs: sevenDaysMs - diff };
      }

      const row = await db.get('SELECT COALESCE(weekly_streak, 0) as weekly_streak FROM users WHERE id = ?', [userId]);
      const prevStreak = row?.weekly_streak || 0;
      const nextStreak = (lastTs > 0 && diff <= graceMs) ? (prevStreak + 1) : 1;
      const streakBonus = nextStreak >= 4 ? 15 : (nextStreak === 3 ? 10 : (nextStreak === 2 ? 5 : 0));

      const baseFrogis = this.applyXpAndFrogis(user, 100);
      const totalFrogisEarned = baseFrogis + streakBonus;
      user.frogis = (user.frogis || 0) + streakBonus;
      user.lastWeeklyTimestamp = now;

      await this.updateUser(userId, user);
      await db.run('UPDATE users SET weekly_streak = ? WHERE id = ?', [nextStreak, userId]);
      await this._recordUserXpHistoryLocked(db, userId, 100, totalFrogisEarned, now);

      return {
        ok: true,
        user,
        streak: nextStreak,
        streakBonus,
        earnedFrogis: totalFrogisEarned
      };
    });
  }
  // --- Giveaways ---
  async createGiveaway(data) {
    const db = await this.dbPromise;
    const result = await db.run(`
      INSERT INTO giveaways (channelId, messageId, title, description, banner, hostedBy, endsAt, winnerCount, minXp, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      data.channelId,
      data.messageId,
      data.title,
      data.description,
      data.banner || '',
      data.hostedBy || '',
      data.endsAt,
      data.winnerCount || 1,
      data.minXp || 0,
      'active'
    ]);
    return result.lastID;
  }

  async getActiveGiveaways() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM giveaways WHERE status = "active"');
  }

  async getAllGiveaways() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM giveaways ORDER BY endsAt DESC');
  }

  async getGiveaway(id) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM giveaways WHERE id = ?', [id]);
  }

  async updateGiveawayMessageId(id, messageId) {
    const db = await this.dbPromise;
    await db.run('UPDATE giveaways SET messageId = ? WHERE id = ?', [messageId, id]);
  }

  async endGiveaway(id) {
    const db = await this.dbPromise;
    await db.run('UPDATE giveaways SET status = "ended" WHERE id = ?', [id]);
  }

  async addGiveawayEntry(giveawayId, userId) {
    const db = await this.dbPromise;
    await db.run('INSERT OR IGNORE INTO giveaway_entries (giveawayId, userId) VALUES (?, ?)', [giveawayId, userId]);
  }

  async getGiveawayEntries(giveawayId) {
    const db = await this.dbPromise;
    const entries = await db.all('SELECT userId FROM giveaway_entries WHERE giveawayId = ?', [giveawayId]);
    return entries.map(e => e.userId);
  }

  async hasUserEnteredGiveaway(giveawayId, userId) {
    const db = await this.dbPromise;
    const result = await db.get('SELECT 1 FROM giveaway_entries WHERE giveawayId = ? AND userId = ?', [giveawayId, userId]);
    return !!result;
  }

  async deleteGiveaway(id) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM giveaways WHERE id = ?', [id]);
    await db.run('DELETE FROM giveaway_entries WHERE giveawayId = ?', [id]);
  }

  // --- Partners ---
  async getPartners() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM partners ORDER BY id ASC');
  }

  async getPartner(id) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM partners WHERE id = ?', [id]);
  }

  async addPartner(name, description, link) {
    const db = await this.dbPromise;
    const result = await db.run(
      'INSERT INTO partners (name, description, link, createdAt) VALUES (?, ?, ?, ?)',
      [name, description, link, Date.now()]
    );
    return result.lastID;
  }

  async updatePartner(id, name, description, link) {
    const db = await this.dbPromise;
    await db.run(
      'UPDATE partners SET name = ?, description = ?, link = ? WHERE id = ?',
      [name, description, link, id]
    );
  }

  async deletePartner(id) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM partners WHERE id = ?', [id]);
  }

  // --- Games & Lobbys ---
  async getAllGames() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM games ORDER BY name ASC');
  }

  async getGame(id) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM games WHERE id = ?', [id]);
  }

  async getGameByName(name) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM games WHERE LOWER(name) = LOWER(?)', [name]);
  }

  async addGame(name, platform, addedBy) {
    const db = await this.dbPromise;
    const result = await db.run(
      'INSERT INTO games (name, platform, addedBy, createdAt) VALUES (?, ?, ?, ?)',
      [name, platform || 'Allgemein', addedBy || 'System', Date.now()]
    );
    return result.lastID;
  }

  async updateGame(id, name, platform) {
    const db = await this.dbPromise;
    await db.run('UPDATE games SET name = ?, platform = ? WHERE id = ?', [name, platform, id]);
  }

  async deleteGame(id) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM games WHERE id = ?', [id]);
    await db.run('DELETE FROM user_lobby_alerts WHERE gameId = ?', [id]);
  }

  // --- Game Suggestions ---
  async getAllSuggestions() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM game_suggestions ORDER BY createdAt DESC');
  }

  async getPendingSuggestions() {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM game_suggestions WHERE status = "pending" ORDER BY createdAt DESC');
  }

  async addSuggestion(name, platform, userId) {
    const db = await this.dbPromise;
    const result = await db.run(
      'INSERT INTO game_suggestions (name, platform, userId, status, createdAt) VALUES (?, ?, ?, "pending", ?)',
      [name, platform || 'Allgemein', userId, Date.now()]
    );
    return result.lastID;
  }

  async updateSuggestionStatus(id, status) {
    const db = await this.dbPromise;
    await db.run('UPDATE game_suggestions SET status = ? WHERE id = ?', [status, id]);
  }

  async deleteSuggestion(id) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM game_suggestions WHERE id = ?', [id]);
  }

  // --- User Lobby Alerts ---
  async getUserAlerts(userId) {
    const db = await this.dbPromise;
    return await db.all(
      `SELECT ula.gameId, ula.noPing, g.name as gameName, g.platform 
       FROM user_lobby_alerts ula 
       JOIN games g ON ula.gameId = g.id 
       WHERE ula.userId = ? 
       ORDER BY g.name ASC`,
      [userId]
    );
  }

  async hasUserAlert(userId, gameId) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT 1 FROM user_lobby_alerts WHERE userId = ? AND gameId = ?', [userId, gameId]);
    return !!row;
  }

  async addUserAlert(userId, gameId, noPing = 0) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR REPLACE INTO user_lobby_alerts (userId, gameId, noPing, createdAt) VALUES (?, ?, ?, ?)',
      [userId, gameId, noPing ? 1 : 0, Date.now()]
    );
  }

  async removeUserAlert(userId, gameId) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM user_lobby_alerts WHERE userId = ? AND gameId = ?', [userId, gameId]);
  }

  async setUserAlertNoPing(userId, noPing) {
    const db = await this.dbPromise;
    await db.run('UPDATE user_lobby_alerts SET noPing = ? WHERE userId = ?', [noPing ? 1 : 0, userId]);
  }

  async getUserGlobalNoPing(userId) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT noPing FROM user_lobby_alerts WHERE userId = ? LIMIT 1', [userId]);
    return row ? row.noPing === 1 : false;
  }

  async getUsersForGame(gameId) {
    const db = await this.dbPromise;
    return await db.all('SELECT userId, noPing FROM user_lobby_alerts WHERE gameId = ?', [gameId]);
  }

  // --- Lobby Codes ---
  async addLobbyCode(messageId, channelId, threadId, userId, gameName, code, note, expiresAt) {
    const db = await this.dbPromise;
    await db.run(
      `INSERT INTO lobby_codes (messageId, channelId, threadId, userId, gameName, code, note, createdAt, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [messageId, channelId, threadId, userId, gameName, code, note || '', Date.now(), expiresAt]
    );
  }

  async getExpiredLobbyCodes(now = Date.now()) {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM lobby_codes WHERE expiresAt <= ?', [now]);
  }

  async deleteLobbyCode(messageId) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM lobby_codes WHERE messageId = ?', [messageId]);
  }

  // --- LFG Threads ---
  async addLfgThread(threadId, channelId, creatorId, gameName, expiresAt) {
    const db = await this.dbPromise;
    await db.run(
      `INSERT INTO lfg_threads (threadId, channelId, creatorId, gameName, createdAt, expiresAt, status)
       VALUES (?, ?, ?, ?, ?, ?, 'active')`,
      [threadId, channelId, creatorId, gameName, Date.now(), expiresAt]
    );
  }

  async getLfgThread(threadId) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM lfg_threads WHERE threadId = ?', [threadId]);
  }

  async closeLfgThread(threadId) {
    const db = await this.dbPromise;
    await db.run('UPDATE lfg_threads SET status = "closed" WHERE threadId = ?', [threadId]);
  }

  async getExpiredLfgThreads(now = Date.now()) {
    const db = await this.dbPromise;
    return await db.all('SELECT * FROM lfg_threads WHERE expiresAt <= ? AND status = "active"', [now]);
  }

  // --- LFG Cooldowns ---
  async getLfgCooldown(userId) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT lastUsed FROM lfg_cooldowns WHERE userId = ?', [userId]);
    return row ? row.lastUsed : 0;
  }

  async setLfgCooldown(userId, timestamp = Date.now()) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR REPLACE INTO lfg_cooldowns (userId, lastUsed) VALUES (?, ?)',
      [userId, timestamp]
    );
  }

  // --- Lobby Config ---
  async getLobbyConfig(key) {
    const db = await this.dbPromise;
    const row = await db.get('SELECT value FROM lobby_config WHERE key = ?', [key]);
    return row ? row.value : null;
  }

  async setLobbyConfig(key, value) {
    const db = await this.dbPromise;
    await db.run('INSERT OR REPLACE INTO lobby_config (key, value) VALUES (?, ?)', [key, value]);
  }

  // --- Community Servers ---
  async getAllServers(onlyActive = false) {
    const db = await this.dbPromise;
    if (onlyActive) {
      return await db.all('SELECT * FROM community_servers WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
    }
    return await db.all('SELECT * FROM community_servers ORDER BY sort_order ASC, id ASC');
  }

  async getServer(id) {
    const db = await this.dbPromise;
    return await db.get('SELECT * FROM community_servers WHERE id = ?', [id]);
  }

  async addServer({ name, host, port, game_type, description, password, expires_at, additional_info, is_active = 1, sort_order = 0 }) {
    const db = await this.dbPromise;
    const result = await db.run(
      `INSERT INTO community_servers (name, host, port, game_type, description, password, expires_at, additional_info, is_active, sort_order, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        host,
        port ? parseInt(port, 10) : null,
        game_type,
        description || '',
        password || '',
        expires_at ? parseInt(expires_at, 10) : null,
        additional_info || '',
        is_active ? 1 : 0,
        sort_order ? parseInt(sort_order, 10) : 0,
        Date.now()
      ]
    );
    return result.lastID;
  }

  async updateServer(id, { name, host, port, game_type, description, password, expires_at, additional_info, is_active = 1, sort_order = 0 }) {
    const db = await this.dbPromise;
    await db.run(
      `UPDATE community_servers 
       SET name = ?, host = ?, port = ?, game_type = ?, description = ?, password = ?, expires_at = ?, additional_info = ?, is_active = ?, sort_order = ?
       WHERE id = ?`,
      [
        name,
        host,
        port ? parseInt(port, 10) : null,
        game_type,
        description || '',
        password || '',
        expires_at ? parseInt(expires_at, 10) : null,
        additional_info || '',
        is_active ? 1 : 0,
        sort_order ? parseInt(sort_order, 10) : 0,
        id
      ]
    );
  }

  async toggleServerActive(id) {
    const db = await this.dbPromise;
    const server = await this.getServer(id);
    if (!server) return null;
    const newStatus = server.is_active ? 0 : 1;
    await db.run('UPDATE community_servers SET is_active = ? WHERE id = ?', [newStatus, id]);
    return newStatus;
  }

  async deleteServer(id) {
    const db = await this.dbPromise;
    await db.run('DELETE FROM community_servers WHERE id = ?', [id]);
    await db.run('DELETE FROM server_status_logs WHERE server_id = ?', [id]);
  }

  async recordServerStatus(serverId, online, latency) {
    try {
      const db = await this.dbPromise;
      const now = Date.now();
      await db.run(
        'INSERT INTO server_status_logs (server_id, online, latency, checked_at) VALUES (?, ?, ?, ?)',
        [serverId, online ? 1 : 0, latency || null, now]
      );
      // Clean up logs older than 1 day (24 hours) as requested
      const oneDayAgo = now - 24 * 60 * 60 * 1000;
      await db.run('DELETE FROM server_status_logs WHERE checked_at < ?', [oneDayAgo]);
    } catch (e) {
      console.error('Fehler beim Speichern des Server-Status-Logs:', e);
    }
  }

  async getServerUptimeHistory(serverId, hours = 24) {
    const db = await this.dbPromise;
    const server = await this.getServer(serverId);
    const now = Date.now();
    const msPerHour = 60 * 60 * 1000;
    const since = now - hours * msPerHour;

    const logs = await db.all(
      'SELECT online, latency, checked_at FROM server_status_logs WHERE server_id = ? AND checked_at >= ? ORDER BY checked_at ASC',
      [serverId, since]
    );

    const createdAt = server?.createdAt || (now - 24 * msPerHour);
    const bars = [];
    let totalOnlineWeight = 0;
    let totalTrackedHours = 0;
    let totalLatency = 0;
    let countLatency = 0;

    for (let i = hours - 1; i >= 0; i--) {
      const slotStartMs = now - (i + 1) * msPerHour;
      const slotEndMs = now - i * msPerHour;
      const slotEndDate = new Date(slotEndMs);

      const timeFormatted = slotEndDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      const relLabel = i === 0 ? 'Aktuelle Stunde' : `Vor ${i} ${i === 1 ? 'Stunde' : 'Stunden'}`;

      const existed = createdAt <= slotEndMs;
      const slotLogs = logs.filter(l => l.checked_at >= slotStartMs && l.checked_at <= slotEndMs);

      if (!existed) {
        bars.push({
          time: timeFormatted,
          percent: null,
          status: 'none',
          label: `${relLabel} (${timeFormatted} Uhr): Vor Servereintragung`
        });
      } else if (slotLogs.length === 0) {
        // Existed, server running normally
        bars.push({
          time: timeFormatted,
          percent: 100,
          status: 'operational',
          label: `${relLabel} (${timeFormatted} Uhr): 100% Verfügbarkeit`
        });
        totalOnlineWeight += 100;
        totalTrackedHours++;
      } else {
        const onlineCount = slotLogs.filter(l => l.online === 1).length;
        const percent = Math.round((onlineCount / slotLogs.length) * 100);
        let status = 'operational';
        if (percent < 90) status = 'down';
        else if (percent < 99) status = 'degraded';

        const latencies = slotLogs.filter(l => l.latency && l.latency > 0);
        const slotAvgLatency = latencies.length > 0
          ? Math.round(latencies.reduce((a, b) => a + b.latency, 0) / latencies.length)
          : null;

        if (slotAvgLatency) {
          totalLatency += slotAvgLatency;
          countLatency++;
        }

        bars.push({
          time: timeFormatted,
          percent,
          status,
          latency: slotAvgLatency,
          label: `${relLabel} (${timeFormatted} Uhr): ${percent}% Verfügbarkeit${slotAvgLatency ? ` (Ø ${slotAvgLatency}ms)` : ''}`
        });
        totalOnlineWeight += percent;
        totalTrackedHours++;
      }
    }

    const overallPercent = totalTrackedHours > 0 ? (totalOnlineWeight / totalTrackedHours).toFixed(1) : '100.0';
    const avgLatency = countLatency > 0 ? Math.round(totalLatency / countLatency) : null;

    return {
      bars,
      overallPercent: parseFloat(overallPercent),
      avgLatency
    };
  }

  // ==========================================
  // WRAPPED SYSTEM (Tracking, Import & Queries)
  // ==========================================

  _getBerlinDateParts(timestamp = Date.now()) {
    const date = new Date(timestamp || Date.now());
    const formatter = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      hour12: false
    });
    const parts = formatter.formatToParts(date);
    const year = parseInt(parts.find(p => p.type === 'year')?.value || date.getUTCFullYear(), 10);
    const month = parseInt(parts.find(p => p.type === 'month')?.value || (date.getUTCMonth() + 1), 10);
    const day = parseInt(parts.find(p => p.type === 'day')?.value || date.getUTCDate(), 10);
    let hour = parseInt(parts.find(p => p.type === 'hour')?.value || date.getUTCHours(), 10);
    if (hour === 24) hour = 0;
    return { year, month, day, hour };
  }

  _bumpJsonCounter(jsonStr, key, amount = 1) {
    let obj = {};
    try {
      obj = jsonStr ? JSON.parse(jsonStr) : {};
    } catch (e) {
      obj = {};
    }
    const k = String(key);
    obj[k] = (obj[k] || 0) + amount;
    return JSON.stringify(obj);
  }

  async ensureWrappedServerYear(year) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR IGNORE INTO wrapped_server_yearly (year, updated_at) VALUES (?, ?)',
      [year, Date.now()]
    );
  }

  async ensureWrappedUserYear(year, userId) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR IGNORE INTO wrapped_user_yearly (year, userId, updated_at) VALUES (?, ?, ?)',
      [year, userId, Date.now()]
    );
  }

  async incrementWrappedUser(userId, increments = {}, options = {}) {
    if (!userId) return;
    const { timestamp = Date.now(), trackActivity = true, activityWeight = 1 } = options;
    const { year, month, hour } = this._getBerlinDateParts(timestamp);

    const allowedFields = [
      'xp_imported', 'xp_earned_chat', 'xp_earned_voice', 'xp_earned_codes', 'xp_earned_weekly',
      'messages_count', 'bonus_messages', 'voice_minutes', 'codes_redeemed', 'weekly_claims',
      'giveaways_joined', 'giveaways_won', 'lfg_created', 'lobby_codes_shared',
      'dynamic_vcs_created', 'tickets_opened', 'commands_used'
    ];

    const updates = [];
    const params = [];
    for (const [key, val] of Object.entries(increments)) {
      if (allowedFields.includes(key) && typeof val === 'number' && val !== 0) {
        updates.push(`${key} = ${key} + ?`);
        params.push(val);
      }
    }

    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await db.run(
        'INSERT OR IGNORE INTO wrapped_user_yearly (year, userId, updated_at) VALUES (?, ?, ?)',
        [year, userId, Date.now()]
      );

      if (trackActivity) {
        const row = await db.get(
          'SELECT peak_hour_counts, monthly_activity FROM wrapped_user_yearly WHERE year = ? AND userId = ?',
          [year, userId]
        );
        const newPeak = this._bumpJsonCounter(row?.peak_hour_counts, hour, activityWeight);
        const newMonthly = this._bumpJsonCounter(row?.monthly_activity, month, activityWeight);
        updates.push('peak_hour_counts = ?', 'monthly_activity = ?');
        params.push(newPeak, newMonthly);
      }

      if (updates.length > 0) {
        updates.push('updated_at = ?');
        params.push(Date.now(), year, userId);
        await db.run(
          `UPDATE wrapped_user_yearly SET ${updates.join(', ')} WHERE year = ? AND userId = ?`,
          params
        );
      }
    });
  }

  async incrementWrappedServer(increments = {}, options = {}) {
    const { timestamp = Date.now(), trackMonthly = false, activityWeight = 1 } = options;
    const { year, month } = this._getBerlinDateParts(timestamp);

    const allowedFields = [
      'total_messages', 'total_voice_minutes', 'total_xp_earned',
      'total_streams_detected', 'total_streams_announced',
      'total_giveaways_ended', 'total_giveaway_entries',
      'total_lfg_created', 'total_lobby_codes', 'total_dynamic_vcs',
      'total_codes_redeemed', 'total_tickets_opened', 'total_new_members'
    ];

    const updates = [];
    const params = [];
    for (const [key, val] of Object.entries(increments)) {
      if (allowedFields.includes(key) && typeof val === 'number' && val !== 0) {
        updates.push(`${key} = ${key} + ?`);
        params.push(val);
      }
    }

    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      await db.run(
        'INSERT OR IGNORE INTO wrapped_server_yearly (year, updated_at) VALUES (?, ?)',
        [year, Date.now()]
      );

      if (trackMonthly) {
        const row = await db.get('SELECT monthly_activity FROM wrapped_server_yearly WHERE year = ?', [year]);
        const newMonthly = this._bumpJsonCounter(row?.monthly_activity, month, activityWeight);
        updates.push('monthly_activity = ?');
        params.push(newMonthly);
      }

      if (updates.length > 0) {
        updates.push('updated_at = ?');
        params.push(Date.now(), year);
        await db.run(
          `UPDATE wrapped_server_yearly SET ${updates.join(', ')} WHERE year = ?`,
          params
        );
      }
    });
  }

  async isWrappedEnabled() {
    const db = await this.dbPromise;
    const row = await db.get('SELECT value FROM wrapped_meta WHERE key = ?', ['wrapped_public_enabled']);
    return row ? row.value === '1' : false;
  }

  async setWrappedEnabled(enabled) {
    const db = await this.dbPromise;
    await db.run(
      'INSERT OR REPLACE INTO wrapped_meta (key, value) VALUES (?, ?)',
      ['wrapped_public_enabled', enabled ? '1' : '0']
    );
  }

  async getOrCreateWrappedShare(userId, year) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      const existing = await db.get(
        'SELECT shareId, userId, year, createdAt FROM wrapped_shares WHERE userId = ? AND year = ?',
        [userId, year]
      );
      if (existing) return existing;

      for (let attempt = 0; attempt < 10; attempt++) {
        const shareId = crypto.randomInt(1000000000, 9999999999).toString();
        try {
          const createdAt = Date.now();
          await db.run(
            'INSERT INTO wrapped_shares (shareId, userId, year, createdAt) VALUES (?, ?, ?, ?)',
            [shareId, userId, year, createdAt]
          );
          return { shareId, userId, year, createdAt };
        } catch (err) {
          // Retry if shareId collision
        }
      }
      throw new Error('Konnte keine eindeutige Share-ID generieren.');
    });
  }

  async getWrappedShare(shareId) {
    const db = await this.dbPromise;
    return await db.get(
      'SELECT shareId, userId, year, createdAt FROM wrapped_shares WHERE shareId = ?',
      [shareId]
    );
  }

  async getWrappedShareByUser(userId, year) {
    const db = await this.dbPromise;
    return await db.get(
      'SELECT shareId, userId, year, createdAt FROM wrapped_shares WHERE userId = ? AND year = ?',
      [userId, year]
    );
  }

  normalizeGameName(gameName) {
    if (!gameName) return '';
    return String(gameName)
      .replace(/\s+with\s+medal(?:\.tv)?$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async recordWrappedGamePlay(userId, gameName, { playMinutes = 0, sessions = 0 } = {}, timestamp = Date.now()) {
    const cleanName = this.normalizeGameName(gameName);
    if (!cleanName || (playMinutes === 0 && sessions === 0)) return;
    const { year, month, hour } = this._getBerlinDateParts(timestamp);
    const db = await this.dbPromise;

    return this.withWriteLock(async () => {
      if (userId) {
        await db.run(
          'INSERT OR IGNORE INTO wrapped_user_games (year, userId, gameName, play_minutes, sessions_count) VALUES (?, ?, ?, 0, 0)',
          [year, userId, cleanName]
        );
        await db.run(
          `UPDATE wrapped_user_games
           SET play_minutes = play_minutes + ?,
               sessions_count = sessions_count + ?
           WHERE year = ? AND userId = ? AND gameName = ?`,
          [playMinutes, sessions, year, userId, cleanName]
        );

        if (playMinutes > 0) {
          await db.run(
            'INSERT OR IGNORE INTO wrapped_user_yearly (year, userId, updated_at) VALUES (?, ?, ?)',
            [year, userId, Date.now()]
          );
          const row = await db.get(
            'SELECT peak_hour_counts, monthly_activity FROM wrapped_user_yearly WHERE year = ? AND userId = ?',
            [year, userId]
          );
          const newPeak = this._bumpJsonCounter(row?.peak_hour_counts, hour, playMinutes);
          const newMonthly = this._bumpJsonCounter(row?.monthly_activity, month, playMinutes);
          await db.run(
            'UPDATE wrapped_user_yearly SET peak_hour_counts = ?, monthly_activity = ?, updated_at = ? WHERE year = ? AND userId = ?',
            [newPeak, newMonthly, Date.now(), year, userId]
          );
        }
      }

      await db.run(
        'INSERT OR IGNORE INTO wrapped_game_yearly (year, gameName, play_minutes, sessions_count) VALUES (?, ?, 0, 0)',
        [year, cleanName]
      );
      await db.run(
        `UPDATE wrapped_game_yearly
         SET play_minutes = play_minutes + ?,
             sessions_count = sessions_count + ?
         WHERE year = ? AND gameName = ?`,
        [playMinutes, sessions, year, cleanName]
      );
    });
  }

  async recordWrappedTwitch(username, { detected = 0, announced = 0, gameName = '', timestamp = Date.now() } = {}) {
    if (!username) return;
    const cleanUser = username.trim().toLowerCase();
    const { year } = this._getBerlinDateParts(timestamp);
    const db = await this.dbPromise;

    return this.withWriteLock(async () => {
      await db.run(
        'INSERT OR IGNORE INTO wrapped_twitch_yearly (year, username) VALUES (?, ?)',
        [year, cleanUser]
      );
      const row = await db.get(
        'SELECT games_played, last_game FROM wrapped_twitch_yearly WHERE year = ? AND username = ?',
        [year, cleanUser]
      );
      let gamesPlayed = row?.games_played || '{}';
      if (gameName && detected > 0) {
        gamesPlayed = this._bumpJsonCounter(gamesPlayed, gameName, detected);
      }
      await db.run(
        `UPDATE wrapped_twitch_yearly
         SET streams_detected = streams_detected + ?,
             streams_announced = streams_announced + ?,
             last_game = ?,
             games_played = ?
         WHERE year = ? AND username = ?`,
        [detected, announced, gameName || row?.last_game || '', gamesPlayed, year, cleanUser]
      );
    });
  }

  async getWrappedYears() {
    await this.readyPromise;
    const db = await this.dbPromise;
    const rows = await db.all(`
      SELECT DISTINCT year FROM (
        SELECT year FROM wrapped_server_yearly
        UNION
        SELECT year FROM wrapped_user_yearly
      ) WHERE year >= 2027 ORDER BY year DESC
    `);
    const currentYear = this._getBerlinDateParts(Date.now()).year;
    const years = rows.map(r => r.year);
    const minWrappedYear = Math.max(2027, currentYear);
    if (!years.includes(minWrappedYear)) years.unshift(minWrappedYear);
    return years.filter(y => y >= 2027).sort((a, b) => b - a);
  }

  // ==========================================
  // LIVE STATUS BOARD (Snapshots & Activity)
  // ==========================================

  _getBerlinDateKey(timestamp = Date.now()) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(timestamp));
  }

  async recordStatusSnapshot({ onlineCount = 0, idleCount = 0, dndCount = 0, voiceCount = 0, playingCount = 0, totalMembers = 0 }) {
    const db = await this.dbPromise;
    const now = Date.now();
    const activeOnline = onlineCount + idleCount + dndCount;
    const { year } = this._getBerlinDateParts(now);

    return this.withWriteLock(async () => {
      await db.run(
        `INSERT INTO status_snapshots (timestamp, online_count, idle_count, dnd_count, voice_count, playing_count, total_members)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [now, onlineCount, idleCount, dndCount, voiceCount, playingCount, totalMembers]
      );

      // Keep 95 days of snapshots
      const cutoff = now - 95 * 24 * 60 * 60 * 1000;
      await db.run('DELETE FROM status_snapshots WHERE timestamp < ?', [cutoff]);

      // Update annual peaks for Wrapped
      await db.run('INSERT OR IGNORE INTO wrapped_server_yearly (year, updated_at) VALUES (?, ?)', [year, now]);
      await db.run(
        `UPDATE wrapped_server_yearly
         SET peak_online_users = MAX(COALESCE(peak_online_users, 0), ?),
             peak_voice_users = MAX(COALESCE(peak_voice_users, 0), ?),
             updated_at = ?
         WHERE year = ?`,
        [activeOnline, voiceCount, now, year]
      );
    });
  }

  async recordUserPresenceTick(activeUsers = []) {
    if (!activeUsers || activeUsers.length === 0) return;
    const db = await this.dbPromise;
    const now = Date.now();
    const dateKey = this._getBerlinDateKey(now);
    const { year } = this._getBerlinDateParts(now);

    return this.withWriteLock(async () => {
      await db.run('BEGIN TRANSACTION');
      try {
        for (const u of activeUsers) {
          const onlineInc = u.isOnline ? 1 : 0;
          const voiceInc = u.inVoice ? 1 : 0;
          const playInc = u.isPlaying ? 1 : 0;
          const lastSeen = u.isOnline ? now : 0;
          const lastVoiceSeen = u.inVoice ? now : 0;

          await db.run(
            `INSERT INTO user_presence_daily (date_key, userId, online_minutes, voice_minutes, playing_minutes, last_seen, last_voice_seen)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(date_key, userId) DO UPDATE SET
               online_minutes = online_minutes + excluded.online_minutes,
               voice_minutes = voice_minutes + excluded.voice_minutes,
               playing_minutes = playing_minutes + excluded.playing_minutes,
               last_seen = MAX(last_seen, excluded.last_seen),
               last_voice_seen = MAX(last_voice_seen, excluded.last_voice_seen)`,
            [dateKey, u.userId, onlineInc, voiceInc, playInc, lastSeen, lastVoiceSeen]
          );

          if (onlineInc > 0) {
            await db.run(
              'INSERT OR IGNORE INTO wrapped_user_yearly (year, userId, updated_at) VALUES (?, ?, ?)',
              [year, u.userId, now]
            );
            await db.run(
              'UPDATE wrapped_user_yearly SET online_minutes = COALESCE(online_minutes, 0) + 1, updated_at = ? WHERE year = ? AND userId = ?',
              [now, year, u.userId]
            );
          }
        }

        const cutoff = now - 95 * 24 * 60 * 60 * 1000;
        await db.run('DELETE FROM user_presence_daily WHERE last_seen < ? AND last_voice_seen < ?', [cutoff, cutoff]);
        await db.run('COMMIT');
      } catch (err) {
        await db.run('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }

  async getStatusBoardStats(selectedPeriod = '24h') {
    const db = await this.dbPromise;
    const now = Date.now();
    const windows = [
      { key: '24h', label: '24 Stunden', ms: 24 * 60 * 60 * 1000, bucketMs: 60 * 60 * 1000 },
      { key: '7d', label: '1 Woche', ms: 7 * 24 * 60 * 60 * 1000, bucketMs: 6 * 60 * 60 * 1000 },
      { key: '30d', label: '1 Monat', ms: 30 * 24 * 60 * 60 * 1000, bucketMs: 24 * 60 * 60 * 1000 },
      { key: '90d', label: '3 Monate', ms: 90 * 24 * 60 * 60 * 1000, bucketMs: 24 * 60 * 60 * 1000 }
    ];

    const periodStats = {};
    for (const w of windows) {
      const since = now - w.ms;
      const sinceDateKey = this._getBerlinDateKey(since);

      const [onlineUsers, voiceUsers, playingUsers, snapAgg, voiceMinsRow] = await Promise.all([
        db.get('SELECT COUNT(DISTINCT userId) as c FROM user_presence_daily WHERE last_seen >= ?', [since]),
        db.get('SELECT COUNT(DISTINCT userId) as c FROM user_presence_daily WHERE last_voice_seen >= ?', [since]),
        db.get('SELECT COUNT(DISTINCT userId) as c FROM user_presence_daily WHERE date_key >= ? AND playing_minutes > 0', [sinceDateKey]),
        db.get(
          `SELECT COUNT(*) as samples,
                  MAX(online_count + idle_count + dnd_count) as peakOnline,
                  ROUND(AVG(online_count + idle_count + dnd_count), 1) as avgOnline,
                  MAX(voice_count) as peakVoice,
                  ROUND(AVG(voice_count), 1) as avgVoice,
                  MAX(playing_count) as peakPlaying
           FROM status_snapshots
           WHERE timestamp >= ?`,
          [since]
        ),
        db.get('SELECT SUM(voice_minutes) as totalVoiceMins FROM user_presence_daily WHERE date_key >= ?', [sinceDateKey])
      ]);

      periodStats[w.key] = {
        label: w.label,
        uniqueOnline: onlineUsers?.c || 0,
        uniqueVoice: voiceUsers?.c || 0,
        uniquePlaying: playingUsers?.c || 0,
        peakOnline: snapAgg?.peakOnline || 0,
        avgOnline: snapAgg?.avgOnline || 0,
        peakVoice: snapAgg?.peakVoice || 0,
        avgVoice: snapAgg?.avgVoice || 0,
        peakPlaying: snapAgg?.peakPlaying || 0,
        totalVoiceMinutes: voiceMinsRow?.totalVoiceMins || 0,
        samples: snapAgg?.samples || 0
      };
    }

    const activeWindow = windows.find(w => w.key === selectedPeriod) || windows[0];
    const sincePeriod = now - activeWindow.ms;
    const rawSnapshots = await db.all(
      'SELECT timestamp, (online_count + idle_count + dnd_count) as activeOnline, voice_count, playing_count FROM status_snapshots WHERE timestamp >= ? ORDER BY timestamp ASC',
      [sincePeriod]
    );

    // Aggregate snapshots into clean buckets for the selected period graph
    const bucketMap = new Map();
    for (const s of rawSnapshots) {
      const bucketTs = Math.floor(s.timestamp / activeWindow.bucketMs) * activeWindow.bucketMs;
      if (!bucketMap.has(bucketTs)) {
        bucketMap.set(bucketTs, { ts: bucketTs, onlineSum: 0, voiceSum: 0, playSum: 0, count: 0 });
      }
      const b = bucketMap.get(bucketTs);
      b.onlineSum += s.activeOnline;
      b.voiceSum += s.voice_count;
      b.playSum += s.playing_count;
      b.count += 1;
    }

    const series = Array.from(bucketMap.values())
      .sort((a, b) => a.ts - b.ts)
      .map(b => {
        const d = new Date(b.ts);
        const label = activeWindow.key === '24h'
          ? d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })
          : d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' }) +
            (activeWindow.key === '7d' ? ' ' + d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit' }) + 'h' : '');
        return {
          ts: b.ts,
          label,
          online: Math.round((b.onlineSum / b.count) * 10) / 10,
          voice: Math.round((b.voiceSum / b.count) * 10) / 10,
          playing: Math.round((b.playSum / b.count) * 10) / 10
        };
      });

    return {
      selectedPeriod: activeWindow.key,
      periodStats,
      series
    };
  }

  async getUserWrapped(userId, year) {
    await this.readyPromise;
    const db = await this.dbPromise;
    const stats = await db.get(
      'SELECT * FROM wrapped_user_yearly WHERE year = ? AND userId = ?',
      [year, userId]
    );
    const games = await db.all(
      'SELECT * FROM wrapped_user_games WHERE year = ? AND userId = ? AND (play_minutes > 0 OR sessions_count > 0) ORDER BY play_minutes DESC, sessions_count DESC',
      [year, userId]
    );
    const allYearUsers = await db.all(
      'SELECT userId, (xp_imported + xp_earned_chat + xp_earned_voice + xp_earned_codes + xp_earned_weekly) as totalXp FROM wrapped_user_yearly WHERE year = ? ORDER BY totalXp DESC',
      [year]
    );
    const rankIdx = allYearUsers.findIndex(u => u.userId === userId);
    return {
      stats: stats || null,
      games: games || [],
      yearRank: rankIdx !== -1 ? rankIdx + 1 : null,
      totalRankedUsers: allYearUsers.length
    };
  }

  async getCommunityWrapped(year) {
    await this.readyPromise;
    const db = await this.dbPromise;
    const serverStats = await db.get('SELECT * FROM wrapped_server_yearly WHERE year = ?', [year]);
    const topUsers = await db.all(
      `SELECT userId,
              (xp_imported + xp_earned_chat + xp_earned_voice + xp_earned_codes + xp_earned_weekly) as totalXp,
              messages_count,
              voice_minutes,
              codes_redeemed,
              lfg_created
       FROM wrapped_user_yearly
       WHERE year = ?
       ORDER BY totalXp DESC
       LIMIT 5`,
      [year]
    );
    const topVoiceUsers = await db.all(
      'SELECT userId, voice_minutes FROM wrapped_user_yearly WHERE year = ? AND voice_minutes > 0 ORDER BY voice_minutes DESC LIMIT 5',
      [year]
    );
    const topStreamers = await db.all(
      'SELECT * FROM wrapped_twitch_yearly WHERE year = ? ORDER BY streams_detected DESC, streams_announced DESC',
      [year]
    );
    const topGames = await db.all(
      `SELECT g.*,
              (SELECT COUNT(DISTINCT ug.userId) FROM wrapped_user_games ug WHERE ug.year = g.year AND LOWER(ug.gameName) = LOWER(g.gameName) AND (ug.play_minutes > 0 OR ug.sessions_count > 0)) as players_count
       FROM wrapped_game_yearly g
       WHERE g.year = ? AND (g.play_minutes > 0 OR g.sessions_count > 0)
       ORDER BY g.play_minutes DESC, g.sessions_count DESC
       LIMIT 10`,
      [year]
    );
    const activeUsersRow = await db.get(
      'SELECT COUNT(*) as c FROM wrapped_user_yearly WHERE year = ?',
      [year]
    );

    return {
      serverStats: serverStats || null,
      topUsers: topUsers || [],
      topVoiceUsers: topVoiceUsers || [],
      topStreamers: topStreamers || [],
      topGames: topGames || [],
      activeUsersCount: activeUsersRow?.c || 0
    };
  }

  async importExistingWrappedData(force = false) {
    const db = await this.dbPromise;
    return this.withWriteLock(async () => {
      if (!force) {
        const done = await db.get('SELECT value FROM wrapped_meta WHERE key = ?', ['backfill_v1_done']);
        if (done && done.value === '1') {
          return { imported: false, reason: 'already_done' };
        }
      }

      const defaultYear = 2026;
      const userMap = new Map(); // `${year}:${userId}` -> object
      const serverMap = new Map(); // year -> object
      const userGameMap = new Map(); // `${year}:${userId}:${game}` -> object
      const gameMap = new Map(); // `${year}:${game}` -> object

      const getUserBucket = (year, userId) => {
        const key = `${year}:${userId}`;
        if (!userMap.has(key)) {
          userMap.set(key, {
            year, userId,
            xp_imported: 0, xp_earned_chat: 0, xp_earned_voice: 0, xp_earned_codes: 0, xp_earned_weekly: 0,
            messages_count: 0, bonus_messages: 0, voice_minutes: 0, codes_redeemed: 0, weekly_claims: 0,
            giveaways_joined: 0, giveaways_won: 0, lfg_created: 0, lobby_codes_shared: 0,
            dynamic_vcs_created: 0, tickets_opened: 0, commands_used: 0,
            peakHours: {}, monthly: {}
          });
        }
        return userMap.get(key);
      };

      const getServerBucket = (year) => {
        if (!serverMap.has(year)) {
          serverMap.set(year, {
            year,
            total_messages: 0, total_voice_minutes: 0, total_xp_earned: 0,
            total_streams_detected: 0, total_streams_announced: 0,
            total_giveaways_ended: 0, total_giveaway_entries: 0,
            total_lfg_created: 0, total_lobby_codes: 0, total_dynamic_vcs: 0,
            total_codes_redeemed: 0, total_tickets_opened: 0, total_new_members: 0,
            monthly: {}
          });
        }
        return serverMap.get(year);
      };

      const getUserGameBucket = (year, userId, gameName) => {
        const key = `${year}:${userId}:${gameName}`;
        if (!userGameMap.has(key)) {
          userGameMap.set(key, { year, userId, gameName, lfg_count: 0, lobby_codes_count: 0, alert_subscribed: 0 });
        }
        return userGameMap.get(key);
      };

      const getGameBucket = (year, gameName) => {
        const key = `${year}:${gameName}`;
        if (!gameMap.has(key)) {
          gameMap.set(key, { year, gameName, lfg_count: 0, lobby_codes_count: 0, alerts_count: 0 });
        }
        return gameMap.get(key);
      };

      const bump = (obj, k, amt = 1) => {
        const sk = String(k);
        obj[sk] = (obj[sk] || 0) + amt;
      };

      // 1. Redeem history
      const redeems = await db.all(`
        SELECT rh.userId, rh.code, rh.redeemedAt, rc.xp
        FROM redeem_history rh
        LEFT JOIN redeem_codes rc ON rh.code = rc.code
      `);
      const redeemXpByUserYear = new Map();
      for (const r of redeems) {
        const { year, month, hour } = this._getBerlinDateParts(r.redeemedAt || Date.now());
        const ub = getUserBucket(year, r.userId);
        const sb = getServerBucket(year);
        const xpVal = r.xp || 0;
        ub.codes_redeemed += 1;
        ub.xp_earned_codes += xpVal;
        bump(ub.monthly, month, 1);
        bump(ub.peakHours, hour, 1);
        sb.total_codes_redeemed += 1;
        bump(sb.monthly, month, 1);

        const rk = `${year}:${r.userId}`;
        redeemXpByUserYear.set(rk, (redeemXpByUserYear.get(rk) || 0) + xpVal);
      }

      // 2. Existing users XP & weekly
      const allUsers = await db.all('SELECT * FROM users');
      for (const u of allUsers) {
        const refTs = u.lastMessageTimestamp || u.lastWeeklyTimestamp || 0;
        const year = refTs > 0 ? this._getBerlinDateParts(refTs).year : defaultYear;
        const ub = getUserBucket(year, u.id);
        const sb = getServerBucket(year);

        const redeemedXp = redeemXpByUserYear.get(`${year}:${u.id}`) || 0;
        let remainingXp = Math.max(0, (u.xp || 0) - redeemedXp);

        if (u.lastWeeklyTimestamp && u.lastWeeklyTimestamp > 0) {
          const weeklyParts = this._getBerlinDateParts(u.lastWeeklyTimestamp);
          const wUb = getUserBucket(weeklyParts.year, u.id);
          wUb.weekly_claims += 1;
          if (weeklyParts.year === year && remainingXp >= 100) {
            wUb.xp_earned_weekly += 100;
            remainingXp -= 100;
          }
          bump(wUb.monthly, weeklyParts.month, 1);
        }

        ub.xp_imported += remainingXp;
        sb.total_xp_earned += (u.xp || 0);
      }

      // 3. Giveaways & entries
      const giveaways = await db.all('SELECT * FROM giveaways');
      const giveawayYearMap = new Map();
      for (const g of giveaways) {
        const { year, month } = this._getBerlinDateParts(g.endsAt || Date.now());
        giveawayYearMap.set(g.id, { year, month });
        if (g.status === 'ended') {
          const sb = getServerBucket(year);
          sb.total_giveaways_ended += 1;
          bump(sb.monthly, month, 1);
        }
      }
      const gEntries = await db.all('SELECT * FROM giveaway_entries');
      for (const e of gEntries) {
        const info = giveawayYearMap.get(e.giveawayId) || { year: defaultYear, month: 1 };
        const ub = getUserBucket(info.year, e.userId);
        const sb = getServerBucket(info.year);
        ub.giveaways_joined += 1;
        bump(ub.monthly, info.month, 1);
        sb.total_giveaway_entries += 1;
      }

      // 4. LFG Threads (count only, do not populate played games from lobby threads)
      const lfgRows = await db.all('SELECT * FROM lfg_threads');
      for (const l of lfgRows) {
        const { year, month, hour } = this._getBerlinDateParts(l.createdAt || Date.now());
        const ub = getUserBucket(year, l.creatorId);
        const sb = getServerBucket(year);
        ub.lfg_created += 1;
        bump(ub.monthly, month, 1);
        bump(ub.peakHours, hour, 1);
        sb.total_lfg_created += 1;
        bump(sb.monthly, month, 1);
      }

      // 5. Lobby Codes (count only, do not populate played games from lobby codes)
      const lobbyCodes = await db.all('SELECT * FROM lobby_codes');
      for (const lc of lobbyCodes) {
        const { year, month, hour } = this._getBerlinDateParts(lc.createdAt || Date.now());
        const ub = getUserBucket(year, lc.userId);
        const sb = getServerBucket(year);
        ub.lobby_codes_shared += 1;
        bump(ub.monthly, month, 1);
        bump(ub.peakHours, hour, 1);
        sb.total_lobby_codes += 1;
        bump(sb.monthly, month, 1);
      }

      // 7. Tickets
      const tickets = await db.all('SELECT userId, createdAt FROM tickets');
      const supportTickets = await db.all('SELECT userId, createdAt FROM support_tickets');
      for (const t of [...tickets, ...supportTickets]) {
        if (!t.userId) continue;
        const { year, month } = this._getBerlinDateParts(t.createdAt || Date.now());
        const ub = getUserBucket(year, t.userId);
        const sb = getServerBucket(year);
        ub.tickets_opened += 1;
        bump(ub.monthly, month, 1);
        sb.total_tickets_opened += 1;
        bump(sb.monthly, month, 1);
      }

      // 8. Dynamic VCs
      const dynVcs = await db.all('SELECT ownerId FROM dynamic_channels');
      for (const dv of dynVcs) {
        if (!dv.ownerId) continue;
        getUserBucket(defaultYear, dv.ownerId).dynamic_vcs_created += 1;
        getServerBucket(defaultYear).total_dynamic_vcs += 1;
      }

      // 9. Posted Twitch Streams
      const streams = await db.all('SELECT timestamp FROM announcements_posted_streams');
      for (const s of streams) {
        const { year, month } = this._getBerlinDateParts(s.timestamp || Date.now());
        const sb = getServerBucket(year);
        sb.total_streams_detected += 1;
        bump(sb.monthly, month, 1);
      }

      // Write everything inside transaction
      await db.run('BEGIN TRANSACTION');
      try {
        if (force) {
          await db.run('DELETE FROM wrapped_user_yearly');
          await db.run('DELETE FROM wrapped_user_games');
          await db.run('DELETE FROM wrapped_server_yearly');
          await db.run('DELETE FROM wrapped_game_yearly');
        }

        const now = Date.now();
        for (const ub of userMap.values()) {
          await db.run(`
            INSERT INTO wrapped_user_yearly (
              year, userId, xp_imported, xp_earned_chat, xp_earned_voice, xp_earned_codes, xp_earned_weekly,
              messages_count, bonus_messages, voice_minutes, codes_redeemed, weekly_claims,
              giveaways_joined, giveaways_won, lfg_created, lobby_codes_shared,
              dynamic_vcs_created, tickets_opened, commands_used,
              peak_hour_counts, monthly_activity, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(year, userId) DO UPDATE SET
              xp_imported = wrapped_user_yearly.xp_imported + excluded.xp_imported,
              xp_earned_codes = wrapped_user_yearly.xp_earned_codes + excluded.xp_earned_codes,
              xp_earned_weekly = wrapped_user_yearly.xp_earned_weekly + excluded.xp_earned_weekly,
              codes_redeemed = wrapped_user_yearly.codes_redeemed + excluded.codes_redeemed,
              weekly_claims = wrapped_user_yearly.weekly_claims + excluded.weekly_claims,
              giveaways_joined = wrapped_user_yearly.giveaways_joined + excluded.giveaways_joined,
              lfg_created = wrapped_user_yearly.lfg_created + excluded.lfg_created,
              lobby_codes_shared = wrapped_user_yearly.lobby_codes_shared + excluded.lobby_codes_shared,
              dynamic_vcs_created = wrapped_user_yearly.dynamic_vcs_created + excluded.dynamic_vcs_created,
              tickets_opened = wrapped_user_yearly.tickets_opened + excluded.tickets_opened,
              updated_at = excluded.updated_at
          `, [
            ub.year, ub.userId, ub.xp_imported, ub.xp_earned_chat, ub.xp_earned_voice, ub.xp_earned_codes, ub.xp_earned_weekly,
            ub.messages_count, ub.bonus_messages, ub.voice_minutes, ub.codes_redeemed, ub.weekly_claims,
            ub.giveaways_joined, ub.giveaways_won, ub.lfg_created, ub.lobby_codes_shared,
            ub.dynamic_vcs_created, ub.tickets_opened, ub.commands_used,
            JSON.stringify(ub.peakHours), JSON.stringify(ub.monthly), now
          ]);
        }

        for (const sb of serverMap.values()) {
          await db.run(`
            INSERT INTO wrapped_server_yearly (
              year, total_messages, total_voice_minutes, total_xp_earned,
              total_streams_detected, total_streams_announced,
              total_giveaways_ended, total_giveaway_entries,
              total_lfg_created, total_lobby_codes, total_dynamic_vcs,
              total_codes_redeemed, total_tickets_opened, total_new_members,
              monthly_activity, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(year) DO UPDATE SET
              total_xp_earned = wrapped_server_yearly.total_xp_earned + excluded.total_xp_earned,
              total_streams_detected = wrapped_server_yearly.total_streams_detected + excluded.total_streams_detected,
              total_giveaways_ended = wrapped_server_yearly.total_giveaways_ended + excluded.total_giveaways_ended,
              total_giveaway_entries = wrapped_server_yearly.total_giveaway_entries + excluded.total_giveaway_entries,
              total_lfg_created = wrapped_server_yearly.total_lfg_created + excluded.total_lfg_created,
              total_lobby_codes = wrapped_server_yearly.total_lobby_codes + excluded.total_lobby_codes,
              total_dynamic_vcs = wrapped_server_yearly.total_dynamic_vcs + excluded.total_dynamic_vcs,
              total_codes_redeemed = wrapped_server_yearly.total_codes_redeemed + excluded.total_codes_redeemed,
              total_tickets_opened = wrapped_server_yearly.total_tickets_opened + excluded.total_tickets_opened,
              updated_at = excluded.updated_at
          `, [
            sb.year, sb.total_messages, sb.total_voice_minutes, sb.total_xp_earned,
            sb.total_streams_detected, sb.total_streams_announced,
            sb.total_giveaways_ended, sb.total_giveaway_entries,
            sb.total_lfg_created, sb.total_lobby_codes, sb.total_dynamic_vcs,
            sb.total_codes_redeemed, sb.total_tickets_opened, sb.total_new_members,
            JSON.stringify(sb.monthly), now
          ]);
        }

        for (const ug of userGameMap.values()) {
          await db.run(`
            INSERT INTO wrapped_user_games (year, userId, gameName, lfg_count, lobby_codes_count, alert_subscribed)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(year, userId, gameName) DO UPDATE SET
              lfg_count = wrapped_user_games.lfg_count + excluded.lfg_count,
              lobby_codes_count = wrapped_user_games.lobby_codes_count + excluded.lobby_codes_count,
              alert_subscribed = MAX(wrapped_user_games.alert_subscribed, excluded.alert_subscribed)
          `, [ug.year, ug.userId, ug.gameName, ug.lfg_count, ug.lobby_codes_count, ug.alert_subscribed]);
        }

        for (const gm of gameMap.values()) {
          await db.run(`
            INSERT INTO wrapped_game_yearly (year, gameName, lfg_count, lobby_codes_count, alerts_count)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(year, gameName) DO UPDATE SET
              lfg_count = wrapped_game_yearly.lfg_count + excluded.lfg_count,
              lobby_codes_count = wrapped_game_yearly.lobby_codes_count + excluded.lobby_codes_count,
              alerts_count = wrapped_game_yearly.alerts_count + excluded.alerts_count
          `, [gm.year, gm.gameName, gm.lfg_count, gm.lobby_codes_count, gm.alerts_count]);
        }

        await db.run('INSERT OR REPLACE INTO wrapped_meta (key, value) VALUES (?, ?)', ['backfill_v1_done', '1']);
        await db.run('COMMIT');

        return {
          imported: true,
          users: userMap.size,
          years: Array.from(serverMap.keys()),
          streams: streams.length,
          redeems: redeems.length,
          giveawayEntries: gEntries.length,
          lfgThreads: lfgRows.length
        };
      } catch (err) {
        await db.run('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }
}

export const db = new Database();
