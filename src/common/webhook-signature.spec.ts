import {
  DEV_WEBHOOK_SECRET,
  SIGNATURE_TOLERANCE_MS,
  signWebhook,
  verifyWebhook,
  webhookSecretFrom,
} from './webhook-signature.js';

const SECRET = 'a-test-secret-of-some-length';
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const TS = String(NOW / 1000);
const BODY = Buffer.from('{"confirmationCode":"a2b34"}');

function headers(timestamp = TS, secret = SECRET, body: Buffer = BODY) {
  return { timestamp, signature: signWebhook(secret, timestamp, body) };
}

describe('webhook signatures', () => {
  it('accepts a message signed with the shared secret', () => {
    expect(verifyWebhook(SECRET, headers(), BODY, NOW)).toBe('valid');
  });

  it('uses the sha256=<hex> format', () => {
    expect(signWebhook(SECRET, TS, BODY)).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it('rejects a message signed with another secret (forged)', () => {
    const forged = headers(TS, 'not-the-shared-secret');
    expect(verifyWebhook(SECRET, forged, BODY, NOW)).toBe('invalid');
  });

  it('rejects a message whose body changed after signing', () => {
    const tampered = Buffer.from('{"confirmationCode":"zzzzz"}');
    expect(verifyWebhook(SECRET, headers(), tampered, NOW)).toBe('invalid');
  });

  it('rejects a changed timestamp, since it is part of what is signed', () => {
    const { signature } = headers();
    const later = String(Number(TS) + 60);
    expect(
      verifyWebhook(SECRET, { timestamp: later, signature }, BODY, NOW),
    ).toBe('invalid');
  });

  it('rejects messages older or newer than the tolerance (replays)', () => {
    const tooOld = String((NOW - SIGNATURE_TOLERANCE_MS - 1_000) / 1000);
    const tooNew = String((NOW + SIGNATURE_TOLERANCE_MS + 1_000) / 1000);
    expect(verifyWebhook(SECRET, headers(tooOld), BODY, NOW)).toBe('expired');
    expect(verifyWebhook(SECRET, headers(tooNew), BODY, NOW)).toBe('expired');

    const justInTime = String((NOW - SIGNATURE_TOLERANCE_MS + 1_000) / 1000);
    expect(verifyWebhook(SECRET, headers(justInTime), BODY, NOW)).toBe('valid');
  });

  it('reports missing headers', () => {
    expect(verifyWebhook(SECRET, {}, BODY, NOW)).toBe('missing');
    expect(verifyWebhook(SECRET, { timestamp: TS }, BODY, NOW)).toBe('missing');
  });

  it('rejects a non-numeric timestamp', () => {
    expect(verifyWebhook(SECRET, headers('yesterday'), BODY, NOW)).toBe(
      'expired',
    );
  });

  describe('webhookSecretFrom', () => {
    it('uses WEBHOOK_SECRET when set', () => {
      expect(webhookSecretFrom({ WEBHOOK_SECRET: SECRET })).toEqual({
        secret: SECRET,
        isDevDefault: false,
      });
    });

    it('falls back to the development secret, and says so', () => {
      expect(webhookSecretFrom({})).toEqual({
        secret: DEV_WEBHOOK_SECRET,
        isDevDefault: true,
      });
    });

    it('rejects a secret that is too short', () => {
      expect(() => webhookSecretFrom({ WEBHOOK_SECRET: 'short' })).toThrow(
        'at least 16 characters',
      );
    });
  });
});
