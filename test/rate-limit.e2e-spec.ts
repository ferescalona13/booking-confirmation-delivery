import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

const LIMIT = 3;
const WINDOW_MS = 1_000;

describe('GET /:code rate limiting (e2e)', () => {
  let app: INestApplication<App>;
  const saved = { ...process.env };

  beforeEach(async () => {
    process.env.LOOKUP_RATE_LIMIT = String(LIMIT);
    process.env.LOOKUP_RATE_WINDOW_MS = String(WINDOW_MS);
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    process.env = { ...saved };
  });

  it('allows the limit, then answers 429 with Retry-After', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i < LIMIT; i++) {
      const res = await request(server).get('/zzzz9').expect(404);
      expect(res.headers['x-ratelimit-limit']).toBe(String(LIMIT));
      expect(res.headers['x-ratelimit-remaining']).toBe(String(LIMIT - i - 1));
    }

    const blocked = await request(server).get('/zzzz9').expect(429);

    expect(blocked.body).toEqual({
      statusCode: 429,
      message: 'Too many confirmation code lookups, try again later',
    });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('counts malformed codes too, so guessing any shape uses up the limit', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i < LIMIT; i++) {
      await request(server).get('/bad').expect(400);
    }

    await request(server).get('/zzzz9').expect(429);
  });

  it('does not limit the other endpoints', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i <= LIMIT; i++) await request(server).get('/zzzz9');
    await request(server).get('/zzzz9').expect(429);

    await request(server)
      .post('/bookings')
      .send({ reservationId: 'R1234', guest: 'ana@example.com' })
      .expect(202);
    await request(server).get('/simulator/guests').expect(200);
    await request(server)
      .post('/deliveries/00000000-0000-4000-8000-000000000000/ack')
      .send({ ackToken: 'x' })
      .expect(404);
  });

  it('allows lookups again once the window has passed', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i <= LIMIT; i++) await request(server).get('/zzzz9');
    await request(server).get('/zzzz9').expect(429);

    await sleep(WINDOW_MS + 200);

    await request(server).get('/zzzz9').expect(404);
  });
});
