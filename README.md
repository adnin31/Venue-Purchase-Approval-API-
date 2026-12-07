# Venue Purchase Approval API

NestJS 10 + PostgreSQL 16 API for the purchase-request workflow
`DRAFT → SUBMITTED → APPROVED | REJECTED`, with per-tenant/venue RBAC and an atomic, concurrency-safe
approval that debits the venue budget. Raw SQL via `pg` (no ORM) so every critical query is explicit.

See [DESIGN.md](DESIGN.md) for isolation/locking, ownership boundaries and the reporting index.

## Setup

Requirements: Node 20+ (LTS), npm, Docker (only for Postgres).

```bash
npm ci
cp .env.example .env
npm run db:up        # postgres:16 on localhost:5433 (creates venue_approval + venue_approval_test)
npm run db:reset     # drop schema -> migrate -> seed
npm run start:dev    # http://localhost:3000
```

| Command | What it does |
| --- | --- |
| `npm run db:up` / `db:down` | Start / stop the Postgres container |
| `npm run db:migrate` | Apply pending `migrations/*.sql` (tracked in `schema_migrations`) |
| `npm run db:seed` | Truncate workflow tables and reseed venues (idempotent) |
| `npm run db:reset` | Drop `public` schema, migrate, seed |
| `npm run start:dev` | Run the API with watch mode |
| `npm run test:e2e` | Reset the **test** DB and run all e2e tests against real Postgres |

Try it with [`requests.http`](requests.http) (each call is annotated with the expected status).

## Fixtures

| Venue | Tenant | Budget (SGD minor) |
| --- | --- | --- |
| A1 | A | 10000 |
| A2 | A | 10000 |
| B1 | B | 10000 |

| Token | User | Tenant | Venues | Role |
| --- | --- | --- | --- | --- |
| `token-u1` | u1 | A | A1 | requester |
| `token-u2` | u2 | A | A1 | approver |
| `token-u3` | u3 | A | A1 | viewer |
| `token-u4` | u4 | A | A2 | approver |
| `token-u5` | u5 | B | B1 | approver |

## API

All endpoints require `Authorization: Bearer <token>`. Errors are always
`{ "statusCode": 409, "code": "INSUFFICIENT_BUDGET", "message": "..." }`.
Check order: **401 → 400 → 404 (visibility) → 403 (action) → 409 (state/budget)**.

| Endpoint | Success | Notable errors |
| --- | --- | --- |
| `POST /requests` | 201 DRAFT with items + server-computed `totalMinor` | 400 `VALIDATION_ERROR` / `UNSUPPORTED_CURRENCY` / `AMOUNT_OVERFLOW`, 404 venue out of scope, 403 viewer |
| `POST /requests/:id/submit` | 200 SUBMITTED | 404, 403 viewer / not creator, 409 `INVALID_TRANSITION` |
| `POST /requests/:id/decision` `{decision, note?}` | 200 APPROVED/REJECTED, or 200 no-op if already that decision | 404, 403 not approver / self-approval, 409 `INVALID_TRANSITION` / `CONFLICTING_DECISION` / `INSUFFICIENT_BUDGET` |
| `GET /requests/:id` | 200 request + items + `auditTrail` | 404 |
| `GET /venues/:venueId/summary` | 200 all four statuses; `remainingBudgetMinor` for approver/viewer only | 404 |

## Tests

`npm run test:e2e` — 43 e2e tests (Jest + supertest) against real Postgres, run in band:

- `auth-scope` — 401s, identical 404 for other tenant / other venue / unknown id, 403 matrix, requester visibility
- `validation` — server totals, unknown fields rejected, decimals / negatives / numeric strings, overflow, currency
- `workflow` — full lifecycle + audit trail, idempotent no-op, conflicting decision, insufficient budget, DB constraints
- `concurrency` — 2×6000 acceptance test, forced lock contention, 6 parallel retries, APPROVE vs REJECT race,
  forced audit failure → full rollback (via `overrideProvider`)
- `summary` — zero buckets, requester vs approver scope, 404 out of scope

## Assumptions

- Non-disclosure: every resource outside the user's scope returns 404, identical to a non-existent id.
  A malformed (non-UUID) request id is also 404.
- Same decision with a different `note` is still a no-op; the original note is kept.
- Re-submitting a non-DRAFT request → 409 (idempotency only applies to decisions).
- Currency is per request and only `SGD`; venues are SGD as well.
- Budgets for A2 and B1 are 10000. Token map (u1–u5 above) is an assumption where the brief left it open.
- Items are frozen after submit because there is no edit endpoint (no extra DB trigger).
- Creation also writes an audit event (`null → DRAFT`) so the trail is complete.
- Approvers may create and submit their own requests but can never decide them.
- `quantity` is capped at 2,147,483,647 (Postgres `int`); amounts at `Number.MAX_SAFE_INTEGER`.

## Done vs not done

Done: all 5 endpoints, static token auth, migrations + seed + reset, constraints & indexes, audit trail,
atomic approval with locking, e2e tests incl. concurrency and rollback, `requests.http`, design notes.

Not done (out of scope by design): frontend, login, payments, notifications, FX, edit/delete drafts,
list/pagination, RLS, Docker image for the app.

## Trade-offs

- **`pg` instead of an ORM** — more boilerplate, but the locking and conditional UPDATE are visible line by line.
- **Row locks + conditional UPDATE instead of `SERIALIZABLE`** — no retry loop needed; contention is per venue,
  which is the natural unit of the budget.
- **Static tokens** — trivial to audit; real deployments would swap `TokenGuard` for JWT/OIDC with the same `req.user` shape.
- **Items inserted one by one** — simple and readable; a bulk `unnest` insert would be faster for large requests.
- **404 over 403 for out-of-scope** — hides existence at the cost of slightly less helpful errors for legit users.

## Time spent

≈ 1 hour of build time with AI assistance (within the 4-hour timebox).

## Attribution

- Built with assistance from Claude Code (Anthropic) from the author's implementation spec; reviewed by the author.
- Libraries: NestJS, node-postgres (`pg`), class-validator, class-transformer, dotenv, Jest, ts-jest, supertest.
