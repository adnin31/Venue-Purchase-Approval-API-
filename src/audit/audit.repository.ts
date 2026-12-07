import { Injectable } from '@nestjs/common';
import { Queryable } from '../db/database.service';
import { RequestStatus } from '../requests/request.types';

export interface AuditEventInput {
  requestId: string;
  actorId: string;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus;
  note?: string | null;
}

export interface AuditEventRow {
  id: number;
  actor_id: string;
  from_status: RequestStatus | null;
  to_status: RequestStatus;
  note: string | null;
  created_at: Date;
}

/**
 * Always called with the transaction's client so the audit row commits or rolls back
 * together with the state change. Plain Nest provider -> tests can override it to force failures.
 */
@Injectable()
export class AuditRepository {
  async insert(db: Queryable, e: AuditEventInput): Promise<void> {
    await db.query(
      `INSERT INTO request_audit_events (request_id, actor_id, from_status, to_status, note)
       VALUES ($1, $2, $3, $4, $5)`,
      [e.requestId, e.actorId, e.fromStatus, e.toStatus, e.note ?? null],
    );
  }

  async listForRequest(db: Queryable, requestId: string): Promise<AuditEventRow[]> {
    const { rows } = await db.query<AuditEventRow>(
      `SELECT id, actor_id, from_status, to_status, note, created_at
         FROM request_audit_events WHERE request_id = $1 ORDER BY id`,
      [requestId],
    );
    return rows;
  }
}
