import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { StateStore } from '../src/storage/state-store.js';

async function start(overrideStore?: Partial<StateStore>) {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (overrideStore) {
    builder = builder.overrideProvider(StateStore).useValue(overrideStore);
  }
  const app = (await builder.compile()).createNestApplication();
  await app.init();
  return app as INestApplication<App>;
}

describe('Health checks (e2e)', () => {
  let app: INestApplication<App>;

  afterEach(async () => {
    await app.close();
  });

  it('GET /health reports every check up (not caught by GET /:code)', async () => {
    app = await start();
    await request(app.getHttpServer())
      .post('/bookings')
      .send({ reservationId: 'R1234', guest: 'ana@example.com' })
      .expect(202);

    const res = await request(app.getHttpServer()).get('/health').expect(200);

    expect(res.body).toMatchObject({
      status: 'ok',
      info: {
        storage: { status: 'up', bookings: 1 },
        // The e2e config drives the worker by hand, so it is disabled here.
        deliveryWorker: { status: 'up', enabled: false },
        deliveries: { status: 'up', pending: 1 },
      },
      error: {},
    });
  });

  it('GET /health/live only says the process is running', async () => {
    app = await start();
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);

    expect(res.body).toEqual({
      status: 'ok',
      info: {},
      error: {},
      details: {},
    });
  });

  it('GET /health answers 503 when storage is down, /health/live stays 200', async () => {
    app = await start({
      read: () => Promise.reject(new Error('disk unreadable')),
    } as Partial<StateStore>);

    const res = await request(app.getHttpServer()).get('/health').expect(503);

    expect(res.body).toMatchObject({
      status: 'error',
      error: { storage: { status: 'down', message: 'disk unreadable' } },
    });
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
