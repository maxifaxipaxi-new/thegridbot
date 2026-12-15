import { Client, GatewayIntentBits, EmbedBuilder, PermissionFlagsBits, ActivityType, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import dotenv from 'dotenv';
import { db } from './database/database.js';
import { startDashboard } from './dashboard/server.js';
import { startAnnouncementsScheduler, handleTwitchAnnouncementButton } from './announcements.js';
import { setupDynamicVCs } from './dynamic-vc.js';
import { handleTicketButton } from './tickets.js';
import { setupLeveling, handleMessageXP, getRequiredXP, LEVEL_THRESHOLDS, LEVEL_ROLES, checkGridBoost, checkLevelUp } from './leveling.js';
import { startBackupScheduler } from './backup.js';
import { startRadio } from './radio.js';
import { handleWaitingRoomJoin, handleWaitingRoomButton } from './waiting-room.js';
import { startGiveawayScheduler } from './giveaways.js';
import { startLobbyScheduler, handleLobbyInteraction, setupThreadDeleteListener } from './lobby-system.js';
import { checkServerStatus, getExpirationInfo } from './server-ping.js';
import { trackCommandUsed, trackCodeRedeem, trackWeeklyClaim, trackGiveawayJoin, trackNewMember, setupPresenceGameTracker } from './wrapped.js';
import { cleanupExpiredColorRoles } from './store.js';

dotenv.config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildPresences,
  ],
});

const PREFIX = '?';

client.once('clientReady', async () => {
  console.log(`Bot ist online! Eingeloggt als ${client.user.tag}`);

  // Setze Status auf "Bitte nicht stören" (dnd) und Aktivität auf "Schaut zu .grid Community"
  client.user.setPresence({
    activities: [{
      name: '.grid Community',
      type: ActivityType.Watching
    }],
    status: 'dnd',
  });

  startAnnouncementsScheduler(client);
  startBackupScheduler(client);
  startGiveawayScheduler(client);
  console.log('Giveaway Scheduler gestartet (läuft minütlich).');
  cleanupExpiredColorRoles(client, '1294669609349283925');
  setInterval(() => cleanupExpiredColorRoles(client, '1294669609349283925'), 10 * 60 * 1000);
  startLobbyScheduler(client);
  console.log('Lobby & Codes Scheduler gestartet (läuft minütlich).');
  setupThreadDeleteListener(client);

  // Dashboard starten
  startDashboard(client);

  // Dynamische Voice-Channels Handler
  setupDynamicVCs(client);

  // Starte Leveling (Voice-XP und Inaktivität)
  setupLeveling(client);

  // Starte Game-Playtime Tracker für Wrapped
  setupPresenceGameTracker(client);

  // Setup Radio for all guilds
  const guilds = await db.getAllGuildConfigs();
  for (const guildId of Object.keys(guilds)) {
    const radioChannelId = await db.getRadioChannel(guildId);
    if (radioChannelId) {
      console.log(`Starte Radio in Channel ${radioChannelId} für Guild ${guildId}...`);
      startRadio(client, guildId, radioChannelId);
    }
  }
});

// Event-Handler für Prefix-Commands (?message und ?embed)
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;

  // XP Handler aufrufen
  await handleMessageXP(message);

  if (!message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/ +/);
  const command = args.shift().toLowerCase();

  // ?message <nachricht>
  if (command === 'message') {
    const text = args.join(' ');
    if (!text) {
      try {
        const replyMsg = await message.reply('Bitte gib eine Nachricht an, die ich wiederholen soll! Beispiel: `?message Hallo Welt`');
        setTimeout(() => replyMsg.delete().catch(() => { }), 5000);
      } catch (err) {
        console.error('Fehler beim Senden der Antwort auf ?message:', err);
      }
      return;
    }

    // Versuche die Originalnachricht des Users zu löschen (nur auf Servern und mit Berechtigung)
    if (message.guild) {
      const canManage = message.channel.permissionsFor(client.user)?.has(PermissionFlagsBits.ManageMessages);
      if (canManage) {
        await message.delete().catch(() => { });
      }
    }

    await message.channel.send(text).catch(err => {
      console.error('Fehler beim Senden der Nachricht:', err);
    });
  }

  // ?embed <nachricht>
  if (command === 'embed') {
    const text = args.join(' ');
    if (!text) {
      try {
        const replyMsg = await message.reply('Bitte gib eine Nachricht an, die in einem Embed gesendet werden soll! Beispiel: `?embed Hallo Welt`');
        setTimeout(() => replyMsg.delete().catch(() => { }), 5000);
      } catch (err) {
        console.error('Fehler beim Senden der Antwort auf ?embed:', err);
      }
      return;
    }

    // Versuche die Originalnachricht des Users zu löschen
    if (message.guild) {
      const canManage = message.channel.permissionsFor(client.user)?.has(PermissionFlagsBits.ManageMessages);
      if (canManage) {
        await message.delete().catch(() => { });
      }
    }

    const embed = new EmbedBuilder()
      .setDescription(text)
      .setColor('#FFA500') // Orange für das Server-Design
      .setTimestamp()
      .setFooter({
        text: '🫵 | the grid.',
        iconURL: 'https://my.thegridcom.org/public/logo.png'
      });

    await message.channel.send({ embeds: [embed] }).catch(err => {
      console.error('Fehler beim Senden des Embeds:', err);
    });
  }
});

// Event-Handler für Voice-State-Änderungen (für Warteraum)
client.on('voiceStateUpdate', (oldState, newState) => {
  handleWaitingRoomJoin(oldState, newState);
});

// Event-Handler wenn ein neuer User dem Server beitritt
client.on('guildMemberAdd', async () => {
  await trackNewMember();
});

// Event-Handler wenn ein User den Server verlässt: aus XP-Ranking löschen
client.on('guildMemberRemove', async (member) => {
  try {
    const userId = member.id || member.user?.id;
    if (userId) {
      await db.deleteUser(userId);
      console.log(`[XP] User ${userId} (${member.user?.tag || member.displayName || 'Unbekannt'}) hat den Server verlassen und wurde aus der XP-Rangliste gelöscht.`);
    }
  } catch (error) {
    console.error(`Fehler beim Löschen des Users ${member.id} aus der XP-Rangliste:`, error);
  }
});

// Event-Handler für Slash-Commands und Buttons
client.on('interactionCreate', async (interaction) => {
  if (interaction.isButton()) {
    if (interaction.customId.startsWith('lobby_') || interaction.customId.startsWith('lfg_')) {
      return handleLobbyInteraction(interaction);
    }
    if (interaction.customId.startsWith('announce_twitch_')) {
      return handleTwitchAnnouncementButton(interaction);
    }
    if (interaction.customId.startsWith('move_waiter_')) {
      return handleWaitingRoomButton(interaction);
    }
    if (interaction.customId.startsWith('vc_')) {
      const channel = interaction.member.voice.channel;
      if (!channel) {
        return interaction.reply({ content: '❌ Du musst dich in deinem Voice-Channel befinden!', flags: MessageFlags.Ephemeral });
      }

      const isDynamic = await db.isDynamicChannel(channel.id);
      if (!isDynamic) {
        return interaction.reply({ content: '❌ Dieser Button funktioniert nur in dynamischen Voice-Channels.', flags: MessageFlags.Ephemeral });
      }

      const ownerId = await db.getDynamicChannelOwner(channel.id);
      if (ownerId !== interaction.user.id) {
        return interaction.reply({ content: '❌ Nur der Ersteller dieses Voice-Channels kann ihn verwalten!', flags: MessageFlags.Ephemeral });
      }

      if (interaction.customId === 'vc_rename') {
        const modal = new ModalBuilder()
          .setCustomId('vc_rename_modal')
          .setTitle('Channel umbenennen');
        
        const nameInput = new TextInputBuilder()
          .setCustomId('vc_name_input')
          .setLabel('Neuer Name')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(50);
          
        modal.addComponents(new ActionRowBuilder().addComponents(nameInput));
        return interaction.showModal(modal);
      } 
      else if (interaction.customId === 'vc_limit') {
        const modal = new ModalBuilder()
          .setCustomId('vc_limit_modal')
          .setTitle('Nutzerlimit setzen');
        
        const limitInput = new TextInputBuilder()
          .setCustomId('vc_limit_input')
          .setLabel('Limit (0 für unbegrenzt)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(2);
          
        modal.addComponents(new ActionRowBuilder().addComponents(limitInput));
        return interaction.showModal(modal);
      }
      else if (interaction.customId === 'vc_lock') {
        await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { Connect: false });
        await channel.permissionOverwrites.edit(interaction.user.id, { Connect: true });
        return interaction.reply({ content: '🔒 Voice-Channel wurde für neue Nutzer gesperrt.', flags: MessageFlags.Ephemeral });
      }
      else if (interaction.customId === 'vc_unlock') {
        await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { Connect: null });
        return interaction.reply({ content: '🔓 Voice-Channel ist wieder für alle geöffnet.', flags: MessageFlags.Ephemeral });
      }
    }
    if (interaction.customId.startsWith('giveaway_join_')) {
      const giveawayId = parseInt(interaction.customId.replace('giveaway_join_', ''));
      const giveaway = await db.getGiveaway(giveawayId);
      
      if (!giveaway) {
        return interaction.reply({ content: '❌ Dieses Giveaway existiert nicht mehr.', flags: MessageFlags.Ephemeral });
      }
      if (giveaway.status !== 'active') {
        return interaction.reply({ content: '❌ Dieses Giveaway ist bereits beendet!', flags: MessageFlags.Ephemeral });
      }

      // Check minXp
      if (giveaway.minXp > 0) {
        const user = await db.getUser(interaction.user.id);
        if (user.xp < giveaway.minXp) {
          return interaction.reply({ 
            content: `❌ Du bist noch nicht berechtigt, an diesem Giveaway teilzunehmen!\nDir fehlen noch **${giveaway.minXp - user.xp} XP** (benötigt: ${giveaway.minXp} XP).\nSammle mehr Aktivität im Chat oder Voice-Channel!`, 
            flags: MessageFlags.Ephemeral 
          });
        }
      }

      const hasEntered = await db.hasUserEnteredGiveaway(giveawayId, interaction.user.id);
      if (hasEntered) {
        return interaction.reply({ content: 'Du nimmst bereits an diesem Giveaway teil!', flags: MessageFlags.Ephemeral });
      }

      await db.addGiveawayEntry(giveawayId, interaction.user.id);
      await trackGiveawayJoin(interaction.user.id);
      return interaction.reply({ content: '🎉 Du nimmst erfolgreich am Giveaway teil! Viel Glück!', flags: MessageFlags.Ephemeral });
    }

    return handleTicketButton(interaction);
  }

  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'selfroles_select') {
      try {
        const roleId = interaction.values[0];
        const member = interaction.member;

        let added = false;
        if (member.roles.cache.has(roleId)) {
          await member.roles.remove(roleId);
        } else {
          await member.roles.add(roleId);
          added = true;
        }

        const roleNames = {
          '1464220894036496546': 'Gaming-News',
          '1528765222062522408': 'Event-Ping',
          '1528762995923226866': 'Stream-Ping',
          '1528765311904649296': 'Neuigkeiten-Ping'
        };

        const roleName = roleNames[roleId] || 'Unbekannte Rolle';

        await interaction.reply({
          content: added ? `✅ Dir wurde die Rolle **${roleName}** hinzugefügt.` : `❌ Dir wurde die Rolle **${roleName}** entfernt.`,
          flags: MessageFlags.Ephemeral
        });

        // Loggen in Channel 1387355992236363867
        const logChannel = await client.channels.fetch('1387355992236363867').catch(() => null);
        if (logChannel) {
          const logEmbed = new EmbedBuilder()
            .setTitle('Rollen-Update (Self-Role)')
            .setColor(added ? '#22c55e' : '#ef4444')
            .setDescription(`**User:** <@${member.id}> (${member.user.tag})\n**Rolle:** <@&${roleId}>\n**Aktion:** ${added ? 'Hinzugefügt' : 'Entfernt'}`)
            .setTimestamp()
            .setFooter({ text: `User ID: ${member.id}` });
          await logChannel.send({ embeds: [logEmbed] });
        }
      } catch (error) {
        console.error('Fehler bei Self-Roles:', error);
        await interaction.reply({ content: 'Es gab einen Fehler bei der Rollenvergabe. Hast du oder hat der Bot die nötigen Rechte?', flags: MessageFlags.Ephemeral });
      }
      return;
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'vc_rename_modal') {
      const name = interaction.fields.getTextInputValue('vc_name_input');
      const channel = interaction.member.voice.channel;
      if (channel) {
        const prefixedName = `📞│ ${name}`;
        await channel.setName(prefixedName).catch(() => {});
        return interaction.reply({ content: `✅ Voice-Channel wurde in **${prefixedName}** umbenannt.`, flags: MessageFlags.Ephemeral });
      }
    }
    else if (interaction.customId === 'vc_limit_modal') {
      const limitStr = interaction.fields.getTextInputValue('vc_limit_input');
      let limit = parseInt(limitStr, 10);
      if (isNaN(limit) || limit < 0) limit = 0;
      if (limit > 99) limit = 99;
      
      const channel = interaction.member.voice.channel;
      if (channel) {
        await channel.setUserLimit(limit).catch(() => {});
        return interaction.reply({ content: `✅ Nutzerlimit wurde auf **${limit === 0 ? 'Unbegrenzt' : limit}** gesetzt.`, flags: MessageFlags.Ephemeral });
      }
    }

    if (interaction.customId.startsWith('lobby_') || interaction.customId.startsWith('lfg_')) {
      return handleLobbyInteraction(interaction);
    }
  }

  // Select-Menus für Lobby / Games
  if (interaction.isStringSelectMenu()) {
    if (interaction.customId.startsWith('lobby_') || interaction.customId.startsWith('games_')) {
      return handleLobbyInteraction(interaction);
    }
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName } = interaction;
  await trackCommandUsed(interaction.user.id);

  try {
    // /gameslist
    if (commandName === 'gameslist') {
      const games = await db.getAllGames();
      if (!games || games.length === 0) {
        return interaction.reply({
          content: 'Aktuell sind noch keine Spiele im Katalog hinterlegt. Schlage eines mit `/gamevorschlagen` vor!',
          flags: MessageFlags.Ephemeral
        });
      }

      const embed = new EmbedBuilder()
        .setTitle('🎮 Verfügbare Spiele für Lobby-Alerts')
        .setDescription(
          'Für folgende Spiele kannst du Lobby-Alerts abonnieren, um bei Mitspieler-Suchen benachrichtigt zu werden:\n\n' +
          games.map(g => `• **${g.name}** (${g.platform || 'Allgemein'})`).join('\n') +
          '\n\n💡 *Nutze `/gamevorschlagen`, um weitere Spiele hinzuzufügen!*'
        )
        .setColor('#FFA500')
        .setFooter({ text: '🫵 | the grid. Gaming Katalog' });

      return interaction.reply({ embeds: [embed] });
    }

    // /gamevorschlagen
    if (commandName === 'gamevorschlagen') {
      const gameName = interaction.options.getString('name').trim();
      const platform = interaction.options.getString('plattform')?.trim() || 'Allgemein';
      await db.addSuggestion(gameName, platform, interaction.user.id);
      return interaction.reply({
        content: `✅ Danke für deinen Vorschlag! **${gameName}** (${platform}) wurde an die Moderatoren zur Prüfung weitergeleitet.`,
        flags: MessageFlags.Ephemeral
      });
    }

    // /games
    if (commandName === 'games') {
      const targetUser = interaction.options.getUser('user');
      if (targetUser && targetUser.id !== interaction.user.id) {
        const alerts = await db.getUserAlerts(targetUser.id);
        const list = alerts.length > 0 
          ? alerts.map(a => `• **${a.gameName}** (${a.platform})`).join('\n')
          : '*Keine Spiele abonniert.*';

        const embed = new EmbedBuilder()
          .setTitle(`🎮 Lobby-Alerts von ${targetUser.username}`)
          .setDescription(`Folgende Spiele hat ${targetUser} abonniert:\n\n${list}`)
          .setColor('#FFA500')
          .setThumbnail(targetUser.displayAvatarURL());

        return interaction.reply({ embeds: [embed] });
      } else {
        const alerts = await db.getUserAlerts(interaction.user.id);
        const isNoPing = await db.getUserGlobalNoPing(interaction.user.id);

        const list = alerts.length > 0 
          ? alerts.map(a => `• **${a.gameName}** (${a.platform})`).join('\n')
          : '*Du hast noch keine Spiele abonniert. Klicke im Lobbys-Panel auf "Lobby-Alerts" oder nutze `/gameslist`!*';

        const embed = new EmbedBuilder()
          .setTitle('🎮 Deine abonnierten Spiele')
          .setDescription(
            `**Aktuell abonnierte Spiele (${alerts.length}):**\n${list}\n\n` +
            `**Benachrichtigungs-Modus:** ${isNoPing ? '🔕 **Kein Ping** (Du wirst dem Thread still beigefügt)' : '🔔 **Ping aktiv** (Du erhältst einen Erwähnungs-Ping)'}`
          )
          .setColor('#FFA500')
          .setThumbnail(interaction.user.displayAvatarURL());

        const components = [];
        if (alerts.length > 0) {
          const removeOptions = alerts.slice(0, 25).map(a => 
            new StringSelectMenuOptionBuilder()
              .setLabel(a.gameName.slice(0, 100))
              .setValue(a.gameId.toString())
              .setDescription(`Aus Alerts entfernen`)
          );
          const removeMenu = new StringSelectMenuBuilder()
            .setCustomId('games_select_remove')
            .setPlaceholder('Spiel entfernen...')
            .addOptions(removeOptions);
          components.push(new ActionRowBuilder().addComponents(removeMenu));
        }

        const toggleBtn = new ButtonBuilder()
          .setCustomId('lobby_btn_toggle_noping')
          .setLabel(isNoPing ? 'Pings aktivieren (🔔)' : 'Pings stummschalten (🔕 Kein Ping)')
          .setStyle(isNoPing ? ButtonStyle.Success : ButtonStyle.Secondary);

        components.push(new ActionRowBuilder().addComponents(toggleBtn));

        return interaction.reply({ embeds: [embed], components, flags: MessageFlags.Ephemeral });
      }
    }

    // /admincreate-selfroles
    if (commandName === 'admincreate-selfroles') {
      // Check admin permissions (Administrator)
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: 'Dazu hast du keine Rechte!', flags: MessageFlags.Ephemeral });
      }

      const embed = new EmbedBuilder()
        .setDescription(
          '# <:8309designerorange:1460236861661253643> Individuelle Rollenvergabe\n\n' +
          'Du kannst selber auswählen was du bei uns sehen kannst und was nicht. Zudem kannst du auswählen ob du Benachrichtungen empfängst oder nicht...\n\n' +
          '**🎮 Gaming-News**\nZugriff auf Channels mit Neuigkeiten, aktuellen Sales und Gratisgames.\n\n' +
          '**🎉 Event-Ping**\nWenn es gemeinsame Events wie Gamerunden (mit und ohne Gewinne am Ende etc.) gibt.\n\n' +
          '**🔴 Stream-Ping**\nWenn unsere Streamer live gehen.\n\n' +
          '**📢 Neuigkeiten-Ping**\nDiscord Serveränderungen an bspw. dem Bot und Co.'
        )
        .setColor('#FFA500')
        .setFooter({ text: 'Wähle eine Rolle aus dem Menü' });

      const row = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('selfroles_select')
          .setPlaceholder('Wähle eine Rolle aus...')
          .addOptions(
            new StringSelectMenuOptionBuilder()
              .setLabel('Gaming-News')
              .setDescription('News, Sales & Gratisgames')
              .setValue('1464220894036496546')
              .setEmoji('🎮'),
            new StringSelectMenuOptionBuilder()
              .setLabel('Event-Ping')
              .setDescription('Benachrichtigungen für Community Events')
              .setValue('1528765222062522408')
              .setEmoji('🎉'),
            new StringSelectMenuOptionBuilder()
              .setLabel('Stream-Ping')
              .setDescription('Benachrichtigungen für Live-Streams')
              .setValue('1528762995923226866')
              .setEmoji('🔴'),
            new StringSelectMenuOptionBuilder()
              .setLabel('Neuigkeiten-Ping')
              .setDescription('Bot Updates & Server-News')
              .setValue('1528765311904649296')
              .setEmoji('📢')
          )
      );

      await interaction.channel.send({ embeds: [embed], components: [row] });
      return interaction.reply({ content: 'Self-Roles Dropdown erfolgreich erstellt!', flags: MessageFlags.Ephemeral });
    }

    // /partner
    if (commandName === 'partner') {
      const partners = await db.getPartners();

      const embed = new EmbedBuilder()
        .setTitle('🤝 Offizielle Partner von the grid.')
        .setColor('#FFA500')
        .setThumbnail('https://my.thegridcom.org/public/logo.png')
        .setTimestamp()
        .setFooter({
          text: '🫵 | the grid. Partner-Netzwerk',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      if (!partners || partners.length === 0) {
        embed.setDescription('Aktuell sind keine offiziellen Partner eingetragen.\n\nDu möchtest Partner werden? Kontaktiere unser Team gerne per Ticket!');
        await interaction.reply({ embeds: [embed] });
        return;
      }

      embed.setDescription(
        'Wir freuen uns sehr über die Zusammenarbeit mit unseren offiziellen Partnern!\n' +
        'Hier findest du eine Übersicht über alle Partner und ihre Projekte:\n\n' +
        partners.map(p => {
          return `### 🤝 ${p.name}\n${p.description}`;
        }).join('\n\n───────────────\n\n')
      );

      const components = [];
      let currentRow = new ActionRowBuilder();
      for (const p of partners) {
        let url = p.link ? p.link.trim() : '';
        if (url) {
          if (!url.startsWith('http://') && !url.startsWith('https://')) {
            url = 'https://' + url;
          }
          currentRow.addComponents(
            new ButtonBuilder()
              .setLabel(p.name.length > 80 ? p.name.substring(0, 77) + '...' : p.name)
              .setStyle(ButtonStyle.Link)
              .setURL(url)
              .setEmoji('🔗')
          );
          if (currentRow.components.length === 5) {
            components.push(currentRow);
            currentRow = new ActionRowBuilder();
          }
        }
      }
      if (currentRow.components.length > 0 && components.length < 5) {
        components.push(currentRow);
      }

      await interaction.reply({ embeds: [embed], components });
      return;
    }

    // /servers & /server
    if (commandName === 'servers' || commandName === 'server') {
      await interaction.deferReply();

      const servers = await db.getAllServers(true);

      const embed = new EmbedBuilder()
        .setTitle('🎮 the grid. Community-Gameserver')
        .setColor('#FFA500')
        .setThumbnail('https://my.thegridcom.org/public/logo.png')
        .setTimestamp()
        .setFooter({
          text: '🫵 | the grid. Gaming Hub',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      if (!servers || servers.length === 0) {
        embed.setDescription('Aktuell sind keine offiziellen Community-Gameserver eingetragen.\n\nDu hast einen Server-Vorschlag? Kontaktiere unser Team gerne per Ticket!');
        await interaction.editReply({ embeds: [embed] });
        return;
      }

      const enrichedServers = await Promise.all(
        servers.map(async (s) => {
          const status = await checkServerStatus(s);
          const expiration = getExpirationInfo(s.expires_at);
          return { ...s, status, expiration };
        })
      );

      const serverEntries = enrichedServers.map(s => {
        const fullAddr = s.port ? `${s.host}:${s.port}` : s.host;
        const statusText = s.status.online 
          ? `🟢 **Online**${s.status.latency ? ` (${s.status.latency}ms)` : ''}`
          : '🔴 **Offline**';
        const pwdText = s.password && s.password.trim().length > 0 
          ? `🔑 \`${s.password}\`` 
          : '🔓 *Kein Passwort*';

        const isMinecraft = (s.game_type || '').toLowerCase().includes('minecraft');
        const playersText = (isMinecraft && s.status.online && s.status.players)
          ? `\n• **Spieler:** 👥 \`${s.status.players.online} / ${s.status.players.max}\``
          : '';

        let entry = `### 🎮 ${s.name} (${s.game_type})\n` +
          `• **Status:** ${statusText}${playersText}\n` +
          `• **Adresse:** \`${fullAddr}\`\n` +
          `• **Laufzeit:** ${s.expiration.text}\n` +
          `• **Passwort:** ${pwdText}`;

        if (s.description && s.description.trim().length > 0) {
          entry += `\n• **Info:** ${s.description}`;
        }
        if (s.additional_info && s.additional_info.trim().length > 0) {
          entry += `\n• **Setup:** *${s.additional_info}*`;
        }
        return entry;
      });

      embed.setDescription(
        'Hier findest du eine Übersicht über alle offiziellen Server unserer Community.\n' +
        'Kopiere einfach die IP-Adresse und tritt uns im Game bei!\n\n' +
        serverEntries.join('\n\n───────────────\n\n') +
        '\n\n[🌐 Für die interaktive Web-Übersicht klicke hier!](https://my.thegridcom.org/server)'
      );

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel('🌐 Web-Übersicht öffnen')
          .setStyle(ButtonStyle.Link)
          .setURL('https://my.thegridcom.org/server')
          .setEmoji('🔗')
      );

      await interaction.editReply({ embeds: [embed], components: [row] });
      return;
    }

    // /support
    if (commandName === 'support') {
      const embed = new EmbedBuilder()
        .setTitle('🛠️ Support & Hilfe-Center 🛠️')
        .setDescription(
          'Brauchst du Unterstützung oder hast du Fragen?\n\n' +
          '• **Ticket-Support:** Support ist über diesen Kanal per Ticket möglich: <#1294679527967948930> (bzw. [hier klicken](https://discord.com/channels/1294669609349283925/1294679527967948930)).\n' +
          '• **Wichtiger Hinweis:** Bitte sieh davon ab, Teammitglieder per DM (Direktnachricht) anzuschreiben.\n\n' +
          'Diese Nachricht ist nur für dich sichtbar.'
        )
        .setColor('#FFA500') // Orange für das Server-Design
        .setTimestamp()
        .setFooter({
          text: '🫵 | the grid.',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    // /help
    else if (commandName === 'help') {
      const embed = new EmbedBuilder()
        .setTitle('📚 Bot Befehlsübersicht')
        .setDescription('Hier findest du alle verfügbaren Befehle dieses Bots:')
        .addFields(
          {
            name: '🚀 Slash-Befehle (mit / ausführen)',
            value: '`/help` - Zeigt diese Hilfe-Übersicht.\n' +
              '`/support` - Zeigt Support-Kontaktinfos (nur für dich sichtbar).\n' +
              '`/regeln` - Zeigt einen wichtigen Hinweis zu den Regeln.\n' +
              '`/partner` - Zeigt alle offiziellen Partner von the grid.\n' +
              '`/gameslist` - Zeigt alle verfügbaren Spiele für Lobby-Alerts an.\n' +
              '`/games` - Zeigt deine abonnierten Spiele & Einstellungen.\n' +
              '`/gamevorschlagen` - Schlage ein neues Spiel für den Bot vor.\n' +
              '`/streamer` - Infos für Content Creator & Streamer.'
          }
        )
        .setColor('#FFA500') // Orange für das Server-Design
        .setTimestamp()
        .setFooter({
          text: '🫵 | the grid.',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      await interaction.reply({ embeds: [embed] });
    }




    // /streamer
    else if (commandName === 'streamer') {
      const embed = new EmbedBuilder()
        .setTitle('🎥 Content Creator & Streamer')
        .setDescription(
          'Du bist Streamer oder Content Creator und hast Lust auf eine unbezahlte Kooperation?\n\n' +
          'Melde dich gerne per **Support Ticket** bei uns im Kanal <#1294679527967948930> (bzw. [hier klicken](https://discord.com/channels/1294669609349283925/1294679527967948930)).\n\n' +
          'Wir helfen dir gerne mit **Cross-Promotion** und der Vernetzung in unserem **Content Creator Netzwerk**!'
        )
        .setColor('#FFA500') // Orange
        .setTimestamp()
        .setFooter({
          text: '🫵 | the grid.',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      await interaction.reply({ embeds: [embed] });
    }

    // /regeln
    else if (commandName === 'regeln') {
      const embed = new EmbedBuilder()
        .setTitle('📜 Server-Regeln & Verhaltenscodex')
        .setDescription(
          'Bitte achte darauf, dich an alle unsere Server-Regeln in <#1294674136081367133> zu halten.\n\n' +
          '**Wichtigste Grundregel:** Setze in jeder Situation vor allem deinen gesunden Menschenverstand ein! Miteinander statt gegeneinander.'
        )
        .setColor('#FFA500') // Orange
        .setTimestamp()
        .setFooter({
          text: '🫵 | the grid.',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      await interaction.reply({ embeds: [embed] });
    }

    // /dashboard
    else if (commandName === 'dashboard') {
      const member = interaction.member;
      const hasRole = member.roles.cache.has('1294670974020616294');

      if (hasRole) {
        await interaction.reply({
          content: 'Hier geht es zum Management-Dashboard: https://my.thegridcom.org/management',
          flags: MessageFlags.Ephemeral
        });
      } else {
        await interaction.reply({
          content: 'Dein User-Dashboard findest du unter: https://my.thegridcom.org/dashboard',
          flags: MessageFlags.Ephemeral
        });
      }
    }

    // /redeem
    else if (commandName === 'redeem') {
      const codeInput = interaction.options.getString('code').toUpperCase();

      const codeData = await db.getRedeemCode(codeInput);
      if (!codeData) {
        return interaction.reply({ content: '❌ Dieser Code existiert nicht oder ist ungültig.', flags: MessageFlags.Ephemeral });
      }

      if (codeData.active !== 1) {
        return interaction.reply({ content: '❌ Dieser Code ist derzeit deaktiviert und kann nicht mehr eingelöst werden.', flags: MessageFlags.Ephemeral });
      }

      const hasRedeemed = await db.hasUserRedeemedCode(interaction.user.id, codeInput);
      if (hasRedeemed) {
        return interaction.reply({ content: '❌ Du hast diesen Code bereits eingelöst!', flags: MessageFlags.Ephemeral });
      }

      try {
        await db.redeemCodeForUser(interaction.user.id, codeInput, codeData.xp);
        await trackCodeRedeem(interaction.user.id, codeData.xp);
        await interaction.reply({ content: `✅ Code erfolgreich eingelöst! Du hast **${codeData.xp} XP** erhalten!`, flags: MessageFlags.Ephemeral });
      } catch (err) {
        console.error('Fehler beim Einlösen des Codes:', err);
        await interaction.reply({ content: '❌ Es gab einen Fehler beim Einlösen des Codes.', flags: MessageFlags.Ephemeral });
      }
    }

    // /gift
    else if (commandName === 'gift') {
      const targetUser = interaction.options.getUser('user');
      const amount = interaction.options.getInteger('amount');

      if (!targetUser || targetUser.bot) {
        return interaction.reply({ content: '❌ Du kannst keine Frogis an Bots verschenken.', flags: MessageFlags.Ephemeral });
      }
      if (targetUser.id === interaction.user.id) {
        return interaction.reply({ content: '❌ Du kannst dir nicht selbst Frogis schenken.', flags: MessageFlags.Ephemeral });
      }

      const res = await db.transferFrogisGift(interaction.user.id, targetUser.id, amount);
      if (!res.ok) {
        return interaction.reply({ content: `❌ ${res.error}`, flags: MessageFlags.Ephemeral });
      }

      const embed = new EmbedBuilder()
        .setTitle('🐸 Frogi-Geschenk')
        .setDescription(
          `<@${interaction.user.id}> hat **${amount} Frogis** an <@${targetUser.id}> verschenkt!\n\n` +
          `Dein Kontostand: **${res.senderFrogis.toLocaleString('de-DE')} Frogis** (noch **${res.remaining24h}** in den nächsten 24h verschenkbar).`
        )
        .setColor('#22c55e')
        .setFooter({ text: '🫵 | the grid.', iconURL: 'https://my.thegridcom.org/public/logo.png' });

      await interaction.reply({ embeds: [embed] });
    }

    // /weekly
    else if (commandName === 'weekly') {
      const user = await db.getUser(interaction.user.id);
      const now = Date.now();
      const sevenDays = 7 * 24 * 60 * 60 * 1000;
      
      if (now - (user.lastWeeklyTimestamp || 0) >= sevenDays) {
        const earnedFrogis = db.applyXpAndFrogis(user, 100);
        user.lastWeeklyTimestamp = now;
        
        await checkLevelUp(client, interaction.guild, interaction.member, user);
        await db.updateUser(interaction.user.id, user);
        await db.recordUserXpHistory(interaction.user.id, 100, earnedFrogis, now);
        await trackWeeklyClaim(interaction.user.id, 100);

        const embed = new EmbedBuilder()
          .setTitle('🎁 Wöchentlicher Bonus')
          .setDescription(`Du hast deinen wöchentlichen Bonus abgeholt!\n\n**+ 100 XP** & **+ ${earnedFrogis} Frogis** wurden dir gutgeschrieben.\nDu hast nun **${user.xp} XP** und **${user.frogis} Frogis**.`)
          .setColor('#10b981')
          .setThumbnail(interaction.user.displayAvatarURL())
          .setFooter({
            text: '🫵 | the grid.',
            iconURL: 'https://my.thegridcom.org/public/logo.png'
          });

        await interaction.reply({ embeds: [embed] });
      } else {
        const timeLeft = sevenDays - (now - user.lastWeeklyTimestamp);
        const days = Math.floor(timeLeft / (1000 * 60 * 60 * 24));
        const hours = Math.floor((timeLeft % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const minutes = Math.max(1, Math.ceil((timeLeft % (1000 * 60 * 60)) / (1000 * 60)));

        const waitText = (days === 0 && hours === 0)
          ? `**${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'}**`
          : `**${days} ${days === 1 ? 'Tag' : 'Tage'} und ${hours} ${hours === 1 ? 'Stunde' : 'Stunden'}**`;
        
        const embed = new EmbedBuilder()
          .setTitle('⏳ Nicht so schnell!')
          .setDescription(`Du hast deinen wöchentlichen Bonus bereits abgeholt.\n\nBitte warte noch ${waitText}, bevor du diesen Befehl erneut nutzen kannst.`)
          .setColor('#ef4444')
          .setFooter({
            text: '🫵 | the grid.',
            iconURL: 'https://my.thegridcom.org/public/logo.png'
          });

        await interaction.reply({ embeds: [embed] });
      }
    }

    // /level
    else if (commandName === 'level') {
      const user = await db.getUser(interaction.user.id);

      // Bonus sofort überprüfen und updaten
      const hasTag = await checkGridBoost(client, interaction.user.id);
      user.hasBonus = hasTag ? 1 : 0;
      await db.updateUser(interaction.user.id, user);
      const level = user.level || 0;
      const xp = user.xp || 0;
      const nextXp = getRequiredXP(level);

      let prevXp = 0;
      if (level > 0) prevXp = LEVEL_THRESHOLDS[level];

      let progressBar = '';
      if (nextXp === 'MAX') {
        progressBar = '🟧🟧🟧🟧🟧🟧🟧🟧🟧🟧';
      } else {
        const xpInLevel = xp - prevXp;
        const xpNeeded = nextXp - prevXp;
        const progressPercent = Math.min(Math.max(xpInLevel / xpNeeded, 0), 1);
        const filledBars = Math.round(progressPercent * 10);
        progressBar = '🟧'.repeat(filledBars) + '⬛'.repeat(10 - filledBars);
      }

      const allUsers = await db.getAllUsers();
      const sortedUsers = Object.entries(allUsers).sort((a, b) => b[1].xp - a[1].xp);
      const rankIndex = sortedUsers.findIndex(u => u[0] === interaction.user.id);
      const rank = rankIndex !== -1 ? rankIndex + 1 : 'Unbekannt';

      const currentRole = level > 0 && LEVEL_ROLES[level] ? `<@&${LEVEL_ROLES[level]}>` : 'Kein Level';
      let nextLevelText = 'Maximales Level erreicht! 🏆';
      if (nextXp !== 'MAX') {
        const nextRole = LEVEL_ROLES[level + 1] ? `<@&${LEVEL_ROLES[level + 1]}>` : `Level ${level + 1}`;
        nextLevelText = `${nextRole} (noch ${nextXp - xp} XP)`;
      }

      let bonusText = hasTag
        ? '\n\n🎉 **Bonus aktiv!** Danke, dass du unseren Servertag verwendest. Du sammelst 50% mehr XP mit jeder Nachricht und 2x so viele in Voicechannels.'
        : '\n\n❌ **50% Bonus:** nicht aktiv (adoptiere unseren Servertag um mehr XP zu sammeln)';

      const cosmetics = await db.getUserCosmetics(interaction.user.id);
      const quoteLine = cosmetics.statusQuote ? `> *„${cosmetics.statusQuote}“*\n\n` : '';

      const embed = new EmbedBuilder()
        .setTitle(`XP Profil von ${interaction.user.username}`)
        .setDescription(`${quoteLine}**Aktuelles Level:** ${currentRole}\n**Nächstes Level:** ${nextLevelText}\n\n**Erfahrungspunkte:** ${xp} XP\n**Server Rank:** #${rank}\n\n**Fortschritt zum nächsten Level:**\n${progressBar}${bonusText}\n\n[Für das öffentliche Leaderboard besuche unser Web-Dashboard!](https://my.thegridcom.org/leaderboard)`)
        .setColor(cosmetics.activeAccent || '#FFA500')
        .setThumbnail(interaction.user.displayAvatarURL())
        .setFooter({
          text: '🫵 | the grid.',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      await interaction.reply({ embeds: [embed] });
    }

    // /top
    else if (commandName === 'top') {
      const allUsers = await db.getAllUsers();
      const sortedUsers = Object.entries(allUsers)
        .sort((a, b) => b[1].xp - a[1].xp)
        .slice(0, 10);

      let description = '';
      for (let i = 0; i < sortedUsers.length; i++) {
        const userId = sortedUsers[i][0];
        const xp = sortedUsers[i][1].xp;
        description += `**#${i + 1}** <@${userId}> — **${xp} XP**\n`;
      }

      if (description === '') description = 'Noch keine XP verteilt!\n';

      description += '\n[Für das öffentliche Leaderboard besuche unser Web-Dashboard!](https://my.thegridcom.org/leaderboard)';

      const embed = new EmbedBuilder()
        .setTitle('🏆 XP Leaderboard (Top 10)')
        .setDescription(description)
        .setColor('#FFA500')
        .setFooter({
          text: '🫵 | the grid.',
          iconURL: 'https://my.thegridcom.org/public/logo.png'
        });

      await interaction.reply({ embeds: [embed] });
    }


  } catch (error) {
    console.error(`Fehler bei Interaktion ${commandName}:`, error);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content: 'Bei der Ausführung dieses Befehls ist ein Fehler aufgetreten!', flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ content: 'Bei der Ausführung dieses Befehls ist ein Fehler aufgetreten!', flags: MessageFlags.Ephemeral });
      }
    } catch (err) {
      console.error('Konnte Fehlerantwort nicht senden:', err);
    }
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error('Fehler: DISCORD_TOKEN fehlt in den Umgebungsvariablen.');
  process.exit(1);
}

// Starte das Web-Dashboard sofort, unabhängig vom Bot-Status
startDashboard(client);

client.login(process.env.DISCORD_TOKEN).catch(err => {
  console.error('Login beim Discord API Server fehlgeschlagen:', err);
});
