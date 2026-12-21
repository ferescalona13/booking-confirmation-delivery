import {
  DEV_WEBHOOK_SECRET,
  SIGNATURE_HEADER,
  signWebhook,
  TIMESTAMP_HEADER,
} from '../src/common/webhook-signature.js';
import { Harness } from './support/harness.js';

const GUEST = 'ana@example.com';

/** What an attacker who knows the webhook URL would send. */
function message(baseUrl: string) {
  return JSON.stringify({
    deliveryId: 'fake-delivery',
    confirmationCode: 'fake1',
    reservationId: 'R0000',
    guest: GUEST,
    contact: { channel: 'push', address: GUEST },
    attempt: 1,
    ackUrl: `${baseUrl}/deliveries/00000000-0000-4000-8000-000000000000/ack`,
    ackToken: 'x',
  });
}

const now = () => String(Math.floor(Date.now() / 1000));

describe('Signed webhooks (e2e)', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await Harness.start();
  });

  afterEach(async () => {
    await harness.close();
  });

  function postWebhook(body: string, headers: Record<string, string>) {
    return fetch(`${harness.baseUrl}/simulator/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
  }

  async function expectRejected(response: Response, reason: string) {
    expect(response.status).toBe(401);
    expect((await response.json()).message).toBe(reason);
    // Nothing reached the phone.
    const device = await fetch(`${harness.baseUrl}/simulator/guests/${GUEST}`);
    expect(device.status).toBe(404);
  }

  it('real deliveries are signed and accepted, by push, SMS and email', async () => {
    await harness.book('R123', GUEST);
    await harness.book('R456', 'bob@example.com', '+34600111222');
    await harness.book('R789', 'eve@example.com', 'eve@example.com');
    await harness.deliverRound();

    for (const reservation of ['R123', 'R456', 'R789']) {
      const code = await harness.codeFor(reservation);
      expect((await harness.lookup(code)).delivery.status).toBe('ACKNOWLEDGED');
    }
  });

  it('rejects an unsigned message', async () => {
    const response = await postWebhook(message(harness.baseUrl), {});
    await expectRejected(response, 'Missing webhook signature');
  });

  it('rejects a message signed with the wrong secret', async () => {
    const body = message(harness.baseUrl);
    const ts = now();
    const response = await postWebhook(body, {
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signWebhook('an-attacker-guessed-secret', ts, body),
    });
    await expectRejected(response, 'Invalid webhook signature');
  });

  it('rejects a correctly signed message that was modified', async () => {
    const original = message(harness.baseUrl);
    const ts = now();
    const signature = signWebhook(DEV_WEBHOOK_SECRET, ts, original);
    const modified = original.replace('fake1', 'fake2');

    const response = await postWebhook(modified, {
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signature,
    });
    await expectRejected(response, 'Invalid webhook signature');
  });

  it('rejects a replay of an old, correctly signed message', async () => {
    const body = message(harness.baseUrl);
    const tenMinutesAgo = String(Math.floor(Date.now() / 1000) - 600);

    const response = await postWebhook(body, {
      [TIMESTAMP_HEADER]: tenMinutesAgo,
      [SIGNATURE_HEADER]: signWebhook(DEV_WEBHOOK_SECRET, tenMinutesAgo, body),
    });
    await expectRejected(
      response,
      'Webhook timestamp is too old or in the future',
    );
  });

  it('still validates the body of a signed message', async () => {
    const body = '{}';
    const ts = now();
    const response = await postWebhook(body, {
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signWebhook(DEV_WEBHOOK_SECRET, ts, body),
    });
    expect(response.status).toBe(400);
  });
});
