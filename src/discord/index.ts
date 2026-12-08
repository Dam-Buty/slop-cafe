/**
 * Discord module (L5): bot, slash commands, announcements.
 * @module
 */

import type { DiscordDeps, DiscordModule, Services } from '../contracts/modules.js';

/**
 * Starts the bot. Must resolve even if Discord is not configured or unreachable.
 *
 * TODO(L5): discord.js client, commands, `build.deployed` and goals announcements.
 */
export async function startDiscord(services: Services, _deps: DiscordDeps): Promise<DiscordModule> {
  const logger = services.logger.child('discord');
  if (!services.config.discordBot) {
    logger.warn('Discord bot disabled (not configured)');
  } else {
    logger.warn('Discord bot not implemented yet');
  }
  return { stop: async () => {} };
}
