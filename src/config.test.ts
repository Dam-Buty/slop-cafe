import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_DEEPSEEK_MODEL, loadConfig } from './config.js';

const PROD_ENV = {
  NODE_ENV: 'production',
  PUBLIC_URL: 'https://slop-cafe.lazone.at/',
  SESSION_SECRET: 'x'.repeat(32),
  DEPLOY_TOKEN: 'd'.repeat(16),
  API_READ_TOKEN: 'r'.repeat(16),
  AGENT_TOKEN: 'g'.repeat(16),
  DISCORD_TOKEN: 'token',
  DISCORD_APP_ID: '123',
  DISCORD_GUILD_ID: '456',
  DISCORD_ADMIN_ROLE_ID: '789',
  DISCORD_CLIENT_SECRET: 'secret',
};

function problemsOf(env: Record<string, string>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  return [];
}

describe('loadConfig', () => {
  it('starts in development with no variables at all', () => {
    const { config, warnings } = loadConfig({});
    expect(config.env).toBe('development');
    expect(config.port).toBe(3000);
    expect(config.publicUrl).toBe('http://localhost:3000');
    expect(config.discordBot).toBeNull();
    expect(config.discordOAuth).toBeNull();
    expect(config.deepseek).toEqual({ apiKey: null, model: DEFAULT_DEEPSEEK_MODEL });
    expect(warnings.some((w) => w.includes('Discord bot disabled'))).toBe(true);
    expect(warnings.some((w) => w.includes('DEEPSEEK_API_KEY'))).toBe(true);
  });

  it('accepts a complete production environment', () => {
    const { config } = loadConfig(PROD_ENV);
    expect(config.publicUrl).toBe('https://slop-cafe.lazone.at');
    expect(config.discordBot).toEqual({
      token: 'token',
      appId: '123',
      guildId: '456',
      adminRoleId: '789',
    });
    expect(config.discordOAuth?.redirectUri).toBe(
      'https://slop-cafe.lazone.at/auth/discord/callback',
    );
  });

  it('reports every missing production variable, one line each', () => {
    const problems = problemsOf({ NODE_ENV: 'production' });
    for (const name of [
      'PUBLIC_URL',
      'SESSION_SECRET',
      'DEPLOY_TOKEN',
      'API_READ_TOKEN',
      'AGENT_TOKEN',
      'DISCORD_TOKEN',
      'DISCORD_APP_ID',
      'DISCORD_GUILD_ID',
      'DISCORD_ADMIN_ROLE_ID',
      'DISCORD_CLIENT_SECRET',
    ]) {
      expect(problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
    }
    expect(problems.some((p) => p.startsWith('DEEPSEEK_API_KEY'))).toBe(false);
    expect(new Set(problems.map((p) => p.split(':')[0])).size).toBe(problems.length);
  });

  it('rejects malformed values', () => {
    const problems = problemsOf({ PORT: 'abc', PUBLIC_URL: 'nope', LOG_LEVEL: 'loud' });
    expect(problems).toHaveLength(3);
  });

  it('rejects a short session secret in production', () => {
    const problems = problemsOf({ ...PROD_ENV, SESSION_SECRET: 'short' });
    expect(problems).toEqual(['SESSION_SECRET: must be at least 32 characters in production']);
  });

  it('enables a Discord group only when all its variables are set', () => {
    const { config } = loadConfig({ DISCORD_APP_ID: '1', DISCORD_CLIENT_SECRET: 's' });
    expect(config.discordOAuth).not.toBeNull();
    expect(config.discordBot).toBeNull();
  });
});
