import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * HMAC-SHA256 webhook signatures, the scheme Stripe and GitHub use.
 *
 * The sender signs `<timestamp>.<raw body>` with a secret shared with the
 * receiver. The receiver recomputes the signature over the exact bytes it
 * received: a forged message (no secret) or a modified one fails, and the
 * timestamp check stops an old captured message from being replayed later.
 */
export const SIGNATURE_HEADER = 'x-webhook-signature';
export const TIMESTAMP_HEADER = 'x-webhook-timestamp';

/** How old a signed message may be when it arrives. */
export const SIGNATURE_TOLERANCE_MS = 5 * 60_000;

/**
 * Used when WEBHOOK_SECRET is not set, so the demo runs with no setup. It is
 * public (it's in the code), so the app warns at startup while it is in use.
 */
export const DEV_WEBHOOK_SECRET = 'dev-only-webhook-secret-change-me';

export function webhookSecretFrom(env: NodeJS.ProcessEnv = process.env): {
  secret: string;
  isDevDefault: boolean;
} {
  const secret = env.WEBHOOK_SECRET ?? DEV_WEBHOOK_SECRET;
  if (secret.length < 16) {
    throw new Error('WEBHOOK_SECRET must be at least 16 characters');
  }
  return { secret, isDevDefault: secret === DEV_WEBHOOK_SECRET };
}

/** Value of the signature header: `sha256=<hex>`. */
export function signWebhook(
  secret: string,
  timestamp: string,
  body: string | Buffer,
): string {
  const hmac = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest('hex');
  return `sha256=${hmac}`;
}

export type SignatureCheck = 'valid' | 'missing' | 'expired' | 'invalid';

export function verifyWebhook(
  secret: string,
  headers: { timestamp?: string; signature?: string },
  body: Buffer,
  nowMs: number = Date.now(),
): SignatureCheck {
  const { timestamp, signature } = headers;
  if (!timestamp || !signature) return 'missing';

  const sentAtMs = Number(timestamp) * 1000;
  if (
    !Number.isFinite(sentAtMs) ||
    Math.abs(nowMs - sentAtMs) > SIGNATURE_TOLERANCE_MS
  ) {
    return 'expired';
  }

  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const received = Buffer.from(signature);
  // Constant-time comparison, so response timing doesn't leak the signature.
  return expected.length === received.length &&
    timingSafeEqual(expected, received)
    ? 'valid'
    : 'invalid';
}
