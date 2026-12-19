/**
 * Discord module (L5): the bot, its slash commands and automations.
 *
 * - `bot.ts`: commands and automations, independent of discord.js (tested with a double);
 * - `tracker.ts`: messages, reactions and polls of the slop channels (#27), same approach;
 * - `adapter.ts`: the Discord operations and events the bot needs, as interfaces;
 * - `client.ts`: that interface over discord.js, and interaction routing;
 * - `commands.ts`: slash command definitions, intents and permissions;
 * - `messages.ts`: what the bot posts;
 * - `schedule.ts`: the daily goals round;
 * - `register.ts`: `npm run discord:register`.
 * @module
 */

import { Events } from 'discord.js';
import type { DiscordDeps, DiscordModule, Services } from '../contracts/modules.js';
import type { DiscordAdapter } from './adapter.js';
import { SlopBot } from './bot.js';
import {
  bindMessageEvents,
  createClient,
  createInteractionHandler,
  DiscordJsAdapter,
} from './client.js';
import { DAILY_GOALS_HOUR_UTC, scheduleDaily } from './schedule.js';
import { POLL_SWEEP_MS, SlopTracker } from './tracker.js';

export type { DiscordAdapter, Embed, OutgoingMessage } from './adapter.js';
export { MissingChannelError } from './adapter.js';
export type { CommandReply, Invoker, SlashCommand } from './bot.js';
export { CommandError, SlopBot } from './bot.js';
export { SlopTracker } from './tracker.js';

/**
 * Starts the bot. Resolves at once, even if Discord is not configured or unreachable: the login
 * runs in the background, and until it succeeds the automations log their failures.
 */
export async function startDiscord(services: Services, deps: DiscordDeps): Promise<DiscordModule> {
  const logger = services.logger.child('discord');
  const settings = services.config.discordBot;
  if (!settings) {
    logger.warn('Discord bot disabled (not configured)');
    return { polls: null, attachments: null, stop: async () => {} };
  }

  const client = createClient();
  const adapter = new DiscordJsAdapter(client, settings.guildId);
  const bot = createSlopBot(services, deps, adapter);
  const tracker = createSlopTracker(services, adapter);
  const automations = startAutomations(services, bot);
  const sweep = setInterval(() => void tracker.sweepPolls(), POLL_SWEEP_MS);
  sweep.unref();

  client.on(Events.ClientReady, (ready) => {
    logger.info(`Discord bot connected as ${ready.user.tag}`);
    if (!ready.guilds.cache.has(settings.guildId)) {
      logger.error('The bot is not a member of DISCORD_GUILD_ID: invite it (see docs/SETUP.md)', {
        guild_id: settings.guildId,
      });
      return;
    }
    // Messages posted while the backend was down, then polls that ended meanwhile.
    void tracker.catchUp().then(() => tracker.sweepPolls());
    // Slops created before #38 get their logbook, with their history.
    void bot.ensureLogbooks();
  });
  bindMessageEvents(client, { guildId: settings.guildId, handler: tracker, logger });
  client.on(
    Events.InteractionCreate,
    createInteractionHandler({ bot, guildId: settings.guildId, logger }),
  );
  client.on(Events.ChannelDelete, (channel) => {
    if ('guildId' in channel && channel.guildId === settings.guildId)
      void bot.channelDeleted(channel.id);
  });
  client.on(Events.Error, (error) => logger.error('Discord client error', { error }));
  client.on(Events.Warn, (message) => logger.warn(message));

  client.login(settings.token).catch((error: unknown) => {
    logger.error('Discord login failed: the bot stays offline, the HTTP server keeps running', {
      error,
    });
  });

  return {
    polls: tracker,
    attachments: tracker,
    async stop() {
      automations.stop();
      clearInterval(sweep);
      await client.destroy();
    },
  };
}

/** The tracker (messages, reactions, polls) over any adapter. */
export function createSlopTracker(
  services: Services,
  adapter: DiscordAdapter,
  options: { now?: () => Date; fetch?: typeof fetch } = {},
): SlopTracker {
  return new SlopTracker({
    ...options,
    community: services.community,
    discussions: services.discussions,
    adapter,
    logger: services.logger.child('discord'),
    guildId: services.config.discordBot?.guildId ?? '',
  });
}

/** The bot core over any adapter (discord.js in production, a double in tests). */
export function createSlopBot(
  services: Services,
  deps: DiscordDeps,
  adapter: DiscordAdapter,
): SlopBot {
  return new SlopBot({
    community: services.community,
    bus: services.bus,
    stats: deps.stats,
    achievements: deps.achievements,
    adapter,
    logger: services.logger.child('discord'),
    adminRoleId: services.config.discordBot?.adminRoleId ?? '',
    publicUrl: services.config.publicUrl,
    templateCategoryId: services.config.discordBot?.templateCategoryId ?? null,
  });
}

/**
 * Bus subscriptions (build announcement, goals at creation, logbook lines) and the daily goals
 * round. `stop()` unsubscribes and cancels the timer.
 */
export function startAutomations(services: Services, bot: SlopBot): { stop(): void } {
  const logger = services.logger.child('discord');
  const { bus } = services;
  const unsubscribe = [
    bus.on('build.deployed', (payload) => bot.announceBuild(payload)),
    bus.on('slop.created', ({ slop }) => bot.announceGoals(slop.slug)),
    bus.on('build.deployed', ({ slop, build, play_url }) =>
      bot.log(slop.slug, { kind: 'build', build, play_url }),
    ),
    bus.on('achievement.unlocked', ({ slop, achievement }) =>
      bot.log(slop.slug, { kind: 'achievement', achievement }),
    ),
    bus.on('issue.opened', ({ slop, issue }) => bot.log(slop.slug, { kind: 'issue', issue })),
    bus.on('pull_request.merged', ({ slop, pull_request }) =>
      bot.log(slop.slug, { kind: 'pull_request', pull_request }),
    ),
  ];
  const cancelDaily = scheduleDaily(
    DAILY_GOALS_HOUR_UTC,
    () => bot.announceAllGoals(),
    (error) => logger.error('Daily goals round failed', { error }),
  );
  return {
    stop() {
      for (const off of unsubscribe) off();
      cancelDaily();
    },
  };
}
