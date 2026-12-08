/**
 * Public shapes of slops and builds (no internal ids, no Discord ids), and their URLs.
 * @module
 */

import type { PublicBuild, PublicSlop } from '../contracts/api.js';
import type { Build, Slop } from '../contracts/community.js';

/** `/play/:slug`: redirects to the current build. */
export function playPath(slug: string): string {
  return `/play/${slug}`;
}

/** `/play/:slug/b/:hash/`: the immutable URL of a build. */
export function buildPath(slug: string, hash: string): string {
  return `/play/${slug}/b/${hash}/`;
}

export function toPublicSlop(slop: Slop): PublicSlop {
  return {
    slug: slop.slug,
    title: slop.title,
    premise: slop.premise,
    week: slop.week,
    status: slop.status,
    repo_url: slop.repo_url,
    current_build_hash: slop.current_build_hash,
    created_at: slop.created_at,
    play_url: slop.current_build_hash ? playPath(slop.slug) : null,
  };
}

export function toPublicBuild(slug: string, build: Build): PublicBuild {
  return {
    hash: build.hash,
    deployed_at: build.deployed_at,
    notes: build.notes,
    url: buildPath(slug, build.hash),
  };
}
