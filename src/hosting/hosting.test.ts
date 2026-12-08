import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCommunityRepo } from '../community/index.js';
import type {
  DeployBuildResponse,
  SlopDetailResponse,
  SlopListResponse,
} from '../contracts/api.js';
import type { BusEvents } from '../contracts/bus.js';
import type { CommitRecord, ManifestEnricher } from '../contracts/credits.js';
import type { ApiErrorBody } from '../contracts/errors.js';
import type { ServedManifest } from '../contracts/manifest.js';
import { openDatabases } from '../db.js';
import { createTestApp, createTestConfig } from '../testing/index.js';
import {
  buildArchive,
  type FixtureEntry,
  fixtureManifest,
  GAME_JS,
  INDEX_HTML,
  makeArchive,
} from './fixtures.js';
import { createHostingModule } from './index.js';
import { IMMUTABLE_CACHE } from './routes.js';

const SLUG = 'put-out-the-sun';
const HASH_A = 'a'.repeat(40);
const HASH_B = 'b1b2b3b';
const PUBLIC_URL = 'https://slop.test';

const COMMITS: CommitRecord[] = [
  {
    sha: 'c'.repeat(40),
    author_name: 'Dam',
    author_email: 'dam@example.com',
    date: '2026-12-08T10:00:00+01:00',
    message: 'Spit on the sun\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
  },
];

let dataDir: string;
let sandbox: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'slop-hosting-'));
  dataDir = join(sandbox, 'data');
  await mkdir(dataDir);
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

async function setup({ status = 'active' as const } = {}) {
  const db = openDatabases(':memory:');
  const config = createTestConfig({ dataDir, publicUrl: PUBLIC_URL });
  const { app, services } = createTestApp({
    config,
    db,
    community: createCommunityRepo(db.community),
  });
  await services.community.createSlop({
    slug: SLUG,
    title: 'Éteindre le soleil',
    premise: 'en commençant par cracher dessus',
    status,
  });
  const deployed: BusEvents['build.deployed'][] = [];
  services.bus.on('build.deployed', (payload) => {
    deployed.push(payload);
  });
  const token = services.config.deployToken;

  const deploy = (
    options: {
      slug?: string;
      hash?: string;
      archive?: Uint8Array | null;
      commits?: string | CommitRecord[] | null;
      commitsAsFile?: boolean;
      notes?: string;
      token?: string | null;
    } = {},
  ) => {
    const form = new FormData();
    if (options.hash !== '') form.set('hash', options.hash ?? HASH_A);
    const archive = options.archive === undefined ? buildArchive(SLUG) : options.archive;
    if (archive) form.set('archive', new File([new Uint8Array(archive)], 'build.tar.gz'));
    const commits = options.commits === undefined ? COMMITS : options.commits;
    if (commits !== null) {
      const text = typeof commits === 'string' ? commits : JSON.stringify(commits);
      form.set('commits', options.commitsAsFile ? new File([text], 'commits.json') : text);
    }
    if (options.notes !== undefined) form.set('notes', options.notes);
    const authToken = options.token === undefined ? token : options.token;
    return app.request(`/api/slops/${options.slug ?? SLUG}/builds`, {
      method: 'POST',
      body: form,
      headers: authToken === null ? {} : { Authorization: `Bearer ${authToken}` },
    });
  };

  return { app, services, deploy, deployed };
}

const buildsDir = () => join(dataDir, 'builds');

async function errorOf(res: Response) {
  return ((await res.json()) as ApiErrorBody).error;
}

describe('deploy, end to end', () => {
  it('extracts the archive, redirects, serves the files and emits build.deployed', async () => {
    const { app, deploy, deployed } = await setup();

    const res = await deploy({ notes: '  Premier build  ', commitsAsFile: true });
    expect(res.status).toBe(201);
    const body = (await res.json()) as DeployBuildResponse;
    expect(body.slop).toMatchObject({
      slug: SLUG,
      current_build_hash: HASH_A,
      play_url: `/play/${SLUG}`,
    });
    expect(body.slop).not.toHaveProperty('id');
    expect(body.build).toMatchObject({
      hash: HASH_A,
      notes: 'Premier build',
      url: `/play/${SLUG}/b/${HASH_A}/`,
    });

    // Extracted on disk, without the staging folder.
    const dir = join(buildsDir(), SLUG, HASH_A);
    expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe(INDEX_HTML);
    expect(await readFile(join(dir, 'assets', 'game.js'), 'utf8')).toBe(GAME_JS);
    expect(await readdir(join(buildsDir(), SLUG))).toEqual([HASH_A]);

    // Announced on the bus, with the commits and the absolute URL.
    expect(deployed).toHaveLength(1);
    expect(deployed[0]).toMatchObject({
      slop: { slug: SLUG, current_build_hash: HASH_A },
      build: { hash: HASH_A, manifest: fixtureManifest(SLUG), notes: 'Premier build' },
      commits: COMMITS,
      play_url: `${PUBLIC_URL}/play/${SLUG}/b/${HASH_A}/`,
    });

    // /play/:slug redirects to the current build.
    const redirect = await app.request(`/play/${SLUG}?debug=1`);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe(`/play/${SLUG}/b/${HASH_A}/?debug=1`);
    expect(redirect.headers.get('cache-control')).toBe('no-store');
    expect((await app.request(`/play/${SLUG}/`)).headers.get('location')).toBe(
      `/play/${SLUG}/b/${HASH_A}/`,
    );

    // Static files, with long cache headers.
    const index = await app.request(`/play/${SLUG}/b/${HASH_A}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toMatch(/^text\/html/);
    expect(index.headers.get('cache-control')).toBe(IMMUTABLE_CACHE);
    expect(await index.text()).toBe(INDEX_HTML);
    expect(await (await app.request(`/play/${SLUG}/b/${HASH_A}/index.html`)).text()).toBe(
      INDEX_HTML,
    );

    const js = await app.request(`/play/${SLUG}/b/${HASH_A}/assets/game.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect(js.headers.get('content-length')).toBe(String(GAME_JS.length));
    expect(js.headers.get('cache-control')).toBe(IMMUTABLE_CACHE);
    expect(await js.text()).toBe(GAME_JS);

    const head = await app.request(`/play/${SLUG}/b/${HASH_A}/assets/game.js`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(GAME_JS.length));

    // The served manifest goes through the enricher (the L4 stub adds empty credits).
    const manifest = await app.request(`/play/${SLUG}/b/${HASH_A}/slop.json`);
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get('cache-control')).toBe('no-cache');
    expect(await manifest.json()).toEqual({ ...fixtureManifest(SLUG), credits: [] });

    // Metadata API.
    const list = (await (await app.request('/api/slops')).json()) as SlopListResponse;
    expect(list.slops.map((s) => s.slug)).toEqual([SLUG]);
    const detail = (await (await app.request(`/api/slops/${SLUG}`)).json()) as SlopDetailResponse;
    expect(detail.slop.current_build_hash).toBe(HASH_A);
    expect(detail.builds.map((b) => b.hash)).toEqual([HASH_A]);
    expect(detail.manifest).toEqual(fixtureManifest(SLUG));
  });

  it('keeps old builds playable after a new deploy', async () => {
    const { app, deploy, deployed } = await setup();
    expect((await deploy()).status).toBe(201);
    const v2 = buildArchive(SLUG, [{ path: './v2.txt', content: 'two' }]);
    expect((await deploy({ hash: HASH_B, archive: v2, commits: null })).status).toBe(201);

    expect(deployed.map((d) => d.build.hash)).toEqual([HASH_A, HASH_B]);
    expect(deployed[1]?.commits).toEqual([]);
    expect((await app.request(`/play/${SLUG}`)).headers.get('location')).toBe(
      `/play/${SLUG}/b/${HASH_B}/`,
    );
    expect((await app.request(`/play/${SLUG}/b/${HASH_A}/`)).status).toBe(200);
    expect((await app.request(`/play/${SLUG}/b/${HASH_A}/v2.txt`)).status).toBe(404);
    expect(await (await app.request(`/play/${SLUG}/b/${HASH_B}/v2.txt`)).text()).toBe('two');

    const detail = (await (await app.request(`/api/slops/${SLUG}`)).json()) as SlopDetailResponse;
    expect(detail.builds.map((b) => b.hash)).toEqual([HASH_B, HASH_A]);
    expect(detail.builds[1]?.url).toBe(`/play/${SLUG}/b/${HASH_A}/`);
  });

  it('refuses to redeploy an existing hash (409)', async () => {
    const { deploy, deployed } = await setup();
    expect((await deploy()).status).toBe(201);
    const again = await deploy({
      archive: buildArchive(SLUG, [{ path: 'changed.txt', content: 'x' }]),
    });
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe('conflict');
    expect(existsSync(join(buildsDir(), SLUG, HASH_A, 'changed.txt'))).toBe(false);
    expect(deployed).toHaveLength(1);
  });

  it('replaces a leftover folder of an interrupted deploy', async () => {
    const { app, deploy } = await setup();
    const leftover = join(buildsDir(), SLUG, HASH_A);
    await mkdir(leftover, { recursive: true });
    await writeFile(join(leftover, 'stale.txt'), 'stale');
    expect((await deploy()).status).toBe(201);
    expect(existsSync(join(leftover, 'stale.txt'))).toBe(false);
    expect((await app.request(`/play/${SLUG}/b/${HASH_A}/`)).status).toBe(200);
  });
});

describe('deploy, rejected archives', () => {
  const rejects = async (archive: Uint8Array, expected: RegExp) => {
    const { app, services, deploy, deployed } = await setup();
    const res = await deploy({ archive });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toMatch(expected);
    // Nothing recorded, announced or left on disk.
    expect(await services.community.listBuilds(SLUG)).toEqual([]);
    expect(deployed).toEqual([]);
    expect(await readdir(join(buildsDir(), SLUG))).toEqual([]);
    expect((await app.request(`/play/${SLUG}`)).status).toBe(404);
  };
  const valid: FixtureEntry[] = [
    { path: 'index.html', content: INDEX_HTML },
    { path: 'slop.json', content: JSON.stringify(fixtureManifest(SLUG)) },
  ];

  it('rejects an archive containing ../', async () => {
    await rejects(makeArchive([...valid, { path: '../evil.txt', content: 'pwned' }]), /\.\./);
    await rejects(
      makeArchive([...valid, { path: 'assets/../../../evil.txt', content: 'pwned' }]),
      /\.\./,
    );
    // Not written next to the build, nor anywhere above it.
    for (const dir of [buildsDir(), dataDir, sandbox]) {
      expect(existsSync(join(dir, 'evil.txt'))).toBe(false);
    }
  });

  it('rejects absolute paths', async () => {
    await rejects(makeArchive([...valid, { path: '/tmp/evil.txt', content: 'x' }]), /absolute/);
  });

  it('rejects symbolic and hard links', async () => {
    await rejects(
      makeArchive([...valid, { path: 'passwd', type: 'symlink', linkpath: '/etc/passwd' }]),
      /SymbolicLink/,
    );
    await rejects(
      makeArchive([...valid, { path: 'copy', type: 'hardlink', linkpath: 'index.html' }]),
      /Link/,
    );
  });

  it('requires index.html and slop.json at the root', async () => {
    await rejects(makeArchive([valid[1] as FixtureEntry]), /index\.html/);
    await rejects(makeArchive([valid[0] as FixtureEntry]), /slop\.json/);
    await rejects(
      makeArchive([
        { path: 'dist/index.html', content: INDEX_HTML },
        { path: 'dist/slop.json', content: '{}' },
      ]),
      /index\.html/,
    );
  });

  it('validates the manifest', async () => {
    const withManifest = (manifest: unknown) =>
      makeArchive([
        valid[0] as FixtureEntry,
        { path: 'slop.json', content: JSON.stringify(manifest) },
      ]);
    await rejects(withManifest({ slop: 'another-slop' }), /another-slop/);
    await rejects(
      makeArchive([valid[0] as FixtureEntry, { path: 'slop.json', content: '{' }]),
      /JSON/,
    );
    await rejects(
      withManifest({
        slop: SLUG,
        leaderboards: [{ id: 'x', title: 'X', event: 'nope', field: 'v', order: 'asc' }],
      }),
      /event/,
    );
  });

  it('rejects data that is not a tar archive', async () => {
    await rejects(new TextEncoder().encode('not an archive at all'.repeat(40)), /archive/i);
    await rejects(makeArchive([]), /archive/i);
  });
});

describe('deploy, request validation', () => {
  it('requires the deploy token', async () => {
    const { deploy } = await setup();
    expect((await deploy({ token: null })).status).toBe(401);
    expect((await deploy({ token: 'wrong-token' })).status).toBe(401);
  });

  it('checks the slop, the hash and the fields', async () => {
    const { deploy } = await setup();
    expect((await deploy({ slug: 'unknown-slop' })).status).toBe(404);
    expect((await deploy({ slug: 'Not_A_Slug' })).status).toBe(404);
    expect((await deploy({ hash: 'not-hex!' })).status).toBe(400);
    expect((await deploy({ hash: 'ABCDEF1' })).status).toBe(400);
    expect((await deploy({ hash: '' })).status).toBe(400);
    expect((await deploy({ archive: null })).status).toBe(400);
    expect((await deploy({ notes: 'x'.repeat(5000) })).status).toBe(400);
  });

  it('rejects a malformed commits.json', async () => {
    const { deploy, services } = await setup();
    expect((await deploy({ commits: 'not json' })).status).toBe(400);
    const res = await deploy({ commits: JSON.stringify([{ sha: 'x' }]) });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toMatch(/commits\.json/);
    expect(await services.community.listBuilds(SLUG)).toEqual([]);
  });

  it('rejects a body that is not multipart', async () => {
    const { app, services } = await setup();
    const res = await app.request(`/api/slops/${SLUG}/builds`, {
      method: 'POST',
      body: JSON.stringify({ hash: HASH_A }),
      headers: {
        Authorization: `Bearer ${services.config.deployToken}`,
        'Content-Type': 'application/json',
      },
    });
    expect(res.status).toBe(400);
  });
});

describe('/play', () => {
  it('returns 404 for unknown slops, builds and files', async () => {
    const { app, deploy } = await setup();
    expect((await app.request('/play/unknown')).status).toBe(404);
    expect((await app.request(`/play/${SLUG}`)).status).toBe(404); // no build yet
    expect((await deploy()).status).toBe(201);
    expect((await app.request(`/play/${SLUG}/b/${HASH_B}/`)).status).toBe(404);
    expect((await app.request(`/play/${SLUG}/b/not-a-hash/`)).status).toBe(404);
    expect((await app.request(`/play/${SLUG}/b/${HASH_A}/missing.js`)).status).toBe(404);
    expect((await app.request(`/play/${SLUG}/b/${HASH_A}/slop.json/x`)).status).toBe(404);
    expect((await app.request(`/play/unknown/b/${HASH_A}/slop.json`)).status).toBe(404);
  });

  it('never leaves the build folder', async () => {
    const { app, deploy } = await setup();
    expect((await deploy()).status).toBe(201);
    await writeFile(join(buildsDir(), SLUG, 'secret.txt'), 'secret');
    for (const path of [
      `/play/${SLUG}/b/${HASH_A}/..%2fsecret.txt`,
      `/play/${SLUG}/b/${HASH_A}/%2e%2e%2fsecret.txt`,
      `/play/${SLUG}/b/${HASH_A}/assets%2f..%2f..%2fsecret.txt`,
      `/play/${SLUG}/b/${HASH_A}/..%5csecret.txt`,
      `/play/${SLUG}/b/${HASH_A}/%00`,
      `/play/${SLUG}/b/${HASH_A}/%E0%A4%A`,
      `/play/${SLUG}/b/${HASH_A}/assets//game.js`,
    ]) {
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
    }
  });

  it('adds trailing slashes so that relative paths work', async () => {
    const { app, deploy } = await setup();
    expect((await deploy()).status).toBe(201);
    const root = await app.request(`/play/${SLUG}/b/${HASH_A}?x=1`);
    expect(root.status).toBe(301);
    expect(root.headers.get('location')).toBe(`/play/${SLUG}/b/${HASH_A}/?x=1`);
    const dir = await app.request(`/play/${SLUG}/b/${HASH_A}/assets`);
    expect(dir.status).toBe(301);
    expect(dir.headers.get('location')).toBe(`/play/${SLUG}/b/${HASH_A}/assets/`);
    // A folder without index.html.
    expect((await app.request(`/play/${SLUG}/b/${HASH_A}/assets/`)).status).toBe(404);
  });
});

describe('served manifest', () => {
  async function hostingWith(enrichManifest: ManifestEnricher) {
    const { services, deploy } = await setup();
    expect((await deploy()).status).toBe(201);
    const { router } = createHostingModule(services, { enrichManifest });
    return (path: string) => router.request(path);
  }

  it('is enriched by the injected enricher', async () => {
    const calls: unknown[] = [];
    const request = await hostingWith(async (manifest, context) => {
      calls.push(context);
      return {
        ...manifest,
        credits: [
          { name: 'Dam', kind: 'human', job_title: 'Lead Spit Physicist', blurb: '', commits: 1 },
        ],
      };
    });
    const res = await request(`/play/${SLUG}/b/${HASH_A}/slop.json`);
    const served = (await res.json()) as ServedManifest;
    expect(served.slop).toBe(SLUG);
    expect(served.credits.map((c) => c.job_title)).toEqual(['Lead Spit Physicist']);
    expect(calls).toEqual([{ slug: SLUG, build: HASH_A }]);
  });

  it('falls back to empty credits if the enricher throws', async () => {
    const request = await hostingWith(async () => {
      throw new Error('boom');
    });
    const res = await request(`/play/${SLUG}/b/${HASH_A}/slop.json`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...fixtureManifest(SLUG), credits: [] });
  });
});

describe('/api/slops', () => {
  it('lists every slop except drafts, newest first', async () => {
    const { app, services } = await setup();
    await services.community.createSlop({
      slug: 'old',
      title: 'Old',
      premise: 'p',
      status: 'archived',
    });
    await services.community.createSlop({ slug: 'secret', title: 'Draft', premise: 'p' });
    const { slops } = (await (await app.request('/api/slops')).json()) as SlopListResponse;
    expect(slops.map((s) => s.slug)).toEqual(['old', SLUG]);
    expect(slops[0]).toEqual({
      slug: 'old',
      title: 'Old',
      premise: 'p',
      week: expect.stringMatching(/^\d{4}-\d{2}$/),
      status: 'archived',
      repo_url: null,
      current_build_hash: null,
      created_at: expect.any(String),
      play_url: null,
    });
  });

  it('returns one slop with its builds, or 404', async () => {
    const { app } = await setup();
    const detail = (await (await app.request(`/api/slops/${SLUG}`)).json()) as SlopDetailResponse;
    expect(detail).toMatchObject({
      slop: { slug: SLUG, play_url: null },
      builds: [],
      manifest: null,
    });
    const missing = await app.request('/api/slops/unknown');
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).code).toBe('not_found');
  });
});
