export interface BackoffOptions {
  baseDelayMs: number;
  maxDelayMs: number;
}

/**
 * Exponential backoff with "equal jitter": the ceiling doubles per attempt
 * (base, 2·base, 4·base, ... up to max) and the delay is picked at random in
 * the upper half of it.
 *
 * - Exponential: a guest who is offline for hours costs a handful of attempts,
 *   not thousands.
 * - Jitter: when many guests come back online at once (say, after a network
 *   outage), their retries spread out instead of arriving in one burst.
 * - Upper half rather than 0..ceiling ("full jitter"): the delay never drops
 *   near zero, so it always stays longer than one send's timeout.
 *
 * @param attempt the attempt that just happened, starting at 1
 * @param random  injectable for tests; returns a number in [0, 1)
 */
export function retryDelayMs(
  attempt: number,
  { baseDelayMs, maxDelayMs }: BackoffOptions,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(
    maxDelayMs,
    baseDelayMs * 2 ** Math.max(0, attempt - 1),
  );
  const half = ceiling / 2;
  return Math.round(half + random() * half);
}
