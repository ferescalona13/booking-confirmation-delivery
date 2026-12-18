import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  InternalServerErrorException,
  Logger,
  type RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyWebhook,
  webhookSecretFrom,
} from '../common/webhook-signature.js';

const REASONS = {
  missing: 'Missing webhook signature',
  expired: 'Webhook timestamp is too old or in the future',
  invalid: 'Invalid webhook signature',
} as const;

/**
 * The phone's check that a webhook really comes from our server: it rejects
 * unsigned, forged, modified or replayed messages with 401 before the body is
 * even validated. A guard runs before pipes, so nothing unauthenticated is
 * processed.
 */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  private readonly logger = new Logger('GuestDevice');
  private readonly secret = webhookSecretFrom().secret;

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    if (!req.rawBody) {
      // The signature covers the exact bytes sent, so it can't be checked
      // against re-serialized JSON. main.ts creates the app with rawBody: true.
      throw new InternalServerErrorException(
        'Raw request body is not available; create the app with { rawBody: true }',
      );
    }

    const result = verifyWebhook(
      this.secret,
      {
        timestamp: req.header(TIMESTAMP_HEADER),
        signature: req.header(SIGNATURE_HEADER),
      },
      req.rawBody,
    );
    if (result !== 'valid') {
      this.logger.warn(`Rejected webhook: ${REASONS[result]}`);
      throw new UnauthorizedException(REASONS[result]);
    }
    return true;
  }
}
