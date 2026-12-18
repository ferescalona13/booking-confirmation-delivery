import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupOpenApi } from '../src/common/openapi.js';

describe('OpenAPI docs (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupOpenApi(app); // as in main.ts
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /docs-json documents every route, with schemas from the Zod validators', async () => {
    const res = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    const doc = res.body;

    expect(Object.keys(doc.paths).sort()).toEqual([
      '/bookings',
      '/deliveries/{id}/ack',
      '/health',
      '/health/live',
      '/simulator/guests',
      '/simulator/guests/{guest}',
      '/simulator/guests/{guest}/settings',
      '/simulator/webhook',
      '/{code}',
    ]);

    const createBody =
      doc.paths['/bookings'].post.requestBody.content['application/json']
        .schema;
    expect(createBody).toMatchObject({
      type: 'object',
      required: ['reservationId', 'guest'],
      additionalProperties: false,
      properties: {
        reservationId: { type: 'string', minLength: 1, maxLength: 64 },
        guest: { type: 'string', format: 'email' },
      },
    });

    const lookup = doc.paths['/{code}'].get;
    expect(lookup.parameters[0].schema).toMatchObject({
      pattern: '^[a-z0-9]{5}$',
    });
    expect(Object.keys(lookup.responses)).toEqual(
      expect.arrayContaining(['200', '400', '404', '429']),
    );
  });

  it('serves Swagger UI at /docs (not caught by GET /:code)', async () => {
    const res = await request(app.getHttpServer()).get('/docs').expect(200);
    expect(res.text).toContain('swagger-ui');
  });

  it('the POST /bookings response schema has no confirmation code', async () => {
    const res = await request(app.getHttpServer()).get('/docs-json');
    const accepted =
      res.body.paths['/bookings'].post.responses['202'].content[
        'application/json'
      ].schema;
    expect(Object.keys(accepted.properties)).not.toContain('confirmationCode');
  });
});
