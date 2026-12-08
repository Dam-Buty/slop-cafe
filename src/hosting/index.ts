/**
 * Hosting module (L3): build deployment, `/play/*`, `GET /api/slops[/:slug]`.
 *
 * Builds are extracted into `${DATA_DIR}/builds/:slug/:hash/` and never modified afterwards: their
 * URLs are immutable and old builds stay playable.
 * @module
 */

import { join } from 'node:path';
import type { HostingDeps, HostingModule, Services } from '../contracts/modules.js';
import { BuildDeployer } from './deploy.js';
import { createHostingRouter } from './routes.js';

export function createHostingModule(services: Services, deps: HostingDeps): HostingModule {
  const { config, community, bus } = services;
  const logger = services.logger.child('hosting');
  const buildsDir = join(config.dataDir, 'builds');
  const deployer = new BuildDeployer({
    community,
    bus,
    logger,
    buildsDir,
    publicUrl: config.publicUrl,
  });
  const router = createHostingRouter({
    community,
    deployer,
    enrichManifest: deps.enrichManifest,
    logger,
    deployToken: config.deployToken,
    buildsDir,
  });
  return { router };
}
