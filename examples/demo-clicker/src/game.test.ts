import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  exportSave,
  type GameEvent,
  type GameState,
  GOAL,
  importSave,
  newGame,
  pour,
  restart,
} from './game.ts';

/** Pours `count` drops, one every `stepMs`, from `start`. */
function pourMany(state: GameState, count: number, start = 1_000, stepMs = 100) {
  const events: GameEvent[] = [];
  for (let i = 0; i < count; i++) {
    const result = pour(state, start + i * stepMs);
    state = result.state;
    events.push(...result.events);
  }
  return { state, events };
}

describe('pour', () => {
  it('counts drops and starts the clock on the first one', () => {
    const { state, events } = pourMany(newGame(), 3);
    assert.equal(state.drops, 3);
    assert.equal(state.startedAt, 1_000);
    assert.deepEqual(events, []);
  });

  it('sends milestones at 10 and 50 drops', () => {
    const { events } = pourMany(newGame(), 60);
    assert.deepEqual(events, [
      { type: 'milestone', payload: { name: 'drops-10', value: 10 } },
      { type: 'milestone', payload: { name: 'drops-50', value: 50 } },
    ]);
  });

  it('completes the game at 100 drops with the run duration', () => {
    const { state, events } = pourMany(newGame(), GOAL);
    // 99 intervals of 100 ms between the first and the last drop.
    assert.equal(state.completedAt, 1_000 + 99 * 100);
    assert.equal(state.cups, 1);
    assert.equal(state.bestDurationS, 9.9);
    assert.deepEqual(events.slice(-2), [
      { type: 'game_completed', payload: { duration_s: 9.9 } },
      { type: 'x.cup_filled', payload: { drops: GOAL, duration_s: 9.9 } },
    ]);
  });

  it('ignores clicks once the cup is full', () => {
    const full = pourMany(newGame(), GOAL).state;
    const after = pour(full, 99_999);
    assert.equal(after.state, full);
    assert.deepEqual(after.events, []);
  });
});

describe('restart', () => {
  it('empties the cup and keeps the record', () => {
    const first = pourMany(newGame(), GOAL, 0, 100).state;
    const second = pourMany(restart(first), GOAL, 50_000, 10).state;
    assert.equal(second.cups, 2);
    assert.equal(second.bestDurationS, 0.99);
    const third = restart(second);
    assert.equal(third.drops, 0);
    assert.equal(third.startedAt, null);
    assert.equal(third.bestDurationS, 0.99);
  });
});

describe('save', () => {
  it('round-trips through JSON', () => {
    const state = pourMany(newGame(), GOAL).state;
    assert.deepEqual(importSave(exportSave(state)), state);
  });

  it('rejects broken saves with a readable message', () => {
    assert.throws(() => importSave('nope'), /pas du JSON/);
    assert.throws(() => importSave('[]'), /objet JSON/);
    assert.throws(() => importSave('{"version":2}'), /Version de sauvegarde inconnue/);
    const valid = JSON.parse(exportSave(newGame()));
    assert.throws(() => importSave(JSON.stringify({ ...valid, drops: -1 })), /drops/);
    assert.throws(() => importSave(JSON.stringify({ ...valid, drops: GOAL })), /incohérente/);
  });
});
