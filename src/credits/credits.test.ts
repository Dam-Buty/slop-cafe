import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreditsResponse } from '../contracts/api.js';
import type { Slop } from '../contracts/community.js';
import {
  type CommitRecord,
  type CreditEntry,
  FALLBACK_JOB_TITLE,
  type JobTitleSuggestion,
} from '../contracts/credits.js';
import type { AppEnv } from '../contracts/identity.js';
import type { Manifest, ServedManifest } from '../contracts/manifest.js';
import type { Services } from '../contracts/modules.js';
import { createTestApp, createTestServices } from '../testing/index.js';
import type { JobTitleGenerator, JobTitleRequest } from './deepseek.js';
import { createCreditsModule } from './index.js';

const SLUG = 'put-out-the-sun';
const PREMISE = 'éteindre le soleil en commençant par cracher dessus';
const MANIFEST: Manifest = { slop: SLUG };
const HASH = 'abc1234';

/** Commit dates relative to the slop's creation (which happens "now" in the in-memory repo). */
let t0: number;
const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();

function commit(sha: string, minutes: number, overrides: Partial<CommitRecord> = {}): CommitRecord {
  return {
    sha: sha.padEnd(40, '0'),
    author_name: 'Dam',
    author_email: 'dam@example.com',
    date: at(minutes),
    message: `Commit ${sha}`,
    ...overrides,
  };
}

/** A typical history: Dam with Claude as co-author, Alice alone, and one commit from before the slop. */
function history(): CommitRecord[] {
  return [
    commit('before', -60, { message: 'Initial template' }),
    commit('a1', 1, {
      message: 'Add the spit cannon\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
    }),
    commit('a2', 2, {
      author_name: 'Claude',
      author_email: 'noreply@anthropic.com',
      message: 'Write the pipes (asked by bob@example.com)',
    }),
    commit('a3', 3, { author_name: 'Alice', author_email: 'alice@example.com', message: 'Sun' }),
  ];
}

/** A doubled DeepSeek: records calls, fails for the names in `failFor`. */
class FakeGenerator implements JobTitleGenerator {
  calls: JobTitleRequest[] = [];
  failFor = new Set<string>();
  version = 1;

  async generate(request: JobTitleRequest): Promise<JobTitleSuggestion> {
    this.calls.push(request);
    if (this.failFor.has(request.name)) throw new Error('DeepSeek responded 503');
    return {
      job_title: `${request.kind === 'agent' ? 'Agent' : 'Chef'} ${request.name} v${this.version}`,
      blurb: `${request.messages.length} commits.`,
    };
  }

  names(): string[] {
    return this.calls.map((c) => c.name).sort();
  }
}

async function setup() {
  const services = createTestServices();
  const slop = await services.community.createSlop({
    slug: SLUG,
    title: 'Éteindre le soleil',
    premise: PREMISE,
    status: 'active',
  });
  t0 = Date.parse(slop.created_at) + 1000;
  const generator = new FakeGenerator();
  const credits = createCreditsModule(services, { generator });
  const app = new Hono<AppEnv>().route('/', credits.router);
  const deploy = (commits: CommitRecord[], target: Slop = slop) =>
    services.bus.emit('build.deployed', {
      slop: target,
      build: {
        slop_id: target.id,
        hash: HASH,
        deployed_at: at(10),
        manifest: MANIFEST,
        notes: null,
      },
      commits,
      play_url: `http://localhost/play/${target.slug}/b/${HASH}/`,
    });
  const getCredits = async (): Promise<CreditEntry[]> => {
    const res = await app.request(`/api/slops/${SLUG}/credits`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as CreditsResponse;
    expect(body.slop).toBe(SLUG);
    return body.credits;
  };
  return { services, slop, generator, credits, deploy, getCredits };
}

describe('credits', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it('is empty until a deploy has been processed', async () => {
    expect(await ctx.getCredits()).toEqual([]);
  });

  it('groups commits by contributor, credits co-authors and marks agents', async () => {
    await ctx.deploy(history());

    expect(await ctx.getCredits()).toEqual([
      {
        name: 'Claude',
        kind: 'agent',
        job_title: 'Agent Claude v1',
        blurb: '2 commits.',
        commits: 2,
      },
      { name: 'Alice', kind: 'human', job_title: 'Chef Alice v1', blurb: '1 commits.', commits: 1 },
      { name: 'Dam', kind: 'human', job_title: 'Chef Dam v1', blurb: '1 commits.', commits: 1 },
    ]);

    // One DeepSeek call per contributor, with the premise and their cleaned commit messages.
    expect(ctx.generator.names()).toEqual(['Alice', 'Claude', 'Dam']);
    const claude = ctx.generator.calls.find((c) => c.name === 'Claude');
    expect(claude).toEqual({
      slop: { title: 'Éteindre le soleil', premise: PREMISE },
      name: 'Claude',
      kind: 'agent',
      messages: ['Add the spit cannon', 'Write the pipes (asked by [e-mail])'],
    });
  });

  it('never exposes e-mail addresses', async () => {
    await ctx.deploy(history());
    const res = await ctx.credits.router.request(`/api/slops/${SLUG}/credits`);
    const text = await res.text();
    expect(text).not.toContain('@');
    const served = await ctx.credits.enrichManifest(MANIFEST, { slug: SLUG, build: HASH });
    expect(JSON.stringify(served)).not.toContain('@');
    // Nothing sent to DeepSeek holds one either.
    expect(JSON.stringify(ctx.generator.calls)).not.toContain('@');
  });

  it('only calls DeepSeek again for contributors whose commits changed', async () => {
    await ctx.deploy(history());
    ctx.generator.calls = [];
    ctx.generator.version = 2;

    // Same commits: everything comes from the cache.
    await ctx.deploy(history());
    expect(ctx.generator.calls).toEqual([]);

    // A new commit by Alice only.
    await ctx.deploy([
      ...history(),
      commit('a4', 4, { author_email: 'ALICE@example.com', author_name: 'Alice' }),
    ]);
    expect(ctx.generator.names()).toEqual(['Alice']);
    const credits = await ctx.getCredits();
    expect(credits.find((c) => c.name === 'Alice')).toMatchObject({
      job_title: 'Chef Alice v2',
      commits: 2,
    });
    expect(credits.find((c) => c.name === 'Dam')?.job_title).toBe('Chef Dam v1');
  });

  it('accumulates commits across deploys (a partial commits.json does not shrink the credits)', async () => {
    await ctx.deploy(history());
    ctx.generator.calls = [];

    await ctx.deploy([]);
    await ctx.deploy([commit('a5', 5)]); // e.g. a CI with a shallow clone
    expect(ctx.generator.names()).toEqual(['Dam']);
    const credits = await ctx.getCredits();
    expect(credits.map((c) => [c.name, c.commits])).toEqual([
      ['Claude', 2],
      ['Dam', 2],
      ['Alice', 1],
    ]);
  });

  it('falls back to the generic title on failure, and retries at the next deploy', async () => {
    ctx.generator.failFor.add('Alice');
    await ctx.deploy(history());
    expect((await ctx.getCredits()).find((c) => c.name === 'Alice')).toEqual({
      name: 'Alice',
      kind: 'human',
      job_title: FALLBACK_JOB_TITLE,
      blurb: '',
      commits: 1,
    });

    ctx.generator.failFor.clear();
    ctx.generator.calls = [];
    await ctx.deploy(history());
    expect(ctx.generator.names()).toEqual(['Alice']);
    expect((await ctx.getCredits()).find((c) => c.name === 'Alice')?.job_title).toBe(
      'Chef Alice v1',
    );
  });

  it('keeps the previous title when a regeneration fails', async () => {
    await ctx.deploy(history());
    ctx.generator.failFor.add('Dam');
    await ctx.deploy([...history(), commit('a6', 6)]);
    expect((await ctx.getCredits()).find((c) => c.name === 'Dam')).toMatchObject({
      job_title: 'Chef Dam v1',
      commits: 2,
    });

    // Still retried at the next deploy, since the cached fingerprint is outdated.
    ctx.generator.failFor.clear();
    ctx.generator.calls = [];
    ctx.generator.version = 3;
    await ctx.deploy([]);
    expect(ctx.generator.names()).toEqual(['Dam']);
    expect((await ctx.getCredits()).find((c) => c.name === 'Dam')?.job_title).toBe('Chef Dam v3');
  });

  it('does not call DeepSeek twice when two deploys overlap', async () => {
    await Promise.all([ctx.deploy(history()), ctx.deploy(history())]);
    expect(ctx.generator.calls).toHaveLength(3);
  });

  it('keeps the credits of each slop apart', async () => {
    const other = await ctx.services.community.createSlop({
      slug: 'other',
      title: 'Autre',
      premise: 'Autre chose',
    });
    await ctx.deploy(history());
    await ctx.deploy(
      [commit('b1', 1, { author_name: 'Zoé', author_email: 'zoe@example.com' })],
      other,
    );
    expect((await ctx.getCredits()).map((c) => c.name)).toEqual(['Claude', 'Alice', 'Dam']);
    const served = await ctx.credits.enrichManifest(
      { slop: 'other' },
      { slug: 'other', build: HASH },
    );
    expect(served.credits.map((c) => c.name)).toEqual(['Zoé']);
  });

  it('enriches the served manifest, and never throws', async () => {
    await ctx.deploy(history());
    const manifest: Manifest = { slop: SLUG, leaderboards: [] };
    const served = await ctx.credits.enrichManifest(manifest, { slug: SLUG, build: HASH });
    expect(served).toEqual({ ...manifest, credits: await ctx.getCredits() });

    expect(await ctx.credits.enrichManifest(manifest, { slug: 'unknown', build: HASH })).toEqual({
      ...manifest,
      credits: [],
    });

    vi.spyOn(ctx.services.community, 'getSlop').mockRejectedValue(new Error('db down'));
    expect(await ctx.credits.enrichManifest(manifest, { slug: SLUG, build: HASH })).toEqual({
      ...manifest,
      credits: [],
    });
  });
});

describe('credits in the app', () => {
  async function setupApp(overrides: Partial<Services> = {}) {
    const { app, services } = createTestApp(overrides);
    const slop = await services.community.createSlop({
      slug: SLUG,
      title: 'Éteindre le soleil',
      premise: PREMISE,
      status: 'active',
    });
    t0 = Date.parse(slop.created_at) + 1000;
    await services.community.addBuild(SLUG, { hash: HASH, manifest: MANIFEST });
    const current = await services.community.setCurrentBuild(SLUG, HASH);
    const build = await services.community.getBuild(SLUG, HASH);
    await services.bus.emit('build.deployed', {
      slop: current,
      build: build as NonNullable<typeof build>,
      commits: history(),
      play_url: `http://localhost/play/${SLUG}/b/${HASH}/`,
    });
    return app;
  }

  it('without a DeepSeek key, credits everyone as Contributeur·ice and serves them in slop.json', async () => {
    const app = await setupApp();

    const res = await app.request(`/api/slops/${SLUG}/credits`);
    expect(res.status).toBe(200);
    const { credits } = (await res.json()) as CreditsResponse;
    // Most commits first, then by name.
    expect(credits).toEqual([
      { name: 'Claude', kind: 'agent', job_title: FALLBACK_JOB_TITLE, blurb: '', commits: 2 },
      { name: 'Alice', kind: 'human', job_title: FALLBACK_JOB_TITLE, blurb: '', commits: 1 },
      { name: 'Dam', kind: 'human', job_title: FALLBACK_JOB_TITLE, blurb: '', commits: 1 },
    ]);

    const manifest = await app.request(`/play/${SLUG}/b/${HASH}/slop.json`);
    expect(manifest.status).toBe(200);
    expect(((await manifest.json()) as ServedManifest).credits).toEqual(credits);
  });

  it('answers 404 for an unknown slop', async () => {
    const app = await setupApp();
    const res = await app.request('/api/slops/nope/credits');
    expect(res.status).toBe(404);
  });

  it('falls back when DeepSeek is configured but unreachable', async () => {
    const services = createTestServices();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('fetch failed'));
    const app = await setupApp({
      config: { ...services.config, deepseek: { apiKey: 'sk-test', model: 'deepseek-flash' } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const { credits } = (await (
      await app.request(`/api/slops/${SLUG}/credits`)
    ).json()) as CreditsResponse;
    expect(credits.every((c) => c.job_title === FALLBACK_JOB_TITLE)).toBe(true);
  });
});
