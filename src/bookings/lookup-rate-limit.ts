import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { z } from 'zod';

const RateLimitSchema = z.object({
  /** Max code lookups per client IP within one window. */
  limit: z.coerce.number().int().positive().default(60),
  /** Window length; a client over the limit waits until it ends. */
  windowMs: z.coerce.number().int().positive().default(60_000),
});

/**
 * Throttler options for GET /:code, from LOOKUP_RATE_LIMIT and
 * LOOKUP_RATE_WINDOW_MS. Read when the app starts, and fails fast on bad values.
 *
 * Why: a code has 5 characters (~60 million values). Without a limit, a script
 * could try codes until it hits real bookings and their guests' emails. At 60
 * lookups a minute per IP, guessing one specific code would take years.
 */
export function lookupRateLimitOptions(
  env: NodeJS.ProcessEnv = process.env,
): ThrottlerModuleOptions {
  const result = RateLimitSchema.safeParse({
    limit: env.LOOKUP_RATE_LIMIT,
    windowMs: env.LOOKUP_RATE_WINDOW_MS,
  });
  if (!result.success) {
    throw new Error(
      `Invalid lookup rate limit configuration: ${z.prettifyError(result.error)}`,
    );
  }
  const { limit, windowMs } = result.data;
  return {
    throttlers: [{ limit, ttl: windowMs }],
    errorMessage: 'Too many confirmation code lookups, try again later',
  };
}
