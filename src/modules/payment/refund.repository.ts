import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

import {
  PaymentEntity,
  PaymentStatus,
} from '../../database/entities/payment.entity';
import {
  RefundCaseEntity,
  type RefundSource,
  type RefundStatus,
} from '../../database/entities/refund-case.entity';

export type RefundOutcome = Exclude<RefundStatus, 'OPEN'>;

export interface RefundCase {
  id: string;
  providerEventId: string;
  paymentId: string | null;
  orderId: string | null;
  amount: number;
  reason: string;
  source: RefundSource;
  status: RefundStatus;
  resolvedBy: string | null;
  resolutionNote: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

export interface NewRefundCase {
  providerEventId: string;
  paymentId: string | null;
  orderId: string | null;
  amount: number;
  reason: string;
  source: RefundSource;
}

export type UnappliedOutcome =
  'OPENED' | 'DUPLICATE' | 'NOT_SUCCESS' | 'UNKNOWN_PAYMENT';

export type ResolveResult =
  | { outcome: 'RESOLVED'; refundCase: RefundCase }
  | { outcome: 'ALREADY_RESOLVED'; refundCase: RefundCase }
  | { outcome: 'NOT_FOUND' };

/**
 * Mở hồ sơ trong transaction của bên gọi; giao dịch đã có hồ sơ thì bỏ qua, nên gọi lại (webhook
 * trùng, Canteen gửi lại) không sinh hồ sơ thứ hai. Trả `true` nếu vừa mở hồ sơ mới. SQL thuần để
 * chỉ bỏ qua đúng trùng `provider_event_id`: `orIgnore()` của TypeORM sinh `ON CONFLICT DO NOTHING`
 * không nêu cột, bỏ qua cả trùng ở ràng buộc khác.
 */
export async function insertRefundCase(
  manager: EntityManager,
  refundCase: NewRefundCase,
): Promise<boolean> {
  const rows = await manager.query<Array<{ id: string }>>(
    `INSERT INTO refund_cases (id, provider_event_id, payment_id, order_id, amount, reason, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (provider_event_id) DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      refundCase.providerEventId,
      refundCase.paymentId,
      refundCase.orderId,
      refundCase.amount,
      refundCase.reason.slice(0, 255),
      refundCase.source,
    ],
  );
  return rows.length > 0;
}

function toRefundCase(refundCase: RefundCaseEntity): RefundCase {
  return {
    id: refundCase.id,
    providerEventId: refundCase.providerEventId,
    paymentId: refundCase.paymentId,
    orderId: refundCase.orderId,
    amount: refundCase.amount,
    reason: refundCase.reason,
    source: refundCase.source,
    status: refundCase.status,
    resolvedBy: refundCase.resolvedBy,
    resolutionNote: refundCase.resolutionNote,
    resolvedAt: refundCase.resolvedAt,
    createdAt: refundCase.createdAt,
  };
}

/** Toàn bộ truy vấn bảng `refund_cases`. */
@Injectable()
export class RefundRepository {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Canteen không áp được tiền của một payment SUCCESS vào đơn (đơn đã huỷ, đã trả, lệch tiền): mở
   * hồ sơ theo mã giao dịch của payment đó. Khoá dòng payment để không chạy đè việc chốt hoàn tiền.
   */
  async openForUnappliedPayment(
    paymentId: string,
    reason: string,
  ): Promise<UnappliedOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const payment = await manager.getRepository(PaymentEntity).findOne({
        where: { id: paymentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payment) {
        return 'UNKNOWN_PAYMENT';
      }
      if (payment.status !== PaymentStatus.SUCCESS) {
        // Đã REFUNDED (hồ sơ đã chốt) hoặc trạng thái lạ: không mở thêm hồ sơ.
        return 'NOT_SUCCESS';
      }
      const opened = await insertRefundCase(manager, {
        providerEventId:
          payment.providerTransactionId ?? `payment:${payment.id}`,
        paymentId: payment.id,
        orderId: payment.orderId,
        amount: payment.amount,
        reason,
        source: 'ORDER_UNAPPLIED',
      });
      return opened ? 'OPENED' : 'DUPLICATE';
    });
  }

  async list(
    status: RefundStatus | undefined,
    limit: number,
  ): Promise<RefundCase[]> {
    const refundCases = await this.dataSource
      .getRepository(RefundCaseEntity)
      .find({
        where: status ? { status } : {},
        order: { createdAt: 'DESC' },
        take: limit,
      });
    return refundCases.map(toRefundCase);
  }

  /**
   * Chốt hồ sơ đúng một lần: câu lệnh chỉ đổi dòng còn OPEN, nên hai nhân viên bấm cùng lúc thì
   * một người thành công, người kia nhận ALREADY_RESOLVED. Hoàn tiền cho khoản Canteen từ chối thì
   * payment chuyển REFUNDED trong cùng transaction.
   */
  async resolve(
    caseId: string,
    outcome: RefundOutcome,
    resolvedBy: string,
    note: string | null,
  ): Promise<ResolveResult> {
    return this.dataSource.transaction(async (manager) => {
      const refundCases = manager.getRepository(RefundCaseEntity);
      const result = await refundCases.update(
        { id: caseId, status: 'OPEN' },
        {
          status: outcome,
          resolvedBy,
          resolutionNote: note,
          resolvedAt: () => 'now()',
        },
      );
      const refundCase = await refundCases.findOneBy({ id: caseId });
      if (!refundCase) {
        return { outcome: 'NOT_FOUND' };
      }
      if (!result.affected) {
        return {
          outcome: 'ALREADY_RESOLVED',
          refundCase: toRefundCase(refundCase),
        };
      }
      if (
        outcome === 'REFUNDED' &&
        refundCase.source === 'ORDER_UNAPPLIED' &&
        refundCase.paymentId
      ) {
        await manager
          .getRepository(PaymentEntity)
          .update(
            { id: refundCase.paymentId, status: PaymentStatus.SUCCESS },
            { status: PaymentStatus.REFUNDED },
          );
      }
      return { outcome: 'RESOLVED', refundCase: toRefundCase(refundCase) };
    });
  }
}
