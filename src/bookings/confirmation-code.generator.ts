import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';

/** Lowercase letters and digits: 36^5 ≈ 60 million possible codes. */
export const CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const CODE_LENGTH = 5;
export const CODE_PATTERN = /^[a-z0-9]{5}$/;

/**
 * Generates random confirmation codes. It does not check uniqueness: the
 * caller reserves the code atomically in the store and retries on collision.
 */
@Injectable()
export class ConfirmationCodeGenerator {
  generate(): string {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      // crypto.randomInt is unbiased and unpredictable, unlike Math.random:
      // codes act as lookup keys, so they must not be guessable from others.
      code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    }
    return code;
  }
}
