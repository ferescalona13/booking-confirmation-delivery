import { Injectable } from '@nestjs/common';

/** Injectable time source, so tests can move time forward without waiting. */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}
