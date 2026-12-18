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
        'out-of-band (signed webhook), retrying until the guest device ' +
        'acknowledges it. The code is never in the POST /bookings response.',
    )
    .setVersion('1.0')
    .addTag('bookings', 'Create bookings and look them up by code')
    .addTag('deliveries', 'Acknowledgements from guest devices')
    .addTag('health', 'Readiness and liveness checks')
    .addTag(
      'simulator',
      'Simulated guest phones (the other end of the webhook)',
    )
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Swagger UI at /docs, the raw document at /docs-json. */
export function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup(OPENAPI_PATH, app, () => buildOpenApiDocument(app));
}
