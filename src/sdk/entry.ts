/**
 * Entry point of the `/sdk.js` bundle: installs `window.Slop`, once, even if the script is
 * included twice. Never throws.
 * @module
 */

import { createSlop, type SlopSdk } from './client.js';

declare global {
  interface Window {
    Slop?: SlopSdk;
  }
}

try {
  if (!window.Slop) {
    const script = document.currentScript as HTMLScriptElement | null;
    window.Slop = createSlop(window, { scriptSrc: script?.src });
  }
} catch {}
