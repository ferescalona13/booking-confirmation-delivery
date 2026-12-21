import { z } from 'zod';

/**
 * How a guest receives their confirmation. Push (a signed webhook to the
 * guest's device) is the default; SMS and email are what a guest can switch to.
 */
export type ContactChannel = 'push' | 'sms' | 'email';

/** Where a guest receives their confirmation. */
export interface Contact {
  channel: ContactChannel;
  /**
   * Push: the guest's email, which identifies their device. SMS: an E.164
   * phone number. Email: a lowercase email address.
   */
  address: string;
}

/** E.164: "+", a country code that doesn't start with 0, 8 to 15 digits in all. */
const E164 = /^\+[1-9]\d{7,14}$/;

/** Accepts "+34 600-111 222" or "+34 (600) 111.222" and stores "+34600111222". */
export const PhoneNumberSchema = z
  .string()
  .trim()
  .overwrite((value) => value.replace(/[\s().-]/g, ''))
  .regex(
    E164,
    'must be a phone number in international format, e.g. +34600111222',
  )
  .meta({ example: '+34600111222' });

/** Normalized so "Ana@Example.com" and "ana@example.com" are the same guest. */
export const EmailAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email())
  // The docs show the input side, where the email check is hidden in the pipe.
  .meta({ format: 'email', example: 'ana@example.com' });

const SmsContactSchema = z.strictObject({
  channel: z.literal('sms'),
  address: PhoneNumberSchema,
});

const EmailContactSchema = z.strictObject({
  channel: z.literal('email'),
  address: EmailAddressSchema,
});

/** A contact as stored and sent in messages: always with an address. */
export const ContactSchema = z.discriminatedUnion('channel', [
  z.strictObject({ channel: z.literal('push'), address: EmailAddressSchema }),
  SmsContactSchema,
  EmailContactSchema,
]);

/**
 * A contact as a client gives it. Push takes no address: it always goes to
 * the guest's own device.
 */
export const NewContactSchema = z
  .discriminatedUnion('channel', [
    z.strictObject({ channel: z.literal('push') }),
    SmsContactSchema,
    EmailContactSchema,
  ])
  .meta({ example: { channel: 'sms', address: '+34600111222' } });

export type NewContact = z.infer<typeof NewContactSchema>;

/** The default contact: push to the guest's device. */
export const PUSH: NewContact = { channel: 'push' };

/** Fills in a push contact's address: the guest's device. */
export function resolveContact(contact: NewContact, guest: string): Contact {
  return contact.channel === 'push'
    ? { channel: 'push', address: guest }
    : contact;
}

/** A phone number or an email address: names a simulated SMS or email inbox. */
export const ContactAddressSchema = z.union(
  [PhoneNumberSchema, EmailAddressSchema],
  {
    error:
      'must be a phone number in international format (e.g. +34600111222) or an email address',
  },
);

export function sameContact(a: Contact, b: Contact): boolean {
  return a.channel === b.channel && a.address === b.address;
}
