import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';

import { PaymentEntity } from './payment.entity';

@Entity({ name: 'outbox_events' })
@Index('idx_outbox_pending', ['publishedAt', 'nextAttemptAt'])
export class OutboxEventEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ name: 'aggregate_id', type: 'uuid' })
  aggregateId!: string;

  /** Chỉ để khai báo khóa ngoại; code đọc và ghi qua `aggregateId`. */
  @ManyToOne(() => PaymentEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'aggregate_id',
    foreignKeyConstraintName: 'fk_outbox_payment',
  })
  payment?: PaymentEntity;

  @Column({ name: 'event_type', type: 'varchar', length: 80 })
  eventType!: string;

  @Column({ type: 'smallint', default: 1 })
  version!: number;

  /** Chuyển nguyên văn sang RabbitMQ, code không đọc khóa bên trong. */
  @Column({ type: 'jsonb' })
  payload!: object;

  @Column({ name: 'request_id', type: 'varchar', length: 128, nullable: true })
  requestId!: string | null;

  @Column({ name: 'attempt_count', type: 'integer', default: 0 })
  attemptCount!: number;

  @Column({
    name: 'next_attempt_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  nextAttemptAt!: Date;

  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError!: string | null;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  @Column({ name: 'failed_at', type: 'timestamptz', nullable: true })
  failedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
