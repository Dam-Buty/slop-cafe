import { gzipSync } from 'node:zlib';
import { Window as HappyWindow } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp } from '../testing/index.js';
import { buildBar, buildSdk } from './build.js';
import { BAR_BUNDLE, SDK_BUNDLE } from './bundle.generated.js';
import type { SlopSdk } from './client.js';

const ORIGIN = 'https://slop-cafe.test';

const windows: HappyWindow[] = [];
afterEach(async () => {
  await Promise.all(windows.splice(0).map((w) => w.happyDOM.close()));
});

describe('the bundle', () => {
  it('is up to date with the sources (regenerate with `npx tsx src/sdk/build.ts`)', async () => {
    expect(SDK_BUNDLE).toBe(await buildSdk());
    expect(BAR_BUNDLE).toBe(await buildBar());
  });

  it('weighs less than 5 KB minified', () => {
    const bytes = Buffer.byteLength(SDK_BUNDLE);
    const gzipped = gzipSync(SDK_BUNDLE).byteLength;
    expect(bytes, `sdk.js: ${bytes} bytes, ${gzipped} gzipped`).toBeLessThan(5 * 1024);
  });

  it('keeps the meta bar, loaded on its own, under 20 KB minified', () => {
    const bytes = Buffer.byteLength(BAR_BUNDLE);
    expect(bytes, `sdk-bar.js: ${bytes} bytes`).toBeLessThan(20 * 1024);
  });
});

describe('GET /sdk-bar.js', () => {
  it('serves the meta bar as JavaScript, like the SDK', async () => {
    const { app } = createTestApp();
    const res = await app.request('/sdk-bar.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('etag')).toMatch(/^".+"$/);
    expect(await res.text()).toBe(BAR_BUNDLE);
  });
});

describe('GET /sdk.js', () => {
  it('serves the minified bundle as JavaScript, with a short cache and an ETag', async () => {
    const { app } = createTestApp();
    const res = await app.request('/sdk.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    expect(await res.text()).toBe(SDK_BUNDLE);

    const etag = res.headers.get('etag');
    expect(etag).toMatch(/^".+"$/);
    const again = await app.request('/sdk.js', { headers: { 'if-none-match': etag ?? '' } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
  });
});

describe('the bundle in a page', () => {
  /** A page of a build, with the bundle loaded and `fetch` wired to the app. */
  function page(url: string) {
    const { app, services } = createTestApp();
    const happy = new HappyWindow({ url });
    windows.push(happy);
    const win = happy as unknown as Window;
    win.fetch = ((input: string, init?: RequestInit) =>
      app.request(String(input), init)) as typeof win.fetch;
    const load = () => new Function('window', 'document', SDK_BUNDLE)(win, win.document);
    load();
    return { win, happy, load, services, slop: win.Slop as SlopSdk };
  }

  it('installs window.Slop once, and its events are accepted by POST /api/events', async () => {
    const { win, load, services, slop } = page(`${ORIGIN}/play/put-out-the-sun/b/abc1234/`);
    expect(Object.keys(slop).sort()).toEqual([
      'credits',
      'event',
      'flush',
      'init',
      'login',
      'player',
      'registerSave',
    ]);
    load();
    expect(win.Slop).toBe(slop);

    await slop.init();
    slop.event('milestone', { name: 'palier-12' });
    slop.event('x.sun_extinguished', { liters: 3.2e9 });
    slop.event('game_completed', { duration_s: 600 });
    await slop.flush();

    // Ids are ULIDs generated in the same millisecond: compare regardless of order.
    const stored = await services.events.query({ slop: 'put-out-the-sun' });
    const id = slop.player().id;
    expect(stored.map((e) => [e.type, e.build, e.player, e.payload])).toHaveLength(4);
    expect(stored.map((e) => [e.type, e.build, e.player, e.payload])).toEqual(
      expect.arrayContaining([
        ['session_start', 'abc1234', id, {}],
        ['milestone', 'abc1234', id, { name: 'palier-12' }],
        ['x.sun_extinguished', 'abc1234', id, { liters: 3.2e9 }],
        ['game_completed', 'abc1234', id, { duration_s: 600 }],
      ]),
    );
  });

  it('a beacon body is accepted too (text/plain JSON)', async () => {
    const { win, happy, services, slop } = page(`${ORIGIN}/play/put-out-the-sun/b/abc1234/`);
    const posted: Promise<Response>[] = [];
    win.navigator.sendBeacon = vi.fn((url: string, body: string) => {
      posted.push(
        Promise.resolve(
          win.fetch(url, {
            method: 'POST',
            body,
            headers: { 'content-type': 'text/plain;charset=UTF-8' },
          }),
        ),
      );
      return true;
    }) as unknown as typeof win.navigator.sendBeacon;

    void slop.init();
    slop.event('score', { name: 'combo', value: 7 });
    win.dispatchEvent(new happy.Event('pagehide') as unknown as Event);
    const responses = await Promise.all(posted);
    expect(responses.map((r) => r.status)).toEqual([200]);
    expect(await responses[0]?.json()).toEqual({ accepted: 2, rejected: [] });
    expect((await services.events.query({})).map((e) => e.type).sort()).toEqual([
      'score',
      'session_start',
    ]);
  });
});
