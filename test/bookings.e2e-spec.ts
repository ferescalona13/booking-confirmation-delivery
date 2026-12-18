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

  it('POST /bookings accepts the booking without revealing the code', async () => {
    const res = await request(app.getHttpServer())
      .post('/bookings')
      .send({ reservationId: 'R123', guest: 'Ana@Example.com' })
      .expect(202);

    expect(res.body).toEqual({
      reservationId: 'R123',
      guest: 'ana@example.com',
      createdAt: expect.any(String),
      delivery: { status: 'PENDING' },
    });
    expect(JSON.stringify(res.body)).not.toContain(await codeFor('R123'));
  });

  it('GET /:code returns the booking details', async () => {
    await request(app.getHttpServer())
      .post('/bookings')
      .send({ reservationId: 'R123', guest: 'ana@example.com' })
      .expect(202);
    const code = await codeFor('R123');

    const res = await request(app.getHttpServer())
      .get(`/${code.toUpperCase()}`)
      .expect(200);

    expect(res.body).toEqual({
      confirmationCode: code,
      reservationId: 'R123',
      guest: 'ana@example.com',
      createdAt: expect.any(String),
      delivery: {
        status: 'PENDING',
        attempts: 0,
        lastAttemptAt: null,
        acknowledgedAt: null,
      },
    });
  });

  it('POST /bookings is idempotent per reservation and 409s on a different guest', async () => {
    const booking = { reservationId: 'R123', guest: 'ana@example.com' };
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

    expect(Object.keys(await store.read((s) => s.bookings))).toHaveLength(1);
  });

  it.each([
    ['missing reservationId', { guest: 'ana@example.com' }],
    ['invalid email', { reservationId: 'R123', guest: 'not-an-email' }],
    [
      'unknown field',
      { reservationId: 'R123', guest: 'ana@example.com', x: 1 },
    ],
  ])('POST /bookings rejects %s with 400', async (_case, body) => {
    await request(app.getHttpServer()).post('/bookings').send(body).expect(400);
  });

  it('GET /:code returns 400 for a malformed code and 404 for an unknown one', async () => {
    await request(app.getHttpServer()).get('/abc').expect(400);
    await request(app.getHttpServer()).get('/ab-12').expect(400);
    await request(app.getHttpServer()).get('/zzzzz').expect(404);
  });
});
