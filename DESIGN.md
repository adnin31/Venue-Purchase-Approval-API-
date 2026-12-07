# Design notes

## Isolation & locking

Every decision runs in one `READ COMMITTED` transaction (`DatabaseService.withTransaction`) that takes two
row locks, always in the same order — **request first, then venue** — so two approvals can never deadlock.

1. `SELECT … FROM purchase_requests WHERE id = $1 FOR UPDATE` — serialises everything that touches one request.
   Visibility (404), role/self-approval (403) and status (409 / idempotent no-op) are evaluated **after** this
   lock, so a retry that waited on it sees the committed status and becomes a no-op instead of a second debit.
2. APPROVE only: a conditional decrement
   `UPDATE venues SET remaining_budget_minor = remaining_budget_minor - $amt WHERE id=… AND tenant_id=… AND remaining_budget_minor >= $amt`.
   The UPDATE takes the venue row lock itself. Under READ COMMITTED, a transaction that was waiting on that lock
   re-evaluates the `WHERE` against the freshly committed row, so the second of two 6000 approvals on a 10000
   budget sees 4000, matches 0 rows and returns `409 INSUFFICIENT_BUDGET`. No `SERIALIZABLE` retries needed.
3. `UPDATE purchase_requests … WHERE id = $1 AND status = 'SUBMITTED'` + audit insert on the same client.
4. `COMMIT`; any throw (including a business 409 after the debit, or a failing audit insert) → `ROLLBACK`.

Proven by `test/concurrency.e2e-spec.ts` against real Postgres, each scenario repeated 5× with a reset:
parallel 2×6000 (C01–C03), 5 parallel retries of the same approval (C04), APPROVE vs REJECT racing (C05),
A1 and A2 in parallel not blocking each other (C06), and a rollback test that overrides `AuditRepository`
(Nest `overrideProvider`) to throw on `APPROVED` — budget, status and audit stay untouched (C07), and a later
approval succeeds cleanly (C08). X01 holds the venue lock to force both approvals to queue on it.
No debug flag exists in production code.

## Ownership boundaries

- **Identity** comes only from the bearer token (static map in `src/auth/users.ts`). `tenantId`, `createdBy`,
  `status`, `totalMinor` are never accepted from the body: `forbidNonWhitelisted` turns them into 400.
- **Visibility** is one function, `canSee()` (`src/auth/policy.ts`): same tenant, and requester → own requests,
  approver/viewer → requests in their venues. Everything outside it is `404`, byte-identical to an unknown id,
  so guessed ids from A2/B1 leak nothing. `403` is used only for visible resources with a forbidden action.
- **Check order** per endpoint: 401 (guard) → 400 (pipe / currency / overflow) → 404 → 403 → 409.
- **Defence in depth in the DB:**
  - composite FK `(venue_id, tenant_id) → venues(id, tenant_id)`: a request cannot land on another tenant's venue;
  - `CHECK (remaining_budget_minor >= 0)`: budget can't go negative even if the conditional UPDATE were removed;
  - `UNIQUE (request_id, to_status)` on audit: a second APPROVED event for the same request fails;
  - `CHECK (decided_by <> created_by)`: no self-approval even from a buggy code path;
  - `CHECK (line_total_minor = quantity * unit_price_minor)`, status/timestamp consistency checks.
  Any constraint violation that still escapes is mapped to `409 CONSTRAINT_VIOLATION`, never a 500.
- No RLS: tenant boundary is enforced at guard + service (`tenant_id` in every query) + composite FK.

## Reporting index

`GET /venues/:id/summary` is a single `GROUP BY status` query.

- `purchase_requests (tenant_id, venue_id, status) INCLUDE (total_minor)` — approver/viewer summary is an
  index-only scan: the filter columns lead, `status` groups, and `total_minor` is carried in the leaf so the
  heap is not touched for the sum.
- `purchase_requests (created_by, venue_id)` — requester-scoped summary ("my requests in this venue").
- Venue budget is a single PK lookup. Totals are `bigint` minor units; `sum()` is cast back to `bigint`
  and bounded by `Number.MAX_SAFE_INTEGER` so the driver can return JS numbers safely.
