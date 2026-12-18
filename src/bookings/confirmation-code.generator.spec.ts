import {
  CODE_PATTERN,
  ConfirmationCodeGenerator,
} from './confirmation-code.generator.js';

describe('ConfirmationCodeGenerator', () => {
  const generator = new ConfirmationCodeGenerator();

  it('generates 5-character lowercase alphanumeric codes', () => {
    for (let i = 0; i < 1_000; i++) {
      expect(generator.generate()).toMatch(CODE_PATTERN);
    }
  });

  it('spreads codes across the space (no obvious repetition)', () => {
    const codes = new Set(
      Array.from({ length: 1_000 }, () => generator.generate()),
    );
    // 1,000 draws from ~60M codes: a repeat is very unlikely, many would mean a bug.
    expect(codes.size).toBeGreaterThanOrEqual(998);
  });
});
