import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';

export const OPENAPI_PATH = 'docs';

/**
 * Request bodies and path params need no Swagger decorators for their
 * schemas: @nestjs/swagger reads the same Zod schemas the validation pipe uses
 * (@Body({ schema }), @Param(name, { schema })), so the docs cannot drift
 * from what is actually accepted. Examples live on the schemas via .meta().
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Booking Confirmation Delivery')
    .setDescription(
      'Creates bookings and delivers each confirmation code to the guest ' +
        'out-of-band, by push to their device (or by SMS or email), retrying ' +
        'until the guest ' +
        'acknowledges it. If the guest changes their contact first, the code ' +
        'goes to the new contact only. The code is never in the POST ' +
        '/bookings response.',
    )
    .setVersion('1.0')
    .addTag('bookings', 'Create bookings and look them up by code')
    .addTag('deliveries', 'Acknowledgements from guests')
    .addTag('health', 'Readiness and liveness checks')
    .addTag(
      'simulator',
      'Simulated guest devices (push), SMS gateway, email provider and inboxes',
    )
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Swagger UI at /docs, the raw document at /docs-json. */
export function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup(OPENAPI_PATH, app, () => buildOpenApiDocument(app));
}
