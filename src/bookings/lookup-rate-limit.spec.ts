import { lookupRateLimitOptions } from './lookup-rate-limit.js';

describe('lookupRateLimitOptions', () => {
  it('defaults to 60 lookups per minute', () => {
    expect(lookupRateLimitOptions({})).toMatchObject({
      throttlers: [{ limit: 60, ttl: 60_000 }],
    });
  });

  it('reads LOOKUP_RATE_LIMIT and LOOKUP_RATE_WINDOW_MS', () => {
    expect(
      lookupRateLimitOptions({
        LOOKUP_RATE_LIMIT: '5',
        LOOKUP_RATE_WINDOW_MS: '1000',
      }),
    ).toMatchObject({ throttlers: [{ limit: 5, ttl: 1_000 }] });
  });

  it('fails fast on invalid values', () => {
    expect(() => lookupRateLimitOptions({ LOOKUP_RATE_LIMIT: '0' })).toThrow(
      'Invalid lookup rate limit configuration',
    );
    expect(() =>
      lookupRateLimitOptions({ LOOKUP_RATE_WINDOW_MS: 'a minute' }),
    ).toThrow('Invalid lookup rate limit configuration');
  });
});
