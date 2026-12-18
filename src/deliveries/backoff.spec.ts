import { retryDelayMs } from './backoff.js';

const options = { baseDelayMs: 4_000, maxDelayMs: 60_000 };
const lowest = () => 0;
const highest = () => 0.999999;

describe('retryDelayMs', () => {
  it('doubles the ceiling with every attempt', () => {
    const ceilings = [1, 2, 3, 4].map((attempt) =>
      retryDelayMs(attempt, options, highest),
    );
    expect(ceilings).toEqual([4_000, 8_000, 16_000, 32_000]);
  });

  it('never exceeds the max delay', () => {
    expect(retryDelayMs(10, options, highest)).toBe(60_000);
    expect(retryDelayMs(1_000, options, highest)).toBe(60_000);
  });

  it('jitters within the upper half of the ceiling', () => {
    expect(retryDelayMs(1, options, lowest)).toBe(2_000);
    expect(retryDelayMs(3, options, lowest)).toBe(8_000);
    for (let i = 0; i < 100; i++) {
      const delay = retryDelayMs(2, options);
      expect(delay).toBeGreaterThanOrEqual(4_000);
      expect(delay).toBeLessThanOrEqual(8_000);
    }
  });
});
