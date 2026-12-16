import { Injectable } from '@nestjs/common';
import { DataSource, type QueryResult } from 'typeorm';

/** Sự kiện vừa nhận, đủ để publisher gửi và hẹn lại. */
export interface ClaimedOutboxEvent {
  id: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  request_id: string | null;
  attempt_count: number;
}

/** Toàn bộ truy vấn bảng `outbox_events` của publisher. */
@Injectable()
export class OutboxRepository {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Nhận tối đa 20 sự kiện đến hạn và hoãn chúng 30 giây; worker khác bỏ qua dòng đang bị
   * khóa (`SKIP LOCKED`). SQL thuần vì QueryBuilder không ghép được UPDATE với CTE
   * `FOR UPDATE SKIP LOCKED` thành một câu lệnh.
   */
  async claimBatch(): Promise<ClaimedOutboxEvent[]> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      const rawResult: unknown = await queryRunner.query(
        `
          WITH candidates AS (
            SELECT id
            FROM outbox_events
            WHERE published_at IS NULL
              AND failed_at IS NULL
              AND next_attempt_at <= now()
            ORDER BY created_at
            FOR UPDATE SKIP LOCKED
            LIMIT 20
          )
          UPDATE outbox_events AS event
          SET attempt_count = event.attempt_count + 1,
              next_attempt_at = now() + interval '30 seconds'
          FROM candidates
          WHERE event.id = candidates.id
          RETURNING event.id, event.aggregate_id, event.event_type,
                    event.payload, event.request_id, event.attempt_count
        `,
        [],
        true,
      );
      const result = rawResult as QueryResult<ClaimedOutboxEvent>;
      return result.records;
    } finally {
      await queryRunner.release();
    }
  }

  async markPublished(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE outbox_events
           SET published_at = now(), last_error = NULL
           WHERE id = $1 AND published_at IS NULL AND failed_at IS NULL`,
      [id],
    );
  }

  /** Ghi lỗi và hẹn gửi lại sau `delaySeconds`; `exhausted` thì đánh dấu thất bại hẳn. */
  async recordFailure(
    id: string,
    lastError: string,
    delaySeconds: number,
    exhausted: boolean,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE outbox_events
       SET last_error = $2,
           next_attempt_at = now() + ($3 * interval '1 second'),
           failed_at = CASE WHEN $4 THEN now() ELSE failed_at END
       WHERE id = $1 AND published_at IS NULL AND failed_at IS NULL`,
      [id, lastError, delaySeconds, exhausted],
    );
  }
}
