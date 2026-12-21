import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Contact } from '../common/contact.js';
import { Clock } from '../common/clock.js';
import { InMemoryStateStore } from '../storage/in-memory-state-store.js';
import { BookingsService } from './bookings.service.js';
import { ConfirmationCodeGenerator } from './confirmation-code.generator.js';

/** Returns the given codes in order, then repeats the last one. */
function codesInOrder(...codes: string[]): ConfirmationCodeGenerator {
  let i = 0;
  return {
    generate: () => codes[Math.min(i++, codes.length - 1)],
  };
}

const PUSH_TO_ANA: Contact = { channel: 'push', address: 'ana@example.com' };
const SMS: Contact = { channel: 'sms', address: '+34600111222' };
const EMAIL: Contact = { channel: 'email', address: 'ana.work@example.com' };
const ana = { reservationId: 'R123', guest: 'ana@example.com' };

describe('BookingsService', () => {
  let store: InMemoryStateStore;

  beforeEach(async () => {
    store = new InMemoryStateStore(1);
    await store.init();
  });

  function serviceWith(codes: ConfirmationCodeGenerator): BookingsService {
    return new BookingsService(store, codes, new Clock());
  }

  it('stores the booking and a pending push delivery to the guest together', async () => {
    const service = serviceWith(codesInOrder('a2b34'));

    const { booking, delivery } = await service.create(ana);

    expect(booking).toMatchObject({
      code: 'a2b34',
      ...ana,
      contact: PUSH_TO_ANA,
    });
    expect(delivery).toMatchObject({
      id: booking.deliveryId,
      bookingCode: 'a2b34',
      contact: PUSH_TO_ANA,
      status: 'PENDING',
      attempts: 0,
    });
    const state = await store.read((s) => s);
    expect(state.bookings.a2b34).toEqual(booking);
    expect(state.deliveries[delivery.id]).toEqual(delivery);
  });

  it('delivers by SMS or email from the start when a contact is given', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());

    const { booking, delivery } = await service.create({
      ...ana,
      contact: SMS,
    });

    expect(booking).toMatchObject({ guest: 'ana@example.com', contact: SMS });
    expect(delivery.contact).toEqual(SMS);
  });

  it('finds a booking with its delivery by code', async () => {
    const service = serviceWith(codesInOrder('a2b34'));
    const created = await service.create(ana);

    expect(await service.findByCode('a2b34')).toEqual(created);
    expect(await service.findByCode('zzzzz')).toBeUndefined();
  });

  it('retries when the generated code is already taken', async () => {
    const service = serviceWith(codesInOrder('aaaaa', 'aaaaa', 'bbbbb'));

    await service.create(ana);
    const second = await service.create({ ...ana, reservationId: 'R456' });

    expect(second.booking.code).toBe('bbbbb');
  });

  it('gives up with 503 if it cannot find a free code', async () => {
    const service = serviceWith(codesInOrder('aaaaa'));
    await service.create(ana);

    await expect(
      service.create({ ...ana, reservationId: 'R456' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('returns the existing booking when the same reservation is posted again', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());

    const first = await service.create(ana);
    const again = await service.create(ana);

    expect(again).toEqual(first);
    expect(Object.keys(await store.read((s) => s.deliveries))).toHaveLength(1);
  });

  it('rejects the same reservation for another guest', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());
    await service.create(ana);

    await expect(
      service.create({ ...ana, guest: 'bob@example.com' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects the same reservation with a different contact', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());
    await service.create(ana);

    await expect(
      service.create({ ...ana, contact: EMAIL }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns the booking when the original request is retried after a contact change', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());
    await service.create(ana);
    const changed = await service.changeContact('R123', SMS);

    expect(await service.create(ana)).toEqual(changed);
  });

  it('creates exactly one booking when the same reservation arrives concurrently', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());

    const results = await Promise.all(
      Array.from({ length: 10 }, () => service.create(ana)),
    );

    const codes = new Set(results.map((r) => r.booking.code));
    expect(codes.size).toBe(1);
    expect(Object.keys(await store.read((s) => s.bookings))).toHaveLength(1);
  });

  describe('changeContact', () => {
    it('supersedes the current delivery and starts one to the new contact', async () => {
      const service = serviceWith(codesInOrder('a2b34'));
      const created = await service.create(ana);

      const changed = await service.changeContact('R123', EMAIL);

      expect(changed.booking).toMatchObject({
        code: 'a2b34',
        guest: 'ana@example.com',
        contact: EMAIL,
      });
      expect(changed.delivery).toMatchObject({
        bookingCode: 'a2b34',
        contact: EMAIL,
        status: 'PENDING',
        attempts: 0,
      });
      expect(changed.delivery.id).not.toBe(created.delivery.id);
      expect(changed.delivery.ackToken).not.toBe(created.delivery.ackToken);

      const state = await store.read((s) => s);
      expect(state.bookings.a2b34.deliveryId).toBe(changed.delivery.id);
      expect(state.deliveries[created.delivery.id]).toMatchObject({
        contact: PUSH_TO_ANA,
        status: 'SUPERSEDED',
        supersededAt: expect.any(String),
      });
    });

    it('changes nothing when the contact is the same', async () => {
      const service = serviceWith(new ConfirmationCodeGenerator());
      const created = await service.create(ana);

      expect(await service.changeContact('R123', { channel: 'push' })).toEqual(
        created,
      );
      expect(Object.keys(await store.read((s) => s.deliveries))).toHaveLength(
        1,
      );
    });

    it('can change more than once, and back to push; only the latest delivery is active', async () => {
      const service = serviceWith(new ConfirmationCodeGenerator());
      await service.create(ana);

      await service.changeContact('R123', SMS);
      await service.changeContact('R123', EMAIL);
      const last = await service.changeContact('R123', { channel: 'push' });

      expect(last.booking.contact).toEqual(PUSH_TO_ANA);
      const statuses = Object.values(await store.read((s) => s.deliveries))
        .map((d) => [d.contact.channel, d.status, d.id === last.delivery.id])
        .sort((a, b) => String(a).localeCompare(String(b)));
      expect(statuses).toEqual([
        ['email', 'SUPERSEDED', false],
        ['push', 'PENDING', true],
        ['push', 'SUPERSEDED', false],
        ['sms', 'SUPERSEDED', false],
      ]);
    });

    it('refuses once the guest has acknowledged', async () => {
      const service = serviceWith(new ConfirmationCodeGenerator());
      const { delivery } = await service.create(ana);
      await store.update((s) => {
        s.deliveries[delivery.id].status = 'ACKNOWLEDGED';
      });

      await expect(service.changeContact('R123', EMAIL)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('404s for an unknown reservation', async () => {
      const service = serviceWith(new ConfirmationCodeGenerator());

      await expect(service.changeContact('R999', EMAIL)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
