// Run an async step for every item, at most `limit` at a time, starting them in
// the order given. Used where one-at-a-time was too slow for a function's time
// limit (the Zoom attendance sync, attendance-speed.test.ts).
//
// Every item runs even when one fails; the first failure is thrown once all are
// done. No "@/" imports, so `node --test` can load it.
export async function eachLimited<T>(items: readonly T[], limit: number, step: (item: T, index: number) => Promise<unknown>): Promise<void> {
  let next = 0;
  let firstError: unknown = null;
  let failed = false;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        await step(items[i], i);
      } catch (err) {
        if (!failed) { failed = true; firstError = err; }
      }
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  if (failed) throw firstError;
}
