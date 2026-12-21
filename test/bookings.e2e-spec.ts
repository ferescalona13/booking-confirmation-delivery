import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { StateStore } from '../src/storage/state-store.js';

describe('Bookings (e2e)', () => {
  let app: INestApplication<App>;
  let store: StateStore;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    store = app.get(StateStore);
  });

  afterEach(async () => {
    await app.close();
  });

  /** The code is never in the POST response; read it from storage like the delivery worker would. */
  async function codeFor(reservationId: string): Promise<string> {
    const code = await store.read(
      (s) =>
        Object.values(s.bookings).find((b) => b.reservationId === reservationId)
          ?.code,
    );
    if (!code) throw new Error(`no booking for ${reservationId}`);
    return code;
  }

  const ANA = 'ana@example.com';
  const PUSH = { channel: 'push', address: ANA };
  const SMS = { channel: 'sms', address: '+34600111222' };
  const EMAIL = { channel: 'email', address: 'ana.work@example.com' };

  it('POST /bookings accepts the booking without revealing the code, by push by default', async () => {
    const res = await request(app.getHttpServer())
      .post('/bookings')
      .send({ reservationId: 'R123', guest: 'Ana@Example.com' })
      .expect(202);

    expect(res.body).toEqual({
      reservationId: 'R123',
      guest: ANA,
      contact: PUSH,
      createdAt: expect.any(String),
      delivery: { status: 'PENDING' },
    });
    expect(JSON.stringify(res.body)).not.toContain(await codeFor('R123'));
  });

  it.each([
    ['a phone number', 'sms', ' +34 (600) 111-222 ', '+34600111222'],
    ['an email address', 'email', ' Ana@Example.com ', ANA],
  ])(
    'POST /bookings takes an optional contact and normalizes %s',
    async (_case, channel, given, stored) => {
      const res = await request(app.getHttpServer())
        .post('/bookings')
        .send({
          reservationId: 'R123',
          guest: ANA,
          contact: { channel, address: given },
        })
        .expect(202);

      expect(res.body.contact).toEqual({ channel, address: stored });
    },
  );

  it('GET /:code returns the booking details', async () => {
    await request(app.getHttpServer())
      .post('/bookings')
      .send({ reservationId: 'R123', guest: ANA })
      .expect(202);
    const code = await codeFor('R123');

    const res = await request(app.getHttpServer())
      .get(`/${code.toUpperCase()}`)
      .expect(200);

    expect(res.body).toEqual({
      confirmationCode: code,
      reservationId: 'R123',
      guest: ANA,
      contact: PUSH,
      createdAt: expect.any(String),
      delivery: {
        status: 'PENDING',
        attempts: 0,
        lastAttemptAt: null,
        acknowledgedAt: null,
      },
    });
  });

  it('POST /bookings is idempotent per reservation and 409s on a different guest or contact', async () => {
    const booking = { reservationId: 'R123', guest: ANA };
    await request(app.getHttpServer())
      .post('/bookings')
      .send(booking)
      .expect(202);
    await request(app.getHttpServer())
      .post('/bookings')
      .send(booking)
      .expect(202);
    await request(app.getHttpServer())
      .post('/bookings')
      .send({ ...booking, guest: 'bob@example.com' })
      .expect(409);
    const conflict = await request(app.getHttpServer())
      .post('/bookings')
      .send({ ...booking, contact: SMS })
      .expect(409);

    // Points at the explicit way to change it.
    expect(conflict.body.message).toContain('PUT /bookings/R123/contact');
    expect(Object.keys(await store.read((s) => s.bookings))).toHaveLength(1);
  });

  it.each([
    ['missing reservationId', { guest: ANA }],
    ['missing guest', { reservationId: 'R123', contact: SMS }],
    ['invalid email', { reservationId: 'R123', guest: 'not-an-email' }],
    [
      'unknown channel',
      {
        reservationId: 'R123',
        guest: ANA,
        contact: { channel: 'fax', address: '123' },
      },
    ],
    [
      'an address for push',
      {
        reservationId: 'R123',
        guest: ANA,
        contact: { channel: 'push', address: ANA },
      },
    ],
    [
      'invalid contact email',
      {
        reservationId: 'R123',
        guest: ANA,
        contact: { channel: 'email', address: 'not-an-email' },
      },
    ],
    [
      'phone without country code',
      {
        reservationId: 'R123',
        guest: ANA,
        contact: { channel: 'sms', address: '600111222' },
      },
    ],
    [
      'email address for SMS',
      {
        reservationId: 'R123',
        guest: ANA,
        contact: { channel: 'sms', address: ANA },
      },
    ],
    ['unknown field', { reservationId: 'R123', guest: ANA, x: 1 }],
  ])('POST /bookings rejects %s with 400', async (_case, body) => {
    await request(app.getHttpServer()).post('/bookings').send(body).expect(400);
  });

  it('PUT /bookings/:reservationId/contact changes it and back to push, 404s on an unknown reservation and 400s on an invalid contact', async () => {
    await request(app.getHttpServer())
      .post('/bookings')
      .send({ reservationId: 'R123', guest: ANA })
      .expect(202);

    const res = await request(app.getHttpServer())
      .put('/bookings/R123/contact')
      .send(SMS)
      .expect(200);
    expect(res.body).toEqual({
      reservationId: 'R123',
      guest: ANA,
      contact: SMS,
      createdAt: expect.any(String),
      delivery: { status: 'PENDING' },
    });

    const back = await request(app.getHttpServer())
      .put('/bookings/R123/contact')
      .send({ channel: 'push' })
      .expect(200);
    expect(back.body.contact).toEqual(PUSH);

    await request(app.getHttpServer())
      .put('/bookings/R999/contact')
      .send(EMAIL)
      .expect(404);
    await request(app.getHttpServer())
      .put('/bookings/R123/contact')
      .send({ channel: 'sms', address: 'nope' })
      .expect(400);
  });

  it('GET /:code returns 400 for a malformed code and 404 for an unknown one', async () => {
    await request(app.getHttpServer()).get('/abc').expect(400);
    await request(app.getHttpServer()).get('/ab-12').expect(400);
    await request(app.getHttpServer()).get('/zzzzz').expect(404);
  });
});
