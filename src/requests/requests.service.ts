import { Injectable } from '@nestjs/common';
import { AuditEventRow, AuditRepository } from '../audit/audit.repository';
import { canSee, canSeeVenue } from '../auth/policy';
import { AuthUser } from '../auth/users';
import { AppException, forbidden, notFound } from '../common/app-exception';
import { DatabaseService, Queryable } from '../db/database.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { DecisionDto } from './dto/decision.dto';
import { computeTotals } from './money';
import { ItemRow, RequestRow, RequestStatus } from './request.types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RequestsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditRepository,
  ) {}

  // ---------------------------------------------------------------- create
  async create(user: AuthUser, dto: CreateRequestDto) {
    // 400s first (validation already ran in the pipe)
    const currency = dto.currency ?? 'SGD';
    if (currency !== 'SGD') {
      throw new AppException(400, 'UNSUPPORTED_CURRENCY', 'Only SGD is supported');
    }
    const { lines, totalMinor } = computeTotals(dto.items);
    // 404: venue outside the user's scope does not exist for them
    if (!canSeeVenue(user, dto.venueId)) throw notFound('Venue');
    // 403: visible but not allowed
    if (user.role === 'viewer') throw forbidden('Viewers cannot create requests');

    return this.db.withTransaction(async (tx) => {
      const venue = await tx.query('SELECT id FROM venues WHERE id = $1 AND tenant_id = $2', [
        dto.venueId,
        user.tenantId,
      ]);
      if (venue.rowCount === 0) throw notFound('Venue');

      const { rows } = await tx.query<RequestRow>(
        `INSERT INTO purchase_requests (tenant_id, venue_id, created_by, status, currency, total_minor)
         VALUES ($1, $2, $3, 'DRAFT', $4, $5)
         RETURNING *`,
        [user.tenantId, dto.venueId, user.id, currency, totalMinor],
      );
      const request = rows[0];

      for (const [i, line] of lines.entries()) {
        await tx.query(
          `INSERT INTO purchase_request_items
             (request_id, line_no, description, quantity, unit_price_minor, line_total_minor)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [request.id, i + 1, line.description.trim(), line.quantity, line.unitPriceMinor, line.lineTotalMinor],
        );
      }
      await this.audit.insert(tx, { requestId: request.id, actorId: user.id, fromStatus: null, toStatus: 'DRAFT' });
      return this.present(tx, request);
    });
  }

  // ---------------------------------------------------------------- submit
  async submit(user: AuthUser, id: string) {
    return this.db.withTransaction(async (tx) => {
      const request = await this.loadVisible(tx, user, id, true);
      if (user.role === 'viewer') throw forbidden('Viewers cannot submit requests');
      if (request.created_by !== user.id) throw forbidden('Only the creator can submit this request');
      if (request.status !== 'DRAFT') {
        throw new AppException(409, 'INVALID_TRANSITION', `Cannot submit a ${request.status} request`);
      }

      const { rows } = await tx.query<RequestRow>(
        `UPDATE purchase_requests SET status = 'SUBMITTED', submitted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING *`,
        [id],
      );
      await this.audit.insert(tx, { requestId: id, actorId: user.id, fromStatus: 'DRAFT', toStatus: 'SUBMITTED' });
      return this.present(tx, rows[0]);
    });
  }

  // ---------------------------------------------------------------- decision
  /**
   * Lock order is fixed: request row (SELECT ... FOR UPDATE) then venue row (UPDATE).
   * All checks run AFTER the request lock, so a concurrent retry sees the committed status.
   */
  async decide(user: AuthUser, id: string, dto: DecisionDto) {
    const target: RequestStatus = dto.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';

    return this.db.withTransaction(async (tx) => {
      const request = await this.loadVisible(tx, user, id, true); // 404
      if (user.role !== 'approver') throw forbidden('Only approvers can decide'); // 403
      if (request.created_by === user.id) throw forbidden('Approvers cannot decide their own request');

      if (request.status === target) return this.present(tx, request); // idempotent no-op
      if (request.status === 'DRAFT') {
        throw new AppException(409, 'INVALID_TRANSITION', 'Request has not been submitted');
      }
      if (request.status !== 'SUBMITTED') {
        throw new AppException(409, 'CONFLICTING_DECISION', `Request is already ${request.status}`);
      }

      if (target === 'APPROVED') {
        // Conditional decrement: takes the venue row lock and checks budget atomically.
        const debit = await tx.query(
          `UPDATE venues
              SET remaining_budget_minor = remaining_budget_minor - $1
            WHERE id = $2 AND tenant_id = $3
              AND remaining_budget_minor >= $1
            RETURNING remaining_budget_minor`,
          [request.total_minor, request.venue_id, request.tenant_id],
        );
        if (debit.rowCount === 0) {
          throw new AppException(409, 'INSUFFICIENT_BUDGET', 'Venue budget is insufficient for this request');
        }
      }

      const { rows } = await tx.query<RequestRow>(
        `UPDATE purchase_requests
            SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
          WHERE id = $1 AND status = 'SUBMITTED'
          RETURNING *`,
        [id, target, user.id, dto.note ?? null],
      );
      await this.audit.insert(tx, {
        requestId: id,
        actorId: user.id,
        fromStatus: 'SUBMITTED',
        toStatus: target,
        note: dto.note ?? null,
      });
      return this.present(tx, rows[0]);
    });
  }

  // ---------------------------------------------------------------- read
  async get(user: AuthUser, id: string) {
    const request = await this.loadVisible(this.db, user, id, false);
    return this.present(this.db, request);
  }

  // ---------------------------------------------------------------- helpers
  /** Loads a request the user may see; anything else (missing, other tenant, out of scope) is 404. */
  private async loadVisible(db: Queryable, user: AuthUser, id: string, forUpdate: boolean): Promise<RequestRow> {
    if (!UUID_RE.test(id)) throw notFound('Request');
    const { rows } = await db.query<RequestRow>(
      `SELECT * FROM purchase_requests WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
      [id],
    );
    const request = rows[0];
    if (!request || !canSee(user, request)) throw notFound('Request');
    return request;
  }

  private async present(db: Queryable, r: RequestRow) {
    const items = await db.query<ItemRow>(
      `SELECT id, line_no, description, quantity, unit_price_minor, line_total_minor
         FROM purchase_request_items WHERE request_id = $1 ORDER BY line_no`,
      [r.id],
    );
    const audit = await this.audit.listForRequest(db, r.id);
    return {
      id: r.id,
      tenantId: r.tenant_id,
      venueId: r.venue_id,
      createdBy: r.created_by,
      status: r.status,
      currency: r.currency,
      totalMinor: r.total_minor,
      decisionNote: r.decision_note,
      decidedBy: r.decided_by,
      createdAt: r.created_at,
      submittedAt: r.submitted_at,
      decidedAt: r.decided_at,
      items: items.rows.map((i) => ({
        id: i.id,
        lineNo: i.line_no,
        description: i.description,
        quantity: i.quantity,
        unitPriceMinor: i.unit_price_minor,
        lineTotalMinor: i.line_total_minor,
      })),
      auditTrail: audit.map((a: AuditEventRow) => ({
        id: a.id,
        actorId: a.actor_id,
        fromStatus: a.from_status,
        toStatus: a.to_status,
        note: a.note,
        createdAt: a.created_at,
      })),
    };
  }
}
