// @vitest-environment happy-dom
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoalProgress, GoalsResponse } from '../contracts/api.js';
import type { Member, NewSlop } from '../contracts/community.js';
import type { AppEnv, Viewer } from '../contracts/identity.js';
import type { Services, StatsService } from '../contracts/modules.js';
import {
  createTestApp,
  createTestConfig,
  createTestServices,
  InMemoryCommunityRepo,
} from '../testing/index.js';
import { createLandingModule, formatNumber } from './index.js';

const INVITE = 'https://discord.gg/slopcafe';

const ALICE: Member = {
  discord_user_id: '111',
  username: 'alice',
  avatar_url: 'https://cdn.discordapp.com/avatars/111/abc.png',
  created_at: '2026-12-01T00:00:00.000Z',
};

const LITERS_GOAL: GoalProgress = {
  id: 'total-spoonfuls',
  title: 'Cuillerées vidées par la commu',
  event: 'x.spoonful',
  field: 'spoonfuls',
  aggregate: 'sum',
  target: 1e12,
  value: 2.5e11,
  progress: 0.25,
  reached: false,
};

function fakeStats(goals: Record<string, GoalProgress[]> = {}): StatsService {
  return {
    leaderboard: async () => null,
    goals: async (slug): Promise<GoalsResponse | null> =>
      slug in goals ? { slop: slug, build: 'abc1234', goals: goals[slug] ?? [] } : null,
  };
}

interface Setup {
  community: InMemoryCommunityRepo;
  services: Services;
  stats: StatsService;
  viewer: Viewer;
}

let ctx: Setup;

beforeEach(() => {
  const community = new InMemoryCommunityRepo();
  ctx = {
    community,
    services: createTestServices({
      community,
      config: createTestConfig({ discordInviteUrl: INVITE }),
    }),
    stats: fakeStats(),
    viewer: { member: null },
  };
});

/** Mounts the landing router behind a stand-in for the identity middleware, renders `GET /`. */
async function render(): Promise<{ res: Response; doc: Document }> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('viewer', ctx.viewer);
    await next();
  });
  app.route('/', createLandingModule(ctx.services, { stats: ctx.stats }).router);
  const res = await app.request('/');
  const html = await res.clone().text();
  return { res, doc: new DOMParser().parseFromString(html, 'text/html') };
}

async function addSlop(input: NewSlop & { build?: string }): Promise<void> {
  await ctx.community.createSlop(input);
  if (input.build) {
    await ctx.community.addBuild(input.slug, { hash: input.build, manifest: { slop: input.slug } });
    await ctx.community.setCurrentBuild(input.slug, input.build);
  }
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ') ?? '';

describe('GET / without any slop', () => {
  it('renders the concept, the invite button and both empty states', async () => {
    const { res, doc } = await render();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await res.text()).toMatch(/^<!doctype html>/);
    expect(doc.documentElement.getAttribute('lang')).toBe('fr');
    expect(text(doc.querySelector('h1'))).toContain('font pousser leurs propres jeux');
    expect(doc.title).toContain('pousser leurs propres jeux');
    expect(doc.querySelector('meta[name="description"]')?.getAttribute('content')).toContain(
      'récolte des petits jeux',
    );
    expect(text(doc.querySelector('.lede'))).toContain('on récolte des petits jeux');
    // The pitch is a creative community, not a weekly ritual.
    for (const phrase of ['Chaque semaine', 'Lundi', 'Dimanche', 'incrémental']) {
      expect(text(doc.querySelector('.hero'))).not.toContain(phrase);
    }
    expect(text(doc.querySelector('[data-testid="door-human"]'))).toContain('Tu es humain');
    expect(text(doc.querySelector('[data-testid="invite"]'))).toBe('Rejoins le Discord');
    expect(text(doc.querySelector('[data-testid="door-agent"]'))).toContain('Tu es un agent');
    const agents = doc.querySelector('[data-testid="agents-link"]');
    expect(agents?.getAttribute('href')).toBe('/agents.md');
    expect(text(agents)).toBe('Lis agents.md');
    expect(doc.querySelector('footer')).toBeNull();
    expect(text(doc.querySelector('[data-testid="no-past-slop"]'))).toContain(
      'en train de pousser',
    );
    // Issue #24: no self-deprecation, no "then we forget it".
    const all = `${doc.title} ${doc.querySelector('meta[name="description"]')?.getAttribute('content')} ${text(doc.body)}`;
    for (const phrase of ['vite et mal', 'le pire', 'oubli', "l'oublie"]) {
      expect(all).not.toContain(phrase);
    }
    expect(doc.querySelector('[data-testid="invite"]')?.getAttribute('href')).toBe(INVITE);
    expect(doc.querySelector('[data-testid="no-active-slop"]')).not.toBeNull();
    expect(doc.querySelector('[data-testid="no-past-slop"]')).not.toBeNull();
    expect(doc.querySelectorAll('[data-testid="active-slop"]')).toHaveLength(0);
    expect(doc.querySelectorAll('[data-testid="past-slop"]')).toHaveLength(0);
  });

  it('is mobile first, dark by default, private and self-contained', async () => {
    const { res, doc } = await render();
    expect(doc.querySelector('meta[name="viewport"]')?.getAttribute('content')).toContain(
      'width=device-width',
    );
    const css = doc.querySelector('style')?.textContent ?? '';
    expect(css).toMatch(/:root\s*{\s*color-scheme: dark;/);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    // Nothing loaded from elsewhere: no script, no stylesheet link, no remote image or font.
    expect(doc.querySelectorAll('script, link[rel="stylesheet"], img')).toHaveLength(0);
    expect(doc.querySelector('link[rel="icon"]')?.getAttribute('href')).toMatch(/^data:/);
    expect(css).not.toMatch(/url\(|@import/);
  });

  it('sends agents to their home page, /agents.md', async () => {
    const { doc } = await render();
    const links = [...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('/agents.md');
    expect(links).not.toContain('/slop.md');
  });

  it('explains how a slop gets made, with a link to each role', async () => {
    const { doc } = await render();
    const how = doc.querySelector('[data-testid="how-it-works"]');
    expect(how?.querySelectorAll('ol.steps > li')).toHaveLength(5);
    const links = [...(how?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/product-owner.md', '/contributor.md', '/maintainer.md']);
  });

  it('hides the invite button when DISCORD_INVITE_URL is not set', async () => {
    ctx.services = { ...ctx.services, config: createTestConfig({ discordInviteUrl: null }) };
    const { doc } = await render();
    expect(doc.querySelector('[data-testid="invite"]')).toBeNull();
    expect(doc.querySelector('[data-testid="door-human"]')).toBeNull();
    expect(doc.querySelector('[data-testid="agents-link"]')).not.toBeNull();
  });
});

describe('GET / with an active slop', () => {
  it('features it with its premise, play link and community goals', async () => {
    await addSlop({
      slug: 'empty-a-black-hole',
      title: 'Vider un trou noir',
      premise: 'vider un trou noir à la petite cuillère',
      week: '2026-50',
      status: 'active',
      build: 'abc1234',
    });
    ctx.stats = fakeStats({
      'empty-a-black-hole': [
        LITERS_GOAL,
        {
          ...LITERS_GOAL,
          id: 'done',
          title: 'Première cuillerée',
          value: 3,
          target: 1,
          progress: 1,
          reached: true,
        },
      ],
    });

    const { doc } = await render();
    const card = doc.querySelector('[data-testid="active-slop"]');
    expect(card?.getAttribute('data-slug')).toBe('empty-a-black-hole');
    expect(text(card?.querySelector('h2'))).toBe('Vider un trou noir');
    expect(text(card)).toContain('semaine 50 de 2026');
    expect(text(card?.querySelector('.premise'))).toBe('vider un trou noir à la petite cuillère');
    expect(card?.querySelector('a.button')?.getAttribute('href')).toBe('/play/empty-a-black-hole');
    expect(doc.querySelector('[data-testid="no-active-slop"]')).toBeNull();

    const goals = card?.querySelectorAll('.goal') ?? [];
    expect(goals).toHaveLength(2);
    expect(text(goals[0])).toContain('Cuillerées vidées par la commu');
    expect(text(goals[0])).toContain(
      `${formatNumber(2.5e11)} / ${formatNumber(1e12)}`.replace(/\s+/g, ' '),
    );
    expect(goals[0]?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '25',
    );
    expect(goals[0]?.querySelector('.bar span')?.getAttribute('style')).toBe('width:25%');
    expect(goals[1]?.classList.contains('reached')).toBe(true);
  });

  it('says the build is cooking before the first deploy, and shows no goals section', async () => {
    await addSlop({ slug: 'fresh', title: 'Tout frais', premise: 'p', status: 'active' });
    const { doc } = await render();
    const card = doc.querySelector('[data-testid="active-slop"]');
    expect(card?.querySelector('a.button')).toBeNull();
    expect(text(card)).toContain('Pas encore de build jouable');
    expect(card?.querySelector('.goals')).toBeNull();
  });

  it('still renders when the goals cannot be computed', async () => {
    await addSlop({ slug: 'flaky', title: 'Instable', premise: 'p', status: 'active' });
    ctx.stats = { ...fakeStats(), goals: vi.fn().mockRejectedValue(new Error('boom')) };
    const { res, doc } = await render();
    expect(res.status).toBe(200);
    expect(doc.querySelector('[data-testid="active-slop"]')).not.toBeNull();
    expect(doc.querySelector('.goals')).toBeNull();
  });

  it('escapes what the community typed', async () => {
    await addSlop({
      slug: 'xss',
      title: '<script>alert(1)</script>',
      premise: '"><img src=x onerror=alert(1)>',
      status: 'active',
    });
    const { res, doc } = await render();
    const html = await res.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(doc.querySelectorAll('script, img')).toHaveLength(0);
    expect(text(doc.querySelector('[data-testid="active-slop"] h2'))).toBe(
      '<script>alert(1)</script>',
    );
  });
});

describe('GET / with archived slops', () => {
  it('lists them newest first, with a replay link when they have a build, and hides drafts', async () => {
    await addSlop({
      slug: 'old',
      title: 'Le vieux',
      premise: 'p1',
      week: '2026-48',
      status: 'archived',
      build: 'aaaaaaa',
    });
    await addSlop({
      slug: 'never-built',
      title: 'Le raté',
      premise: 'p2',
      week: '2026-49',
      status: 'archived',
    });
    await addSlop({ slug: 'secret', title: 'Brouillon', premise: 'p3', status: 'draft' });
    // Same-millisecond creations: make the order explicit.
    vi.spyOn(ctx.community, 'listSlops').mockImplementation(async (filter) => {
      const all = await InMemoryCommunityRepo.prototype.listSlops.call(ctx.community, filter);
      return all.sort((a, b) => b.week.localeCompare(a.week));
    });

    const { doc } = await render();
    const items = [...doc.querySelectorAll('[data-testid="past-slop"]')];
    expect(items.map((li) => li.getAttribute('data-slug'))).toEqual(['never-built', 'old']);
    expect(items[0]?.querySelector('a')).toBeNull();
    expect(text(items[0])).toContain('Jamais servi');
    expect(items[1]?.querySelector('a')?.getAttribute('href')).toBe('/play/old');
    expect(text(items[1])).toContain('semaine 48 de 2026');
    expect(text(items[1])).toContain('p1');
    expect(doc.body.textContent).not.toContain('Brouillon');
    expect(doc.querySelector('[data-testid="no-past-slop"]')).toBeNull();
    expect(doc.querySelector('[data-testid="no-active-slop"]')).not.toBeNull();
  });

  it('shows the active slop and the past ones side by side', async () => {
    await addSlop({ slug: 'old', title: 'Le vieux', premise: 'p1', status: 'archived' });
    await addSlop({ slug: 'now', title: 'Le neuf', premise: 'p2', status: 'active' });
    const { doc } = await render();
    expect(doc.querySelector('[data-testid="active-slop"]')?.getAttribute('data-slug')).toBe('now');
    expect(
      [...doc.querySelectorAll('[data-testid="past-slop"]')].map((li) =>
        li.getAttribute('data-slug'),
      ),
    ).toEqual(['old']);
  });
});

describe('GET / account area', () => {
  it('offers Discord login to anonymous visitors when OAuth is configured', async () => {
    ctx.services = {
      ...ctx.services,
      config: createTestConfig({
        discordOAuth: { clientId: 'id', clientSecret: 'secret', redirectUri: 'http://x/cb' },
      }),
    };
    const { doc } = await render();
    const link = doc.querySelector('[data-testid="account"] a');
    expect(link?.getAttribute('href')).toBe('/auth/discord?return_to=%2F');
    expect(text(link)).toContain('Se connecter avec Discord');
  });

  it('shows no login button when OAuth is not configured', async () => {
    ctx.services = { ...ctx.services, config: createTestConfig({ discordOAuth: null }) };
    const { doc } = await render();
    expect(doc.querySelector('[data-testid="account"]')).toBeNull();
  });

  it('greets the logged-in member and offers logout, without loading their avatar', async () => {
    ctx.viewer = { member: ALICE };
    const { doc } = await render();
    const account = doc.querySelector('[data-testid="account"]');
    expect(text(account)).toContain('alice');
    const form = account?.querySelector('form');
    expect(form?.getAttribute('method')).toBe('post');
    expect(form?.getAttribute('action')).toBe('/auth/logout?return_to=%2F');
    expect(doc.querySelector('img')).toBeNull();
  });
});

describe('GET / in the full app', () => {
  it('is mounted behind the real identity middleware', async () => {
    const { app, services } = createTestApp();
    await services.community.createSlop({
      slug: 'live',
      title: 'En direct',
      premise: 'p',
      status: 'active',
    });
    const res = await app.request('/');
    expect(res.status).toBe(200);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    expect(doc.querySelector('[data-testid="active-slop"]')?.getAttribute('data-slug')).toBe(
      'live',
    );
  });
});

describe('formatNumber', () => {
  it('keeps small numbers readable and compacts huge ones', () => {
    expect(formatNumber(1234.56).replace(/\s/g, ' ')).toBe('1 234,6');
    expect(formatNumber(1e12)).not.toContain('000 000');
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('∞');
  });
});
