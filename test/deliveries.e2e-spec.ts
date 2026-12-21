import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  type ConfirmationMessage,
  DeliveryChannel,
} from '../src/deliveries/delivery-channel.js';
import { DeliveryWorker } from '../src/deliveries/delivery.worker.js';

describe('Deliveries (e2e)', () => {
  let app: INestApplication<App>;
  let worker: DeliveryWorker;
  const received: ConfirmationMessage[] = [];

  beforeEach(async () => {
    received.length = 0;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DeliveryChannel)
      .useValue({
        send: async (message: ConfirmationMessage) => {
          received.push(message);
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    worker = app.get(DeliveryWorker);
  });

  afterEach(async () => {
    await app.close();
  });

  it('delivers the confirmation out-of-band and records the ack', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post('/bookings')
      .send({ reservationId: 'R123', guest: 'ana@example.com' })
      .expect(202);

    await worker.runOnce();
    expect(received).toHaveLength(1);
    const [message] = received;
    // No contact given: by push to the guest's device.
    expect(message).toMatchObject({
      reservationId: 'R123',
      guest: 'ana@example.com',
      contact: { channel: 'push', address: 'ana@example.com' },
      attempt: 1,
    });

    const sent = await request(server)
      .get(`/${message.confirmationCode}`)
      .expect(200);
    expect(sent.body.delivery).toMatchObject({ status: 'SENT', attempts: 1 });

    await request(server)
      .post(`/deliveries/${message.deliveryId}/ack`)
      .send({ ackToken: 'wrong' })
      .expect(403);

    const ack = await request(server)
      .post(new URL(message.ackUrl).pathname)
      .send({ ackToken: message.ackToken })
      .expect(200);
    expect(ack.body).toMatchObject({
      deliveryId: message.deliveryId,
      status: 'ACKNOWLEDGED',
    });

    const done = await request(server)
      .get(`/${message.confirmationCode}`)
      .expect(200);
    expect(done.body.delivery.status).toBe('ACKNOWLEDGED');
    // The ack token is a secret for the device only.
    expect(JSON.stringify(done.body)).not.toContain(message.ackToken);
  });

  it('rejects malformed ack requests with 400', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post('/deliveries/not-a-uuid/ack')
      .send({ ackToken: 'x' })
      .expect(400);
    await request(server)
      .post('/deliveries/00000000-0000-4000-8000-000000000000/ack')
      .send({})
      .expect(400);
  });
});
