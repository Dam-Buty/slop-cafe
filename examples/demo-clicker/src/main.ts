/**
 * Page wiring: renders the game, saves it in localStorage, and talks to slop-cafe through the SDK
 * (`window.Slop`, from `/sdk.js`). The game must keep working if the SDK or the backend is down.
 * @module
 */

import './style.css';
import {
  exportSave,
  type GameState,
  GOAL,
  importSave,
  isFull,
  newGame,
  pour,
  restart,
  runDurationS,
} from './game.ts';

const SAVE_KEY = 'demo-clicker.save';

/** Build hash used outside slop-cafe (`vite dev`, `vite preview`): any 7+ hex chars. */
const DEV_BUILD = '0000000';

/** True when served by slop-cafe, at `/play/:slug/b/:hash/`. */
const onSlopCafe = /\/play\/[^/]+\/b\/[^/]+\//.test(location.pathname);

/** The parts of `slop.json` the page uses. */
interface ManifestInfo {
  slop: string;
  leaderboards?: { id: string; title: string }[];
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
};

const ui = {
  player: $('player'),
  login: $<HTMLButtonElement>('login'),
  coffee: $('coffee'),
  drops: $('drops'),
  goal: $('goal'),
  pour: $<HTMLButtonElement>('pour'),
  timer: $('timer'),
  end: $('end'),
  result: $('result'),
  restart: $<HTMLButtonElement>('restart'),
  leaderboardTitle: $('leaderboard-title'),
  leaderboard: $('leaderboard'),
  leaderboardNote: $('leaderboard-note'),
  credits: $('credits'),
  creditsNote: $('credits-note'),
  exportButton: $<HTMLButtonElement>('export'),
  importInput: $<HTMLInputElement>('import'),
  saveStatus: $('save-status'),
};

let state = loadState();
let manifest: ManifestInfo | null = null;

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

function loadState(): GameState {
  try {
    const saved = localStorage.getItem(SAVE_KEY);
    if (saved) return importSave(saved);
  } catch {}
  return newGame();
}

function save(): void {
  try {
    localStorage.setItem(SAVE_KEY, exportSave(state));
  } catch {}
}

function downloadSave(): void {
  const blob = new Blob([exportSave(state)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'demo-clicker-save.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
  ui.saveStatus.textContent = 'Sauvegarde exportée.';
}

async function uploadSave(file: File): Promise<void> {
  try {
    state = importSave(await file.text());
    save();
    render();
    ui.saveStatus.textContent = 'Sauvegarde importée.';
    if (isFull(state)) void showEndScreen();
  } catch (error) {
    ui.saveStatus.textContent = `Import impossible : ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    ui.importInput.value = '';
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function seconds(value: number): string {
  return `${value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`;
}

function render(): void {
  ui.goal.textContent = String(GOAL);
  ui.drops.textContent = String(state.drops);
  ui.coffee.style.height = `${(state.drops / GOAL) * 100}%`;
  ui.pour.disabled = isFull(state);
  ui.end.hidden = !isFull(state);
  ui.timer.textContent = state.startedAt === null ? '' : seconds(runDurationS(state, Date.now()));
  if (isFull(state)) {
    const best = state.bestDurationS === null ? '' : ` Record : ${seconds(state.bestDurationS)}.`;
    ui.result.textContent = `Remplie en ${seconds(runDurationS(state, Date.now()))}. Tasses remplies : ${state.cups}.${best}`;
  }
}

function renderPlayer(): void {
  const player = window.Slop?.player();
  if (!player) {
    ui.player.textContent = 'Hors ligne : la partie ne sera pas enregistrée.';
    ui.login.hidden = true;
  } else if (player.connected) {
    ui.player.textContent = `Joueur : ${player.name ?? player.id}`;
    ui.login.hidden = true;
  } else {
    ui.player.textContent = 'Joueur anonyme : connecte-toi pour entrer au classement.';
    ui.login.hidden = false;
  }
}

setInterval(() => {
  if (state.startedAt !== null && !isFull(state)) render();
}, 100);

// ---------------------------------------------------------------------------
// End screen: leaderboard and credits
// ---------------------------------------------------------------------------

async function showEndScreen(): Promise<void> {
  // The game_completed event must reach the backend before reading the leaderboard.
  await window.Slop?.flush();
  await Promise.all([showLeaderboard(), showCredits()]);
}

async function showLeaderboard(): Promise<void> {
  const board = manifest?.leaderboards?.[0];
  if (!manifest || !board) return;
  ui.leaderboardTitle.textContent = board.title;
  ui.leaderboard.replaceChildren();
  try {
    const response = await fetch(`/api/slops/${manifest.slop}/leaderboards/${board.id}?limit=10`);
    if (!response.ok) throw new Error(String(response.status));
    const body = (await response.json()) as {
      entries: { rank: number; name: string; value: number }[];
    };
    for (const entry of body.entries) {
      const item = document.createElement('li');
      item.textContent = `${entry.name} : ${seconds(entry.value)}`;
      ui.leaderboard.append(item);
    }
    const connected = window.Slop?.player().connected ?? false;
    ui.leaderboardNote.textContent =
      body.entries.length === 0
        ? 'Personne au classement pour le moment.'
        : connected
          ? ''
          : 'Les joueurs anonymes ne figurent pas au classement.';
  } catch {
    ui.leaderboardNote.textContent = 'Classement indisponible.';
  }
}

async function showCredits(): Promise<void> {
  ui.credits.replaceChildren();
  const credits = (await window.Slop?.credits()) ?? [];
  for (const credit of credits) {
    const item = document.createElement('li');
    item.className = credit.kind;
    const name = document.createElement('strong');
    name.textContent = credit.name;
    const title = document.createElement('span');
    title.className = 'job-title';
    title.textContent = credit.job_title;
    item.append(name, ' · ', title);
    if (credit.kind === 'agent') {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'agent';
      item.append(' ', badge);
    }
    if (credit.blurb) {
      const blurb = document.createElement('p');
      blurb.textContent = credit.blurb;
      item.append(blurb);
    }
    ui.credits.append(item);
  }
  ui.creditsNote.textContent = credits.length === 0 ? 'Le générique est en cours d’écriture…' : '';
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

ui.pour.addEventListener('click', () => {
  const result = pour(state, Date.now());
  state = result.state;
  for (const event of result.events) window.Slop?.event(event.type, event.payload);
  save();
  render();
  if (isFull(state)) void showEndScreen();
});

ui.restart.addEventListener('click', () => {
  state = restart(state);
  save();
  render();
});

ui.login.addEventListener('click', () => window.Slop?.login());
ui.exportButton.addEventListener('click', downloadSave);
ui.importInput.addEventListener('change', () => {
  const file = ui.importInput.files?.[0];
  if (file) void uploadSave(file);
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function start(): Promise<void> {
  render();
  try {
    // Served by slop-cafe with the credits added; the page only needs the slug and leaderboards.
    const response = await fetch('./slop.json');
    if (response.ok) manifest = (await response.json()) as ManifestInfo;
  } catch {}

  const sdk = window.Slop;
  if (sdk) {
    // On slop-cafe the SDK reads slop and build from the URL. With `vite dev`, the page is served at
    // `/`: give them explicitly (the dev server proxies `/api` to the backend).
    await sdk.init(!onSlopCafe && manifest ? { slop: manifest.slop, build: DEV_BUILD } : undefined);
  }
  renderPlayer();
  if (isFull(state)) await showEndScreen();
}

void start();
