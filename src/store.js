import { db } from './database/database.js';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const STORE_TITLES = [
  { id: 'title_high_roller', label: 'High Roller', emoji: '🎰', price: 400, desc: 'Zeigt deinen Titel im Profil.' },
  { id: 'title_nachteule', label: 'Nachteule', emoji: '🦉', price: 350, desc: 'Für alle, die spät noch wach sind.' },
  { id: 'title_og', label: 'OG', emoji: '👑', price: 600, desc: 'Klassischer Community-Status.' },
  { id: 'title_frogi_king', label: 'Frogi-König', emoji: '🐸', price: 800, desc: 'Regent über alle Frogis.' },
  { id: 'title_voice_legend', label: 'Voice-Legende', emoji: '🎧', price: 450, desc: 'Immer am Start im Talk.' },
  { id: 'title_lucky', label: 'Glückspilz', emoji: '🍀', price: 300, desc: 'Für echte Blackjack-Gewinner.' },
  { id: 'title_grid_elite', label: 'Grid Elite', emoji: '⚡', price: 1000, desc: 'Exklusiver Profil-Titel.' },
  { id: 'title_midnight', label: 'Nachtaktiv', emoji: '🌙', price: 350, desc: 'Unterwegs nach Mitternacht.' }
];

export const STORE_ACCENTS = [
  { id: 'accent_emerald', label: 'Smaragd', hex: '#10b981', price: 350 },
  { id: 'accent_cyan', label: 'Cyan', hex: '#06b6d4', price: 350 },
  { id: 'accent_gold', label: 'Gold', hex: '#eab308', price: 500 },
  { id: 'accent_violet', label: 'Violett', hex: '#8b5cf6', price: 400 },
  { id: 'accent_rose', label: 'Rose', hex: '#f43f5e', price: 400 }
];

export const STORE_CARD_THEMES = [
  { id: 'card_neon', label: 'Neon', price: 500, desc: 'Leuchtende Cyan-Akzente auf deinen Blackjack-Kartenrücken.' },
  { id: 'card_carbon', label: 'Carbon', price: 450, desc: 'Schlichtes Carbon-Muster für den Blackjack-Tisch.' },
  { id: 'card_gold', label: 'Gold', price: 750, desc: 'Edler Gold-Rahmen auf deinen Blackjack-Kartenrücken.' },
  { id: 'card_emerald', label: 'Smaragd', price: 500, desc: 'Tiefgrünes Casino-Finish für deine Karten.' }
];

export const STORE_CORE_ITEMS = {
  color_role_30d: { id: 'color_role_30d', name: 'Eigene Farbrolle (30 Tage)', price: 2500, durationDays: 30, icon: 'fa-palette', desc: 'Erstellt eine persönliche Farbrolle über deiner höchsten Rolle auf Discord.' },
  xp_boost_24h: { id: 'xp_boost_24h', name: '2x XP-Boost (24h)', price: 250, durationMs: DAY_MS, icon: 'fa-angles-up', desc: 'Verdoppelt 24 Stunden lang deine Chat- und Voice-XP.' },
  xp_boost_48h: { id: 'xp_boost_48h', name: '2x XP-Boost (48h)', price: 450, durationMs: 2 * DAY_MS, icon: 'fa-angles-up', desc: 'Verdoppelt 48 Stunden lang deine Chat- und Voice-XP.' },
  leaderboard_highlight_30d: { id: 'leaderboard_highlight_30d', name: 'Leaderboard-Highlight (30 Tage)', price: 500, durationMs: THIRTY_DAYS_MS, icon: 'fa-crown', desc: 'Hebt deinen Namen im Leaderboard mit Rahmen & Krone hervor.' },
  giveaway_extra_ticket: { id: 'giveaway_extra_ticket', name: 'Giveaway-Zusatzlos', price: 150, icon: 'fa-ticket', desc: 'Ein zusätzliches Los für ein laufendes Community-Giveaway.' },
  soundboard_slot: { id: 'soundboard_slot', name: 'Soundboard-Sound-Slot', price: 1500, icon: 'fa-volume-high', desc: 'Reiche einen kurzen Community-Sound fürs Server-Soundboard ein (Team-Freigabe).' },
  status_quote_unlock: { id: 'status_quote_unlock', name: 'Persönliche Status-Quote', price: 400, icon: 'fa-quote-left', desc: 'Eigener Spruch unter deinem Namen im Profil und bei /level.' },
  stream_highlight_30d: { id: 'stream_highlight_30d', name: 'Stream-Shoutout-Highlight (30 Tage)', price: 600, durationMs: THIRTY_DAYS_MS, icon: 'fa-tower-broadcast', desc: 'Deine Twitch-Live-Ankündigung erhält eine besondere Embed-Farbe & Highlight-Badge.' },
  vc_boost_30d: { id: 'vc_boost_30d', name: 'Dynamic-VC Preset & Bitrate (30 Tage)', price: 750, durationMs: THIRTY_DAYS_MS, icon: 'fa-headphones', desc: 'Höhere Audio-Bitrate (96 kbps) & eigenes Channel-Namen-Preset in Dynamic VCs.' }
};

const ROTATING_PERK_IDS = [
  'color_role_30d',
  'xp_boost_24h',
  'xp_boost_48h',
  'leaderboard_highlight_30d',
  'soundboard_slot',
  'status_quote_unlock',
  'stream_highlight_30d',
  'vc_boost_30d'
];

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickRotating(items, count, seedKey) {
  const scored = items.map(item => ({
    item,
    score: hashSeed(`${seedKey}:${item.id}`)
  }));
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, count).map(s => s.item);
}

export function getStoreRotation(now = Date.now()) {
  const dateKey = db._getBerlinDateKey(now);
  const titles = pickRotating(STORE_TITLES, 3, `titles:${dateKey}`);
  const accents = pickRotating(STORE_ACCENTS, 2, `accents:${dateKey}`);
  const cardThemes = pickRotating(STORE_CARD_THEMES, 2, `cards:${dateKey}`);
  const perkIds = pickRotating(ROTATING_PERK_IDS.map(id => ({ id })), 4, `perks:${dateKey}`).map(x => x.id);

  // Next midnight in Europe/Berlin approximated cleanly for countdown display
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date(now));
  const hour = Number(parts.find(p => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find(p => p.type === 'minute')?.value || 0);
  const minutesLeft = Math.max(1, (24 * 60) - (hour * 60 + minute));
  const hoursLeft = Math.floor(minutesLeft / 60);
  const minsRem = minutesLeft % 60;

  return {
    dateKey,
    titles,
    accents,
    cardThemes,
    perkIds,
    nextRotationText: `${hoursLeft}h ${minsRem}m`
  };
}

export function getTitleById(id) {
  return STORE_TITLES.find(t => t.id === id) || null;
}

export function getAccentByHex(hex) {
  return STORE_ACCENTS.find(a => a.hex.toLowerCase() === String(hex || '').toLowerCase()) || null;
}

export function getAccentById(id) {
  return STORE_ACCENTS.find(a => a.id === id) || null;
}

export async function purchaseColorRole(client, guildId, userId, rawHex) {
  const hex = String(rawHex || '').trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return { ok: false, error: 'Bitte wähle eine gültige Hex-Farbe (z. B. #f97316).' };
  }

  if (!client || !client.isReady()) {
    return { ok: false, error: 'Discord-Bot ist aktuell nicht verbunden.' };
  }

  const guild = client.guilds.cache.get(guildId);
  if (!guild) {
    return { ok: false, error: 'Discord-Server nicht gefunden.' };
  }

  let member;
  try {
    member = await guild.members.fetch(userId);
  } catch {
    return { ok: false, error: 'Du bist kein Mitglied auf dem Discord-Server.' };
  }

  const botMember = guild.members.me || await guild.members.fetchMe();
  const botHighestPos = botMember.roles.highest.position;
  const userHighestNonColor = member.roles.cache
    .filter(r => r.id !== (member._colorRoleId || ''))
    .reduce((max, r) => Math.max(max, r.position), 0);

  const cosmetics = await db.getUserCosmetics(userId);
  const currentUserHighest = member.roles.cache
    .filter(r => r.id !== cosmetics.colorRoleId)
    .reduce((max, r) => Math.max(max, r.position), 0);

  if (currentUserHighest + 1 >= botHighestPos) {
    return {
      ok: false,
      error: 'Deine höchste Rolle steht über oder gleichauf mit der Bot-Rolle. Eine Farbrolle kann daher nicht darüber platziert werden.'
    };
  }

  const price = STORE_CORE_ITEMS.color_role_30d.price;
  const deduct = await db.adjustUserFrogisAtomic(userId, -price);
  if (!deduct.ok) {
    return { ok: false, error: `Nicht genug Frogis (benötigt: ${price.toLocaleString('de-DE')}, aktuell: ${deduct.frogis}).` };
  }

  const targetPos = Math.min(botHighestPos - 1, Math.max(1, currentUserHighest + 1));
  const roleName = `🎨 ${(member.displayName || member.user.username).slice(0, 24)}`;

  try {
    let role = cosmetics.colorRoleId ? guild.roles.cache.get(cosmetics.colorRoleId) : null;
    if (role) {
      await role.edit({
        name: roleName,
        color: hex,
        position: targetPos,
        reason: `Frogi Store Farbrolle für ${member.user.tag}`
      });
    } else {
      role = await guild.roles.create({
        name: roleName,
        color: hex,
        permissions: [],
        position: targetPos,
        mentionable: false,
        hoist: false,
        reason: `Frogi Store Farbrolle für ${member.user.tag}`
      });
    }

    if (!member.roles.cache.has(role.id)) {
      await member.roles.add(role);
    }

    const expiresAt = Date.now() + THIRTY_DAYS_MS;
    await db.setUserColorRole(userId, role.id, hex, expiresAt);
    await db.recordStorePurchase(userId, 'color_role_30d', STORE_CORE_ITEMS.color_role_30d.name, price);
    return { ok: true, frogis: deduct.frogis, hex, expiresAt };
  } catch (err) {
    console.error('Fehler beim Erstellen der Farbrolle:', err);
    await db.adjustUserFrogisAtomic(userId, price);
    return { ok: false, error: 'Farbrolle konnte auf Discord nicht erstellt werden (Frogis wurden erstattet).' };
  }
}

export async function cleanupExpiredColorRoles(client, guildId) {
  if (!client || !client.isReady()) return;
  try {
    const expired = await db.getExpiredColorRoles(Date.now());
    if (!expired || expired.length === 0) return;
    const guild = client.guilds.cache.get(guildId);
    for (const row of expired) {
      if (guild && row.color_role_id) {
        const role = guild.roles.cache.get(row.color_role_id);
        if (role) {
          await role.delete('Frogi Store Farbrolle abgelaufen (30 Tage)').catch(() => {});
        }
      }
      await db.clearUserColorRole(row.id);
    }
  } catch (err) {
    console.error('Fehler beim Bereinigen abgelaufener Farbrollen:', err);
  }
}

export async function purchaseStoreItem(client, guildId, userId, itemId, extra = {}) {
  const rotation = getStoreRotation();

  if (itemId === 'color_role_30d') {
    return purchaseColorRole(client, guildId, userId, extra.colorHex);
  }

  if (itemId === 'xp_boost_24h' || itemId === 'xp_boost_48h') {
    const item = STORE_CORE_ITEMS[itemId];
    const deduct = await db.adjustUserFrogisAtomic(userId, -item.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${item.price}, aktuell: ${deduct.frogis}).` };
    }
    const expiresAt = await db.activateXpBoost(userId, item.durationMs);
    await db.recordStorePurchase(userId, item.id, item.name, item.price);
    return { ok: true, frogis: deduct.frogis, message: `${item.name} aktiviert!`, expiresAt };
  }

  if (itemId === 'leaderboard_highlight_30d') {
    const item = STORE_CORE_ITEMS.leaderboard_highlight_30d;
    const deduct = await db.adjustUserFrogisAtomic(userId, -item.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${item.price}, aktuell: ${deduct.frogis}).` };
    }
    const expiresAt = await db.activateLeaderboardHighlight(userId, item.durationMs);
    await db.recordStorePurchase(userId, item.id, item.name, item.price);
    return { ok: true, frogis: deduct.frogis, message: 'Leaderboard-Highlight für 30 Tage aktiviert!', expiresAt };
  }

  if (itemId === 'soundboard_slot') {
    const item = STORE_CORE_ITEMS.soundboard_slot;
    const deduct = await db.adjustUserFrogisAtomic(userId, -item.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${item.price}, aktuell: ${deduct.frogis}).` };
    }
    await db.incrementSoundboardSlots(userId);
    await db.recordStorePurchase(userId, item.id, item.name, item.price);
    return { ok: true, frogis: deduct.frogis, message: 'Soundboard-Slot freigeschaltet! Du kannst deinen Sound unten im Inventar einreichen.' };
  }

  if (itemId === 'status_quote_unlock') {
    const cosmetics = await db.getUserCosmetics(userId);
    if (cosmetics.unlocks.includes('status_quote_unlock')) {
      return { ok: true, message: 'Status-Quote ist bereits freigeschaltet – du kannst sie im Inventar bearbeiten.' };
    }
    const item = STORE_CORE_ITEMS.status_quote_unlock;
    const deduct = await db.adjustUserFrogisAtomic(userId, -item.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${item.price}, aktuell: ${deduct.frogis}).` };
    }
    await db.unlockStoreItem(userId, 'status_quote_unlock');
    await db.recordStorePurchase(userId, item.id, item.name, item.price);
    return { ok: true, frogis: deduct.frogis, message: 'Status-Quote freigeschaltet! Lege deinen Spruch im Inventar fest.' };
  }

  if (itemId === 'stream_highlight_30d') {
    const item = STORE_CORE_ITEMS.stream_highlight_30d;
    const deduct = await db.adjustUserFrogisAtomic(userId, -item.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${item.price}, aktuell: ${deduct.frogis}).` };
    }
    const expiresAt = await db.activateTimedPerk(userId, 'stream_highlight_expires_at', item.durationMs);
    await db.recordStorePurchase(userId, item.id, item.name, item.price);
    return { ok: true, frogis: deduct.frogis, message: 'Stream-Shoutout-Highlight für 30 Tage aktiviert!', expiresAt };
  }

  if (itemId === 'vc_boost_30d') {
    const item = STORE_CORE_ITEMS.vc_boost_30d;
    const deduct = await db.adjustUserFrogisAtomic(userId, -item.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${item.price}, aktuell: ${deduct.frogis}).` };
    }
    const expiresAt = await db.activateTimedPerk(userId, 'vc_boost_expires_at', item.durationMs);
    await db.recordStorePurchase(userId, item.id, item.name, item.price);
    return { ok: true, frogis: deduct.frogis, message: 'Dynamic-VC Preset & Bitrate-Boost für 30 Tage aktiviert!', expiresAt };
  }

  if (itemId === 'giveaway_extra_ticket') {
    const giveawayId = parseInt(extra.giveawayId, 10);
    if (!giveawayId) {
      return { ok: false, error: 'Bitte wähle ein laufendes Giveaway aus.' };
    }
    const activeGiveaways = await db.getActiveGiveaways();
    const targetGiveaway = activeGiveaways.find(g => g.id === giveawayId && g.endsAt > Date.now());
    if (!targetGiveaway) {
      return { ok: false, error: 'Dieses Giveaway läuft nicht mehr.' };
    }
    const alreadyBought = await db.hasGiveawayExtraTicket(giveawayId, userId);
    if (alreadyBought) {
      return { ok: false, error: 'Du hast für dieses Giveaway bereits ein Zusatzlos gekauft.' };
    }
    const price = STORE_CORE_ITEMS.giveaway_extra_ticket.price;
    const deduct = await db.adjustUserFrogisAtomic(userId, -price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${price}, aktuell: ${deduct.frogis}).` };
    }
    await db.addGiveawayEntry(giveawayId, userId);
    await db.addGiveawayExtraTicket(giveawayId, userId);
    await db.recordStorePurchase(userId, 'giveaway_extra_ticket', STORE_CORE_ITEMS.giveaway_extra_ticket.name, price);
    return { ok: true, frogis: deduct.frogis, message: `Zusatzlos für „${targetGiveaway.title}“ gesichert!` };
  }

  // Rotating cosmetics: Titles & Accents
  const titleItem = rotation.titles.find(t => t.id === itemId);
  if (titleItem) {
    const cosmetics = await db.getUserCosmetics(userId);
    if (cosmetics.unlocks.includes(titleItem.id)) {
      await db.equipUserCosmetic(userId, { title: titleItem.id });
      return { ok: true, message: `Titel „${titleItem.label}“ ausgerüstet!` };
    }
    const deduct = await db.adjustUserFrogisAtomic(userId, -titleItem.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${titleItem.price}, aktuell: ${deduct.frogis}).` };
    }
    await db.unlockStoreItem(userId, titleItem.id);
    await db.equipUserCosmetic(userId, { title: titleItem.id });
    await db.recordStorePurchase(userId, titleItem.id, `Titel: ${titleItem.label}`, titleItem.price);
    return { ok: true, frogis: deduct.frogis, message: `Titel „${titleItem.label}“ freigeschaltet & ausgerüstet!` };
  }

  const accentItem = rotation.accents.find(a => a.id === itemId);
  if (accentItem) {
    const cosmetics = await db.getUserCosmetics(userId);
    if (cosmetics.unlocks.includes(accentItem.id)) {
      await db.equipUserCosmetic(userId, { accent: accentItem.hex });
      return { ok: true, message: `Akzentfarbe „${accentItem.label}“ aktiviert!` };
    }
    const deduct = await db.adjustUserFrogisAtomic(userId, -accentItem.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${accentItem.price}, aktuell: ${deduct.frogis}).` };
    }
    await db.unlockStoreItem(userId, accentItem.id);
    await db.equipUserCosmetic(userId, { accent: accentItem.hex });
    await db.recordStorePurchase(userId, accentItem.id, `Akzent: ${accentItem.label}`, accentItem.price);
    return { ok: true, frogis: deduct.frogis, message: `Akzentfarbe „${accentItem.label}“ freigeschaltet & aktiviert!` };
  }

  const cardTheme = rotation.cardThemes.find(c => c.id === itemId);
  if (cardTheme) {
    const cosmetics = await db.getUserCosmetics(userId);
    if (cosmetics.unlocks.includes(cardTheme.id)) {
      await db.equipUserCosmetic(userId, { cardTheme: cardTheme.id });
      return { ok: true, message: `Kartenrücken „${cardTheme.label}“ ausgerüstet!` };
    }
    const deduct = await db.adjustUserFrogisAtomic(userId, -cardTheme.price);
    if (!deduct.ok) {
      return { ok: false, error: `Nicht genug Frogis (benötigt: ${cardTheme.price}, aktuell: ${deduct.frogis}).` };
    }
    await db.unlockStoreItem(userId, cardTheme.id);
    await db.equipUserCosmetic(userId, { cardTheme: cardTheme.id });
    await db.recordStorePurchase(userId, cardTheme.id, `Karten: ${cardTheme.label}`, cardTheme.price);
    return { ok: true, frogis: deduct.frogis, message: `Kartenrücken „${cardTheme.label}“ freigeschaltet & ausgerüstet!` };
  }

  return { ok: false, error: 'Dieser Artikel ist aktuell nicht in der Rotation.' };
}

export function getAllRedeemableStoreItems() {
  const items = [];
  for (const t of STORE_TITLES) {
    items.push({ id: t.id, label: `Titel: ${t.emoji} ${t.label}`, icon: 'fa-tag', desc: t.desc });
  }
  for (const a of STORE_ACCENTS) {
    items.push({ id: a.id, label: `Akzentfarbe: ${a.label}`, icon: 'fa-palette', desc: 'Färbt das gesamte Dashboard in deinem Wunsch-Akzent ein.' });
  }
  for (const c of STORE_CARD_THEMES) {
    items.push({ id: c.id, label: `Kartenrücken: ${c.label}`, icon: 'fa-layer-group', desc: c.desc });
  }
  const perkIds = ['xp_boost_24h', 'xp_boost_48h', 'leaderboard_highlight_30d', 'soundboard_slot', 'status_quote_unlock', 'stream_highlight_30d', 'vc_boost_30d'];
  for (const pid of perkIds) {
    const p = STORE_CORE_ITEMS[pid];
    if (p) items.push({ id: p.id, label: p.name, icon: p.icon, desc: p.desc });
  }
  return items;
}

export async function redeemCodeForStore(userId, rawCode) {
  const claim = await db.tryClaimRedeemCodeAtomic(userId, rawCode);
  if (!claim.ok) return claim;

  if (claim.rewardType === 'frogis') {
    return {
      ok: true,
      code: claim.code,
      rewardType: 'frogis',
      title: `+${claim.frogisAmount.toLocaleString('de-DE')} Frogis`,
      subtitle: 'Direkt auf dein Frogi-Konto gutgeschrieben.',
      icon: 'fa-frog',
      accent: '#22c55e',
      frogis: claim.frogis
    };
  }

  const itemId = claim.itemId;
  const titleObj = STORE_TITLES.find(t => t.id === itemId);
  if (titleObj) {
    await db.unlockStoreItem(userId, titleObj.id);
    await db.equipUserCosmetic(userId, { title: titleObj.id });
    return {
      ok: true,
      code: claim.code,
      rewardType: 'item',
      title: `${titleObj.emoji} ${titleObj.label}`,
      subtitle: 'Profil-Titel freigeschaltet & direkt ausgerüstet.',
      icon: 'fa-tag',
      accent: '#f97316',
      frogis: claim.frogis
    };
  }

  const accentObj = STORE_ACCENTS.find(a => a.id === itemId);
  if (accentObj) {
    await db.unlockStoreItem(userId, accentObj.id);
    await db.equipUserCosmetic(userId, { accent: accentObj.hex });
    return {
      ok: true,
      code: claim.code,
      rewardType: 'item',
      title: `Akzentfarbe: ${accentObj.label}`,
      subtitle: 'Akzentfarbe freigeschaltet & aktiviert.',
      icon: 'fa-palette',
      accent: accentObj.hex,
      frogis: claim.frogis
    };
  }

  const cardObj = STORE_CARD_THEMES.find(c => c.id === itemId);
  if (cardObj) {
    await db.unlockStoreItem(userId, cardObj.id);
    await db.equipUserCosmetic(userId, { cardTheme: cardObj.id });
    return {
      ok: true,
      code: claim.code,
      rewardType: 'item',
      title: `Kartenrücken: ${cardObj.label}`,
      subtitle: 'Blackjack-Kartenrücken freigeschaltet & ausgerüstet.',
      icon: 'fa-layer-group',
      accent: '#06b6d4',
      frogis: claim.frogis
    };
  }

  const core = STORE_CORE_ITEMS[itemId];
  if (itemId === 'xp_boost_24h' || itemId === 'xp_boost_48h') {
    await db.activateXpBoost(userId, core.durationMs);
  } else if (itemId === 'leaderboard_highlight_30d') {
    await db.activateLeaderboardHighlight(userId, core.durationMs);
  } else if (itemId === 'soundboard_slot') {
    await db.incrementSoundboardSlots(userId);
  } else if (itemId === 'status_quote_unlock') {
    await db.unlockStoreItem(userId, 'status_quote_unlock');
  } else if (itemId === 'stream_highlight_30d') {
    await db.activateTimedPerk(userId, 'stream_highlight_expires_at', core.durationMs);
  } else if (itemId === 'vc_boost_30d') {
    await db.activateTimedPerk(userId, 'vc_boost_expires_at', core.durationMs);
  }

  return {
    ok: true,
    code: claim.code,
    rewardType: 'item',
    title: core ? core.name : (itemId || 'Store-Item'),
    subtitle: core ? core.desc : 'In deinem Inventar verfügbar.',
    icon: core ? core.icon : 'fa-gift',
    accent: '#f97316',
    frogis: claim.frogis
  };
}
