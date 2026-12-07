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
npm run db:up        # postgres:16 on localhost:5433 (creates approvals + approvals_test)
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
| `npm run test:e2e` | Migrate the **test** DB (`approvals_test`) and run all e2e tests against real Postgres |
| `npm run test:postman` | Reseed the app DB and run the Postman collection with Newman (API must be running) |

Try it with [`requests.http`](requests.http) (walkthrough C01 → C02 → C03 → A01 → A11 → S01, expected status above each call)
or import the Postman collection in [`postman/`](postman) (see [Postman collection](#postman-collection)).

## Fixtures

| Venue | Tenant | Budget (SGD minor) |
| --- | --- | --- |
| A1 | A | 10000 |
| A2 | A | 10000 |
| B1 | B | 10000 |

| Token | User | Tenant | Venues | Role |
| --- | --- | --- | --- | --- |
| `token-requester-A` | u1 | A | A1 | requester |
| `token-approver-A` | u2 | A | A1 | approver |
| `token-viewer-A` | u3 | A | A1 | viewer |
| `token-approver-A2` | u4 | A | A2 | approver |
| `token-approver-B` | u5 | B | B1 | approver |
| `token-requester-A2` | u6 | A | A2 | requester |

## API

All endpoints require `Authorization: Bearer <token>`. Errors are always
`{ "statusCode": 409, "code": "INSUFFICIENT_BUDGET", "message": "..." }`.
Check order: **401 → 400 → 404 (visibility) → 403 (action) → 409 (state/budget)**.

| Endpoint | Success | Notable errors |
| --- | --- | --- |
| `POST /requests` | 201 DRAFT with items + server-computed `totalMinor` | 400 `VALIDATION_ERROR` / `UNSUPPORTED_CURRENCY` / `AMOUNT_OVERFLOW`, 404 venue out of scope, 403 viewer |
| `POST /requests/:id/submit` | 200 SUBMITTED | 404, 403 viewer / not creator, 409 `INVALID_TRANSITION` |
| `POST /requests/:id/decision` `{decision, note?}` | 200 APPROVED/REJECTED, or 200 no-op if already that decision | 404, 403 not approver / self-approval, 409 `INVALID_TRANSITION` / `CONFLICTING_DECISION` / `INSUFFICIENT_BUDGET` |
| `GET /requests/:id` | 200 request + items + `audit` | 404 |
| `GET /venues/:venueId/summary` | 200 all four statuses; `remainingBudgetMinor` for approver/viewer only | 404 |

## Tests

`npm run test:e2e` — 71 Jest + supertest tests against real Postgres (`approvals_test`), one `it` per scenario ID
from the test-scenario doc. `globalSetup` migrates once; `beforeEach` truncates and reseeds (A1/A2/B1 = 10000).
The app is built with the same `configureApp()` as `main.ts`. Only `AuditRepository` is replaced, and only in C07/C08.

| File | IDs | Coverage |
| --- | --- | --- |
| `validation.e2e-spec.ts` | V01–V20 | Create/decision body validation; every 4xx also asserts no new row |
| `transitions.e2e-spec.ts` | T01–T15 | Status transitions, idempotent no-op, budget + audit count per step |
| `access.e2e-spec.ts` | A01–A18 | Roles, self-approval, tenant/venue 404 (A15 body identical to A11) |
| `concurrency.e2e-spec.ts` | C01–C08, X01 | Parallel approvals (each repeated 5x with reset), rollback via `overrideProvider` |
| `summary.e2e-spec.ts` | S01–S09 | Summary per role, audit trail order, DB unique/check constraints |

X01 is an extra beyond the doc: it holds the A1 venue row lock until both approvals are provably queued on it
(`pg_stat_activity`), and shows an A2 approval completes meanwhile.

## Postman collection

[`postman/venue-purchase-approval.postman_collection.json`](postman/venue-purchase-approval.postman_collection.json)
plus [`local.postman_environment.json`](postman/local.postman_environment.json): 99 requests / 163 assertions,
grouped by scenario (V, C01–C03, A, T, S). Requests chain ids through collection variables, so run the folders
in order on a freshly seeded DB:

```bash
npm run start:dev          # terminal 1
npm run test:postman       # terminal 2: db:seed + newman
```

Or import both files into Postman and use the Collection Runner. Parallel concurrency (C01/C04–C06), rollback
(C07/C08) and the SQL constraint checks (S08/S09) cannot be expressed in Postman and live in the Jest suite.

## Assumptions

- Non-disclosure: every resource outside the user's scope returns 404, identical to a non-existent id.
  A malformed (non-UUID) request id is also 404.
- Same decision with a different `note` is still a no-op; the original note is kept.
- Re-submitting a non-DRAFT request → 409 (idempotency only applies to decisions).
- Currency is per request and only `SGD`; venues are SGD as well.
- Budgets for A2 and B1 are 10000.
- Extra token `token-requester-A2` (u6): scenarios A18/C06 need an A2 request that approverA2 can approve,
  but a request created by approverA2 itself would be self-approval (403). So A2 requests are created by requesterA2.
- Items are frozen after submit because there is no edit endpoint (no extra DB trigger).
- Audit events are written on transitions only (DRAFT→SUBMITTED, SUBMITTED→APPROVED/REJECTED), not on create.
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
