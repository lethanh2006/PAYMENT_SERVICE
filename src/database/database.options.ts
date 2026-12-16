import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { DataSourceOptions } from 'typeorm';

import { OrderPaymentClosureEntity } from './entities/order-payment-closure.entity';
import { OutboxEventEntity } from './entities/outbox-event.entity';
import { PaymentEntity } from './entities/payment.entity';
import { RefundCaseEntity } from './entities/refund-case.entity';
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
    entities: [
      OrderPaymentClosureEntity,
      OutboxEventEntity,
      PaymentEntity,
      RefundCaseEntity,
      WebhookReceiptEntity,
    ],
    migrations: [
      InitialPaymentSchema1724000000000,
      AddOutboxObservability1724000001000,
      RemoveOutboxTraceColumns1724000002000,
      SwitchToPayos1724000003000,
      AddPayosReconciliation1724000004000,
      AddOrderPaymentClosures1724000005000,
      AddRefundCases1724000006000,
    ],
    // Schema luôn khớp code lúc khởi động; tắt khi chạy nhiều bản cùng lúc và migrate bằng tay.
    migrationsRun:
      process.env.PAYMENT_DB_RUN_MIGRATIONS?.toLowerCase() !== 'false',
    migrationsTableName: 'payment_migrations',
    // Lỗi giữa chừng thì hủy mọi migration của lần chạy, không để schema dở dang.
    migrationsTransactionMode: 'all',
    // Không cho TypeORM tự sửa schema theo entity (có thể xóa cột cùng dữ liệu).
    synchronize: false,
    // Chờ PostgreSQL khởi động tới khoảng 30 giây thay vì thoát ngay.
    retryAttempts: 10,
    retryDelay: 3000,
    // Mỗi request chỉ chạy vài câu ngắn; 10 kết nối đủ tải và chừa chỗ trong max_connections
    // của PostgreSQL (20–30 ở cụm Kubernetes) cho bản thứ hai, migration và psql.
    poolSize: 10,
    // Driver pg mặc định chờ kết nối vô hạn; database không tới được thì báo lỗi sau 5 giây.
    connectTimeoutMS: 5_000,
    extra: {
      // Giữ kết nối qua các đợt request liên tiếp, trả lại cho PostgreSQL khi rảnh.
      idleTimeoutMillis: 30_000,
      // Câu lệnh hoặc transaction treo không được giữ kết nối của pool vô thời hạn.
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 15_000,
    },
    // Bật SSL thì luôn kiểm tra chứng chỉ server, không chấp nhận chứng chỉ giả.
    ssl: sslEnabled ? { rejectUnauthorized: true } : false,
  };
}
