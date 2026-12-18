import { z } from 'zod';
import { CODE_PATTERN } from './confirmation-code.generator.js';

export const CreateBookingSchema = z
  .strictObject({
    reservationId: z.string().trim().min(1).max(64),
    /** Guest contact. Normalized so "Ana@Example.com" and "ana@example.com" match. */
    guest: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email())
      // The docs show the input side, where the email check is hidden in the pipe.
      .meta({ format: 'email' }),
  })
  .meta({ example: { reservationId: 'R1234', guest: 'ana@example.com' } });

export type CreateBookingInput = z.infer<typeof CreateBookingSchema>;

/** Codes are case-insensitive for the guest: "A2B34" resolves like "a2b34". */
export const ConfirmationCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(CODE_PATTERN, 'must be 5 letters or digits')
  .meta({ example: 'a2b34' });
