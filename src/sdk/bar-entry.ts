/**
 * Entry point of the `/sdk-bar.js` bundle: installs `window.SlopBar`, which `Slop.init()` calls once
 * the script is loaded. Never throws.
 * @module
 */

import { mountBar } from './bar.js';
import type { SlopBarApi } from './bar-contract.js';

try {
  if (!window.SlopBar) {
    const api: SlopBarApi = {
      mount(win, context) {
        try {
          mountBar(win, context);
        } catch {}
      },
    };
    window.SlopBar = api;
  }
} catch {}
