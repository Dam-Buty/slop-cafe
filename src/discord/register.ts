/**
 * `npm run discord:register`: registers (or replaces) the slash commands on the guild
 * `DISCORD_GUILD_ID`, then prints the bot invite URL. Guild commands are available at once, unlike
 * global ones. Run it again after changing `commands.ts`.
 * @module
 */

import { existsSync } from 'node:fs';
import { REST, Routes } from 'discord.js';
import { ConfigError, loadConfig } from '../config.js';
import { BOT_INTENT_REASONS, BOT_PERMISSION_REASONS, COMMANDS, inviteUrl } from './commands.js';

if (existsSync('.env')) process.loadEnvFile('.env');

async function main(): Promise<number> {
  let config: ReturnType<typeof loadConfig>['config'];
  try {
    config = loadConfig().config;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
  const bot = config.discordBot;
  if (!bot) {
    console.error(
      'Discord bot not configured: set DISCORD_TOKEN, DISCORD_APP_ID, DISCORD_GUILD_ID and DISCORD_ADMIN_ROLE_ID (see docs/SETUP.md).',
    );
    return 1;
  }

  const rest = new REST().setToken(bot.token);
  const registered = (await rest.put(Routes.applicationGuildCommands(bot.appId, bot.guildId), {
    body: COMMANDS,
  })) as { name: string }[];
  console.log(
    `Registered ${registered.length} commands on guild ${bot.guildId}: ${registered.map((c) => `/${c.name}`).join(', ')}`,
  );

  console.log('\nInvite URL (scopes bot + applications.commands):');
  console.log(inviteUrl(bot.appId));
  console.log('\nPermissions requested:');
  for (const [, name, reason] of BOT_PERMISSION_REASONS) console.log(`  - ${name}: ${reason}`);
  console.log('\nGateway intents (enable Message Content Intent in the Developer Portal):');
  for (const [, name, reason] of BOT_INTENT_REASONS) console.log(`  - ${name}: ${reason}`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error('Registration failed:', error);
    process.exitCode = 1;
  },
);
