import './load-env.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { setupOpenApi } from './common/openapi.js';

async function bootstrap() {
  // rawBody: webhook signatures are checked against the exact bytes received.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  // On SIGTERM/SIGINT, stop the delivery worker cleanly before exiting.
  app.enableShutdownHooks();
  // Swagger UI at /docs, OpenAPI JSON at /docs-json.
  setupOpenApi(app);
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
