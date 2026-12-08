/**
 * Discord module (L5): the bot, its slash commands and automations.
 *
 * - `bot.ts`: commands and automations, independent of discord.js (tested with a double);
 * - `adapter.ts`: the Discord operations the bot needs, as an interface;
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
import { createClient, createInteractionHandler, DiscordJsAdapter } from './client.js';
import { DAILY_GOALS_HOUR_UTC, scheduleDaily } from './schedule.js';

export type { DiscordAdapter, Embed, OutgoingMessage } from './adapter.js';
export { MissingChannelError } from './adapter.js';
export type { CommandReply, Invoker, SlashCommand } from './bot.js';
export { CommandError, SlopBot } from './bot.js';

/**
 * Starts the bot. Resolves at once, even if Discord is not configured or unreachable: the login
 * runs in the background, and until it succeeds the automations log their failures.
 */
export async function startDiscord(services: Services, deps: DiscordDeps): Promise<DiscordModule> {
  const logger = services.logger.child('discord');
  const settings = services.config.discordBot;
  if (!settings) {
    logger.warn('Discord bot disabled (not configured)');
    return { stop: async () => {} };
  }

  const client = createClient();
  const adapter = new DiscordJsAdapter(client, settings.guildId);
  const bot = createSlopBot(services, deps, adapter);
  const automations = startAutomations(services, bot);

  client.once(Events.ClientReady, (ready) => {
    logger.info(`Discord bot connected as ${ready.user.tag}`);
    if (!ready.guilds.cache.has(settings.guildId)) {
      logger.error('The bot is not a member of DISCORD_GUILD_ID: invite it (see docs/SETUP.md)', {
        guild_id: settings.guildId,
      });
    }
  });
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
    async stop() {
      automations.stop();
      await client.destroy();
    },
  };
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
    adapter,
    logger: services.logger.child('discord'),
    adminRoleId: services.config.discordBot?.adminRoleId ?? '',
    publicUrl: services.config.publicUrl,
  });
}

/**
 * Bus subscriptions (build announcement, goals at creation) and the daily goals round.
 * `stop()` unsubscribes and cancels the timer.
 */
export function startAutomations(services: Services, bot: SlopBot): { stop(): void } {
  const logger = services.logger.child('discord');
  const unsubscribe = [
    services.bus.on('build.deployed', (payload) => bot.announceBuild(payload)),
    services.bus.on('slop.created', ({ slop }) => bot.announceGoals(slop.slug)),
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
