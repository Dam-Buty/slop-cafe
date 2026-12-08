/**
 * In-process implementation of the internal event bus (`contracts/bus.ts`).
 *
 * Owned by L0, frozen after merge.
 * @module
 */

import type { Bus, BusEventName, BusEvents, BusHandler } from './contracts/bus.js';
import type { Logger } from './contracts/logger.js';

/** Creates a bus. Handler errors (sync or async) are logged with `logger` and swallowed. */
export function createBus(logger: Logger): Bus {
  const handlers = new Map<BusEventName, Set<BusHandler<BusEventName>>>();

  return {
    on(name, handler) {
      let set = handlers.get(name);
      if (!set) {
        set = new Set();
        handlers.set(name, set);
      }
      const h = handler as BusHandler<BusEventName>;
      set.add(h);
      return () => {
        set.delete(h);
      };
    },

    async emit<K extends BusEventName>(name: K, payload: BusEvents[K]) {
      const current = [...(handlers.get(name) ?? [])];
      await Promise.all(
        current.map(async (handler) => {
          try {
            await handler(payload);
          } catch (error) {
            logger.error(`Bus handler for "${name}" failed`, { error });
          }
        }),
      );
    },
  };
}
