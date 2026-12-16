import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { OutboxEventEntity } from '../../database/entities/outbox-event.entity';

/** Sự kiện vừa nhận, đủ để publisher gửi và hẹn lại. */
export interface ClaimedOutboxEvent {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  requestId: string | null;
  attemptCount: number;
}

/** Toàn bộ truy vấn bảng `outbox_events` của publisher. */
@Injectable()
export class OutboxRepository {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Nhận tối đa 20 sự kiện đến hạn và hoãn chúng 30 giây; worker khác bỏ qua dòng đang bị
   * khóa (`SKIP LOCKED`). SQL thuần: QueryBuilder dựng được CTE này, nhưng phần khóa và các điều
   * kiện vẫn phải viết thành chuỗi SQL ghép vào, nên viết thẳng để đọc trọn một câu lệnh.
   */
  async claimBatch(): Promise<ClaimedOutboxEvent[]> {
    const [rows] = await this.dataSource.query<[ClaimedOutboxEvent[], number]>(
      `WITH candidates AS (
         SELECT id FROM outbox_events
          WHERE published_at IS NULL AND failed_at IS NULL AND next_attempt_at <= now()
          ORDER BY created_at
          FOR UPDATE SKIP LOCKED
          LIMIT 20)
       UPDATE outbox_events AS event
          SET attempt_count = event.attempt_count + 1,
              next_attempt_at = now() + interval '30 seconds'
         FROM candidates
        WHERE event.id = candidates.id
      RETURNING event.id, event.aggregate_id AS "aggregateId", event.event_type AS "eventType",
                event.payload, event.request_id AS "requestId",
                event.attempt_count AS "attemptCount"`,
    );
    return rows;
  }

  async markPublished(id: string): Promise<void> {
    await this.dataSource
      .createQueryBuilder()
      .update(OutboxEventEntity)
      .set({ publishedAt: () => 'now()', lastError: null })
      .where('id = :id', { id })
      .andWhere('published_at IS NULL')
      .andWhere('failed_at IS NULL')
      .execute();
  }

  /** Ghi lỗi và hẹn gửi lại sau `delaySeconds`; `exhausted` thì đánh dấu thất bại hẳn. */
  async recordFailure(
    id: string,
    lastError: string,
    delaySeconds: number,
    exhausted: boolean,
  ): Promise<void> {
    await this.dataSource
      .createQueryBuilder()
      .update(OutboxEventEntity)
      .set({
        lastError,
        nextAttemptAt: () => "now() + :delaySeconds * interval '1 second'",
        ...(exhausted ? { failedAt: () => 'now()' } : {}),
      })
      .where('id = :id', { id })
      .andWhere('published_at IS NULL')
      .andWhere('failed_at IS NULL')
      .setParameter('delaySeconds', delaySeconds)
      .execute();
  }
}
