import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

import { bigintNumberTransformer, PaymentEntity } from './payment.entity';

export type RefundSource = 'PAYMENT_REVIEW' | 'ORDER_UNAPPLIED';
export type RefundStatus = 'OPEN' | 'REFUNDED' | 'DISMISSED';

@Entity({ name: 'refund_cases' })
@Check('ck_refund_cases_amount', '"amount" > 0')
@Check(
  'ck_refund_cases_source',
  `"source" IN ('PAYMENT_REVIEW', 'ORDER_UNAPPLIED')`,
)
@Check(
  'ck_refund_cases_status',
  `"status" IN ('OPEN', 'REFUNDED', 'DISMISSED')`,
)
@Check(
  'ck_refund_cases_resolution',
  `("status" = 'OPEN') = ("resolved_at" IS NULL)`,
)
@Unique('uq_refund_cases_event', ['providerEventId'])
// Migration tạo index với created_at DESC; TypeORM không mô tả được chiều sắp xếp.
@Index('idx_refund_cases_status_created', ['status', 'createdAt'])
export class RefundCaseEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ name: 'provider_event_id', type: 'varchar', length: 128 })
  providerEventId!: string;

  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId!: string | null;

  /** Chỉ để khai báo khóa ngoại; code đọc và ghi qua `paymentId`. */
  @ManyToOne(() => PaymentEntity, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'payment_id',
    foreignKeyConstraintName: 'fk_refund_cases_payment',
  })
  payment?: PaymentEntity;

  @Column({ name: 'order_id', type: 'varchar', length: 64, nullable: true })
  orderId!: string | null;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amount!: number;

  @Column({ type: 'varchar', length: 255 })
  reason!: string;

  @Column({ type: 'varchar', length: 24 })
  source!: RefundSource;

  @Column({ type: 'varchar', length: 16, default: 'OPEN' })
  status!: RefundStatus;

  @Column({ name: 'resolved_by', type: 'varchar', length: 64, nullable: true })
  resolvedBy!: string | null;

  @Column({
    name: 'resolution_note',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  resolutionNote!: string | null;

  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
