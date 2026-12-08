import { describe, expect, it, vi } from 'vitest';
import { createBus } from './bus.js';
import type { BusEvents } from './contracts/bus.js';
import { createLogger } from './logger.js';

const payload: BusEvents['slop.archived'] = {
  slop: {
    id: 1,
    slug: 'put-out-the-sun',
    title: 'Put out the sun',
    premise: 'Cracher sur le soleil',
    week: '2026-50',
    status: 'archived',
    discord_category_id: null,
    repo_url: null,
    current_build_hash: null,
    created_at: '2026-12-08T00:00:00.000Z',
  },
};

describe('bus', () => {
  it('delivers to every handler and supports unsubscribing', async () => {
    const bus = createBus(createLogger('error'));
    const a = vi.fn();
    const b = vi.fn();
    const off = bus.on('slop.archived', a);
    bus.on('slop.archived', b);
    await bus.emit('slop.archived', payload);
    off();
    await bus.emit('slop.archived', payload);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledWith(payload);
  });

  it('isolates failing handlers, sync or async', async () => {
    const logger = createLogger('error');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bus = createBus(logger);
    const ok = vi.fn();
    bus.on('slop.archived', () => {
      throw new Error('sync boom');
    });
    bus.on('slop.archived', async () => {
      throw new Error('async boom');
    });
    bus.on('slop.archived', ok);
    await expect(bus.emit('slop.archived', payload)).resolves.toBeUndefined();
    expect(ok).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(2);
  });
});
