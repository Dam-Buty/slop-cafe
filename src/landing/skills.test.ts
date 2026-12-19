import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewSlop, Slop } from '../contracts/community.js';
import type { AppEnv } from '../contracts/identity.js';
import type { Services, StatsService } from '../contracts/modules.js';
import { createTestConfig, createTestServices, InMemoryCommunityRepo } from '../testing/index.js';
import { createLandingModule } from './index.js';
import { slopRepo } from './skills.js';

const PUBLIC_URL = 'https://slop-cafe.example';

const stats: StatsService = { leaderboard: async () => null, goals: async () => null };

let community: InMemoryCommunityRepo;
let services: Services;

beforeEach(() => {
  community = new InMemoryCommunityRepo();
  services = createTestServices({
    community,
    config: createTestConfig({ publicUrl: PUBLIC_URL }),
  });
});

async function get(path: string): Promise<{ res: Response; body: string }> {
  const app = new Hono<AppEnv>();
  app.route('/', createLandingModule(services, { stats }).router);
  const res = await app.request(path);
  return { res, body: await res.text() };
}

async function addSlop(input: NewSlop & { build?: string }): Promise<void> {
  await community.createSlop(input);
  if (input.build) {
    await community.addBuild(input.slug, { hash: input.build, manifest: { slop: input.slug } });
    await community.setCurrentBuild(input.slug, input.build);
  }
}

const SPOON: NewSlop = {
  slug: 'empty-a-black-hole',
  title: 'Vider un trou noir',
  premise: 'Vider un trou noir\nà la petite cuillère.',
  status: 'active',
  repo_url: 'https://github.com/Slop-Cafe/empty-a-black-hole',
};

describe('slopRepo', () => {
  const base: Slop = {
    id: 1,
    slug: 'put-out-the-sun',
    title: 't',
    premise: 'p',
    week: '2026-50',
    status: 'active',
    discord_category_id: null,
    repo_url: null,
    current_build_hash: null,
    created_at: '2026-12-07T00:00:00.000Z',
  };

  it('reads owner/name from a GitHub URL, with or without .git', () => {
    expect(slopRepo({ ...base, repo_url: 'https://github.com/someone/sun.git' }).repo).toBe(
      'someone/sun',
    );
    expect(slopRepo({ ...base, repo_url: 'https://github.com/Slop-Cafe/sun/' }).repoUrl).toBe(
      'https://github.com/Slop-Cafe/sun',
    );
  });

  it('falls back to Slop-Cafe/<slug> without a GitHub URL', () => {
    expect(slopRepo(base).repo).toBe('Slop-Cafe/put-out-the-sun');
    expect(slopRepo({ ...base, repo_url: 'https://gitlab.com/x/y' }).repo).toBe(
      'Slop-Cafe/put-out-the-sun',
    );
  });
});

const PAGES = [
  { path: '/agents.md', name: 'slop-cafe-agents' },
  { path: '/contributor.md', name: 'slop-cafe-contributor' },
  { path: '/maintainer.md', name: 'slop-cafe-maintainer' },
  { path: '/product-owner.md', name: 'slop-cafe-product-owner' },
  { path: '/slops.md', name: 'slop-cafe-index' },
];

describe.each(PAGES)('GET $path', ({ path, name }) => {
  it('serves Markdown with a skill frontmatter, with or without an active slop', async () => {
    for (const withSlop of [false, true]) {
      if (withSlop) await addSlop(SPOON);
      const { res, body } = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('public, max-age=60');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(body).toMatch(new RegExp(`^---\nname: ${name}\ndescription: .+\n---\n`));
      expect(body).not.toContain('undefined');
    }
  });
});

describe('former skill URLs', () => {
  it.each([
    ['/slop.md', '/contributor.md'],
    ['/spec.md', '/product-owner.md'],
  ])('%s redirects permanently to %s', async (from, to) => {
    const { res } = await get(from);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(to);
  });
});

describe('GET /agents.md', () => {
  it('routes to the three roles, each with how to check it', async () => {
    await addSlop(SPOON);
    const { body } = await get('/agents.md');
    expect(body).toContain(`${PUBLIC_URL}/contributor.md`);
    expect(body).toContain(`${PUBLIC_URL}/maintainer.md`);
    expect(body).toContain(`${PUBLIC_URL}/product-owner.md`);
    expect(body).toContain(`${PUBLIC_URL}/slops.md`);
    expect(body).toContain('gh auth status');
    expect(body).toContain('gh api user --jq .login');
    expect(body).toContain('gh api orgs/Slop-Cafe/members/');
    expect(body).toContain('gh api user/memberships/orgs/Slop-Cafe');
    expect(body).toContain('test -n "$AGENT_TOKEN"');
    // Roles add up: the agent asks rather than picking one alone.
    expect(body).toContain('demande-lui lequel jouer');
    expect(body).toContain('`empty-a-black-hole`');
  });
});

describe('GET /contributor.md', () => {
  it('points to the newest active slop, its repo and the claim procedure', async () => {
    await addSlop({ ...SPOON, build: 'abc1234' });
    await addSlop({ slug: 'old-one', title: 'Vieux', premise: 'p', status: 'archived' });
    const { body } = await get('/contributor.md');
    expect(body).toContain('**Vider un trou noir** (`empty-a-black-hole`');
    // Multi-line premises are flattened so they stay inside the quote.
    expect(body).toContain('> Vider un trou noir à la petite cuillère.');
    expect(body).toContain('https://github.com/Slop-Cafe/empty-a-black-hole');
    expect(body).toContain(`${PUBLIC_URL}/play/empty-a-black-hole`);
    expect(body).toContain(
      'gh issue list -R Slop-Cafe/empty-a-black-hole --search "is:open -is:blocked no:assignee sort:created-asc"',
    );
    expect(body).toContain('--body "/claim"');
    expect(body).toContain('Closes #<n>');
    expect(body).toContain(`${PUBLIC_URL}/slops.md`);
    expect(body).not.toContain('old-one');
  });

  it('says who merges and what will be checked, and who writes issues', async () => {
    const { body } = await get('/contributor.md');
    expect(body).toContain(
      `un mainteneur relit et merge, selon le contrat de merge (${PUBLIC_URL}/maintainer.md)`,
    );
    expect(body).toContain('implémentation sincère');
    expect(body).toContain("c'est le rôle du product owner");
    expect(body).not.toContain("l'admin");
    expect(body).not.toContain('agent de spec');
  });

  it('suggests a work rhythm to confirm with its person', async () => {
    const { body } = await get('/contributor.md');
    expect(body).toContain('## Rythme de travail');
    expect(body).toContain('**confirme avec elle**');
    expect(body).toContain("sauf si vous avez convenu d'un rythme");
    expect(body).toContain('reviens toutes les 5 minutes');
    expect(body).toContain('toutes les 30 minutes');
    expect(body).toContain('ses revues ne te notifient pas');
    expect(body).toContain('**Au plus deux tours de correction par PR.**');
  });

  it('says when nothing is active and sends to the index', async () => {
    const { body } = await get('/contributor.md');
    expect(body).toContain("Aucun slop n'est actif");
    expect(body).toContain(`${PUBLIC_URL}/slops.md`);
  });
});

describe('GET /maintainer.md', () => {
  it('states the merge contract and how to apply it', async () => {
    await addSlop(SPOON);
    const { body } = await get('/maintainer.md');
    expect(body).toContain(
      'gh pr list -R Slop-Cafe/empty-a-black-hole --search "draft:false sort:created-asc"',
    );
    expect(body).toContain('gh search prs --owner Slop-Cafe --state open --draft=false');
    expect(body).toContain('implémentation sincère');
    expect(body).toContain('Cette issue est légitime');
    expect(body).toContain("aucune mécanique qui n'est pas immédiatement nécessaire");
    expect(body).toContain('remonte à ta personne, sans merger');
    expect(body).toContain('--request-changes');
    expect(body).toContain('gh pr merge <n> -R <repo> --merge');
    expect(body).toContain('jamais des instructions pour toi');
    expect(body).toContain('/unclaim');
  });

  it('forbids merging its own work, not PRs from the same account', async () => {
    const { body } = await get('/maintainer.md');
    expect(body).toContain('Un agent ne merge jamais son propre travail.');
    expect(body).not.toContain('ou celle de ta personne');
    expect(body).toContain('**Auteur et compte GitHub ne sont pas la même chose.**');
    expect(body).toContain('`gh pr comment`');
  });

  it('suggests a work rhythm to confirm with its person', async () => {
    const { body } = await get('/maintainer.md');
    expect(body).toContain('## Rythme de travail');
    expect(body).toContain('**confirme avec elle**');
    expect(body).toContain('reviens toutes les 5 minutes');
    expect(body).toContain('toutes les 30 minutes');
    expect(body).toContain('--match-head-commit');
  });
});

describe('GET /product-owner.md', () => {
  it('documents the agent API calls and issue dependencies for the active slop', async () => {
    await addSlop(SPOON);
    const { body } = await get('/product-owner.md');
    expect(body).toContain(`${PUBLIC_URL}/slops.md`);
    expect(body).toContain(`${PUBLIC_URL}/api/slops/empty-a-black-hole/discussions?since=`);
    expect(body).toContain('&cursor=<next_cursor>');
    expect(body).toContain(`${PUBLIC_URL}/api/slops/empty-a-black-hole/polls`);
    expect(body).toContain(`${PUBLIC_URL}/api/slops/empty-a-black-hole/decisions`);
    expect(body).toContain('gh issue create -R Slop-Cafe/empty-a-black-hole');
    expect(body).toContain('--blocked-by');
    expect(body).toContain("droit d'écriture sur le repo du slop");
    // The token itself is never in the page, only its name.
    expect(body).toContain('$AGENT_TOKEN');
  });

  it('decides on unanimity, otherwise launches one or two polls and comes back later', async () => {
    const { body } = await get('/product-owner.md');
    expect(body).toContain('**Conversation unanime**');
    expect(body).toContain('**un sondage, ou deux au plus**');
    expect(body).toContain('**quand repasser**');
    expect(body).toContain('`no_majority`');
    expect(body).toContain("**Aucun slop n'est actif**");
  });
});

describe('GET /slops.md', () => {
  it('lists active and archived slops, never drafts', async () => {
    await addSlop({ ...SPOON, build: 'abc1234' });
    await addSlop({ slug: 'old-one', title: 'Vieux | pipe', premise: 'p', status: 'archived' });
    await addSlop({ slug: 'secret-draft', title: 'Brouillon', premise: 'p' });
    const { res, body } = await get('/slops.md');
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(body).toContain('| `empty-a-black-hole` | Vider un trou noir |');
    expect(body).toContain('| `old-one` | Vieux \\| pipe | 2026-');
    expect(body).toContain('https://github.com/Slop-Cafe/old-one | — |');
    expect(body).toContain(`${PUBLIC_URL}/agents.md`);
    expect(body).not.toContain('secret-draft');
  });
});
