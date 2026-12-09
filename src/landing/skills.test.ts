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

describe('GET /slop.md', () => {
  it('serves Markdown with a skill frontmatter', async () => {
    const { res, body } = await get('/slop.md');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(body).toMatch(/^---\nname: slop-cafe\ndescription: .+\n---\n/);
  });

  it('points to the newest active slop, its repo and the claim procedure', async () => {
    await addSlop({ ...SPOON, build: 'abc1234' });
    await addSlop({ slug: 'old-one', title: 'Vieux', premise: 'p', status: 'archived' });
    const { body } = await get('/slop.md');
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

  it('says when nothing is active and sends to the index', async () => {
    const { body } = await get('/slop.md');
    expect(body).toContain("Aucun slop n'est actif");
    expect(body).toContain(`${PUBLIC_URL}/slops.md`);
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
    expect(body).not.toContain('secret-draft');
  });
});

describe('GET /spec.md', () => {
  it('documents the agent API calls and issue dependencies for the active slop', async () => {
    await addSlop(SPOON);
    const { body } = await get('/spec.md');
    expect(body).toMatch(/^---\nname: slop-cafe-spec\n/);
    expect(body).toContain(`${PUBLIC_URL}/api/slops/empty-a-black-hole/discussions?since=`);
    expect(body).toContain(`${PUBLIC_URL}/api/slops/empty-a-black-hole/polls`);
    expect(body).toContain('gh issue create -R Slop-Cafe/empty-a-black-hole');
    expect(body).toContain('--blocked-by');
    // The token itself is never in the page, only its name.
    expect(body).toContain('$AGENT_TOKEN');
  });
});
