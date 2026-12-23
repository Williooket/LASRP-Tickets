/**
 * Los Angeles State Roleplay (LASRP) - Ticket System (Components V2)
 * Requires: discord.js ^14.22.1, dotenv
 *
 * Commands (prefix !):
 *   !sendtickets          Post the ticket dashboard (Manage Server permission). !ticket also works.
 *   !rename <name>        Rename the ticket                     (staff, inside a ticket)
 *   !add @user            Add someone to the ticket             (staff, inside a ticket)
 *   !remove @user         Remove someone from the ticket        (staff, inside a ticket)
 *   !unclaim              Unclaim the ticket                    (claimer or Administrator)
 *   !grantpts @user       Let someone speak in a claimed ticket (claimer, Administrator or PTS bypass)
 *   !stoppts @user        Take PTS away, they must request again (claimer, Administrator or PTS bypass)
 *   !forceclose [reason]  Close the ticket straight away        (staff, inside a ticket)
 *
 * Staff = Administrator, Manage Channels, or any of the three support role IDs in .env.
 * Permission to speak (PTS): see the PERMISSION TO SPEAK section below.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  ActivityType,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionsBitField,
  ChannelType,
  AttachmentBuilder,
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SectionBuilder,
  ThumbnailBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  FileBuilder,
  OverwriteType,
} = require('discord.js');

/* ================================================================== */
/* CONFIG                                                              */
/* ================================================================== */

const env = (k) => String(process.env[k] ?? '').trim();
const PREFIX = '!';
const SERVER_NAME = 'Los Angeles State Roleplay';

const cfg = {
  mainBanner: env('MAIN_BANNER_URL'),
  greetingBanner: env('GREETING_BANNER_URL') || env('MAIN_BANNER_URL'),
  footerImage: env('FOOTER_IMAGE_URL'),
  thumbnail: env('SERVER_THUMBNAIL_URL'),
  logChannelId: env('TICKET_LOG_CHANNEL_ID'), // optional: closed tickets + transcripts are posted here
  // roles that skip permission to speak (one ID, or several separated by commas)
  ptsBypassRoleIds: [...new Set(env('PTS_BYPASS_ROLE_ID').match(/\d{17,20}/g) || [])],
  // who answers PTS requests: "claimer" (default) or "opener"
  ptsApprover: env('PTS_APPROVER').toLowerCase() === 'opener' ? 'opener' : 'claimer',
};

const COLOR = {
  brand: 0x990000,
  success: 0x2ecc71,
  warning: 0xf1c40f,
  danger: 0xc0392b,
  neutral: 0x2b2d31,
};

// The three ticket types. They reuse the existing .env names so nothing has to change there.
const CATEGORIES = {
  general: {
    label: 'General Support',
    description: 'General enquiries, concerns and low level assistance.',
    categoryId: env('GENERAL_SUPPORT_CATEGORY_ID'),
    roleId: env('GENERAL_SUPPORT_ROLE_ID'),
  },
  ia_mgmt: {
    label: 'IA / MGMT Support',
    description: 'Staff reports, misconduct allegations, appeals and medium level assistance.',
    categoryId: env('HIGH_RANK_CATEGORY_ID'),
    roleId: env('HIGH_RANK_ROLE_ID'),
  },
  directive: {
    label: 'Directive Team+ Support',
    description: 'Sensitive matters, partnerships, marketplace claims and high level assistance.',
    categoryId: env('SENIOR_HR_CATEGORY_ID'),
    roleId: env('SENIOR_HR_ROLE_ID'),
  },
};

// Options from the old 4-option panel still work if someone uses an old panel message
const LEGACY_OPTIONS = {
  general_support: 'general',
  high_rank_support: 'ia_mgmt',
  senior_hr_support: 'directive',
  purchase_inquiry: 'directive',
};

const STAFF_ROLE_IDS = [...new Set(Object.values(CATEGORIES).map((c) => c.roleId).filter(Boolean))];

const V2 = MessageFlags.IsComponentsV2;
const EPHEMERAL = MessageFlags.Ephemeral;
const Perm = PermissionsBitField.Flags;

/* ================================================================== */
/* CLIENT                                                              */
/* ================================================================== */

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  // Discord only allows 2 channel name/topic edits per 10 minutes. Fail straight away instead of
  // silently waiting up to 10 minutes (which made buttons hang on "thinking..." and then fail).
  rest: { rejectOnRateLimit: (d) => d.method === 'PATCH' && /^\/channels\/[^/]+$/.test(d.route) },
});

let readyDone = false;
function onReady() {
  if (readyDone) return;
  readyDone = true;
  console.log(`Logged in as ${client.user.tag}! LASRP Ticket System active.`);
  client.user.setPresence({
    activities: [{ name: 'Managing LASRP Tickets', type: ActivityType.Watching }],
    status: 'online',
  });
}
client.once('clientReady', onReady);
client.once('ready', onReady);

/* ================================================================== */
/* UI HELPERS (Components V2)                                          */
/* ================================================================== */

const text = (content) => new TextDisplayBuilder().setContent(content);
const divider = (big = false) =>
  new SeparatorBuilder().setDivider(true).setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);
const gallery = (url) => new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));
const unix = (ms) => Math.floor(ms / 1000);
const quote = (s) =>
  String(s)
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

// text next to the server logo (falls back to plain text if no thumbnail is set)
function withThumbnail(container, thumbUrl, ...texts) {
  if (thumbUrl) {
    container.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(...texts).setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl)),
    );
  } else {
    container.addTextDisplayComponents(...texts);
  }
  return container;
}

// footer image strip + small footer line
function addFooter(container, line = '') {
  container.addSeparatorComponents(divider());
  if (cfg.footerImage) container.addMediaGalleryComponents(gallery(cfg.footerImage));
  container.addTextDisplayComponents(text(`-# ${SERVER_NAME}${line ? ` • ${line}` : ''}`));
  return container;
}

// small status card (claims, errors, confirmations)
function notice(title, body, color = COLOR.brand) {
  return new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(`### ${title}\n${quote(body)}`));
}

const v2 = (container, extra = {}) => ({ components: [container], flags: V2, allowedMentions: { parse: [] }, ...extra });
const v2Eph = (container) => ({ components: [container], flags: V2 | EPHEMERAL, allowedMentions: { parse: [] } });

/* ================================================================== */
/* TICKET DASHBOARD                                                    */
/* ================================================================== */

const PANEL_INTRO = [
  '## Los Angeles State Roleplay | Assistance',
  '',
  '> Our support centre connects you with the appropriate team through a private ticket. Please select the category that best matches your enquiry, and a member of staff will assist you as soon as possible.',
  '',
  '> - Troll tickets will not be tolerated and if done, a Ticket Blacklist may be issued to you.',
  "> - Please think before opening a ticket so it doesn't waste our Staff Member's time.",
].join('\n');

const PANEL_CATEGORIES = [
  '**General Support**',
  '> General enquiries, concerns and any matter requiring low level assistance from our team.',
  '',
  '**IA / MGMT Support**',
  '> Staff reports, allegations of misconduct, medium level assistance, and appeals handled by our Internal Affairs and Management Team.',
  '',
  '**Directive Team+ Support**',
  '> Sensitive matters, partnership enquiries, marketplace purchases / marketplace purchase claims, high level assistance, and any issue requiring a member of our Directive team or Foundership Team.',
].join('\n');

function buildPanel() {
  const select = new StringSelectMenuBuilder()
    .setCustomId('lasrp_ticket_select')
    .setPlaceholder('Select a ticket category...')
    .addOptions(
      Object.entries(CATEGORIES).map(([value, c]) => ({
        label: c.label,
        value,
        description: c.description,
      })),
    );

  const c = new ContainerBuilder().setAccentColor(COLOR.brand);
  if (cfg.mainBanner) c.addMediaGalleryComponents(gallery(cfg.mainBanner)).addSeparatorComponents(divider());
  withThumbnail(c, cfg.thumbnail, text(PANEL_INTRO));
  c.addSeparatorComponents(divider());
  c.addTextDisplayComponents(text(PANEL_CATEGORIES));
  c.addSeparatorComponents(divider());
  c.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  addFooter(c, 'Select a category above to open a private ticket.');
  return [c];
}

/* ================================================================== */
/* TICKET DATA (stored in the channel topic, survives restarts)        */
/* ================================================================== */

function parseTopic(topic) {
  const get = (key) => (topic || '').match(new RegExp(`${key}:\\s*([\\w-]+)`))?.[1] || null;
  return { ownerId: get('Owner'), claimerId: get('Claimer'), ref: get('Ref'), type: get('Type') };
}

function buildTopic({ ownerId, claimerId, ref, type }) {
  return [
    `Owner: ${ownerId}`,
    claimerId && `Claimer: ${claimerId}`,
    ref && `Ref: ${ref}`,
    type && `Type: ${type}`,
  ]
    .filter(Boolean)
    .join(' | ');
}

/*
 * Who claimed a ticket is NOT stored in the topic any more (topic edits are limited to 2 per 10 minutes).
 * It is kept in memory and shown on the ticket's greeting message ("Claimed By"), which the bot reads back
 * after a restart, so claims survive restarts and redeploys.
 */
const claims = new Map(); // channelId -> claimer user id, or null

function claimerFromGreeting(msg) {
  const raw = JSON.stringify((msg.components ?? []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  if (!raw.includes('Claimed By:')) return undefined; // not a greeting made by this version
  return raw.match(/Claimed By:\*\* <@(\d+)>/)?.[1] || null;
}

// topic data (owner, ref, type) + the current claimer
async function ticketInfo(channel) {
  const t = parseTopic(channel.topic);
  if (!claims.has(channel.id)) {
    let claimer = t.claimerId || null; // tickets from older versions kept it in the topic
    try {
      const first = (await channel.messages.fetch({ after: channel.id, limit: 1 })).first();
      if (first && first.author.id === client.user.id) {
        const fromGreeting = claimerFromGreeting(first);
        if (fromGreeting !== undefined) claimer = fromGreeting;
      }
    } catch {
      /* keep what the topic said */
    }
    if (!claims.has(channel.id)) claims.set(channel.id, claimer);
  }
  t.claimerId = claims.get(channel.id);
  return t;
}

const setClaimer = (channelId, userId) => claims.set(channelId, userId);

const isTicketChannel = (ch) => ch?.type === ChannelType.GuildText && ch.name?.startsWith('ticket-');

function isStaff(member) {
  if (!member) return false;
  if (member.permissions.has(Perm.Administrator) || member.permissions.has(Perm.ManageChannels)) return true;
  return STAFF_ROLE_IDS.some((id) => member.roles.cache.has(id));
}

/* ================================================================== */
/* TICKET GREETING                                                     */
/* ================================================================== */

function buildGreeting({ ownerId, ownerTag, cat, ref, openedAt, claimerId }) {
  const ping = text(`<@${ownerId}>${cat.roleId ? ` <@&${cat.roleId}>` : ''}`);

  const c = new ContainerBuilder().setAccentColor(COLOR.brand);
  if (cfg.greetingBanner) c.addMediaGalleryComponents(gallery(cfg.greetingBanner)).addSeparatorComponents(divider());

  withThumbnail(
    c,
    cfg.thumbnail,
    text(
      `## Support Request | ${cat.label}\n` +
        `Welcome <@${ownerId}>! Thank you for contacting **${SERVER_NAME}** Support. A member of our staff team will be with you shortly.\n\n` +
        'While you wait, please provide all relevant details below.',
    ),
  );

  c.addSeparatorComponents(divider());
  c.addTextDisplayComponents(
    text(
      '### Ticket Details\n' +
        `> **Opened By:** <@${ownerId}>${ownerTag ? ` (\`${ownerTag}\`)` : ''}\n` +
        `> **Category:** \`${cat.label}\`\n` +
        `> **Reference ID:** \`${ref}\`\n` +
        `> **Opened:** <t:${unix(openedAt)}:f>\n` +
        `> **Claimed By:** ${claimerId ? `<@${claimerId}>` : '*Unclaimed*'}`,
    ),
  );

  c.addSeparatorComponents(divider());
  c.addTextDisplayComponents(
    text(
      '### Guidelines & Next Steps\n' +
        '> - State your issue or enquiry with full context.\n' +
        '> - Attach any relevant video or image evidence.\n' +
        '> - Do not ping staff repeatedly; tickets are handled in order of priority.',
    ),
  );

  c.addSeparatorComponents(divider());
  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`claim_ticket_${ownerId}`)
        .setLabel(claimerId ? 'Claimed' : 'Claim Ticket')
        .setStyle(ButtonStyle.Success)
        .setDisabled(Boolean(claimerId)),
      new ButtonBuilder()
        .setCustomId(`close_request_modal_${ownerId}`)
        .setLabel('Close Request')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`force_close_${ownerId}`).setLabel('Force Close').setStyle(ButtonStyle.Danger),
    ),
  );

  addFooter(c, 'Use the buttons above to manage this ticket.');
  return [ping, c];
}

// Updates "Claimed By" on the greeting (the first message in the ticket). Best effort.
async function refreshGreeting(channel) {
  try {
    const t = await ticketInfo(channel);
    const cat = CATEGORIES[t.type];
    if (!cat || !t.ownerId || !t.ref) return; // tickets made by the old version have no greeting data
    const first = (await channel.messages.fetch({ after: channel.id, limit: 1 })).first();
    if (!first || first.author.id !== client.user.id || !first.flags.has(V2)) return;
    const owner = await client.users.fetch(t.ownerId).catch(() => null);
    await first.edit({
      components: buildGreeting({
        ownerId: t.ownerId,
        ownerTag: owner?.tag,
        cat,
        ref: t.ref,
        openedAt: channel.createdTimestamp,
        claimerId: t.claimerId,
      }),
      flags: V2,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    console.error('[greeting refresh]', err.message);
  }
}

/* ================================================================== */
/* PERMISSION TO SPEAK (PTS)                                           */
/* ================================================================== */
/*
 * While a ticket is CLAIMED, only these people can talk freely:
 *   the claimer, the ticket opener, anyone added with !add, anyone granted PTS,
 *   and anyone with a PTS bypass role (PTS_BYPASS_ROLE_ID in .env).
 * Anyone else has their message removed and a PTS request is sent to the claimer (Accept / Decline).
 * Only the claimer can answer it, not the opener and not Administrators. PTS_APPROVER=opener in .env swaps that.
 * Declined = they cannot request again until someone uses !grantpts (or !stoppts to reset them).
 * Saved to data/pts.json so it survives restarts.
 */
const PTS_FILE = path.join(__dirname, 'data', 'pts.json');
let pts = {};
try {
  pts = JSON.parse(fs.readFileSync(PTS_FILE, 'utf8'));
} catch {
  pts = {};
}

function savePts() {
  try {
    fs.mkdirSync(path.dirname(PTS_FILE), { recursive: true });
    fs.writeFileSync(PTS_FILE, JSON.stringify(pts, null, 2));
  } catch (err) {
    console.error('[pts save]', err.message);
  }
}

function ptsFor(channelId) {
  const s = (pts[channelId] ||= {});
  s.granted ||= [];
  s.declined ||= [];
  s.pending ||= {};
  return s;
}

const without = (arr, id) => arr.filter((x) => x !== id);
const hasBypass = (member) => Boolean(member) && cfg.ptsBypassRoleIds.some((id) => member.roles.cache.has(id));

// the only person who can press Accept / Decline on a PTS request
const ptsApproverId = (t) => (cfg.ptsApprover === 'opener' ? t.ownerId : t.claimerId);
const ptsApproverText = () => (cfg.ptsApprover === 'opener' ? 'the person who opened this ticket' : 'the staff member who claimed this ticket');

// claimer, Administrator or PTS bypass role can use !grantpts / !stoppts
function canManagePts(member, t) {
  if (!member) return false;
  return member.id === t.claimerId || member.permissions.has(Perm.Administrator) || hasBypass(member);
}

// people added with !add (and the opener) have their own permission overwrite on the channel
function wasAdded(channel, userId) {
  const ow = channel.permissionOverwrites.cache.get(userId);
  return ow?.type === OverwriteType.Member && ow.allow.has(Perm.ViewChannel);
}

function mayTalk(message, t) {
  if (!t.claimerId) return true; // PTS only applies while the ticket is claimed
  const id = message.author.id;
  if (id === t.claimerId || id === t.ownerId) return true;
  if (hasBypass(message.member)) return true;
  if (wasAdded(message.channel, id)) return true;
  return (pts[message.channel.id]?.granted || []).includes(id);
}

function buildPtsRequest(userId, approverId, content) {
  const said = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 300) || '*No text (attachment or sticker)*';
  const c = new ContainerBuilder()
    .setAccentColor(COLOR.warning)
    .addTextDisplayComponents(
      text(
        '### Permission to Speak Request\n' +
          `> <@${userId}> is requesting permission to speak in this ticket.\n` +
          `> **Message:** ${said}`,
      ),
    )
    .addSeparatorComponents(divider())
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`pts_accept_${userId}`).setLabel('Accept').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`pts_decline_${userId}`).setLabel('Decline').setStyle(ButtonStyle.Danger),
      ),
    )
    .addTextDisplayComponents(text(`-# Only ${ptsApproverText()} can respond to this request.`));
  return [text(`<@${approverId}>`), c];
}

const declinedNoticeAt = new Map();

async function handlePtsViolation(message, t) {
  const uid = message.author.id;
  const s = ptsFor(message.channel.id);
  message.delete().catch(() => {});

  // declined: no new request, just a short reminder (at most once a minute)
  if (s.declined.includes(uid)) {
    const key = `${message.channel.id}:${uid}`;
    if (Date.now() - (declinedNoticeAt.get(key) || 0) < 60_000) return;
    declinedNoticeAt.set(key, Date.now());
    const n = await message.channel
      .send(
        v2(
          notice(
            'Permission to Speak Declined',
            `<@${uid}>, your request to speak in this ticket was declined. You cannot request again unless you are granted PTS.`,
            COLOR.danger,
          ),
        ),
      )
      .catch(() => null);
    if (n) setTimeout(() => n.delete().catch(() => {}), 8000);
    return;
  }

  // already waiting for an answer
  if (s.pending[uid]) return;

  s.pending[uid] = 'sending';
  const askId = ptsApproverId(t) || t.claimerId;
  const req = await message.channel
    .send({
      components: buildPtsRequest(uid, askId, message.content),
      flags: V2,
      allowedMentions: { users: [askId] },
    })
    .catch((err) => {
      console.error('[pts request]', err.message);
      return null;
    });
  if (req) s.pending[uid] = req.id;
  else delete s.pending[uid];
  savePts();
}

/* ================================================================== */
/* PREFIX COMMANDS                                                     */
/* ================================================================== */

const TICKET_COMMANDS = new Set(['rename', 'add', 'remove', 'unclaim', 'forceclose', 'grantpts', 'stoppts']);

// returns why someone may not use a command, or null if they may
function commandDenied(member, command, t) {
  if (command === 'unclaim') {
    if (!t.claimerId) return null;
    return member.id === t.claimerId || member.permissions.has(Perm.Administrator)
      ? null
      : `Only <@${t.claimerId}> (who claimed this ticket) or an Administrator can unclaim it.`;
  }
  if (command === 'grantpts' || command === 'stoppts') {
    return canManagePts(member, t)
      ? null
      : 'Only the ticket claimer, an Administrator or a PTS bypass role can manage permission to speak.';
  }
  return isStaff(member) ? null : 'Only staff can use ticket commands.';
}

client.on('messageCreate', async (message) => {
  try {
    if (message.author.bot || !message.guild) return;

    const isCommand = message.content.startsWith(PREFIX);
    const args = isCommand ? message.content.slice(PREFIX.length).trim().split(/\s+/) : [];
    const command = isCommand ? (args.shift() || '').toLowerCase() : '';
    const reply = (title, body, color = COLOR.danger) =>
      message.reply({ ...v2(notice(title, body, color)), allowedMentions: { parse: [], repliedUser: false } });

    // ---------------- !sendtickets (and the old !ticket) ----------------
    if (command === 'sendtickets' || command === 'ticket') {
      if (!message.member.permissions.has(Perm.ManageGuild)) {
        return reply('Missing Permission', 'You need the **Manage Server** permission to post the ticket dashboard.');
      }
      await message.channel.send({ components: buildPanel(), flags: V2 });
      await message.delete().catch(() => {});
      return;
    }

    if (!isTicketChannel(message.channel)) return;
    const t = await ticketInfo(message.channel);

    if (TICKET_COMMANDS.has(command)) {
      const denied = commandDenied(message.member, command, t);
      if (!denied) return runTicketCommand(message, command, args, t, reply);
      if (mayTalk(message, t)) return reply('Missing Permission', denied);
    }

    // permission to speak
    if (!mayTalk(message, t)) return handlePtsViolation(message, t);
  } catch (err) {
    console.error('[command]', err);
  }
});

async function runTicketCommand(message, command, args, t, reply) {
  const channel = message.channel;

  // ---------------- !unclaim ----------------
  if (command === 'unclaim') {
    if (!t.claimerId) return reply('Not Claimed', 'This ticket is not currently claimed.');
    setClaimer(channel.id, null);
    await channel.send(
      v2(
        notice(
          'Ticket Unclaimed',
          `This ticket was unclaimed by ${message.author}. It can now be claimed again.\nPermission to speak is paused until the ticket is claimed.`,
          COLOR.warning,
        ),
      ),
    );
    return refreshGreeting(channel);
  }

  // ---------------- !rename <name> ----------------
  if (command === 'rename') {
    const newName = args.join('-').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 90);
    if (!newName) return reply('Invalid Name', 'Please provide a valid name. Example: `!rename resolved-issue`');
    try {
      await channel.setName(`ticket-${newName}`);
    } catch (err) {
      if (err.name === 'RateLimitError' || err.timeToReset) {
        const mins = Math.max(1, Math.ceil((err.timeToReset || 600_000) / 60_000));
        return reply(
          'Slow Down',
          `Discord only allows a channel to be renamed twice every 10 minutes. Try again in about ${mins} minute${mins === 1 ? '' : 's'}.`,
          COLOR.warning,
        );
      }
      throw err;
    }
    return channel.send(v2(notice('Ticket Renamed', `Channel renamed to **ticket-${newName}** by ${message.author}.`, COLOR.success)));
  }

  // ---------------- !add @user ----------------
  if (command === 'add') {
    const target = message.mentions.users.first();
    if (!target) return reply('No User', 'Please mention a user to add. Example: `!add @User`');
    await channel.permissionOverwrites.edit(target.id, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      AttachFiles: true,
    });
    return channel.send(
      v2(notice('User Added', `${target} has been added to this ticket and can speak freely.`, COLOR.success)),
    );
  }

  // ---------------- !remove @user ----------------
  if (command === 'remove') {
    const target = message.mentions.users.first();
    if (!target) return reply('No User', 'Please mention a user to remove. Example: `!remove @User`');
    if (target.id === t.ownerId) return reply('Not Allowed', 'You cannot remove the person who opened this ticket.');
    await channel.permissionOverwrites.delete(target.id).catch(() => {});
    return channel.send(v2(notice('User Removed', `${target} has been removed from this ticket.`, COLOR.warning)));
  }

  // ---------------- !grantpts @user ----------------
  if (command === 'grantpts') {
    const target = message.mentions.users.first();
    if (!target) return reply('No User', 'Please mention a user. Example: `!grantpts @User`');
    const s = ptsFor(channel.id);
    s.granted = [...without(s.granted, target.id), target.id];
    s.declined = without(s.declined, target.id);
    delete s.pending[target.id];
    savePts();
    return channel.send(
      v2(
        notice(
          'Permission to Speak Granted',
          `${target} has been granted permission to speak in this ticket by ${message.author}.`,
          COLOR.success,
        ),
      ),
    );
  }

  // ---------------- !stoppts @user ----------------
  if (command === 'stoppts') {
    const target = message.mentions.users.first();
    if (!target) return reply('No User', 'Please mention a user. Example: `!stoppts @User`');
    if (wasAdded(channel, target.id)) {
      return reply(
        'PTS Does Not Apply',
        `${target} was added to this ticket (or opened it), so PTS does not apply to them. Use \`!remove\` to take them out of the ticket.`,
        COLOR.warning,
      );
    }
    const s = ptsFor(channel.id);
    s.granted = without(s.granted, target.id);
    s.declined = without(s.declined, target.id);
    delete s.pending[target.id];
    savePts();
    return channel.send(
      v2(
        notice(
          'Permission to Speak Removed',
          `${target} no longer has permission to speak in this ticket. They will need to request PTS again.`,
          COLOR.warning,
        ),
      ),
    );
  }

  // ---------------- !forceclose [reason] ----------------
  if (command === 'forceclose') {
    const reason = args.join(' ') || `Force closed by ${message.author.tag}`;
    return handleTicketClosure(message, t.ownerId || message.author.id, reason);
  }
}

/* ================================================================== */
/* INTERACTIONS                                                        */
/* ================================================================== */

client.on('interactionCreate', async (interaction) => {
  try {
    // ---------------- 1. SELECT MENU: OPEN A TICKET ----------------
    if (interaction.isStringSelectMenu() && interaction.customId === 'lasrp_ticket_select') {
      const key = LEGACY_OPTIONS[interaction.values[0]] || interaction.values[0];
      const cat = CATEGORIES[key];
      if (!cat) return interaction.reply(v2Eph(notice('Unknown Category', 'That ticket category no longer exists.', COLOR.danger)));

      await interaction.deferReply({ flags: EPHEMERAL });

      // reset the dropdown so the same option can be picked again
      if (interaction.message.flags.has(V2)) {
        interaction.message.edit({ components: buildPanel(), flags: V2 }).catch(() => {});
      }

      // one open ticket per member
      const existing = interaction.guild.channels.cache.find(
        (ch) => isTicketChannel(ch) && parseTopic(ch.topic).ownerId === interaction.user.id,
      );
      if (existing) {
        return interaction.editReply(
          v2Eph(notice('Ticket Already Open', `You already have an open ticket: ${existing}. Please use that one.`, COLOR.warning)),
        );
      }

      const ref = `LASRP-${Math.floor(1000 + Math.random() * 9000)}`;
      const access = [Perm.ViewChannel, Perm.SendMessages, Perm.ReadMessageHistory, Perm.AttachFiles];

      const permissionOverwrites = [
        { id: interaction.guild.id, deny: [Perm.ViewChannel] },
        { id: interaction.user.id, allow: access },
        { id: client.user.id, allow: [...access, Perm.ManageChannels, Perm.ManageMessages, Perm.EmbedLinks] },
      ];
      if (cat.roleId) permissionOverwrites.push({ id: cat.roleId, allow: access });

      const cleanName = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '') || interaction.user.id.slice(-6);

      let ticketChannel;
      try {
        ticketChannel = await interaction.guild.channels.create({
          name: `ticket-${cleanName}`,
          type: ChannelType.GuildText,
          parent: cat.categoryId || null,
          topic: buildTopic({ ownerId: interaction.user.id, ref, type: key }),
          permissionOverwrites,
        });
      } catch (err) {
        console.error('[ticket create]', err.message);
        return interaction.editReply(
          v2Eph(
            notice(
              'Ticket Could Not Be Created',
              'Something went wrong while creating your ticket. Please contact a member of staff.',
              COLOR.danger,
            ),
          ),
        );
      }

      await ticketChannel.send({
        components: buildGreeting({
          ownerId: interaction.user.id,
          ownerTag: interaction.user.tag,
          cat,
          ref,
          openedAt: Date.now(),
          claimerId: null,
        }),
        flags: V2,
        allowedMentions: { users: [interaction.user.id], roles: cat.roleId ? [cat.roleId] : [] },
      });

      return interaction.editReply(
        v2Eph(notice('Ticket Opened', `Your **${cat.label}** ticket has been opened: ${ticketChannel}`, COLOR.success)),
      );
    }

    // ---------------- PTS: ACCEPT / DECLINE ----------------
    if (
      interaction.isButton() &&
      (interaction.customId.startsWith('pts_accept_') || interaction.customId.startsWith('pts_decline_'))
    ) {
      const [, action, userId] = interaction.customId.split('_');
      const t = await ticketInfo(interaction.channel);
      const approverId = ptsApproverId(t);
      if (!approverId) {
        return interaction.reply(
          v2Eph(notice('Ticket Not Claimed', 'Nobody has claimed this ticket, so everyone can speak. Whoever claims it can answer this request.', COLOR.warning)),
        );
      }
      if (interaction.user.id !== approverId) {
        return interaction.reply(
          v2Eph(notice('Not Allowed', `Only ${ptsApproverText()} (<@${approverId}>) can respond to permission to speak requests.`, COLOR.danger)),
        );
      }
      const s = ptsFor(interaction.channel.id);
      delete s.pending[userId];
      const accepted = action === 'accept';
      if (accepted) {
        s.granted = [...without(s.granted, userId), userId];
        s.declined = without(s.declined, userId);
      } else {
        s.declined = [...without(s.declined, userId), userId];
        s.granted = without(s.granted, userId);
      }
      savePts();
      return interaction.update({
        components: [
          accepted
            ? notice(
                'Permission to Speak Granted',
                `<@${userId}> may now speak in this ticket.\nAccepted by ${interaction.user}.`,
                COLOR.success,
              )
            : notice(
                'Permission to Speak Declined',
                `<@${userId}> was declined permission to speak by ${interaction.user}.\nThey cannot request again unless granted with \`!grantpts\`.`,
                COLOR.danger,
              ),
        ],
        flags: V2,
        allowedMentions: { parse: [] },
      });
    }

    // ---------------- 2. CLAIM ----------------
    if (interaction.isButton() && interaction.customId.startsWith('claim_ticket_')) {
      if (!isStaff(interaction.member)) {
        return interaction.reply(v2Eph(notice('Missing Permission', 'Only staff can claim tickets.', COLOR.danger)));
      }
      const t = await ticketInfo(interaction.channel);
      const current = claims.get(interaction.channel.id); // re-checked so two staff cannot claim at once
      if (current) {
        t.claimerId = current;
        return interaction.reply(
          v2Eph(
            notice('Already Claimed', `This ticket is already claimed by <@${t.claimerId}>. It must be unclaimed with \`!unclaim\` first.`, COLOR.danger),
          ),
        );
      }
      const ownerId = t.ownerId || interaction.customId.split('_')[2];
      if (interaction.user.id === ownerId) {
        return interaction.reply(v2Eph(notice('Not Allowed', 'You cannot claim your own ticket.', COLOR.danger)));
      }

      setClaimer(interaction.channel.id, interaction.user.id);
      await interaction.reply(
        v2(
          notice(
            'Ticket Claimed',
            `This ticket is now being handled by ${interaction.user}.\nOther staff must now request permission to speak.`,
            COLOR.success,
          ),
        ),
      );
      return refreshGreeting(interaction.channel);
    }

    // ---------------- 3. CLOSE REQUEST (popup) ----------------
    if (interaction.isButton() && interaction.customId.startsWith('close_request_modal_')) {
      const { ownerId } = parseTopic(interaction.channel.topic);
      const ticketOwnerId = ownerId || interaction.customId.split('_')[3];

      const modal = new ModalBuilder()
        .setCustomId(`submit_close_request_${ticketOwnerId}`)
        .setTitle('Request Ticket Closure')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('close_reason')
              .setLabel('Reason for requesting closure')
              .setStyle(TextInputStyle.Paragraph)
              .setPlaceholder('e.g. Support provided / Issue resolved / Inactivity')
              .setRequired(true)
              .setMaxLength(500),
          ),
        );
      return interaction.showModal(modal);
    }

    // ---------------- 4. CLOSE REQUEST SUBMITTED ----------------
    if (interaction.isModalSubmit() && interaction.customId.startsWith('submit_close_request_')) {
      const ticketOwnerId = interaction.customId.split('_')[3];
      const reason = interaction.fields.getTextInputValue('close_reason').replace(/```/g, "'''");

      const c = new ContainerBuilder()
        .setAccentColor(COLOR.warning)
        .addTextDisplayComponents(
          text(
            '### Ticket Closure Requested\n' +
              `> **Requested By:** ${interaction.user} (\`${interaction.user.tag}\`)\n` +
              `> **Ticket Opener:** <@${ticketOwnerId}>`,
          ),
          text(`**Reason Given**\n\`\`\`\n${reason}\n\`\`\``),
        )
        .addSeparatorComponents(divider())
        .addActionRowComponents(
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`accept_close_${ticketOwnerId}_${interaction.user.id}`)
              .setLabel('Accept & Close Ticket')
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
              .setCustomId(`deny_close_${ticketOwnerId}`)
              .setLabel('Keep Open')
              .setStyle(ButtonStyle.Secondary),
          ),
        )
        .addTextDisplayComponents(text('-# Only the ticket opener can accept this closure request.'));

      return interaction.reply({
        components: [text(`<@${ticketOwnerId}>`), c],
        flags: V2,
        allowedMentions: { users: [ticketOwnerId] },
      });
    }

    // ---------------- 5. ACCEPT CLOSE ----------------
    if (interaction.isButton() && interaction.customId.startsWith('accept_close_')) {
      const ticketOwnerId = interaction.customId.split('_')[2];
      if (interaction.user.id !== ticketOwnerId) {
        return interaction.reply(
          v2Eph(notice('Not Allowed', 'Only the user who opened this ticket can accept the closure request.', COLOR.danger)),
        );
      }
      return handleTicketClosure(interaction, ticketOwnerId, 'Closure accepted by the ticket opener.');
    }

    // ---------------- 5b. KEEP OPEN ----------------
    if (interaction.isButton() && interaction.customId.startsWith('deny_close_')) {
      const ticketOwnerId = interaction.customId.split('_')[2];
      if (interaction.user.id !== ticketOwnerId && !isStaff(interaction.member)) {
        return interaction.reply(
          v2Eph(notice('Not Allowed', 'Only the ticket opener or staff can respond to this request.', COLOR.danger)),
        );
      }
      return interaction.update({
        components: [notice('Closure Request Declined', `${interaction.user} chose to keep this ticket open.`, COLOR.neutral)],
        flags: V2,
        allowedMentions: { parse: [] },
      });
    }

    // ---------------- 6. FORCE CLOSE ----------------
    if (interaction.isButton() && interaction.customId.startsWith('force_close_')) {
      if (!isStaff(interaction.member)) {
        return interaction.reply(v2Eph(notice('Missing Permission', 'Only staff can force close tickets.', COLOR.danger)));
      }
      const { ownerId } = parseTopic(interaction.channel.topic);
      const ticketOwnerId = ownerId || interaction.customId.split('_')[2];
      return handleTicketClosure(interaction, ticketOwnerId, `Force closed by ${interaction.user.tag}`);
    }
  } catch (err) {
    console.error('[interaction]', err);
    const payload = v2Eph(notice('Something Went Wrong', 'Please try again, or contact a member of staff.', COLOR.danger));
    if (interaction.deferred || interaction.replied) interaction.followUp(payload).catch(() => {});
    else if (interaction.isRepliable()) interaction.reply(payload).catch(() => {});
  }
});

/* ================================================================== */
/* CLOSING + TRANSCRIPT                                                */
/* ================================================================== */

const closing = new Set();

// fetches up to `max` messages, oldest first
async function fetchAllMessages(channel, max = 1000) {
  const out = [];
  let before;
  while (out.length < max) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    out.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return out.reverse();
}

// readable text of a message, including the bot's Components V2 cards and attachments
function messageText(msg) {
  const parts = [];
  if (msg.content) parts.push(msg.content);
  const walk = (node) => {
    if (!node) return;
    if (node.type === 10 && node.content) parts.push(node.content); // TextDisplay
    if (Array.isArray(node.components)) node.components.forEach(walk);
  };
  for (const comp of msg.components ?? []) walk(typeof comp.toJSON === 'function' ? comp.toJSON() : comp);
  for (const e of msg.embeds ?? []) {
    if (e.title) parts.push(e.title);
    if (e.description) parts.push(e.description);
  }
  for (const a of msg.attachments.values()) parts.push(`[Attachment] ${a.name}: ${a.url}`);
  return parts.join('\n') || '[no text]';
}

function buildClosedCard({ channelName, cat, ref, closer, reason, ownerId, claimerId, fileName, forLog }) {
  const lines = forLog
    ? [
        `> **Ticket:** \`#${channelName}\``,
        `> **Opened By:** <@${ownerId}>`,
        `> **Claimed By:** ${claimerId ? `<@${claimerId}>` : 'Unclaimed'}`,
      ]
    : [`> Your ticket **#${channelName}** in **${SERVER_NAME}** has been closed.`];
  if (cat) lines.push(`> **Category:** ${cat.label}`);
  if (ref) lines.push(`> **Reference ID:** \`${ref}\``);
  lines.push(`> **Closed By:** ${closer.tag}`, `> **Reason:** ${reason}`, `> **Closed:** <t:${unix(Date.now())}:f>`);

  const c = new ContainerBuilder()
    .setAccentColor(COLOR.brand)
    .addTextDisplayComponents(text(`### ${forLog ? 'Ticket Closed' : 'Your Ticket Has Been Closed'}\n${lines.join('\n')}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text('-# The full transcript is attached below.'))
    .addFileComponents(new FileBuilder().setURL(`attachment://${fileName}`));
  addFooter(c, 'Thank you for contacting support.');
  return [c];
}

async function handleTicketClosure(context, targetUserId, reason) {
  const channel = context.channel;
  const closer = context.user || context.author;
  const isInteraction = typeof context.isRepliable === 'function';

  if (closing.has(channel.id)) {
    if (isInteraction) {
      return context.reply(v2Eph(notice('Already Closing', 'This ticket is already being closed.', COLOR.neutral))).catch(() => {});
    }
    return;
  }
  closing.add(channel.id);

  try {
    const closingCard = v2(
      notice('Closing Ticket', 'Generating the transcript. This channel will be deleted in a few seconds.', COLOR.danger),
    );
    if (isInteraction) {
      if (context.deferred || context.replied) await context.followUp(closingCard);
      else await context.reply(closingCard);
    } else {
      await channel.send(closingCard);
    }

    const t = await ticketInfo(channel);
    const cat = CATEGORIES[t.type];
    const messages = await fetchAllMessages(channel);

    let transcript = '==================================================\n';
    transcript += '        LOS ANGELES STATE ROLEPLAY TRANSCRIPT\n';
    transcript += '==================================================\n';
    transcript += `Channel Name: #${channel.name}\n`;
    if (t.ref) transcript += `Reference ID: ${t.ref}\n`;
    if (cat) transcript += `Category: ${cat.label}\n`;
    transcript += `Opened By: ${targetUserId}\n`;
    if (t.claimerId) transcript += `Claimed By: ${t.claimerId}\n`;
    transcript += `Closed By: ${closer.tag}\n`;
    transcript += `Reason: ${reason}\n`;
    transcript += `Date: ${new Date().toUTCString()}\n`;
    transcript += `Messages: ${messages.length}\n`;
    transcript += '==================================================\n\n';
    for (const msg of messages) {
      transcript += `[${msg.createdAt.toISOString()}] ${msg.author.tag}: ${messageText(msg)}\n`;
    }

    const buffer = Buffer.from(transcript, 'utf-8');
    const fileName = `${channel.name}-transcript.txt`;
    const card = { channelName: channel.name, cat, ref: t.ref, closer, reason, ownerId: targetUserId, claimerId: t.claimerId, fileName };

    // DM the ticket opener
    try {
      const owner = await client.users.fetch(targetUserId);
      await owner.send({
        components: buildClosedCard({ ...card, forLog: false }),
        files: [new AttachmentBuilder(buffer, { name: fileName })],
        flags: V2,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      console.log(`Could not DM user ${targetUserId}:`, err.message);
    }

    // optional log channel
    if (cfg.logChannelId) {
      try {
        const log = await client.channels.fetch(cfg.logChannelId);
        await log.send({
          components: buildClosedCard({ ...card, forLog: true }),
          files: [new AttachmentBuilder(buffer, { name: fileName })],
          flags: V2,
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        console.error('[ticket log]', err.message);
      }
    }

    setTimeout(() => {
      channel
        .delete(`Ticket closed by ${closer.tag}`)
        .then(() => {
          claims.delete(channel.id);
          delete pts[channel.id];
          savePts();
        })
        .catch(() => closing.delete(channel.id));
    }, 5000);
  } catch (err) {
    closing.delete(channel.id);
    console.error('[ticket close]', err);
    channel.send(v2(notice('Close Failed', 'Something went wrong while closing this ticket. Please try again.', COLOR.danger))).catch(() => {});
  }
}

/* ================================================================== */
/* START                                                               */
/* ================================================================== */

if (!env('DISCORD_TOKEN')) {
  console.error('DISCORD_TOKEN is missing. Add it to your .env (or Railway Variables).');
  process.exit(1);
}
client.login(env('DISCORD_TOKEN'));
