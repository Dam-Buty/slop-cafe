/**
 * HTTP routes of the hosting module:
 * - `POST /api/slops/:slug/builds`: deploy a build (Bearer `DEPLOY_TOKEN`), sent by the game's CI;
 * - `GET /play/:slug`: redirect to the current build;
 * - `GET /play/:slug/b/:hash/*`: the build's static files, immutable;
 * - `GET /play/:slug/b/:hash/slop.json`: the manifest, enriched (credits);
 * - `GET /api/slops`, `GET /api/slops/:slug`.
 * @module
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { getMimeType } from 'hono/utils/mime';
import type {
  DeployBuildResponse,
  SlopDetailResponse,
  SlopListResponse,
} from '../contracts/api.js';
import { BUILD_HASH_PATTERN, type CommunityRepo, SLUG_PATTERN } from '../contracts/community.js';
import type { ManifestEnricher } from '../contracts/credits.js';
import {
  NotFoundError,
  PayloadTooLargeError,
  UnauthorizedError,
  ValidationError,
} from '../contracts/errors.js';
import type { AppEnv } from '../contracts/identity.js';
import type { Logger } from '../contracts/logger.js';
import type { ServedManifest } from '../contracts/manifest.js';
import type { AppRouter } from '../contracts/modules.js';
import { type BuildDeployer, buildDir } from './deploy.js';
import { parseCommits } from './manifest.js';
import { buildPath, toPublicBuild, toPublicSlop } from './public.js';

/** Maximum size of a deploy request (archive + commits + notes). */
export const MAX_DEPLOY_BYTES = 64 * 1024 * 1024;

/** Maximum length of the release notes (a Discord message holds 2000 characters). */
export const MAX_NOTES_LENGTH = 1500;

/** Build files never change: browsers and proxies may keep them forever. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export interface HostingRoutesDeps {
  community: CommunityRepo;
  deployer: BuildDeployer;
  enrichManifest: ManifestEnricher;
  logger: Logger;
  /** `DEPLOY_TOKEN`. */
  deployToken: string;
  /** `data/builds`. */
  buildsDir: string;
}

export function createHostingRouter(deps: HostingRoutesDeps): AppRouter {
  const { community, deployer, enrichManifest, logger, buildsDir } = deps;
  const router = new Hono<AppEnv>();

  // -------------------------------------------------------------------------
  // Slops
  // -------------------------------------------------------------------------

  router.get('/api/slops', async (c) => {
    const slops = await community.listSlops({ status: ['active', 'archived'] });
    return c.json<SlopListResponse>({ slops: slops.map(toPublicSlop) });
  });

  router.get('/api/slops/:slug', async (c) => {
    const slug = c.req.param('slug');
    const slop = await community.getSlop(slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    const builds = await community.listBuilds(slug);
    const current = builds.find((build) => build.hash === slop.current_build_hash) ?? null;
    return c.json<SlopDetailResponse>({
      slop: toPublicSlop(slop),
      builds: builds.map((build) => toPublicBuild(slug, build)),
      manifest: current?.manifest ?? null,
    });
  });

  // -------------------------------------------------------------------------
  // Deploy
  // -------------------------------------------------------------------------

  router.post(
    '/api/slops/:slug/builds',
    requireToken(deps.deployToken),
    bodyLimit({
      maxSize: MAX_DEPLOY_BYTES,
      onError: () => {
        throw new PayloadTooLargeError(`Deploy request larger than ${MAX_DEPLOY_BYTES} bytes`);
      },
    }),
    async (c) => {
      let form: Record<string, string | File>;
      try {
        form = await c.req.parseBody();
      } catch {
        throw new ValidationError('Body must be multipart/form-data');
      }
      const { hash, archive, commits, notes } = form;
      if (typeof hash !== 'string') throw new ValidationError('Missing "hash" field');
      if (!(archive instanceof File)) {
        throw new ValidationError('Missing "archive" file (the .tar.gz of the build)');
      }
      const notesText = notes instanceof File ? await notes.text() : (notes ?? '').trim();
      if (notesText.length > MAX_NOTES_LENGTH) {
        throw new ValidationError(`notes must be at most ${MAX_NOTES_LENGTH} characters`);
      }
      const commitsText = commits instanceof File ? await commits.text() : commits;

      const result = await deployer.deploy({
        slug: c.req.param('slug'),
        hash: hash.trim(),
        archive: new Uint8Array(await archive.arrayBuffer()),
        commits: commitsText?.trim() ? parseCommits(commitsText) : [],
        notes: notesText || null,
      });
      return c.json<DeployBuildResponse>(
        {
          slop: toPublicSlop(result.slop),
          build: toPublicBuild(result.slop.slug, result.build),
        },
        201,
      );
    },
  );

  // -------------------------------------------------------------------------
  // Play
  // -------------------------------------------------------------------------

  const redirectToCurrent = async (c: Context<AppEnv>) => {
    const slug = c.req.param('slug') as string;
    const slop = SLUG_PATTERN.test(slug) ? await community.getSlop(slug) : null;
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    if (!slop.current_build_hash) throw new NotFoundError(`Slop "${slug}" has no build yet`);
    c.header('Cache-Control', 'no-store');
    return c.redirect(`${buildPath(slug, slop.current_build_hash)}${search(c)}`, 302);
  };
  router.get('/play/:slug', redirectToCurrent);
  router.get('/play/:slug/', redirectToCurrent);

  router.get('/play/:slug/b/:hash/slop.json', async (c) => {
    const { slug, hash } = c.req.param();
    const build = await findBuild(community, slug, hash);
    let served: ServedManifest;
    try {
      served = await enrichManifest(build.manifest, { slug, build: hash });
    } catch (error) {
      // The enricher must not throw; if it does, games still get their manifest.
      logger.warn('Manifest enrichment failed, serving without credits', { slug, hash, error });
      served = { ...build.manifest, credits: [] };
    }
    // Credits change after each deploy: the enriched manifest is revalidated, unlike other files.
    c.header('Cache-Control', 'no-cache');
    return c.json(served);
  });

  // Relative paths in a build only work under a trailing slash.
  router.get('/play/:slug/b/:hash', async (c) => {
    const { slug, hash } = c.req.param();
    await findBuild(community, slug, hash);
    return c.redirect(`${buildPath(slug, hash)}${search(c)}`, 301);
  });

  router.get('/play/:slug/b/:hash/*', async (c) => {
    const { slug, hash } = c.req.param();
    await findBuild(community, slug, hash);
    const notFound = () => new NotFoundError(`File not found in build "${hash}"`);

    const pathname = new URL(c.req.url).pathname;
    const prefix = buildPath(slug, hash);
    if (!pathname.startsWith(prefix)) throw notFound();
    const segments = decodeSegments(pathname.slice(prefix.length));
    if (!segments) throw notFound();
    if (segments.length === 0) segments.push('index.html');

    const root = buildDir(buildsDir, slug, hash);
    const file = join(root, ...segments);
    if (!file.startsWith(root + sep)) throw notFound();
    const stats = await stat(file).catch(() => null);
    if (stats?.isDirectory()) return c.redirect(`${pathname}/${search(c)}`, 301);
    if (!stats?.isFile()) throw notFound();

    const headers = {
      'Content-Type': getMimeType(file) ?? 'application/octet-stream',
      'Content-Length': String(stats.size),
      'Cache-Control': IMMUTABLE_CACHE,
      'X-Content-Type-Options': 'nosniff',
    };
    if (c.req.method === 'HEAD') return c.body(null, 200, headers);
    const body = Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>;
    return c.body(body, 200, headers);
  });

  return router;
}

/** The recorded build, or a {@link NotFoundError}. Builds that were never recorded are never served. */
async function findBuild(community: CommunityRepo, slug: string, hash: string) {
  const build =
    SLUG_PATTERN.test(slug) && BUILD_HASH_PATTERN.test(hash)
      ? await community.getBuild(slug, hash)
      : null;
  if (!build) throw new NotFoundError(`Build "${hash}" not found for "${slug}"`);
  return build;
}

/**
 * Decodes the path inside a build into safe segments: `a/b.js` → `['a', 'b.js']`, `''` → `[]`,
 * `assets/` → `['assets', 'index.html']`. Null for anything that could leave the build folder or
 * is malformed (`..`, encoded slashes, empty segments…).
 */
export function decodeSegments(rest: string): string[] | null {
  if (rest === '') return [];
  const raw = rest.split('/');
  if (raw.at(-1) === '') raw[raw.length - 1] = 'index.html';
  const segments: string[] = [];
  for (const part of raw) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (segment === '' || segment === '.' || segment === '..' || /[/\\\0]/.test(segment)) {
      return null;
    }
    segments.push(segment);
  }
  return segments;
}

/** The query string of the request, with its `?`, or an empty string. */
function search(c: Context<AppEnv>): string {
  return new URL(c.req.url).search;
}

/** Rejects the request with 401 unless it carries `Authorization: Bearer <token>`. */
function requireToken(token: string) {
  const expected = digest(token);
  return createMiddleware<AppEnv>(async (c, next) => {
    const match = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '');
    if (!match || !timingSafeEqual(digest(match[1] as string), expected)) {
      throw new UnauthorizedError('A valid DEPLOY_TOKEN bearer token is required');
    }
    await next();
  });
}

/** SHA-256, so that tokens of different lengths can be compared in constant time. */
function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
