import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
} from 'typeorm';

import type { ReleaseReason } from '../../common/security/payment-request-context';

/** Đơn đã đóng thanh toán online: không cấp thêm link PayOS cho đơn này. */
@Entity({ name: 'order_payment_closures' })
@Check(
  'ck_order_payment_closures_reason',
  `"reason" IN ('ORDER_CANCELLED', 'PAID_IN_CASH')`,
)
export class OrderPaymentClosureEntity {
  @PrimaryColumn({ name: 'order_id', type: 'varchar', length: 64 })
  orderId!: string;

  @Column({ type: 'varchar', length: 32 })
  reason!: ReleaseReason;

  @CreateDateColumn({ name: 'closed_at', type: 'timestamptz' })
  closedAt!: Date;
}
