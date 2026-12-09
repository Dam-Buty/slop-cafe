/**
 * Reads and validates the environment (`.env`) once, at boot.
 *
 * - Every problem is reported at once, one line per variable, then the process exits.
 * - In development and test, secrets get insecure defaults and optional integrations (Discord bot,
 *   Discord OAuth, DeepSeek) are disabled with a warning when their variables are missing.
 * - In production, secrets and Discord variables are required. DeepSeek stays optional: without a
 *   key, credits fall back to a generic job title (see BRIEF.md, "Les crédits").
 *
 * Owned by L0, frozen after merge.
 * @module
 */

import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export type NodeEnv = 'development' | 'production' | 'test';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Discord bot settings. Null when the bot is disabled. */
export interface DiscordBotConfig {
  /** `DISCORD_TOKEN`: bot token. */
  token: string;
  /** `DISCORD_APP_ID`: application id. */
  appId: string;
  /** `DISCORD_GUILD_ID`: the slop-cafe server. */
  guildId: string;
  /** `DISCORD_ADMIN_ROLE_ID`: role allowed to run admin slash commands. */
  adminRoleId: string;
  /**
   * `DISCORD_TEMPLATE_CATEGORY_ID`: a category whose permission overwrites are copied onto each
   * new slop category. Null: new categories get the server's default permissions.
   */
  templateCategoryId: string | null;
}

/** Discord OAuth2 settings (website login). Null when login is disabled. */
export interface DiscordOAuthConfig {
  /** `DISCORD_APP_ID`: OAuth2 client id. */
  clientId: string;
  /** `DISCORD_CLIENT_SECRET`. */
  clientSecret: string;
  /** Derived: `${PUBLIC_URL}/auth/discord/callback`. Must be registered in the Discord portal. */
  redirectUri: string;
}

/** DeepSeek settings for credits. */
export interface DeepSeekConfig {
  /** `DEEPSEEK_API_KEY`. Null: credits use the fallback job title. */
  apiKey: string | null;
  /** `DEEPSEEK_MODEL`, default `deepseek-flash`. */
  model: string;
}

/** GitHub settings: `/slop new` creates the game repo from the template. */
export interface GitHubConfig {
  /**
   * `GITHUB_TOKEN`: fine-grained personal access token on the org (Administration and Contents:
   * read and write). Null: repos are not created, `/slop new` only records their URL.
   */
  token: string | null;
  /** `GITHUB_ORG`, default `Slop-Cafe`: where game repos are created. */
  org: string;
  /** `GITHUB_TEMPLATE_REPO`, default `slop-template`: the template repo, in `org`. */
  templateRepo: string;
  /**
   * `GITHUB_WEBHOOK_SECRET`: secret of the organization webhook (issues, pull requests) that feeds
   * the `logbook` channels (#38). Null: `POST /api/github/webhook` answers 503.
   */
  webhookSecret: string | null;
}

/** The validated configuration. */
export interface Config {
  /** `NODE_ENV`, default `development`. */
  env: NodeEnv;
  /** `PORT`, default 3000. */
  port: number;
  /** `PUBLIC_URL` without trailing slash, e.g. `https://slop-cafe.lazone.at`. Default `http://localhost:${PORT}` outside production. */
  publicUrl: string;
  /** `DATA_DIR` as an absolute path, default `./data`. Holds the SQLite files and `builds/`. */
  dataDir: string;
  /** `SESSION_SECRET`: signs session cookies. At least 32 chars in production. */
  sessionSecret: string;
  /** `DEPLOY_TOKEN`: bearer token required by `POST /api/slops/:slug/builds`. */
  deployToken: string;
  /** `API_READ_TOKEN`: bearer token required by `GET /api/events`. */
  apiReadToken: string;
  /**
   * `AGENT_TOKEN`: bearer token of the agent API (`/api/slops/:slug/discussions`, `/polls`,
   * `/decisions`). Separate from `API_READ_TOKEN`: it can publish polls.
   */
  agentToken: string;
  /** `DISCORD_INVITE_URL`: invite link shown on the landing page. */
  discordInviteUrl: string | null;
  discordBot: DiscordBotConfig | null;
  discordOAuth: DiscordOAuthConfig | null;
  deepseek: DeepSeekConfig;
  github: GitHubConfig;
  /** `LOG_LEVEL`, default `info` (`warn` in test). */
  logLevel: LogLevel;
}

/** Result of {@link loadConfig}: the config and non-fatal warnings to log. */
export interface LoadedConfig {
  config: Config;
  warnings: string[];
}

/** Thrown by {@link loadConfig} with one entry per invalid or missing variable. */
export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';
export const DEFAULT_GITHUB_ORG = 'Slop-Cafe';
export const DEFAULT_GITHUB_TEMPLATE_REPO = 'slop-template';

/** A Discord id (snowflake). */
const SNOWFLAKE = /^\d{17,20}$/;
/** A GitHub owner or repository name. */
const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const NODE_ENVS: readonly NodeEnv[] = ['development', 'production', 'test'];
const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

type Env = Record<string, string | undefined>;

/** Reads and validates `env` (default `process.env`). Throws {@link ConfigError}. */
export function loadConfig(env: Env = process.env): LoadedConfig {
  const problems: string[] = [];
  const warnings: string[] = [];
  const get = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value ? value : undefined;
  };

  // NODE_ENV
  const rawEnv = get('NODE_ENV') ?? 'development';
  const nodeEnv = NODE_ENVS.includes(rawEnv as NodeEnv) ? (rawEnv as NodeEnv) : undefined;
  if (!nodeEnv) problems.push(`NODE_ENV: must be one of ${NODE_ENVS.join(', ')} (got "${rawEnv}")`);
  const production = nodeEnv === 'production';

  // PORT
  const rawPort = get('PORT') ?? '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push(`PORT: must be an integer between 1 and 65535 (got "${rawPort}")`);
  }

  // PUBLIC_URL
  let publicUrl = get('PUBLIC_URL');
  if (publicUrl) {
    if (!isHttpUrl(publicUrl))
      problems.push(`PUBLIC_URL: must be an http(s) URL (got "${publicUrl}")`);
    publicUrl = publicUrl.replace(/\/+$/, '');
  } else if (production) {
    problems.push('PUBLIC_URL: required in production (e.g. https://slop-cafe.lazone.at)');
  } else {
    publicUrl = `http://localhost:${port}`;
  }

  // DATA_DIR
  const dataDir = resolve(get('DATA_DIR') ?? './data');

  // Secrets
  const devSecret = (name: string, fallback: string, minLength = 1): string => {
    const value = get(name);
    if (value) {
      if (production && value.length < minLength) {
        problems.push(`${name}: must be at least ${minLength} characters in production`);
      }
      return value;
    }
    if (production) {
      problems.push(`${name}: required in production`);
      return '';
    }
    if (nodeEnv !== 'test')
      warnings.push(`${name} is not set: using an insecure development value`);
    return fallback;
  };
  const sessionSecret = devSecret('SESSION_SECRET', randomBytes(32).toString('hex'), 32);
  const deployToken = devSecret('DEPLOY_TOKEN', 'dev-deploy-token', 16);
  const apiReadToken = devSecret('API_READ_TOKEN', 'dev-read-token', 16);
  const agentToken = devSecret('AGENT_TOKEN', 'dev-agent-token', 16);

  // Discord
  const discordInviteUrl = get('DISCORD_INVITE_URL') ?? null;
  if (discordInviteUrl && !isHttpUrl(discordInviteUrl)) {
    problems.push(`DISCORD_INVITE_URL: must be an http(s) URL (got "${discordInviteUrl}")`);
  } else if (!discordInviteUrl && nodeEnv !== 'test') {
    warnings.push('DISCORD_INVITE_URL is not set: the landing page will have no invite button');
  }

  const optionalGroup = <T>(
    label: string,
    names: string[],
    build: (values: Record<string, string>) => T,
  ): T | null => {
    const missing = names.filter((name) => !get(name));
    if (missing.length === 0) {
      return build(Object.fromEntries(names.map((name) => [name, get(name) as string])));
    }
    if (production) {
      for (const name of missing) {
        if (!problems.some((p) => p.startsWith(`${name}:`))) {
          problems.push(`${name}: required in production (${label})`);
        }
      }
    } else if (nodeEnv !== 'test') {
      warnings.push(`${label} disabled: missing ${missing.join(', ')}`);
    }
    return null;
  };

  const discordBot = optionalGroup(
    'Discord bot',
    ['DISCORD_TOKEN', 'DISCORD_APP_ID', 'DISCORD_GUILD_ID', 'DISCORD_ADMIN_ROLE_ID'],
    (v) => ({
      token: v.DISCORD_TOKEN as string,
      appId: v.DISCORD_APP_ID as string,
      guildId: v.DISCORD_GUILD_ID as string,
      adminRoleId: v.DISCORD_ADMIN_ROLE_ID as string,
      templateCategoryId: get('DISCORD_TEMPLATE_CATEGORY_ID') ?? null,
    }),
  );
  const templateCategoryId = get('DISCORD_TEMPLATE_CATEGORY_ID');
  if (templateCategoryId && !SNOWFLAKE.test(templateCategoryId)) {
    problems.push(
      `DISCORD_TEMPLATE_CATEGORY_ID: must be a Discord id, digits only (got "${templateCategoryId}")`,
    );
  }
  const discordOAuth = optionalGroup(
    'Discord login',
    ['DISCORD_APP_ID', 'DISCORD_CLIENT_SECRET'],
    (v) => ({
      clientId: v.DISCORD_APP_ID as string,
      clientSecret: v.DISCORD_CLIENT_SECRET as string,
      redirectUri: `${publicUrl}/auth/discord/callback`,
    }),
  );

  // DeepSeek
  const deepseek: DeepSeekConfig = {
    apiKey: get('DEEPSEEK_API_KEY') ?? null,
    model: get('DEEPSEEK_MODEL') ?? DEFAULT_DEEPSEEK_MODEL,
  };
  if (!deepseek.apiKey && nodeEnv !== 'test') {
    warnings.push('DEEPSEEK_API_KEY is not set: credits will use the fallback job title');
  }

  // GitHub
  const github: GitHubConfig = {
    token: get('GITHUB_TOKEN') ?? null,
    org: get('GITHUB_ORG') ?? DEFAULT_GITHUB_ORG,
    templateRepo: get('GITHUB_TEMPLATE_REPO') ?? DEFAULT_GITHUB_TEMPLATE_REPO,
    webhookSecret: get('GITHUB_WEBHOOK_SECRET') ?? null,
  };
  for (const [name, value] of [
    ['GITHUB_ORG', github.org],
    ['GITHUB_TEMPLATE_REPO', github.templateRepo],
  ] as const) {
    if (!GITHUB_NAME.test(value))
      problems.push(`${name}: not a valid GitHub name (got "${value}")`);
  }
  if (!github.token && nodeEnv !== 'test') {
    warnings.push('GITHUB_TOKEN is not set: /slop new will not create the game repository');
  }
  if (!github.webhookSecret && nodeEnv !== 'test') {
    warnings.push(
      'GITHUB_WEBHOOK_SECRET is not set: issues and pull requests will not reach the logbook channels',
    );
  }

  // LOG_LEVEL
  const rawLevel = get('LOG_LEVEL') ?? (nodeEnv === 'test' ? 'warn' : 'info');
  const logLevel = LOG_LEVELS.includes(rawLevel as LogLevel) ? (rawLevel as LogLevel) : undefined;
  if (!logLevel)
    problems.push(`LOG_LEVEL: must be one of ${LOG_LEVELS.join(', ')} (got "${rawLevel}")`);

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    config: {
      env: nodeEnv as NodeEnv,
      port,
      publicUrl: publicUrl as string,
      dataDir,
      sessionSecret,
      deployToken,
      apiReadToken,
      agentToken,
      discordInviteUrl,
      discordBot,
      discordOAuth,
      deepseek,
      github,
      logLevel: logLevel as LogLevel,
    },
    warnings,
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
