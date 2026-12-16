import type { ConfigService } from '@nestjs/config';

import { appLogger } from '../../common/logging/logger';
import type { RabbitMQService } from '../rabbitmq/rabbitmq.service';
import { OutboxPublisher } from './outbox.publisher';
import type { ClaimedOutboxEvent, OutboxRepository } from './outbox.repository';

function fakeOutbox(event: ClaimedOutboxEvent) {
  return {
    claimBatch: jest.fn().mockResolvedValue([event]),
    markPublished: jest.fn().mockResolvedValue(undefined),
    recordFailure: jest.fn().mockResolvedValue(undefined),
  };
}

describe('OutboxPublisher logging', () => {
  afterEach(() => jest.restoreAllMocks());

  it('giữ request ID và chỉ ghi detailed error khi hết retry', async () => {
    const event: ClaimedOutboxEvent = {
      id: '5ad62f76-3ca1-46cb-ab36-9696b40e50d1',
      aggregateId: '4ca949f2-005b-4a1a-9168-6519f0a19777',
      eventType: 'payment.succeeded.v1',
      payload: { eventType: 'payment.succeeded.v1' },
      requestId: 'req-outbox',
      attemptCount: 1,
    };
    const outbox = fakeOutbox(event);
    const publish = jest
      .fn()
      .mockRejectedValue(new Error('broker unavailable'));
    const rabbitMQ = {
      isReady: jest.fn().mockReturnValue(true),
      publish,
    } as unknown as RabbitMQService;
    const config = {
      get: jest.fn((name: string) =>
        name === 'PAYMENT_OUTBOX_MAX_ATTEMPTS' ? '1' : undefined,
      ),
    } as unknown as ConfigService;
    const errorSpy = jest.spyOn(appLogger, 'error').mockImplementation();
    const publisher = new OutboxPublisher(
      outbox as unknown as OutboxRepository,
      rabbitMQ,
      config,
    );

    await publisher.flush();

    expect(publish).toHaveBeenCalledWith(
      'canteen.payment.succeeded.v1',
      event.payload,
      {
        messageId: event.id,
        correlationId: event.aggregateId,
        requestId: event.requestId,
      },
    );
    expect(outbox.recordFailure).toHaveBeenCalledWith(
      event.id,
      'broker unavailable',
      2,
      true,
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toMatchObject({
      'event.name': 'payment.outbox.publish.exhausted',
      'error.code': 'OUTBOX_PUBLISH_EXHAUSTED',
    });
  });

  it('mặc định retry vô hạn và không đánh dấu failed_at', async () => {
    const event: ClaimedOutboxEvent = {
      id: '5ad62f76-3ca1-46cb-ab36-9696b40e50d1',
      aggregateId: '4ca949f2-005b-4a1a-9168-6519f0a19777',
      eventType: 'payment.succeeded.v1',
      payload: { eventType: 'payment.succeeded.v1' },
      requestId: null,
      attemptCount: 99,
    };
    const outbox = fakeOutbox(event);
    const rabbitMQ = {
      isReady: jest.fn().mockReturnValue(true),
      publish: jest.fn().mockRejectedValue(new Error('broker unavailable')),
    } as unknown as RabbitMQService;
    const config = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;
    const warnSpy = jest.spyOn(appLogger, 'warn').mockImplementation();
    const publisher = new OutboxPublisher(
      outbox as unknown as OutboxRepository,
      rabbitMQ,
      config,
    );

    await publisher.flush();

    expect(outbox.recordFailure).toHaveBeenCalledWith(
      event.id,
      'broker unavailable',
      256,
      false,
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
