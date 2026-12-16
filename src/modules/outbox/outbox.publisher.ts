import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  logException,
  runWithLogContext,
  sanitizeText,
} from '@nrapp/observability';

import { appLogger } from '../../common/logging/logger';
import { RabbitMQService } from '../rabbitmq/rabbitmq.service';
import { type ClaimedOutboxEvent, OutboxRepository } from './outbox.repository';

@Injectable()
export class OutboxPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly intervalMs: number;
  private readonly maxAttempts: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly rabbitMQService: RabbitMQService,
    configService: ConfigService,
  ) {
    const configured = Number(
      configService.get<string>('PAYMENT_OUTBOX_INTERVAL_MS') ?? 1_000,
    );
    this.intervalMs =
      Number.isSafeInteger(configured) && configured >= 250
        ? configured
        : 1_000;
    const configuredMaxAttempts = Number(
      configService.get<string>('PAYMENT_OUTBOX_MAX_ATTEMPTS') ?? 0,
    );
    this.maxAttempts =
      Number.isSafeInteger(configuredMaxAttempts) && configuredMaxAttempts >= 0
        ? configuredMaxAttempts
        : 0;
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.flush(), this.intervalMs);
    this.timer.unref();
    void this.flush();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  async flush(): Promise<void> {
    if (this.running || !this.rabbitMQService.isReady()) {
      return;
    }
    this.running = true;
    try {
      const events = await this.outbox.claimBatch();
      for (const event of events) {
        await this.publishOne(event);
      }
    } catch (error: unknown) {
      logException(
        appLogger,
        'payment.outbox.flush.failed',
        error,
        { 'messaging.system': 'rabbitmq' },
        {
          message: 'Không thể xử lý batch payment outbox',
          classification: {
            statusCode: 500,
            code: 'OUTBOX_FLUSH_FAILED',
            expected: false,
            retryable: true,
          },
        },
      );
    } finally {
      this.running = false;
    }
  }

  private async publishOne(event: ClaimedOutboxEvent): Promise<void> {
    const queueName = 'canteen.payment.succeeded.v1';
    await runWithLogContext(
      {
        request_id: event.request_id ?? undefined,
        'messaging.message.id': event.id,
      },
      async () => {
        try {
          await this.rabbitMQService.publish(queueName, event.payload, {
            messageId: event.id,
            correlationId: event.aggregate_id,
            requestId: event.request_id,
          });
          await this.outbox.markPublished(event.id);
        } catch (error: unknown) {
          await this.recordPublishFailure(event, error);
        }
      },
    );
  }

  private async recordPublishFailure(
    event: ClaimedOutboxEvent,
    error: unknown,
  ): Promise<void> {
    const exhausted =
      this.maxAttempts > 0 && event.attempt_count >= this.maxAttempts;
    const delaySeconds = Math.min(300, 2 ** Math.min(event.attempt_count, 8));
    await this.outbox.recordFailure(
      event.id,
      sanitizeText(toMessage(error)).slice(0, 500),
      delaySeconds,
      exhausted,
    );

    const context = {
      'messaging.system': 'rabbitmq',
      'messaging.destination.name': 'canteen.payment.succeeded.v1',
      'messaging.message.id': event.id,
      'messaging.retry.count': event.attempt_count,
      ...(this.maxAttempts > 0
        ? { 'messaging.retry.max': this.maxAttempts }
        : {}),
    };
    if (exhausted) {
      logException(
        appLogger,
        'payment.outbox.publish.exhausted',
        error,
        context,
        {
          message: 'Payment outbox đã hết số lần phát lại',
          classification: {
            statusCode: 500,
            code: 'OUTBOX_PUBLISH_EXHAUSTED',
            expected: false,
            retryable: false,
          },
        },
      );
      return;
    }

    appLogger.warn(
      {
        ...context,
        'event.name': 'payment.outbox.publish.retry_scheduled',
        'error.code': 'OUTBOX_PUBLISH_RETRY',
      },
      'Đã lên lịch phát lại payment outbox',
    );
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
