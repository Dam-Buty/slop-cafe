/**
 * Slash command definitions, gateway intents and bot permissions: everything registered with or
 * requested from Discord. Each intent and permission is the strict minimum, with its reason.
 * @module
 */

import {
  GatewayIntentBits,
  InteractionContextType,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from 'discord.js';
import { OPTION_LIMITS } from './bot.js';

/**
 * Gateway intents, with their reason (the same table as docs/SETUP.md). Only `MessageContent` is
 * privileged; it must be enabled in the Developer Portal. No `GuildMembers`: slash commands arrive
 * with the invoker's roles, and messages with their author's name.
 */
export const BOT_INTENT_REASONS = [
  [
    GatewayIntentBits.Guilds,
    'Guilds',
    'cache du serveur et de ses salons, suppression d’un salon à la main',
  ],
  [
    GatewayIntentBits.GuildMessages,
    'GuildMessages',
    'création, édition et suppression des messages des salons des slops',
  ],
  [
    GatewayIntentBits.MessageContent,
    'MessageContent',
    'le texte de ces messages, matière première de l’agent du slop (privilégié)',
  ],
  [
    GatewayIntentBits.GuildMessageReactions,
    'GuildMessageReactions',
    'les réactions aux messages, lues par l’agent avec les commentaires',
  ],
  [
    GatewayIntentBits.GuildMessagePolls,
    'GuildMessagePolls',
    'les votes des sondages lancés dans `votes`',
  ],
] as const;

/** Gateway intents requested at login. */
export const BOT_INTENTS = BOT_INTENT_REASONS.map(([intent]) => intent);

/** Bot permissions requested in the invite URL, with their reason (the table of docs/SETUP.md). */
export const BOT_PERMISSION_REASONS = [
  [
    PermissionFlagsBits.ViewChannel,
    'View Channels',
    'voir les salons d’un slop, pour y poster et en lire les messages',
  ],
  [
    PermissionFlagsBits.ReadMessageHistory,
    'Read Message History',
    'relire les messages postés pendant que le backend était arrêté',
  ],
  [
    PermissionFlagsBits.ManageChannels,
    'Manage Channels',
    'créer la catégorie et les quatre salons d’un slop (et les supprimer si la création échoue à mi-chemin)',
  ],
  [
    PermissionFlagsBits.ManageRoles,
    'Manage Roles',
    'recopier les permissions de la catégorie modèle, mettre `logbook` en lecture seule et passer la catégorie en lecture seule à l’archivage (« Manage Permissions » au niveau d’un salon)',
  ],
  [
    PermissionFlagsBits.SendMessages,
    'Send Messages',
    'prémisse, annonces de builds et d’objectifs, résultats des sondages, journal de bord (`logbook`)',
  ],
  [PermissionFlagsBits.EmbedLinks, 'Embed Links', 'leaderboards, builds et objectifs en embeds'],
  [PermissionFlagsBits.PinMessages, 'Pin Messages', 'épingler la prémisse dans `game-design`'],
  [
    PermissionFlagsBits.SendPolls,
    'Send Polls',
    'publier dans `votes` les sondages de l’agent du slop, la seule chose qu’il peut faire poster',
  ],
  [
    PermissionFlagsBits.SendMessagesInThreads,
    'Send Messages in Threads',
    'jamais utilisée : Discord ne laisse un bot refuser une permission que s’il l’a lui-même, et l’archivage et `logbook` la refusent à `@everyone`',
  ],
  [
    PermissionFlagsBits.CreatePublicThreads,
    'Create Public Threads',
    'idem, refusée à `@everyone` à l’archivage et dans `logbook`',
  ],
  [
    PermissionFlagsBits.CreatePrivateThreads,
    'Create Private Threads',
    'idem, refusée à `@everyone` à l’archivage et dans `logbook`',
  ],
] as const;

/** Permission integer of the invite URL. */
export const BOT_PERMISSIONS: bigint = PermissionsBitField.resolve(
  BOT_PERMISSION_REASONS.map(([flag]) => flag),
);

/**
 * What `@everyone`, and every role or member with an overwrite (the template category's), loses on an
 * archived slop's category and channels.
 */
export const ARCHIVE_DENIED = {
  SendMessages: false,
  SendMessagesInThreads: false,
  CreatePublicThreads: false,
  CreatePrivateThreads: false,
} as const;

/**
 * What the bot keeps on a slop's category and channels, as a member overwrite laid over the
 * template category's (which may deny `@everyone` everything) and over the archive lock. Only
 * permissions of {@link BOT_PERMISSIONS}: Discord refuses an overwrite granting more than the bot has.
 */
export const BOT_CHANNEL_ACCESS = {
  ViewChannel: true,
  SendMessages: true,
  ReadMessageHistory: true,
  EmbedLinks: true,
  PinMessages: true,
  SendPolls: true,
} as const;

/** A permission overwrite in Discord's raw shape, bitfields as bigints. */
export interface RawOverwrite {
  /** Role or member id (the `@everyone` role id is the guild id). */
  id: string;
  type: OverwriteType;
  allow: bigint;
  deny: bigint;
}

/**
 * `overwrites` with {@link BOT_CHANNEL_ACCESS} granted to the bot on top: the bot's own overwrite,
 * if any, keeps its other bits, loses the denials of that access and moves last.
 */
export function withBotAccess(overwrites: readonly RawOverwrite[], botId: string): RawOverwrite[] {
  const access = PermissionsBitField.resolve(
    Object.keys(BOT_CHANNEL_ACCESS) as (keyof typeof BOT_CHANNEL_ACCESS)[],
  );
  const own = overwrites.find((o) => o.id === botId);
  return [
    ...overwrites.filter((o) => o.id !== botId),
    {
      id: botId,
      type: OverwriteType.Member,
      allow: (own?.allow ?? 0n) | access,
      deny: (own?.deny ?? 0n) & ~access,
    },
  ];
}

/**
 * The overwrites of a read-only channel (`logbook`, #38), from its category's: {@link ARCHIVE_DENIED}
 * for `@everyone` (added if absent) and for every role or member with an overwrite (a role allowed
 * to post by the template would otherwise keep posting: allows win over denials), the bot's access
 * on top ({@link withBotAccess}). Viewing is untouched: players keep reading.
 */
export function withReadOnly(
  overwrites: readonly RawOverwrite[],
  everyoneId: string,
  botId: string,
): RawOverwrite[] {
  const denied = PermissionsBitField.resolve(
    Object.keys(ARCHIVE_DENIED) as (keyof typeof ARCHIVE_DENIED)[],
  );
  const others = overwrites.filter((o) => o.id !== botId);
  const locked = others.map((o) => ({ ...o, allow: o.allow & ~denied, deny: o.deny | denied }));
  if (!locked.some((o) => o.id === everyoneId)) {
    locked.unshift({ id: everyoneId, type: OverwriteType.Role, allow: 0n, deny: denied });
  }
  const own = overwrites.filter((o) => o.id === botId);
  return withBotAccess([...locked, ...own], botId);
}

/** Invite URL of the bot, with the scopes and permissions it needs. */
export function inviteUrl(appId: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    scope: 'bot applications.commands',
    permissions: BOT_PERMISSIONS.toString(),
  });
  return `https://discord.com/oauth2/authorize?${params}`;
}

/**
 * `/slop new|archive`. Visible to everyone in the guild; the bot checks `DISCORD_ADMIN_ROLE_ID`.
 * To hide it from non-admins as well, restrict it in Server Settings > Integrations.
 */
const slop = new SlashCommandBuilder()
  .setName('slop')
  .setDescription('Gérer les slops (rôle admin)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('new')
      .setDescription('Créer le slop de la semaine : catégorie, channels, prémisse épinglée')
      .addStringOption((o) =>
        o
          .setName('slug')
          .setDescription('Identifiant d’URL : minuscules, chiffres, tirets (ex. put-out-the-sun)')
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(64),
      )
      .addStringOption((o) =>
        o
          .setName('title')
          .setDescription('Titre du jeu')
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(OPTION_LIMITS.title),
      )
      .addStringOption((o) =>
        o
          .setName('premise')
          .setDescription('La prémisse, épinglée dans game-design')
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(OPTION_LIMITS.premise),
      )
      .addStringOption((o) =>
        o
          .setName('repo')
          .setDescription('URL du repo du jeu (défaut : https://github.com/Slop-Cafe/<slug>)')
          .setMaxLength(OPTION_LIMITS.repo),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('archive')
      .setDescription('Archiver un slop : statut archived, catégorie en lecture seule')
      .addStringOption((o) =>
        o
          .setName('slug')
          .setDescription('Le slop à archiver')
          .setRequired(true)
          .setAutocomplete(true),
      ),
  );

/** `/leaderboard`, open to everyone. */
const leaderboard = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('Afficher un leaderboard d’un slop')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((o) =>
    o.setName('slug').setDescription('Le slop').setRequired(true).setAutocomplete(true),
  )
  .addStringOption((o) =>
    o
      .setName('id')
      .setDescription('Le leaderboard (défaut : le premier du build actuel)')
      .setAutocomplete(true),
  );

/** JSON bodies registered by `npm run discord:register`. */
export const COMMANDS = [slop.toJSON(), leaderboard.toJSON()];
