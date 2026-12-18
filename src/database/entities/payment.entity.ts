import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum PaymentStatus {
  PENDING = 'PENDING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
  REVIEW_REQUIRED = 'REVIEW_REQUIRED',
  REFUNDED = 'REFUNDED',
}

export enum PaymentMethod {
  PAYOS = 'PAYOS',
}

export enum PaymentProvider {
  PAYOS = 'PAYOS',
}

export const bigintNumberTransformer = {
  to: (value: number | null): number | null => value,
  from: (value: string | null): number | null =>
    value === null ? null : Number(value),
};

@Entity({ name: 'payments' })
@Check('ck_payments_amount_positive', '"amount" > 0')
@Check('ck_payments_currency', `"currency" = 'VND'`)
@Check(
  'ck_payments_status',
  `"status" IN ('PENDING', 'SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED', 'REVIEW_REQUIRED', 'REFUNDED')`,
)
@Check('ck_payments_method', `"payment_method" IN ('VIETQR', 'PAYOS')`)
@Check('ck_payments_provider', `"provider" IN ('CASSO', 'PAYOS')`)
// Migration tạo hai index đầu với created_at DESC; TypeORM không mô tả được chiều sắp xếp.
@Index('idx_payments_order_created', ['orderId', 'createdAt'])
@Index('idx_payments_user_created', ['userId', 'createdAt'])
@Index('idx_payments_status_expires', ['status', 'expiresAt'])
@Index('idx_payments_reconcile', ['createdAt'], {
  where: `"status" IN ('PENDING', 'EXPIRED')`,
})
@Index('uq_payments_provider_transaction', ['providerTransactionId'], {
  unique: true,
  where: '"provider_transaction_id" IS NOT NULL',
})
@Index('uq_payments_one_pending_order', ['orderId'], {
  unique: true,
  where: `"status" = 'PENDING'`,
})
@Index('uq_payments_one_success_order', ['orderId'], {
  unique: true,
  where: `"status" = 'SUCCESS'`,
})
export class PaymentEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ name: 'order_id', type: 'varchar', length: 64 })
  orderId!: string;

  @Column({ name: 'user_id', type: 'varchar', length: 64 })
  userId!: string;

  @Column({ name: 'payment_code', type: 'varchar', length: 32, unique: true })
  paymentCode!: string;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amount!: number;

  @Column({ type: 'char', length: 3, default: 'VND' })
  currency!: string;

  @Column({ type: 'varchar', length: 24, default: PaymentStatus.PENDING })
  status!: PaymentStatus;

  @Column({
    name: 'payment_method',
    type: 'varchar',
    length: 24,
    default: PaymentMethod.PAYOS,
  })
  paymentMethod!: PaymentMethod;

  @Column({ type: 'varchar', length: 24, default: PaymentProvider.PAYOS })
  provider!: PaymentProvider;

  @Column({ name: 'transfer_description', type: 'varchar', length: 160 })
  transferDescription!: string;

  @Column({ name: 'qr_code', type: 'text' })
  qrCode!: string;

  @Column({ name: 'checkout_url', type: 'text', nullable: true })
  checkoutUrl!: string | null;

  @Column({
    name: 'payment_link_id',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  paymentLinkId!: string | null;

  @Column({ name: 'destination_account', type: 'varchar', length: 64 })
  destinationAccount!: string;

  @Column({
    name: 'provider_transaction_id',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  providerTransactionId!: string | null;

  @Column({
    name: 'provider_reference',
    type: 'varchar',
    length: 160,
    nullable: true,
  })
  providerReference!: string | null;

  /** Chỉ lưu lại để đối soát, code không đọc khóa bên trong. */
  @Column({ name: 'provider_metadata', type: 'jsonb', nullable: true })
  providerMetadata!: object | null;

  @Column({
    name: 'review_reason',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  reviewReason!: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  /** Trạng thái link phía PayOS ở lần đối soát gần nhất; `null` nếu chưa đối soát. */
  @Column({
    name: 'provider_status',
    type: 'varchar',
    length: 24,
    nullable: true,
  })
  providerStatus!: string | null;

  @Column({ name: 'reconciled_at', type: 'timestamptz', nullable: true })
  reconciledAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
