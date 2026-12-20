/**
 * The meta bar: a thin strip above every build, folded into a corner tab on demand, with what
 * every game needs and none should have to code:
 *
 * - **check for updates**: is this build still the slop's current one? If not, a link to the latest;
 * - **the save**: export, import, reset, through the handlers the game gave `Slop.registerSave()`;
 * - **the history**: the player's events in this build, or in every build of the slop, grouped by
 *   build (`GET /api/slops/:slug/me/activity`).
 *
 * Bundled on its own into `/sdk-bar.js` (see `./build.ts`), loaded by `Slop.init()`. Everything
 * lives in a shadow root, so the game's CSS and the bar's never meet. Same golden rule as the SDK:
 * **the bar never breaks the game**; every handler catches its own errors.
 * @module
 */

import type {
  PlayerActivityBuild,
  PlayerActivityResponse,
  SlopDetailResponse,
} from '../contracts/api.js';
import type { BarContext } from './bar-contract.js';

/** Height of the unfolded bar; the page is pushed down by as much. */
export const BAR_HEIGHT_PX = 34;
/** `localStorage` key of the folded state, shared by every slop. */
export const FOLDED_STORAGE_KEY = 'slop-cafe.bar.folded';
/** Period of the automatic update check. */
export const UPDATE_CHECK_MS = 10 * 60_000;
/** How long a status message stays in the bar. */
const STATUS_MS = 5_000;

const HOST_ID = 'slop-cafe-bar';

/** Core types shown under « Succès » (the API's highlights), not counted again. */
const HIGHLIGHTS = new Set<string>(['milestone', 'score', 'game_completed']);

const STYLES = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.root {
  --bar-bg: #121014; --bar-text: #ece6ef; --bar-muted: #a69cab; --bar-border: #322c37;
  --accent: #f5b041; --accent-text: #1a1206; --ok: #58d68d;
  --bg: #1d1a20; --surface: #26222a; --text: #ece6ef; --muted: #a69cab; --border: #322c37;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--text);
}
@media (prefers-color-scheme: light) {
  .root { --bg: #faf6f0; --surface: #ffffff; --text: #221c26; --muted: #6d6472; --border: #e6ddd2; }
}
button, a { font: inherit; color: inherit; }
button { cursor: pointer; }
button:disabled { cursor: not-allowed; opacity: .45; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.bar {
  position: fixed; top: 0; left: 0; right: 0; height: ${BAR_HEIGHT_PX}px; z-index: 2147483000;
  display: flex; align-items: center; gap: 4px; padding: 0 8px;
  background: var(--bar-bg); color: var(--bar-text); border-bottom: 1px solid var(--bar-border);
  white-space: nowrap; overflow: hidden;
}
.brand { font-weight: 700; text-decoration: none; padding: 0 4px; }
.where { color: var(--bar-muted); overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
.where code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.update { text-decoration: none; padding: 2px 8px; border-radius: 999px; flex: none; }
.update.ok { color: var(--ok); }
.update.new { background: var(--accent); color: var(--accent-text); font-weight: 600; }
.status { color: var(--bar-muted); overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1 1 0; padding: 0 4px; }
.status.error { color: #ff8a80; }
.actions { display: flex; gap: 2px; flex: none; margin-left: auto; }
.btn {
  display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px;
  background: transparent; border: 1px solid transparent; border-radius: 6px;
}
.btn:hover:not(:disabled) { background: rgba(255,255,255,.08); border-color: var(--bar-border); }
.icon { font-size: 14px; line-height: 1; }
@media (max-width: 720px) {
  .label, .where { display: none; }
  .btn { padding: 0 5px; }
  .bar { gap: 2px; padding: 0 4px; }
}

.tab {
  position: fixed; top: 0; right: 12px; z-index: 2147483000; height: 22px; padding: 0 10px;
  display: inline-flex; align-items: center; gap: 4px;
  background: var(--bar-bg); color: var(--bar-text); border: 1px solid var(--bar-border);
  border-top: 0; border-radius: 0 0 8px 8px; opacity: .8;
}
.tab:hover, .tab:focus-visible { opacity: 1; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }

.backdrop {
  position: fixed; inset: 0; z-index: 2147483001; background: rgba(0,0,0,.55);
  display: flex; align-items: flex-start; justify-content: center; padding: 48px 16px 16px;
}
.modal {
  width: 100%; max-width: 560px; max-height: calc(100vh - 64px); display: flex; flex-direction: column;
  background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 14px;
  box-shadow: 0 20px 60px rgba(0,0,0,.4); font-size: 14px; line-height: 1.5;
}
.modal header { display: flex; align-items: center; gap: 8px; padding: 14px 16px 10px; }
.modal h2 { font-size: 16px; margin: 0; flex: 1; }
.close { background: none; border: 0; font-size: 20px; line-height: 1; padding: 4px 8px; border-radius: 6px; color: var(--muted); }
.close:hover { color: var(--text); }
.tabs { display: flex; gap: 4px; padding: 0 16px 10px; border-bottom: 1px solid var(--border); }
.tabs button {
  background: none; border: 1px solid var(--border); border-radius: 999px; padding: 3px 12px; color: var(--muted);
}
.tabs button[aria-selected="true"] { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 600; }
.content { overflow-y: auto; padding: 12px 16px 16px; }
.content > p { color: var(--muted); margin: 8px 0; }
.who { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--muted); padding: 10px 16px 14px; border-top: 1px solid var(--border); }
.who button { background: #5865f2; color: #fff; border: 0; border-radius: 6px; padding: 4px 10px; }
.build { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin-bottom: 10px; }
.build h3 { font-size: 14px; margin: 0 0 2px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.build h3 code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
.tag { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 999px; border: 1px solid var(--accent); color: var(--accent); }
.meta, .notes { color: var(--muted); margin: 0 0 6px; font-size: 13px; }
.build h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 8px 0 2px; }
.build ul { list-style: none; margin: 0; padding: 0; }
.build li { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; }
.build li span:last-child { color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.build a { color: var(--accent); }
`;

type UpdateState =
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'outdated'; behind: number | null }
  | { kind: 'unknown' };

/** Formats a number of seconds of play: `45 s`, `12 min`, `1 h 05`. */
export function formatPlayed(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

const formatNumber = (value: unknown) =>
  typeof value === 'number' ? value.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) : '';

const formatDate = (value: number | string) =>
  new Date(value).toLocaleString('fr-FR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** One line of the highlights: what happened, in words. */
export function describeHighlight(highlight: PlayerActivityBuild['highlights'][number]): string {
  const { type, payload } = highlight;
  const name = typeof payload.name === 'string' ? payload.name : '';
  if (type === 'game_completed') {
    return typeof payload.duration_s === 'number'
      ? `🏁 Partie terminée en ${formatPlayed(payload.duration_s)}`
      : '🏁 Partie terminée';
  }
  if (type === 'milestone') {
    const value = typeof payload.value === 'number' ? ` (${formatNumber(payload.value)})` : '';
    return `🚩 ${name || 'Palier'}${value}`;
  }
  if (type === 'score') return `🎯 ${name || 'Score'} : ${formatNumber(payload.value)}`;
  return type;
}

/** Mounts the bar in `win`. Called by `window.SlopBar.mount`. */
export function mountBar(win: Window, ctx: BarContext): void {
  const doc = win.document;
  if (doc.getElementById(HOST_ID)) return;
  if (!doc.body) {
    doc.addEventListener('DOMContentLoaded', () => mountBar(win, ctx), { once: true });
    return;
  }

  const api = (path: string) => ctx.origin + path;
  const playUrl = api(`/play/${encodeURIComponent(ctx.slop)}`);

  // -------------------------------------------------------------------------
  // DOM helpers
  // -------------------------------------------------------------------------

  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {},
    ...children: (Node | string)[]
  ): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  };

  const button = (icon: string, label: string, title: string, onClick: () => void) => {
    const node = el(
      'button',
      { type: 'button', class: 'btn', title, 'aria-label': label },
      el('span', { class: 'icon', 'aria-hidden': 'true' }, icon),
      el('span', { class: 'label' }, label),
    );
    node.addEventListener('click', () => {
      try {
        onClick();
      } catch {}
    });
    return node;
  };

  const host = el('div', { id: HOST_ID });
  const shadow = host.attachShadow({ mode: 'open' });
  const root = el('div', { class: 'root' });
  shadow.append(el('style', {}, STYLES), root);

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  let folded = false;
  try {
    folded = win.localStorage.getItem(FOLDED_STORAGE_KEY) === '1';
  } catch {}
  let update: UpdateState = { kind: 'checking' };
  let statusTimer: ReturnType<typeof setTimeout> | undefined;

  // -------------------------------------------------------------------------
  // The bar
  // -------------------------------------------------------------------------

  const updateLink = el('a', { class: 'update' });
  const status = el('span', { class: 'status', role: 'status' });
  const fileInput = el('input', {
    type: 'file',
    accept: 'application/json,.json,.txt',
    hidden: '',
  });

  const say = (message: string, error = false) => {
    status.textContent = message;
    status.className = error ? 'status error' : 'status';
    status.title = message;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      status.textContent = '';
      status.title = '';
    }, STATUS_MS);
  };

  const noSave = 'Ce jeu n’a pas encore branché sa sauvegarde sur la barre (Slop.registerSave).';
  const saveButtons = [
    button('⤓', 'Exporter', 'Télécharger la sauvegarde', () => void exportSave()),
    button('⤒', 'Importer', 'Charger une sauvegarde exportée', () => {
      if (ctx.saves()) fileInput.click();
    }),
    button('↺', 'Réinitialiser', 'Recommencer de zéro', () => void resetSave()),
  ];
  const saveTitles = saveButtons.map((node) => node.title);
  const refreshSaveButtons = () => {
    const available = ctx.saves() !== null;
    saveButtons.forEach((node, index) => {
      node.disabled = !available;
      node.title = available ? (saveTitles[index] ?? '') : noSave;
    });
  };

  const bar = el(
    'div',
    { class: 'bar', role: 'toolbar', 'aria-label': 'slop-cafe' },
    el(
      'a',
      { class: 'brand', href: api('/'), title: 'slop-cafe : tous les jeux' },
      '☕',
      el('span', { class: 'label' }, ' slop-cafe'),
    ),
    el('span', { class: 'where' }, `${ctx.slop} · build `, el('code', {}, ctx.build.slice(0, 7))),
    updateLink,
    status,
    el(
      'div',
      { class: 'actions' },
      button('↻', 'Mises à jour', 'Chercher une version plus récente du jeu', () => {
        void checkUpdates(true);
      }),
      ...saveButtons,
      button('★', 'Historique', 'Tes événements et tes succès', () => void openHistory()),
      button('▴', 'Replier', 'Replier la barre', () => setFolded(true)),
    ),
    fileInput,
  );

  const dot = el('span', { class: 'dot', hidden: '' });
  const tab = el(
    'button',
    {
      type: 'button',
      class: 'tab',
      title: 'Déplier la barre slop-cafe',
      'aria-label': 'Déplier la barre slop-cafe',
    },
    '☕',
    dot,
    el('span', { 'aria-hidden': 'true' }, '▾'),
  );
  tab.addEventListener('click', () => setFolded(false));
  root.append(bar, tab);

  // The page goes down by the bar's height (inline style: it beats the game's own `padding: 0`).
  const html = doc.documentElement;
  const initialPadding = html.style.paddingTop;
  const setFolded = (value: boolean) => {
    folded = value;
    bar.hidden = folded;
    tab.hidden = !folded;
    html.style.paddingTop = folded ? initialPadding : `${BAR_HEIGHT_PX}px`;
    try {
      win.localStorage.setItem(FOLDED_STORAGE_KEY, folded ? '1' : '0');
    } catch {}
  };

  // -------------------------------------------------------------------------
  // Updates
  // -------------------------------------------------------------------------

  const renderUpdate = () => {
    updateLink.removeAttribute('href');
    updateLink.className = 'update';
    updateLink.title = '';
    dot.hidden = update.kind !== 'outdated';
    if (update.kind === 'current') {
      updateLink.className = 'update ok';
      updateLink.textContent = '✓ à jour';
      updateLink.title = 'Tu joues la dernière version.';
    } else if (update.kind === 'outdated') {
      updateLink.className = 'update new';
      updateLink.href = playUrl;
      updateLink.textContent =
        update.behind && update.behind > 1
          ? `Nouvelle version (${update.behind} de retard) →`
          : 'Nouvelle version →';
      updateLink.title =
        'Ouvrir la dernière version. Ta sauvegarde suit, sauf si le format a changé : exporte-la avant, au cas où.';
    } else {
      updateLink.textContent = '';
    }
  };

  const checkUpdates = async (manual: boolean) => {
    if (manual) say('Recherche d’une nouvelle version…');
    try {
      const res = await win.fetch(api(`/api/slops/${encodeURIComponent(ctx.slop)}`), {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as SlopDetailResponse;
      const current = body.slop.current_build_hash;
      const index = body.builds.findIndex((build) => build.hash === ctx.build);
      if (!current) update = { kind: 'unknown' };
      else if (current === ctx.build) update = { kind: 'current' };
      else update = { kind: 'outdated', behind: index > 0 ? index : null };
      renderUpdate();
      if (manual) {
        if (update.kind === 'current') say('Tu joues déjà la dernière version.');
        else if (update.kind === 'outdated') say('Une version plus récente t’attend.');
        else say('Ce build n’est pas suivi par slop-cafe.');
      }
    } catch {
      if (manual) say('Impossible de joindre slop-cafe pour l’instant.', true);
    }
  };

  // -------------------------------------------------------------------------
  // Save
  // -------------------------------------------------------------------------

  const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const exportSave = async () => {
    const handlers = ctx.saves();
    if (!handlers) return;
    try {
      const text = await handlers.export();
      const blob = new Blob([text], { type: 'application/json' });
      const link = el('a', {
        href: URL.createObjectURL(blob),
        download: `${ctx.slop}-${ctx.build.slice(0, 7)}.save.json`,
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
      say('Sauvegarde exportée.');
    } catch (error) {
      say(`Export impossible : ${errorMessage(error)}`, true);
    }
  };

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    const handlers = ctx.saves();
    if (!file || !handlers) return;
    try {
      await handlers.import(await file.text());
      say('Sauvegarde importée.');
    } catch (error) {
      say(`Import impossible : ${errorMessage(error)}`, true);
    } finally {
      fileInput.value = '';
    }
  });

  const resetSave = async () => {
    const handlers = ctx.saves();
    if (!handlers) return;
    if (
      !win.confirm(
        'Effacer ta partie et recommencer de zéro ? Exporte-la avant si tu tiens à elle.',
      )
    ) {
      return;
    }
    try {
      await handlers.reset();
      say('Partie remise à zéro.');
    } catch (error) {
      say(`Remise à zéro impossible : ${errorMessage(error)}`, true);
    }
  };

  // -------------------------------------------------------------------------
  // History
  // -------------------------------------------------------------------------

  let backdrop: HTMLElement | null = null;
  let lastFocus: Element | null = null;

  const closeHistory = () => {
    backdrop?.remove();
    backdrop = null;
    try {
      (lastFocus as HTMLElement | null)?.focus();
    } catch {}
  };

  const renderBuild = (build: PlayerActivityBuild) => {
    const title = el('h3', {}, 'Build ', el('code', {}, build.hash.slice(0, 7)));
    if (build.hash === ctx.build) title.append(el('span', { class: 'tag' }, 'ce build'));
    if (build.current) title.append(el('span', { class: 'tag' }, 'dernière version'));

    const meta = [
      build.deployed_at ? `déployé le ${formatDate(build.deployed_at)}` : 'build de développement',
      `${build.sessions} session${build.sessions > 1 ? 's' : ''}`,
      `${formatPlayed(build.played_s)} de jeu`,
    ].join(' · ');
    const section = el('section', { class: 'build' }, title, el('p', { class: 'meta' }, meta));
    if (build.notes) section.append(el('p', { class: 'notes' }, build.notes));
    if (build.url && build.hash !== ctx.build) {
      section.append(
        el('p', { class: 'meta' }, el('a', { href: api(build.url) }, 'Rejouer ce build')),
      );
    }

    if (build.highlights.length > 0) {
      section.append(
        el('h4', {}, 'Succès'),
        el(
          'ul',
          {},
          ...build.highlights.map((highlight) =>
            el(
              'li',
              {},
              el('span', {}, describeHighlight(highlight)),
              el('span', {}, formatDate(highlight.received_at)),
            ),
          ),
        ),
      );
    }
    // Milestones, scores and completions are already listed one by one above.
    const counts = build.counts.filter((count) => !HIGHLIGHTS.has(count.type));
    if (counts.length > 0) {
      section.append(
        el('h4', {}, 'Événements'),
        el(
          'ul',
          {},
          ...counts.map((count) =>
            el(
              'li',
              { title: count.type },
              el('span', {}, count.description ?? count.type),
              el('span', {}, `× ${formatNumber(count.count)}`),
            ),
          ),
        ),
      );
    }
    return section;
  };

  const openHistory = async () => {
    if (backdrop) return;
    lastFocus = shadow.activeElement ?? doc.activeElement;
    let scope: 'build' | 'all' = 'build';
    let data: PlayerActivityResponse | null = null;
    let failed = false;

    const content = el('div', { class: 'content' }, el('p', {}, 'Chargement…'));
    const who = el('div', { class: 'who' });
    const tabs = (['build', 'all'] as const).map((value) => {
      const node = el(
        'button',
        { type: 'button', role: 'tab' },
        value === 'build' ? 'Ce build' : 'Tous les builds',
      );
      node.addEventListener('click', () => {
        scope = value;
        render();
      });
      return node;
    });
    const close = el('button', { type: 'button', class: 'close', 'aria-label': 'Fermer' }, '×');
    close.addEventListener('click', closeHistory);
    const modal = el(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Ton historique' },
      el('header', {}, el('h2', {}, `Ton historique · ${ctx.slop}`), close),
      el('div', { class: 'tabs', role: 'tablist' }, ...tabs),
      content,
      who,
    );
    backdrop = el('div', { class: 'backdrop' }, modal);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeHistory();
    });
    backdrop.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeHistory();
    });
    root.append(backdrop);
    close.focus();

    const render = () => {
      tabs.forEach((node, index) => {
        node.setAttribute('aria-selected', String((index === 0) === (scope === 'build')));
      });
      if (failed) {
        content.replaceChildren(
          el('p', {}, 'Historique indisponible pour l’instant. Réessaie plus tard.'),
        );
        return;
      }
      if (!data) return;
      const builds =
        scope === 'build' ? data.builds.filter((b) => b.hash === ctx.build) : data.builds;
      content.replaceChildren(
        ...(builds.length > 0
          ? builds.map(renderBuild)
          : [
              el(
                'p',
                {},
                scope === 'build'
                  ? 'Rien encore dans ce build. Tout reste à faire !'
                  : 'Rien encore dans ce jeu. Tout reste à faire !',
              ),
            ]),
      );
      const player = data.player;
      if (player.connected) {
        who.replaceChildren(`Connecté·e en tant que ${player.name ?? player.id}.`);
      } else {
        const login = el('button', { type: 'button' }, 'Se connecter avec Discord');
        login.addEventListener('click', () => ctx.sdk.login());
        who.replaceChildren(
          el('span', {}, 'Joueur anonyme : cet historique ne vit que dans ce navigateur.'),
          login,
        );
      }
    };
    render();

    try {
      // Events still queued in the SDK belong in the history.
      await ctx.sdk.flush();
      // Ignored by the server when the player is logged in.
      const query = `?anon_id=${encodeURIComponent(ctx.anonId)}`;
      const res = await win.fetch(
        api(`/api/slops/${encodeURIComponent(ctx.slop)}/me/activity${query}`),
        { cache: 'no-store' },
      );
      if (!res.ok) throw new Error(String(res.status));
      data = (await res.json()) as PlayerActivityResponse;
    } catch {
      failed = true;
    }
    render();
  };

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  setFolded(folded);
  refreshSaveButtons();
  renderUpdate();
  // First in the body: the bar comes first in the tab order too (it is fixed, the layout ignores it).
  doc.body.prepend(host);
  // Games may register their save after `init()`.
  ctx.onSavesChange(refreshSaveButtons);
  void checkUpdates(false);
  setInterval(() => void checkUpdates(false), UPDATE_CHECK_MS);
}
