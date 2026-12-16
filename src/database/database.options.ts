import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { DataSourceOptions } from 'typeorm';

import { OutboxEventEntity } from './entities/outbox-event.entity';
import { PaymentEntity } from './entities/payment.entity';
import { WebhookReceiptEntity } from './entities/webhook-receipt.entity';
import { InitialPaymentSchema1724000000000 } from './migrations/1724000000000-initial-payment-schema';
import { AddOutboxObservability1724000001000 } from './migrations/1724000001000-add-outbox-observability';
import { RemoveOutboxTraceColumns1724000002000 } from './migrations/1724000002000-remove-outbox-trace-columns';
import { SwitchToPayos1724000003000 } from './migrations/1724000003000-switch-to-payos';
import { AddPayosReconciliation1724000004000 } from './migrations/1724000004000-add-payos-reconciliation';
import { AddOrderPaymentClosures1724000005000 } from './migrations/1724000005000-add-order-payment-closures';
import { AddRefundCases1724000006000 } from './migrations/1724000006000-add-refund-cases';

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Giá trị cấu hình số nguyên dương không hợp lệ: ${value}`);
  }
  return parsed;
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Thiếu biến môi trường ${name} của Payment Service`);
  }
  return value;
}

export function paymentDatabaseOptions(): TypeOrmModuleOptions &
  DataSourceOptions {
  const sslEnabled = process.env.PAYMENT_DB_SSL?.toLowerCase() === 'true';

  return {
    type: 'postgres',
    host: process.env.PAYMENT_DB_HOST?.trim() || '127.0.0.1',
    port: positiveInteger(process.env.PAYMENT_DB_PORT, 5432),
    username: requiredEnvironment('PAYMENT_DB_USER'),
    password: requiredEnvironment('PAYMENT_DB_PASSWORD'),
    database: requiredEnvironment('PAYMENT_DB_NAME'),
    entities: [PaymentEntity, WebhookReceiptEntity, OutboxEventEntity],
    migrations: [
      InitialPaymentSchema1724000000000,
      AddOutboxObservability1724000001000,
      RemoveOutboxTraceColumns1724000002000,
      SwitchToPayos1724000003000,
      AddPayosReconciliation1724000004000,
      AddOrderPaymentClosures1724000005000,
      AddRefundCases1724000006000,
    ],
    migrationsRun:
      process.env.PAYMENT_DB_RUN_MIGRATIONS?.toLowerCase() !== 'false',
    migrationsTableName: 'payment_migrations',
    migrationsTransactionMode: 'all',
    synchronize: false,
    retryAttempts: 10,
    retryDelay: 3000,
    poolSize: 10,
    connectTimeoutMS: 5_000,
    extra: {
      idleTimeoutMillis: 30_000,
      // Câu lệnh hoặc transaction treo không được giữ kết nối của pool vô thời hạn.
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 15_000,
    },
    ssl: sslEnabled ? { rejectUnauthorized: true } : false,
  };
}
