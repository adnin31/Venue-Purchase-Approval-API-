import { Injectable } from '@nestjs/common';
import { canSeeVenue } from '../auth/policy';
import { AuthUser } from '../auth/users';
import { notFound } from '../common/app-exception';
import { DatabaseService } from '../db/database.service';
import { RequestStatus, STATUSES } from '../requests/request.types';

type Bucket = { count: number; totalMinor: number };

@Injectable()
export class VenuesService {
  constructor(private readonly db: DatabaseService) {}

  async summary(user: AuthUser, venueId: string) {
    if (!canSeeVenue(user, venueId)) throw notFound('Venue');
    const venue = await this.db.query<{ remaining_budget_minor: number }>(
      'SELECT remaining_budget_minor FROM venues WHERE id = $1 AND tenant_id = $2',
      [venueId, user.tenantId],
    );
    if (venue.rowCount === 0) throw notFound('Venue');

    // Requesters only count their own requests (uses the (created_by, venue_id) index);
    // approvers/viewers count the whole venue (index-only scan on the summary index).
    const ownOnly = user.role === 'requester';
    const { rows } = await this.db.query<{ status: RequestStatus; count: number; total_minor: number }>(
      `SELECT status, count(*) AS count, COALESCE(sum(total_minor), 0)::bigint AS total_minor
         FROM purchase_requests
        WHERE tenant_id = $1 AND venue_id = $2 ${ownOnly ? 'AND created_by = $3' : ''}
        GROUP BY status`,
      ownOnly ? [user.tenantId, venueId, user.id] : [user.tenantId, venueId],
    );

    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, { count: 0, totalMinor: 0 }])) as Record<
      RequestStatus,
      Bucket
    >;
    for (const r of rows) byStatus[r.status] = { count: r.count, totalMinor: r.total_minor };

    return ownOnly
      ? { venueId, byStatus }
      : { venueId, byStatus, remainingBudgetMinor: venue.rows[0].remaining_budget_minor };
  }
}
