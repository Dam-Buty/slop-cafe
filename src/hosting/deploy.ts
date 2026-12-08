/**
 * Build deployment: validates the request, extracts the archive into
 * `data/builds/:slug/:hash/`, records the build, makes it current and announces it on the bus.
 * @module
 */

import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Bus } from '../contracts/bus.js';
import {
  BUILD_HASH_PATTERN,
  type Build,
  type CommunityRepo,
  SLUG_PATTERN,
  type Slop,
} from '../contracts/community.js';
import type { CommitRecord } from '../contracts/credits.js';
import { ConflictError, NotFoundError, ValidationError } from '../contracts/errors.js';
import type { Logger } from '../contracts/logger.js';
import { MANIFEST_FILENAME } from '../contracts/manifest.js';
import { type ArchiveLimits, DEFAULT_ARCHIVE_LIMITS, extractArchive } from './archive.js';
import { parseManifest } from './manifest.js';
import { buildPath } from './public.js';

/** Files every build must have at its root. */
export const REQUIRED_BUILD_FILES = ['index.html', MANIFEST_FILENAME] as const;

/** Prefix of the temporary extraction folders, next to the builds of a slop. */
const STAGING_PREFIX = '.staging-';

export interface DeployRequest {
  slug: string;
  hash: string;
  /** The `.tar.gz` archive. */
  archive: Uint8Array;
  commits: CommitRecord[];
  notes: string | null;
}

export interface DeployResult {
  slop: Slop;
  build: Build;
}

export interface DeployerDeps {
  community: CommunityRepo;
  bus: Bus;
  logger: Logger;
  /** `data/builds`. */
  buildsDir: string;
  /** `PUBLIC_URL`, without trailing slash. */
  publicUrl: string;
  archiveLimits?: ArchiveLimits;
}

/** Folder of one build on disk. Both parts must have been validated against their patterns. */
export function buildDir(buildsDir: string, slug: string, hash: string): string {
  return join(buildsDir, slug, hash);
}

export class BuildDeployer {
  /** Deploys run one at a time, so that two deploys of the same hash cannot race on the folder. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: DeployerDeps) {}

  async deploy(request: DeployRequest): Promise<DeployResult> {
    const { community, logger, buildsDir } = this.deps;
    const { slug, hash, commits, notes } = request;

    if (!SLUG_PATTERN.test(slug)) throw new NotFoundError(`Slop "${slug}" not found`);
    if (!BUILD_HASH_PATTERN.test(hash)) {
      throw new ValidationError('hash must be 7 to 64 lowercase hexadecimal characters');
    }
    if (!(await community.getSlop(slug))) throw new NotFoundError(`Slop "${slug}" not found`);
    if (await community.getBuild(slug, hash)) throw conflict(slug, hash);

    const slopDir = join(buildsDir, slug);
    await mkdir(slopDir, { recursive: true });
    const staging = await mkdtemp(join(slopDir, STAGING_PREFIX));
    let result: DeployResult;
    try {
      const files = await extractArchive(
        request.archive,
        staging,
        this.deps.archiveLimits ?? DEFAULT_ARCHIVE_LIMITS,
      );
      for (const required of REQUIRED_BUILD_FILES) {
        if (!files.includes(required)) {
          throw new ValidationError(`The archive must contain ${required} at its root`);
        }
      }
      const manifest = parseManifest(
        await readFile(join(staging, MANIFEST_FILENAME), 'utf8'),
        slug,
      );

      result = await this.serialize(async () => {
        if (await community.getBuild(slug, hash)) throw conflict(slug, hash);
        const target = buildDir(buildsDir, slug, hash);
        // A folder without a recorded build is a leftover of an interrupted deploy.
        await rm(target, { recursive: true, force: true });
        await rename(staging, target);
        try {
          const build = await community.addBuild(slug, { hash, manifest, notes });
          const slop = await community.setCurrentBuild(slug, hash);
          return { slop, build };
        } catch (error) {
          await rm(target, { recursive: true, force: true });
          throw error;
        }
      });
      logger.info('Build deployed', { slug, hash, files: files.length, commits: commits.length });
    } finally {
      // No-op once the folder has been moved into place.
      await rm(staging, { recursive: true, force: true });
    }

    // Side effects (Discord announcement, credits) stay off the request path: not awaited.
    void this.deps.bus.emit('build.deployed', {
      slop: result.slop,
      build: result.build,
      commits,
      play_url: `${this.deps.publicUrl}${buildPath(slug, hash)}`,
    });
    return result;
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function conflict(slug: string, hash: string): ConflictError {
  return new ConflictError(
    `Build "${hash}" is already deployed for "${slug}": build URLs are immutable, deploy a new hash`,
  );
}
