import type { SyncResult } from "./engine";

/** Runs syncs one at a time, so two never push the same outbox or refresh
 * the same token. A request during a run gets that run's promise, which
 * goes round once more before it resolves. However a run ends, the next
 * request starts a new one. */
export function oneAtATime(run: () => Promise<SyncResult>): () => Promise<SyncResult> {
  let running: Promise<SyncResult> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    const loop = async () => {
      let result: SyncResult;
      do {
        again = false;
        result = await run();
      } while (again && result.ok);
      return result;
    };
    // Cleared in a later microtask, so never before it's set.
    running = loop().finally(() => {
      running = null;
    });
    return running;
  };
}
