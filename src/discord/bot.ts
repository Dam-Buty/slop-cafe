/**
 * The bot's logic: slash commands and automations, independent of discord.js. Everything Discord
 * does goes through a {@link DiscordAdapter}, so this file is tested with an in-memory double.
 *
 * Failure policy: a command reports problems to whoever ran it; an automation (build announcement,
 * goals) logs and gives up. A channel deleted by hand is logged and forgotten, never fatal.
 * @module
 */

import type { Bus, BusEvents } from '../contracts/bus.js';
import type { CommunityRepo } from '../contracts/community.js';
import {
  CHANNEL_KINDS,
  type ChannelKind,
  isoWeek,
  SLUG_PATTERN,
  type Slop,
  type SlopChannel,
  type SlopStatus,
} from '../contracts/community.js';
import { ConflictError } from '../contracts/errors.js';
import type { Logger } from '../contracts/logger.js';
import type { AchievementLog, StatsService } from '../contracts/modules.js';
import {
  ChannelAccessError,
  type DiscordAdapter,
  type Embed,
  MissingChannelError,
  type OutgoingMessage,
} from './adapter.js';
import {
  buildMessage,
  CHANNEL_TOPICS,
  categoryName,
  defaultRepoUrl,
  goalsMessage,
  type LogbookEntry,
  leaderboardEmbed,
  logbookCatchUpMessage,
  logbookMessage,
  logbookOpenedMessage,
  premiseMessage,
} from './messages.js';

/** Input bounds, mirrored in the slash command definitions (`commands.ts`). */
export const OPTION_LIMITS = {
  /** Keeps `Slop of the week 2026-50 · <title>` within Discord's 100-char channel name limit. */
  title: 70,
  /** Keeps the premise message within Discord's 2000-char message limit. */
  premise: 1500,
  repo: 200,
} as const;

/** Where the goals are posted, at creation and every day. */
export const GOALS_CHANNEL: ChannelKind = 'last-build';

/** Where the premise is posted and pinned. */
export const PREMISE_CHANNEL: ChannelKind = 'game-design';

/** The slop's history, written by the bot only (#38). */
export const LOGBOOK_CHANNEL: ChannelKind = 'logbook';

/** A parsed slash command. */
export type SlashCommand =
  | { name: 'slop new'; slug: string; title: string; premise: string; repo: string | null }
  | { name: 'slop archive'; slug: string }
  | { name: 'leaderboard'; slug: string; id: string | null };

/** Who ran the command. */
export interface Invoker {
  userId: string;
  /** Ids of the member's roles in the guild. */
  roleIds: readonly string[];
}

/** The answer to a command. `ephemeral`: only the invoker sees it. */
export interface CommandReply {
  content?: string;
  embeds?: Embed[];
  ephemeral: boolean;
}

/** One autocomplete suggestion. */
export interface Choice {
  name: string;
  value: string;
}

/** A problem to report to the invoker as is (bad input, unknown slop…). */
export class CommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandError';
  }
}

export interface SlopBotOptions {
  community: CommunityRepo;
  bus: Bus;
  stats: StatsService;
  /** Past achievements, reposted in a `logbook` created for an existing slop. */
  achievements: AchievementLog;
  adapter: DiscordAdapter;
  logger: Logger;
  /** `DISCORD_ADMIN_ROLE_ID`: required for `/slop …`. */
  adminRoleId: string;
  /** `PUBLIC_URL`, without trailing slash. */
  publicUrl: string;
  /**
   * `DISCORD_TEMPLATE_CATEGORY_ID`: category whose permissions every slop category copies. Null or
   * absent: Discord's default permissions.
   */
  templateCategoryId?: string | null;
}

export class SlopBot {
  private readonly community: CommunityRepo;
  private readonly bus: Bus;
  private readonly stats: StatsService;
  private readonly achievements: AchievementLog;
  private readonly adapter: DiscordAdapter;
  private readonly logger: Logger;
  private readonly adminRoleId: string;
  private readonly publicUrl: string;
  private readonly templateCategoryId: string | null;
  /** Slugs being created, so two concurrent `/slop new` cannot both pass the "slug free" check. */
  private readonly creating = new Set<string>();
  /** True while {@link ensureLogbooks} runs, so that two runs cannot create two channels. */
  private ensuringLogbooks = false;

  constructor(options: SlopBotOptions) {
    this.community = options.community;
    this.bus = options.bus;
    this.stats = options.stats;
    this.achievements = options.achievements;
    this.adapter = options.adapter;
    this.logger = options.logger;
    this.adminRoleId = options.adminRoleId;
    this.publicUrl = options.publicUrl;
    this.templateCategoryId = options.templateCategoryId ?? null;
  }

  // -------------------------------------------------------------------------
  // Slash commands
  // -------------------------------------------------------------------------

  /** Runs a command. Never rejects: errors become an ephemeral reply. */
  async handle(command: SlashCommand, invoker: Invoker): Promise<CommandReply> {
    try {
      switch (command.name) {
        case 'slop new':
          return await this.createSlop(command, invoker);
        case 'slop archive':
          return await this.archiveSlop(command, invoker);
        case 'leaderboard':
          return await this.leaderboard(command);
      }
    } catch (error) {
      if (error instanceof CommandError) return { content: error.message, ephemeral: true };
      this.logger.error(`/${command.name} failed`, { error, slug: command.slug });
      return {
        content: 'Erreur inattendue, elle a été journalisée. Réessayez plus tard.',
        ephemeral: true,
      };
    }
  }

  /** `/slop new`: category and channels, record, pinned premise, `slop.created`. */
  private async createSlop(
    input: Extract<SlashCommand, { name: 'slop new' }>,
    invoker: Invoker,
  ): Promise<CommandReply> {
    this.requireAdmin(invoker);
    const slug = input.slug.trim();
    const title = input.title.trim();
    const premise = input.premise.trim();
    if (!SLUG_PATTERN.test(slug)) {
      throw new CommandError(
        `Slug invalide : « ${slug} ». Lettres minuscules, chiffres et tirets, 64 caractères au plus (ex. \`put-out-the-sun\`).`,
      );
    }
    if (!title || title.length > OPTION_LIMITS.title) {
      throw new CommandError(`Le titre doit faire entre 1 et ${OPTION_LIMITS.title} caractères.`);
    }
    if (!premise || premise.length > OPTION_LIMITS.premise) {
      throw new CommandError(
        `La prémisse doit faire entre 1 et ${OPTION_LIMITS.premise} caractères.`,
      );
    }
    const repo = input.repo?.trim() || null;
    if (repo !== null && (!isHttpUrl(repo) || repo.length > OPTION_LIMITS.repo)) {
      throw new CommandError(`Le repo doit être une URL http(s) (ex. ${defaultRepoUrl(slug)}).`);
    }
    // Reserve the slug before the first await, so a concurrent run sees it.
    const taken = new CommandError(`Le slug « ${slug} » est déjà pris.`);
    if (this.creating.has(slug)) throw taken;
    this.creating.add(slug);
    try {
      if (await this.community.getSlop(slug)) throw taken;
      return await this.createSlopUnlocked({ slug, title, premise, repo });
    } finally {
      this.creating.delete(slug);
    }
  }

  private async createSlopUnlocked(input: {
    slug: string;
    title: string;
    premise: string;
    repo: string | null;
  }): Promise<CommandReply> {
    const { slug, title, premise } = input;
    const repoUrl = input.repo ?? defaultRepoUrl(slug);
    const week = isoWeek();

    // Discord first, then the database: a Discord failure leaves nothing behind (created channels
    // are deleted), and the database write is the step least likely to fail.
    const created: string[] = [];
    const channelIds = new Map<ChannelKind, string>();
    let slop: Slop;
    try {
      const categoryId = await this.createCategory(categoryName(week, title), slug);
      created.push(categoryId);
      for (const kind of CHANNEL_KINDS) {
        const id = await this.adapter.createTextChannel({
          name: kind,
          parentId: categoryId,
          topic: CHANNEL_TOPICS[kind],
          readOnly: kind === LOGBOOK_CHANNEL,
        });
        created.push(id);
        channelIds.set(kind, id);
      }
      slop = await this.community.createSlop({
        slug,
        title,
        premise,
        week,
        status: 'active',
        discord_category_id: categoryId,
        repo_url: repoUrl,
      });
    } catch (error) {
      await this.rollback(created);
      if (error instanceof ConflictError)
        throw new CommandError(`Le slug « ${slug} » est déjà pris.`);
      this.logger.error('Could not create the slop channels', { slug, error });
      throw new CommandError(
        'Impossible de créer la catégorie et les channels sur Discord (permissions du bot ?). Rien n’a été enregistré. Détails dans les logs.',
      );
    }

    const channels: SlopChannel[] = [];
    for (const [kind, id] of channelIds) {
      channels.push(await this.community.setChannel(slug, kind, id));
    }

    const premiseChannel = channelIds.get(PREMISE_CHANNEL);
    if (premiseChannel) await this.postPremise(slop, premiseChannel);
    await this.post(slug, LOGBOOK_CHANNEL, logbookOpenedMessage(slop));

    void this.bus.emit('slop.created', { slop, channels });
    this.logger.info('Slop created', { slug, week });

    const repoLine =
      input.repo === null
        ? `Repo : <${repoUrl}> (adresse par défaut, non vérifiée : créez-le depuis \`Slop-Cafe/slop-template\` s’il n’existe pas).`
        : `Repo : <${repoUrl}>.`;
    return {
      content: [
        `Slop **${title}** créé pour la semaine ${week} : <#${premiseChannel}>.`,
        repoLine,
        `Jeu : ${this.playUrl(slug)} (après le premier déploiement).`,
      ].join('\n'),
      ephemeral: true,
    };
  }

  /**
   * The slop's category, with the template's permissions when one is configured. A missing template
   * (deleted, wrong id, not a category) or one the bot cannot see is logged and the category gets
   * Discord's defaults: a forgotten setting must not block a new slop.
   */
  private async createCategory(name: string, slug: string): Promise<string> {
    const templateId = this.templateCategoryId;
    if (templateId) {
      try {
        return await this.adapter.createCategory(name, { templateId });
      } catch (error) {
        if (error instanceof ChannelAccessError && error.channelId === templateId) {
          this.logger.warn(
            `The bot cannot see the template category ${templateId} (DISCORD_TEMPLATE_CATEGORY_ID): give its role "View Channels" ("Voir les salons") on that category. The slop category gets the default permissions`,
            { slug, template_category_id: templateId },
          );
          return this.adapter.createCategory(name);
        }
        if (!(error instanceof MissingChannelError) || error.channelId !== templateId) throw error;
        this.logger.warn(
          'Template category not found (DISCORD_TEMPLATE_CATEGORY_ID): the slop category gets the default permissions',
          { slug, template_category_id: templateId },
        );
      }
    }
    return this.adapter.createCategory(name);
  }

  /** Deletes what a failed `/slop new` created, children before the category. Best effort. */
  private async rollback(channelIds: string[]): Promise<void> {
    for (const id of [...channelIds].reverse()) {
      try {
        await this.adapter.deleteChannel(id);
      } catch (error) {
        this.logger.warn('Could not delete a channel while rolling back /slop new', {
          channel_id: id,
          error,
        });
      }
    }
  }

  private async postPremise(slop: Slop, channelId: string): Promise<void> {
    let messageId: string;
    try {
      messageId = await this.adapter.sendMessage(
        channelId,
        premiseMessage(slop, this.playUrl(slop.slug)),
      );
    } catch (error) {
      this.logger.warn('Could not post the premise', { slug: slop.slug, error });
      return;
    }
    try {
      await this.adapter.pinMessage(channelId, messageId);
    } catch (error) {
      this.logger.warn('Could not pin the premise', { slug: slop.slug, error });
    }
  }

  /** `/slop archive`: status `archived`, category read-only. Idempotent (re-locks on a second run). */
  private async archiveSlop(
    input: Extract<SlashCommand, { name: 'slop archive' }>,
    invoker: Invoker,
  ): Promise<CommandReply> {
    this.requireAdmin(invoker);
    const before = await this.requireSlop(input.slug);
    const slop =
      before.status === 'archived'
        ? before
        : await this.community.updateSlop(before.slug, { status: 'archived' });

    let lock = 'catégorie en lecture seule';
    if (!slop.discord_category_id) {
      lock = 'aucune catégorie Discord connue';
    } else {
      try {
        await this.adapter.lockCategory(slop.discord_category_id);
      } catch (error) {
        if (error instanceof MissingChannelError) {
          this.logger.warn('Category of an archived slop is missing', { slug: slop.slug });
          lock = 'la catégorie n’existe plus sur Discord';
        } else {
          this.logger.error('Could not lock the category', { slug: slop.slug, error });
          lock =
            'impossible de passer la catégorie en lecture seule (permissions du bot ?), relancez la commande';
        }
      }
    }

    if (before.status !== 'archived') void this.bus.emit('slop.archived', { slop });
    const verb = before.status === 'archived' ? 'était déjà archivé' : 'est archivé';
    return { content: `**${slop.title}** ${verb} : ${lock}.`, ephemeral: true };
  }

  /** `/leaderboard`: the requested leaderboard, or the first one of the current build. */
  private async leaderboard(
    input: Extract<SlashCommand, { name: 'leaderboard' }>,
  ): Promise<CommandReply> {
    const slop = await this.requireSlop(input.slug);
    const definitions =
      (await this.community.getCurrentBuild(slop.slug))?.manifest.leaderboards ?? [];
    const id = input.id?.trim() || definitions[0]?.id;
    if (!id) {
      throw new CommandError(
        slop.current_build_hash
          ? `**${slop.title}** ne déclare aucun leaderboard.`
          : `**${slop.title}** n’a pas encore de build, donc pas de leaderboard.`,
      );
    }
    const board = await this.stats.leaderboard(slop.slug, id, { limit: 10 });
    if (!board) {
      const known = definitions.map((d) => `\`${d.id}\``).join(', ');
      throw new CommandError(
        `Leaderboard « ${id} » inconnu pour **${slop.title}**.${known ? ` Disponibles : ${known}.` : ''}`,
      );
    }
    const others = definitions.filter((d) => d.id !== board.leaderboard.id);
    return { embeds: [leaderboardEmbed(slop, board, others)], ephemeral: false };
  }

  /** Suggestions for the `slug` and `id` options, filtered by what the user typed. */
  async autocomplete(
    command: SlashCommand['name'],
    option: string,
    typed: string,
    options: { slug?: string | null } = {},
  ): Promise<Choice[]> {
    try {
      const query = typed.trim().toLowerCase();
      if (option === 'slug') {
        const statuses: SlopStatus[] =
          command === 'slop archive' ? ['active', 'draft'] : ['active', 'archived'];
        const slops = await this.community.listSlops({ status: statuses });
        return slops
          .filter((s) => s.slug.includes(query) || s.title.toLowerCase().includes(query))
          .slice(0, 25)
          .map((s) => ({ name: truncateChoice(`${s.title} (${s.slug})`), value: s.slug }));
      }
      if (command === 'leaderboard' && option === 'id' && options.slug) {
        const build = await this.community.getCurrentBuild(options.slug);
        return (build?.manifest.leaderboards ?? [])
          .filter((d) => d.id.includes(query) || d.title.toLowerCase().includes(query))
          .slice(0, 25)
          .map((d) => ({ name: truncateChoice(d.title), value: d.id }));
      }
    } catch (error) {
      this.logger.warn('Autocomplete failed', { command, option, error });
    }
    return [];
  }

  // -------------------------------------------------------------------------
  // Automations
  // -------------------------------------------------------------------------

  /** `build.deployed`: link, short hash and notes in `last-build`. */
  async announceBuild(payload: BusEvents['build.deployed']): Promise<void> {
    await this.post(payload.slop.slug, 'last-build', buildMessage(payload));
  }

  /**
   * Posts the state of a slop's community goals. With `skipEmpty`, nothing is posted when the slop
   * has no goal (the daily round stays quiet for slops without a build or goals).
   */
  async announceGoals(slug: string, options: { skipEmpty?: boolean } = {}): Promise<void> {
    let slop: Slop | null;
    try {
      slop = await this.community.getSlop(slug);
    } catch (error) {
      this.logger.error('Could not read the slop for its goals', { slug, error });
      return;
    }
    if (!slop) return;
    let goals: Awaited<ReturnType<StatsService['goals']>>;
    try {
      goals = await this.stats.goals(slug);
    } catch (error) {
      this.logger.error('Could not compute the goals', { slug, error });
      return;
    }
    if (!goals || (options.skipEmpty && goals.goals.length === 0)) return;
    await this.post(slug, GOALS_CHANNEL, goalsMessage(slop, goals));
  }

  /** The daily round: goals of every active slop that has some. */
  async announceAllGoals(): Promise<void> {
    let slops: Slop[];
    try {
      slops = await this.community.listSlops({ status: 'active' });
    } catch (error) {
      this.logger.error('Could not list the active slops', { error });
      return;
    }
    for (const slop of slops) await this.announceGoals(slop.slug, { skipEmpty: true });
  }

  /** A line in the slop's `logbook` (#38): build, achievement, issue, merged pull request. */
  async log(slug: string, entry: LogbookEntry): Promise<void> {
    await this.post(slug, LOGBOOK_CHANNEL, logbookMessage(entry));
  }

  /**
   * At startup (#38): gives a `logbook` to every active slop that has none (created before #38, or
   * whose logbook was deleted by hand), in its category, then reposts its known history there:
   * builds and achievements, oldest first. Idempotent: a slop that has its `logbook` is left alone.
   * Never rejects.
   */
  async ensureLogbooks(): Promise<void> {
    if (this.ensuringLogbooks) return;
    this.ensuringLogbooks = true;
    try {
      const slops = await this.community.listSlops({ status: 'active' });
      for (const slop of slops) {
        try {
          await this.ensureLogbook(slop);
        } catch (error) {
          this.logger.error('Could not create the logbook of a slop', { slug: slop.slug, error });
        }
      }
    } catch (error) {
      this.logger.error('Could not list the active slops for their logbook', { error });
    } finally {
      this.ensuringLogbooks = false;
    }
  }

  private async ensureLogbook(slop: Slop): Promise<void> {
    const channels = await this.community.listChannels(slop.slug);
    if (channels.some((c) => c.kind === LOGBOOK_CHANNEL)) return;
    if (!slop.discord_category_id) {
      this.logger.warn('No Discord category for this slop: no logbook', { slug: slop.slug });
      return;
    }
    let channelId: string;
    try {
      channelId = await this.adapter.createTextChannel({
        name: LOGBOOK_CHANNEL,
        parentId: slop.discord_category_id,
        topic: CHANNEL_TOPICS[LOGBOOK_CHANNEL],
        readOnly: true,
      });
    } catch (error) {
      if (!(error instanceof MissingChannelError)) throw error;
      this.logger.warn('The category of this slop is gone: no logbook', { slug: slop.slug });
      return;
    }
    try {
      await this.community.setChannel(slop.slug, LOGBOOK_CHANNEL, channelId);
    } catch (error) {
      await this.rollback([channelId]);
      throw error;
    }
    this.logger.info('Logbook created for an existing slop', { slug: slop.slug });

    const history = await this.logbookHistory(slop);
    try {
      await this.adapter.sendMessage(channelId, logbookCatchUpMessage(slop));
      for (const { at, entry } of history) {
        await this.adapter.sendMessage(channelId, logbookMessage(entry, { at }));
      }
    } catch (error) {
      this.logger.warn('Could not repost the whole history in the logbook', {
        slug: slop.slug,
        error,
      });
    }
  }

  /** Builds and achievements of a slop, oldest first. */
  private async logbookHistory(slop: Slop): Promise<{ at: string; entry: LogbookEntry }[]> {
    const builds = (await this.community.listBuilds(slop.slug)).map((build) => ({
      at: build.deployed_at,
      entry: {
        kind: 'build',
        build,
        play_url: `${this.playUrl(slop.slug)}/b/${build.hash}/`,
      } satisfies LogbookEntry,
    }));
    const achievements = (await this.achievements.history(slop.slug)).map((achievement) => ({
      at: achievement.unlocked_at,
      entry: { kind: 'achievement', achievement } satisfies LogbookEntry,
    }));
    // Stable sort: builds (listed newest first) are reversed first, so equal dates keep their order.
    return [...builds.reverse(), ...achievements].sort((a, b) => a.at.localeCompare(b.at));
  }

  /**
   * A channel or category was deleted in Discord: forget it so the bot stops trying to post there.
   * Ignores channels that are not the bot's.
   */
  async channelDeleted(discordChannelId: string): Promise<void> {
    try {
      const found = await this.community.findChannel(discordChannelId);
      if (found) {
        await this.community.removeChannel(found.slop.slug, found.channel.kind);
        this.logger.warn('A slop channel was deleted in Discord', {
          slug: found.slop.slug,
          kind: found.channel.kind,
        });
        return;
      }
      const slops = await this.community.listSlops();
      for (const slop of slops.filter((s) => s.discord_category_id === discordChannelId)) {
        await this.community.updateSlop(slop.slug, { discord_category_id: null });
        this.logger.warn('A slop category was deleted in Discord', { slug: slop.slug });
      }
    } catch (error) {
      this.logger.error('Could not process a deleted channel', {
        channel_id: discordChannelId,
        error,
      });
    }
  }

  /** Posts in a slop's channel. Logs and forgets missing channels; never rejects. */
  private async post(slug: string, kind: ChannelKind, message: OutgoingMessage): Promise<void> {
    try {
      const channel = (await this.community.listChannels(slug)).find((c) => c.kind === kind);
      if (!channel) {
        this.logger.warn(`No "${kind}" channel for this slop, message dropped`, { slug });
        return;
      }
      try {
        await this.adapter.sendMessage(channel.discord_channel_id, message);
      } catch (error) {
        if (!(error instanceof MissingChannelError)) throw error;
        this.logger.warn(`The "${kind}" channel was deleted in Discord, message dropped`, { slug });
        await this.community.removeChannel(slug, kind);
      }
    } catch (error) {
      this.logger.error(`Could not post in "${kind}"`, { slug, error });
    }
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private requireAdmin(invoker: Invoker): void {
    if (!invoker.roleIds.includes(this.adminRoleId)) {
      throw new CommandError('Cette commande est réservée au rôle admin.');
    }
  }

  private async requireSlop(slug: string): Promise<Slop> {
    const slop = await this.community.getSlop(slug.trim());
    if (!slop) throw new CommandError(`Aucun slop « ${slug} ».`);
    return slop;
  }

  private playUrl(slug: string): string {
    return `${this.publicUrl}/play/${slug}`;
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Autocomplete choice names are limited to 100 characters. */
function truncateChoice(name: string): string {
  return name.length <= 100 ? name : `${name.slice(0, 99)}…`;
}
