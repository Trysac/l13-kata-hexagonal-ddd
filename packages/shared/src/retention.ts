// Retention of the outbox (both implementations): what was delivered is removed after a while, a
// batch at a time, so the table stops growing with the traffic. KATAJAM_OUTBOX_RETENTION_SECONDS.

/** One day: long enough to look into what happened yesterday. */
export const OUTBOX_RETENTION_SECONDS = 86_400;
export const OUTBOX_PRUNE_BATCH = 1000;

export function outboxRetention(value: string | undefined): number {
  const seconds = value === undefined || value === "" ? OUTBOX_RETENTION_SECONDS : Number(value);
  if (!Number.isInteger(seconds) || seconds < 1)
    throw new Error(
      "KATAJAM_OUTBOX_RETENTION_SECONDS must be a whole number of seconds, 1 or more",
    );
  return seconds;
}

/**
 * Calls `prune` now and then (a quarter of the retention, 1 to 60 s). `prune` removes one batch in
 * its own short transaction and says how many rows went; other work runs between two batches.
 * Returns what stops it and waits for the batch in hand.
 */
export function startRetention(
  prune: (limit: number) => Promise<number>,
  seconds: number,
  onError: (e: unknown) => void = (e) => console.error("outbox retention failed", e),
): () => Promise<void> {
  let stopped = false;
  let sweep: Promise<void> | null = null;
  const run = async () => {
    while (!stopped && (await prune(OUTBOX_PRUNE_BATCH)) === OUTBOX_PRUNE_BATCH)
      await new Promise((resolve) => setImmediate(resolve));
  };
  const timer = setInterval(
    () => {
      sweep ??= run()
        .catch(onError)
        .finally(() => (sweep = null));
    },
    Math.min(Math.max(seconds / 4, 1), 60) * 1000,
  );
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await sweep;
  };
}
