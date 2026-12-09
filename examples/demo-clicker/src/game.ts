/**
 * Game rules, without any DOM: one click pours one drop, 100 drops fill the cup.
 *
 * Everything here is pure (the clock is passed in), so it is easy to test and the save format
 * stays in one place. `main.ts` wires it to the page and to the slop-cafe SDK.
 * @module
 */

/** Drops needed to fill the cup and finish a run. */
export const GOAL = 100;

/** Drop counts that send a `milestone` event. */
export const MILESTONES: readonly number[] = [10, 50];

/** Version of the save format. Bump it when the shape of {@link GameState} changes. */
export const SAVE_VERSION = 1;

/** Everything the game remembers, saved in localStorage and exported as JSON. */
export interface GameState {
  version: typeof SAVE_VERSION;
  /** Drops in the current cup (0 to {@link GOAL}). */
  drops: number;
  /** Time of the first drop of the current run (ms since epoch), null before it. */
  startedAt: number | null;
  /** Time the current cup was filled, null while it is not full. */
  completedAt: number | null;
  /** Cups filled so far, all runs included. */
  cups: number;
  /** Fastest run, in seconds, null before the first full cup. */
  bestDurationS: number | null;
}

/** What the game asks the SDK to send. Types are the core ones or custom `x.` ones. */
export type GameEvent =
  | { type: 'milestone'; payload: { name: string; value: number } }
  | { type: 'game_completed'; payload: { duration_s: number } }
  | { type: 'x.cup_filled'; payload: { drops: number; duration_s: number } };

export function newGame(): GameState {
  return {
    version: SAVE_VERSION,
    drops: 0,
    startedAt: null,
    completedAt: null,
    cups: 0,
    bestDurationS: null,
  };
}

export function isFull(state: GameState): boolean {
  return state.completedAt !== null;
}

/** Seconds between the first and the last drop of the current run, rounded to 1/100 s. */
export function runDurationS(state: GameState, now: number): number {
  if (state.startedAt === null) return 0;
  const end = state.completedAt ?? now;
  return Math.round(Math.max(0, end - state.startedAt) / 10) / 100;
}

/** Pours one drop. A full cup ignores clicks until {@link restart}. */
export function pour(state: GameState, now: number): { state: GameState; events: GameEvent[] } {
  if (isFull(state)) return { state, events: [] };

  const drops = state.drops + 1;
  const next: GameState = { ...state, drops, startedAt: state.startedAt ?? now };
  const events: GameEvent[] = [];

  if (MILESTONES.includes(drops)) {
    events.push({ type: 'milestone', payload: { name: `drops-${drops}`, value: drops } });
  }
  if (drops >= GOAL) {
    next.completedAt = now;
    const duration = runDurationS(next, now);
    next.cups = state.cups + 1;
    next.bestDurationS =
      state.bestDurationS === null ? duration : Math.min(state.bestDurationS, duration);
    events.push({ type: 'game_completed', payload: { duration_s: duration } });
    events.push({ type: 'x.cup_filled', payload: { drops, duration_s: duration } });
  }
  return { state: next, events };
}

/** Empties the cup for a new run. Keeps the filled cups and the best time. */
export function restart(state: GameState): GameState {
  return { ...newGame(), cups: state.cups, bestDurationS: state.bestDurationS };
}

/** The save as pretty JSON, ready to download. */
export function exportSave(state: GameState): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

/**
 * Reads a save exported by {@link exportSave}. Throws an `Error` with a message for the player if
 * the text is not a valid save. When the format changes, convert older versions here.
 */
export function importSave(text: string): GameState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Ce fichier n'est pas du JSON.");
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error("Cette sauvegarde n'est pas un objet JSON.");
  }
  const save = raw as Record<string, unknown>;
  if (save.version !== SAVE_VERSION) {
    throw new Error(`Version de sauvegarde inconnue : ${String(save.version)}.`);
  }

  const count = (key: string, max = Number.MAX_SAFE_INTEGER): number => {
    const value = save[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
      throw new Error(`Champ « ${key} » invalide.`);
    }
    return value;
  };
  const optional = (key: string): number | null => {
    const value = save[key];
    if (value === null || value === undefined) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`Champ « ${key} » invalide.`);
    }
    return value;
  };

  const state: GameState = {
    version: SAVE_VERSION,
    drops: count('drops', GOAL),
    startedAt: optional('startedAt'),
    completedAt: optional('completedAt'),
    cups: count('cups'),
    bestDurationS: optional('bestDurationS'),
  };
  if (state.drops >= GOAL && state.completedAt === null) {
    throw new Error('Tasse pleine sans date de fin : sauvegarde incohérente.');
  }
  return state;
}
