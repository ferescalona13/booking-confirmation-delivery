import { z } from 'zod';

const port = process.env.PORT ?? '3000';

const DeliveryConfigSchema = z
  .object({
    /** Turn off to drive the worker by hand (tests). */
    workerEnabled: z.union([z.boolean(), z.stringbool()]).default(true),
    /** How often the worker looks for due deliveries. */
    pollIntervalMs: z.coerce.number().int().positive().default(500),
    /** Max deliveries attempted per poll. */
    batchSize: z.coerce.number().int().positive().default(20),
    /** First retry ceiling; it doubles per attempt (see backoff.ts). */
    baseDelayMs: z.coerce.number().int().positive().default(4_000),
    /** Retry ceiling cap. Short for the demo; minutes in production. */
    maxDelayMs: z.coerce.number().int().positive().default(60_000),
    /** A send that takes longer counts as failed. */
    sendTimeoutMs: z.coerce.number().int().positive().default(1_500),
    /** Where the guest's device receives confirmations by push (the default). */
    webhookUrl: z.url().default(`http://localhost:${port}/simulator/webhook`),
    /** SMS gateway the confirmations by SMS are submitted to. */
    smsGatewayUrl: z.url().default(`http://localhost:${port}/simulator/sms`),
    /** Email provider the confirmations by email are submitted to. */
    emailProviderUrl: z
      .url()
      .default(`http://localhost:${port}/simulator/email`),
    /** Base of the ack URL put in each message. */
    publicBaseUrl: z.url().default(`http://localhost:${port}`),
  })
  .refine((c) => c.maxDelayMs >= c.baseDelayMs, {
    message: 'DELIVERY_MAX_DELAY_MS must be >= DELIVERY_BASE_DELAY_MS',
  })
  // The shortest retry delay is baseDelayMs / 2 (see backoff.ts). A send must
  // time out before then, or a second worker could claim a delivery that is
  // still being sent.
  .refine((c) => c.sendTimeoutMs < c.baseDelayMs / 2, {
    message: 'DELIVERY_SEND_TIMEOUT_MS must be < DELIVERY_BASE_DELAY_MS / 2',
  });

export type DeliveryConfig = z.infer<typeof DeliveryConfigSchema>;

export const DELIVERY_CONFIG = Symbol('DELIVERY_CONFIG');

/** Reads DELIVERY_* env vars; `overrides` win. Fails fast on bad values. */
export function loadDeliveryConfig(
  overrides: Partial<DeliveryConfig> = {},
  env: NodeJS.ProcessEnv = process.env,
): DeliveryConfig {
  const result = DeliveryConfigSchema.safeParse({
    workerEnabled: env.DELIVERY_WORKER_ENABLED,
    pollIntervalMs: env.DELIVERY_POLL_INTERVAL_MS,
    batchSize: env.DELIVERY_BATCH_SIZE,
    baseDelayMs: env.DELIVERY_BASE_DELAY_MS,
    maxDelayMs: env.DELIVERY_MAX_DELAY_MS,
    sendTimeoutMs: env.DELIVERY_SEND_TIMEOUT_MS,
    webhookUrl: env.GUEST_WEBHOOK_URL,
    smsGatewayUrl: env.SMS_GATEWAY_URL,
    emailProviderUrl: env.EMAIL_PROVIDER_URL,
    publicBaseUrl: env.PUBLIC_BASE_URL,
    ...overrides,
  });
  if (!result.success) {
    throw new Error(
      `Invalid delivery configuration: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
