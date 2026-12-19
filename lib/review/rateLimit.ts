/**
 * A small sliding-window limiter for note writes, kept per user in memory.
 *
 * On serverless this is per instance, so it is a speed bump against a runaway
 * script or a stuck button rather than a hard global quota. It is bounded so
 * that it can never grow without limit: past MAX_KEYS, the oldest entries go.
 */

export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;
const MAX_KEYS = 5000;

export const RATE_LIMIT_MESSAGE = "Too many notes sent too quickly. Wait a moment and try again.";

const hits = new Map<string, number[]>();

export function checkRateLimit(
  key: string,
  now: number = Date.now(),
  limit: number = WRITE_LIMIT,
  windowMs: number = WRITE_WINDOW_MS
): boolean {
  const since = now - windowMs;
  const recent = (hits.get(key) ?? []).filter((t) => t > since);

  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }

  recent.push(now);
  /* re-insert so Map order tracks recency, which is what eviction relies on */
  hits.delete(key);
  hits.set(key, recent);

  while (hits.size > MAX_KEYS) {
    const oldest = hits.keys().next().value;
    if (oldest === undefined) break;
    hits.delete(oldest);
  }
  return true;
}

/** For tests. */
export function resetRateLimit(): void {
  hits.clear();
}

/** For tests. */
export function rateLimitSize(): number {
  return hits.size;
}
