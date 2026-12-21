import { loadDeliveryConfig } from './delivery.config.js';

describe('loadDeliveryConfig', () => {
  it('reads values from environment variables', () => {
    const config = loadDeliveryConfig(
      {},
      {
        DELIVERY_WORKER_ENABLED: 'false',
        DELIVERY_BASE_DELAY_MS: '10000',
        GUEST_WEBHOOK_URL: 'http://device.test/hook',
        SMS_GATEWAY_URL: 'http://sms.test/messages',
        EMAIL_PROVIDER_URL: 'http://email.test/send',
      },
    );

    expect(config).toMatchObject({
      workerEnabled: false,
      baseDelayMs: 10_000,
      webhookUrl: 'http://device.test/hook',
      smsGatewayUrl: 'http://sms.test/messages',
      emailProviderUrl: 'http://email.test/send',
    });
  });

  it('fails fast when a send could outlive the shortest retry delay', () => {
    expect(() =>
      loadDeliveryConfig({ baseDelayMs: 2_000, sendTimeoutMs: 1_000 }, {}),
    ).toThrow('DELIVERY_SEND_TIMEOUT_MS');
  });

  it('fails fast on invalid values', () => {
    expect(() =>
      loadDeliveryConfig({}, { DELIVERY_POLL_INTERVAL_MS: 'soon' }),
    ).toThrow('Invalid delivery configuration');
  });
});
