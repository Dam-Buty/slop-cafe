/**
 * Slash command definitions, gateway intents and bot permissions: everything registered with or
 * requested from Discord. Each intent and permission is the strict minimum, with its reason.
 * @module
 */

import {
  GatewayIntentBits,
  InteractionContextType,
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
    'créer la catégorie et les six salons d’un slop (et les supprimer si la création échoue à mi-chemin)',
  ],
  [
    PermissionFlagsBits.ManageRoles,
    'Manage Roles',
    'modifier les permissions de la catégorie pour l’archiver en lecture seule (« Manage Permissions » au niveau d’un salon)',
  ],
  [
    PermissionFlagsBits.SendMessages,
    'Send Messages',
    'prémisse, annonces de builds et d’objectifs, résultats des sondages',
  ],
  [PermissionFlagsBits.EmbedLinks, 'Embed Links', 'leaderboards, builds et objectifs en embeds'],
  [PermissionFlagsBits.PinMessages, 'Pin Messages', 'épingler la prémisse dans `gameplay`'],
  [
    PermissionFlagsBits.SendPolls,
    'Send Polls',
    'publier dans `votes` les sondages de l’agent du slop, la seule chose qu’il peut faire poster',
  ],
  [
    PermissionFlagsBits.SendMessagesInThreads,
    'Send Messages in Threads',
    'jamais utilisée : Discord ne laisse un bot refuser une permission que s’il l’a lui-même, et l’archivage la refuse à `@everyone`',
  ],
  [
    PermissionFlagsBits.CreatePublicThreads,
    'Create Public Threads',
    'idem, refusée à `@everyone` à l’archivage',
  ],
  [
    PermissionFlagsBits.CreatePrivateThreads,
    'Create Private Threads',
    'idem, refusée à `@everyone` à l’archivage',
  ],
] as const;

/** Permission integer of the invite URL. */
export const BOT_PERMISSIONS: bigint = PermissionsBitField.resolve(
  BOT_PERMISSION_REASONS.map(([flag]) => flag),
);

/** What `@everyone` loses on an archived slop's category and channels. */
export const ARCHIVE_DENIED = {
  SendMessages: false,
  SendMessagesInThreads: false,
  CreatePublicThreads: false,
  CreatePrivateThreads: false,
} as const;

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
          .setDescription('La prémisse, épinglée dans gameplay')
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
