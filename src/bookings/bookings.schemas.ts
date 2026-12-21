import { z } from 'zod';
import { EmailAddressSchema, NewContactSchema } from '../common/contact.js';
import { CODE_PATTERN } from './confirmation-code.generator.js';

const ReservationIdSchema = z.string().trim().min(1).max(64);

export const CreateBookingSchema = z
  .strictObject({
    reservationId: ReservationIdSchema,
    /** The guest's email. Their device receives the code by push. */
    guest: EmailAddressSchema,
    /** Optional: SMS or email instead of push from the start. */
    contact: NewContactSchema.optional(),
  })
  .meta({ example: { reservationId: 'R1234', guest: 'ana@example.com' } });

export type CreateBookingInput = z.infer<typeof CreateBookingSchema>;

/** Path parameter of PUT /bookings/:reservationId/contact. */
export const ReservationIdParamSchema = ReservationIdSchema.meta({
  example: 'R1234',
});

/** Codes are case-insensitive for the guest: "A2B34" resolves like "a2b34". */
export const ConfirmationCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(CODE_PATTERN, 'must be 5 letters or digits')
  .meta({ example: 'a2b34' });
