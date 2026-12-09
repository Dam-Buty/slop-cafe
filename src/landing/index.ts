/**
 * Landing module (L7): `GET /`, server-rendered with Hono JSX (`page.tsx`).
 *
 * Shows the concept, the Discord invite (`DISCORD_INVITE_URL`), the active slop(s) with their
 * community goals, the archived slops, and a Discord login button or the logged-in member (read
 * from `c.var.viewer`, filled by the auth module's identity middleware).
 *
 * Draft slops are never shown. The page loads nothing external: styles are inline, no script, no
 * font, no remote image (the member's Discord avatar is left out on purpose).
 * @module
 */

import { Hono } from 'hono';
import type { Slop } from '../contracts/community.js';
import { ANONYMOUS_VIEWER, type AppEnv } from '../contracts/identity.js';
import type { LandingDeps, LandingModule, Services } from '../contracts/modules.js';
import { type FeaturedSlop, type LandingPageData, renderLandingPage } from './page.js';
import {
  renderAgentsHome,
  renderContributorSkill,
  renderMaintainerSkill,
  renderProductOwnerSkill,
  renderSlopIndex,
  type SkillSlop,
  slopRepo,
} from './skills.js';

export { formatNumber, type LandingPageData, renderLandingPage } from './page.js';

/**
 * Nothing external may load: inline styles only, images only as `data:` (favicon), forms only to
 * our own `/auth/logout`.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function createLandingModule(services: Services, deps: LandingDeps): LandingModule {
  const { config, community } = services;
  const logger = services.logger.child('landing');
  const router = new Hono<AppEnv>();

  /** Goals of an active slop. A stats failure must not take the landing page down. */
  async function withGoals(slop: Slop): Promise<FeaturedSlop> {
    try {
      const goals = await deps.stats.goals(slop.slug);
      return { slop, goals: goals?.goals ?? [] };
    } catch (error) {
      logger.warn('Could not compute community goals', { slop: slop.slug, error });
      return { slop, goals: [] };
    }
  }

  router.get('/', async (c) => {
    const [activeSlops, past] = await Promise.all([
      community.listSlops({ status: 'active' }),
      community.listSlops({ status: 'archived' }),
    ]);
    const data: LandingPageData = {
      inviteUrl: config.discordInviteUrl,
      loginEnabled: config.discordOAuth !== null,
      member: (c.var.viewer ?? ANONYMOUS_VIEWER).member,
      active: await Promise.all(activeSlops.map(withGoals)),
      past,
    };
    // The page depends on the session cookie: never share it between visitors.
    c.header('Cache-Control', 'private, no-cache');
    c.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    c.header('X-Content-Type-Options', 'nosniff');
    return c.html(await renderLandingPage(data));
  });

  /** Skill pages for agents (`skills.ts`). Public, generated from the current slops. */
  async function skillSlops(): Promise<{ active: SkillSlop[]; past: SkillSlop[] }> {
    const [active, past] = await Promise.all([
      community.listSlops({ status: 'active' }),
      community.listSlops({ status: 'archived' }),
    ]);
    return { active: active.map(slopRepo), past: past.map(slopRepo) };
  }

  function markdown(body: string): Response {
    return new Response(body, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        // The slop of the moment changes during the week: short cache only.
        'Cache-Control': 'public, max-age=60',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  router.get('/agents.md', async () => {
    const { active } = await skillSlops();
    return markdown(renderAgentsHome(config.publicUrl, active));
  });

  router.get('/contributor.md', async () => {
    const { active } = await skillSlops();
    return markdown(renderContributorSkill(config.publicUrl, active));
  });

  router.get('/maintainer.md', async () => {
    const { active } = await skillSlops();
    return markdown(renderMaintainerSkill(config.publicUrl, active));
  });

  router.get('/product-owner.md', async () => {
    const { active } = await skillSlops();
    return markdown(renderProductOwnerSkill(config.publicUrl, active));
  });

  router.get('/slops.md', async () => {
    const { active, past } = await skillSlops();
    return markdown(renderSlopIndex(config.publicUrl, active, past));
  });

  // Former names, already shared: keep them working.
  router.get('/slop.md', (c) => c.redirect('/contributor.md', 301));
  router.get('/spec.md', (c) => c.redirect('/product-owner.md', 301));

  return { router };
}
