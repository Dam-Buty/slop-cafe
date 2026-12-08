import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { NotFoundError, ValidationError } from './contracts/errors.js';
import type { AppEnv } from './contracts/identity.js';
import { createTestApp, createTestServices } from './testing/index.js';

describe('app', () => {
  it('answers GET /health with 200', async () => {
    const { app } = createTestApp();
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'ok',
      integrations: { discord_bot: false, discord_oauth: false, deepseek: false },
    });
  });

  it('answers unknown routes with a JSON 404', async () => {
    const { app } = createTestApp();
    const res = await app.request('/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  });

  it('maps domain errors to their status and hides unexpected ones', async () => {
    const services = createTestServices({
      logger: { ...createTestServices().logger, error: () => {} },
    });
    const { app } = createApp(services);
    const probe = new Hono<AppEnv>();
    probe.get('/missing', () => {
      throw new NotFoundError('Slop "x" not found');
    });
    probe.get('/invalid', () => {
      throw new ValidationError('bad');
    });
    probe.get('/crash', () => {
      throw new Error('secret details');
    });
    app.route('/probe', probe);

    const missing = await app.request('/probe/missing');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: { code: 'not_found', message: 'Slop "x" not found' },
    });
    expect((await app.request('/probe/invalid')).status).toBe(400);
    const crash = await app.request('/probe/crash');
    expect(crash.status).toBe(500);
    expect(JSON.stringify(await crash.json())).not.toContain('secret');
  });

  it('exposes an anonymous viewer by default', async () => {
    const { app } = createTestApp();
    const probe = new Hono<AppEnv>();
    probe.get('/viewer', (c) => c.json(c.var.viewer));
    app.route('/probe', probe);
    expect(await (await app.request('/probe/viewer')).json()).toEqual({ member: null });
  });
});
