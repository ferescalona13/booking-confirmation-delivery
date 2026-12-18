import { z } from 'zod';
import { CODE_PATTERN } from './confirmation-code.generator.js';

export const CreateBookingSchema = z.strictObject({
  reservationId: z.string().trim().min(1).max(64),
  /** Guest contact. Normalized so "Ana@Example.com" and "ana@example.com" match. */
  guest: z.string().trim().toLowerCase().pipe(z.email()),
});

export type CreateBookingInput = z.infer<typeof CreateBookingSchema>;

/** Codes are case-insensitive for the guest: "A2B34" resolves like "a2b34". */
export const ConfirmationCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(CODE_PATTERN, 'must be 5 letters or digits');
