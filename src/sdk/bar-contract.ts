/**
 * What the SDK hands to the meta bar: the bar is a second bundle, `/sdk-bar.js`, loaded by
 * `Slop.init()` so that `/sdk.js` stays small. Types only: nothing here ends up in a bundle.
 * @module
 */

import type { SlopSdk } from './client.js';

/**
 * The game's save, plugged into the bar with `Slop.registerSave()`. The bar never reads
 * `localStorage` itself: each game knows its own keys and format.
 */
export interface SlopSaveHandlers {
  /** The save as text (JSON with a version number, by convention), for "Exporter". */
  export(): string | Promise<string>;
  /** Loads an exported save, converting old versions; throws with a readable message if it can't. */
  import(text: string): void | Promise<void>;
  /** Starts over from scratch, after the player confirmed. */
  reset(): void | Promise<void>;
}

/** Everything the bar needs, given by the SDK once `init()` knows the slop and the build. */
export interface BarContext {
  slop: string;
  build: string;
  /** Origin of the slop-cafe backend (where `/api` lives). */
  origin: string;
  /** The SDK's anonymous id, to read the history of a player who is not logged in. */
  anonId: string;
  sdk: SlopSdk;
  /** The handlers registered by the game, or null if it registered none (yet). */
  saves(): SlopSaveHandlers | null;
  /** Calls `listener` each time the game registers its save handlers. */
  onSavesChange(listener: () => void): void;
}

/** Installed by `/sdk-bar.js` as `window.SlopBar`. */
export interface SlopBarApi {
  /** Shows the bar (once per page). Never throws. */
  mount(win: Window, context: BarContext): void;
}

declare global {
  interface Window {
    SlopBar?: SlopBarApi;
  }
}
