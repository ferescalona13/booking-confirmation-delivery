import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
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

  it('stores the booking and a pending delivery together', async () => {
    const service = serviceWith(codesInOrder('a2b34'));

    const { booking, delivery } = await service.create(ana);

    expect(booking).toMatchObject({ code: 'a2b34', ...ana });
    expect(delivery).toMatchObject({
      id: booking.deliveryId,
      bookingCode: 'a2b34',
      status: 'PENDING',
      attempts: 0,
    });
    const state = await store.read((s) => s);
    expect(state.bookings.a2b34).toEqual(booking);
    expect(state.deliveries[delivery.id]).toEqual(delivery);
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

  it('rejects the same reservation for a different guest', async () => {
    const service = serviceWith(new ConfirmationCodeGenerator());
    await service.create(ana);

    await expect(
      service.create({ ...ana, guest: 'bob@example.com' }),
    ).rejects.toBeInstanceOf(ConflictException);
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
});
