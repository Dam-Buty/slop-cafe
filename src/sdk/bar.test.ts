import { Window as HappyWindow } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayerActivityBuild } from '../contracts/api.js';
import { createTestApp, InMemoryCommunityRepo } from '../testing/index.js';
import { describeHighlight, FOLDED_STORAGE_KEY, formatPlayed } from './bar.js';
import { BAR_BUNDLE, SDK_BUNDLE } from './bundle.generated.js';
import type { SlopSdk } from './client.js';

const ORIGIN = 'https://slop-cafe.test';
const SLUG = 'empty-a-black-hole';
const OLD = 'aaaaaaa';
const NEW = 'bbbbbbb';

const windows: HappyWindow[] = [];
afterEach(async () => {
  await Promise.all(windows.splice(0).map((w) => w.happyDOM.close()));
});

/** A page of build `hash`, with the SDK loaded and `fetch` wired to the app. */
async function page(hash: string, { folded = false } = {}) {
  const community = new InMemoryCommunityRepo();
  await community.createSlop({ slug: SLUG, title: 'Trou noir', premise: 'À la cuillère' });
  await community.addBuild(SLUG, { hash: OLD, manifest: { slop: SLUG } });
  await community.addBuild(SLUG, { hash: NEW, manifest: { slop: SLUG } });
  await community.setCurrentBuild(SLUG, NEW);
  const { app, services } = createTestApp({ community });

  const happy = new HappyWindow({ url: `${ORIGIN}/play/${SLUG}/b/${hash}/` });
  windows.push(happy);
  const win = happy as unknown as Window;
  if (folded) win.localStorage.setItem(FOLDED_STORAGE_KEY, '1');
  win.fetch = ((input: string, init?: RequestInit) =>
    app.request(String(input), init)) as typeof win.fetch;
  new Function('window', 'document', SDK_BUNDLE)(win, win.document);
  const slop = win.Slop as SlopSdk;

  /** `init()`, then what the browser does with the `<script>` it adds: run it, fire `load`. */
  const start = async () => {
    await slop.init();
    const script = win.document.querySelector<HTMLScriptElement>('script[src$="/sdk-bar.js"]');
    expect(script?.src).toBe(`${ORIGIN}/sdk-bar.js`);
    new Function('window', 'document', BAR_BUNDLE)(win, win.document);
    script?.dispatchEvent(new happy.Event('load') as unknown as Event);
    await settle();
  };
  const shadow = () => {
    const root = win.document.getElementById('slop-cafe-bar')?.shadowRoot;
    if (!root) throw new Error('No bar');
    return root;
  };
  const buttonByLabel = (label: string) => {
    const node = shadow().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!node) throw new Error(`No button "${label}"`);
    return node;
  };
  const settle = async () => {
    await happy.happyDOM.waitUntilComplete();
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { win, happy, slop, services, start, shadow, buttonByLabel, settle };
}

describe('the meta bar', () => {
  it('is not loaded when the game opts out', async () => {
    const { win, slop } = await page(NEW);
    await slop.init({ bar: false });
    expect(win.document.querySelector('script[src$="/sdk-bar.js"]')).toBeNull();
  });

  it('pushes the page down and says the build is up to date', async () => {
    const { win, start, shadow } = await page(NEW);
    await start();
    expect(win.document.documentElement.style.paddingTop).toBe('34px');
    expect(shadow().querySelector('.where')?.textContent).toBe(`${SLUG} · build ${NEW}`);
    expect(shadow().querySelector('.update')?.textContent).toBe('✓ à jour');
  });

  it('links an old build to the latest version', async () => {
    const { start, shadow } = await page(OLD);
    await start();
    const link = shadow().querySelector<HTMLAnchorElement>('.update');
    expect(link?.textContent).toBe('Nouvelle version →');
    expect(link?.getAttribute('href')).toBe(`${ORIGIN}/play/${SLUG}`);
    expect(shadow().querySelector('.dot')?.hasAttribute('hidden')).toBe(false);
  });

  it('folds into a tab, remembered for every slop', async () => {
    const { win, start, shadow, buttonByLabel } = await page(NEW);
    await start();
    buttonByLabel('Replier').click();
    expect(shadow().querySelector('.bar')?.hasAttribute('hidden')).toBe(true);
    expect(win.document.documentElement.style.paddingTop).toBe('');
    expect(win.localStorage.getItem(FOLDED_STORAGE_KEY)).toBe('1');

    const next = await page(NEW, { folded: true });
    await next.start();
    expect(next.shadow().querySelector('.tab')?.hasAttribute('hidden')).toBe(false);
    next.buttonByLabel('Déplier la barre slop-cafe').click();
    expect(next.shadow().querySelector('.bar')?.hasAttribute('hidden')).toBe(false);
  });

  it('disables the save buttons until the game registers its save, then uses its handlers', async () => {
    const { win, happy, slop, start, buttonByLabel, settle, shadow } = await page(NEW);
    await start();
    expect(buttonByLabel('Exporter').disabled).toBe(true);
    expect(buttonByLabel('Réinitialiser').disabled).toBe(true);

    const handlers = {
      export: vi.fn(() => '{"version":1}'),
      import: vi.fn(),
      reset: vi.fn(),
    };
    slop.registerSave(handlers);
    expect(buttonByLabel('Exporter').disabled).toBe(false);

    (happy.URL as typeof URL).createObjectURL = vi.fn(() => 'blob:save');
    buttonByLabel('Exporter').click();
    await settle();
    expect(handlers.export).toHaveBeenCalledOnce();
    expect(shadow().querySelector('.status')?.textContent).toBe('Sauvegarde exportée.');

    win.confirm = vi.fn(() => false);
    buttonByLabel('Réinitialiser').click();
    await settle();
    expect(handlers.reset).not.toHaveBeenCalled();
    win.confirm = vi.fn(() => true);
    buttonByLabel('Réinitialiser').click();
    await settle();
    expect(handlers.reset).toHaveBeenCalledOnce();
  });

  it('shows the import error the game throws', async () => {
    const { happy, slop, start, shadow, settle } = await page(NEW);
    await start();
    slop.registerSave({
      export: () => '',
      import: () => {
        throw new Error('version 9 inconnue');
      },
      reset: () => {},
    });
    const input = shadow().querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('No file input');
    const file = new happy.File(['{"version":9}'], 'save.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new happy.Event('change') as unknown as Event);
    await settle();
    expect(shadow().querySelector('.status')?.textContent).toBe(
      'Import impossible : version 9 inconnue',
    );
  });

  it('opens the history: this build, then every build', async () => {
    const { slop, start, shadow, buttonByLabel, settle } = await page(NEW);
    await start();
    slop.event('milestone', { name: 'premiere-cuillere' });
    buttonByLabel('Historique').click();
    await settle();
    const dialog = shadow().querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const titles = () => [...shadow().querySelectorAll('.build h3')].map((h) => h.textContent);
    expect(titles()).toEqual([`Build ${NEW}ce builddernière version`]);
    expect(shadow().querySelector('.build li')?.textContent).toContain('🚩 premiere-cuillere');
    expect(shadow().querySelector('.who')?.textContent).toContain('Joueur anonyme');

    const allBuilds = [...shadow().querySelectorAll<HTMLButtonElement>('[role="tab"]')][1];
    allBuilds?.click();
    expect(allBuilds?.getAttribute('aria-selected')).toBe('true');

    shadow().querySelector<HTMLButtonElement>('.close')?.click();
    expect(shadow().querySelector('[role="dialog"]')).toBeNull();
  });

  it('groups every build of the player in “Tous les builds”', async () => {
    const { slop, services, start, shadow, buttonByLabel, settle } = await page(NEW);
    await start();
    await services.events.append([
      {
        slop: SLUG,
        build: OLD,
        player: slop.player().id,
        type: 'game_completed',
        ts: 1,
        payload: { duration_s: 3_725 },
      },
    ]);
    buttonByLabel('Historique').click();
    await settle();
    [...shadow().querySelectorAll<HTMLButtonElement>('[role="tab"]')][1]?.click();
    const builds = [...shadow().querySelectorAll('.build')];
    expect(builds.map((b) => b.querySelector('code')?.textContent)).toEqual([NEW, OLD]);
    expect(builds[1]?.textContent).toContain('🏁 Partie terminée en 1 h 02');
    expect(builds[1]?.querySelector('a')?.getAttribute('href')).toBe(
      `${ORIGIN}/play/${SLUG}/b/${OLD}/`,
    );
  });
});

describe('formatting', () => {
  it('formats play time', () => {
    expect([0, 45, 60, 754, 3_600, 3_725].map(formatPlayed)).toEqual([
      '0 s',
      '45 s',
      '1 min',
      '12 min',
      '1 h 00',
      '1 h 02',
    ]);
  });

  it('describes highlights', () => {
    const h = (type: string, payload: Record<string, unknown>) =>
      describeHighlight({
        type,
        ts: 0,
        received_at: 0,
        payload,
      } as PlayerActivityBuild['highlights'][number]);
    expect(h('game_completed', { duration_s: 42 })).toBe('🏁 Partie terminée en 42 s');
    expect(h('milestone', { name: 'cuillere-100', value: 1500 })).toBe('🚩 cuillere-100 (1 500)');
    expect(h('milestone', {})).toBe('🚩 Palier');
    expect(h('score', { name: 'combo', value: 7 })).toBe('🎯 combo : 7');
  });
});
