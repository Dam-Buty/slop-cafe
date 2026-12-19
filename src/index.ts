/**
 * Process entry point: loads the config, starts the HTTP server, then the Discord bot.
 * The HTTP server keeps running whatever happens to Discord or DeepSeek.
 *
 * Owned by L0.
 * @module
 */

import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { createApp, createServices } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import type { DiscordModule } from './contracts/modules.js';
import { startDiscord } from './discord/index.js';
import { startGitHub } from './github/index.js';
import { createLogger } from './logger.js';

if (existsSync('.env')) process.loadEnvFile('.env');

let loaded: ReturnType<typeof loadConfig>;
try {
  loaded = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const { config, warnings } = loaded;
const logger = createLogger(config.logLevel);
for (const warning of warnings) logger.warn(warning);

const services = createServices(config, logger);
const { app, stats, achievements, discussions } = createApp(services);
startGitHub(services);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  logger.info(`slop-cafe listening on http://localhost:${info.port}`, {
    env: config.env,
    public_url: config.publicUrl,
  });
});

let discord: DiscordModule | null = null;
startDiscord(services, { stats, achievements })
  .then((module) => {
    discord = module;
    discussions.setPollPublisher(module.polls);
    discussions.setAttachmentSource(module.attachments);
  })
  .catch((error: unknown) => logger.error('Discord bot failed to start', { error }));

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down`);
  await discord?.stop().catch((error: unknown) => logger.error('Discord stop failed', { error }));
  server.close(() => {
    services.db.community.close();
    services.db.events.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
