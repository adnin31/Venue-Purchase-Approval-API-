import { AuditEventInput, AuditRepository } from '../src/audit/audit.repository';
import { Queryable } from '../src/db/database.service';
import { auditOf, auth, bootApp, budget, createSubmitted, Ctx, resetData, shutdown, T } from './helpers';

const approve = (ctx: Ctx, id: string) =>
  ctx.http().post(`/requests/${id}/decision`).set(auth(T.approverA1)).send({ decision: 'APPROVE' });

const statusOf = async (ctx: Ctx, id: string) =>
  (await ctx.pool.query('SELECT status FROM purchase_requests WHERE id = $1', [id])).rows[0].status;

describe('Concurrent approvals', () => {
  let ctx: Ctx;
  beforeAll(async () => (ctx = await bootApp()));
  afterAll(() => shutdown(ctx));
  beforeEach(() => resetData());

  it('acceptance: two 6000 requests on a 10000 budget -> exactly one approved', async () => {
    const a = await createSubmitted(ctx, 6000);
    const b = await createSubmitted(ctx, 6000);

    const results = await Promise.all([approve(ctx, a), approve(ctx, b)]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('INSUFFICIENT_BUDGET');
    expect(await budget(ctx)).toBe(4000);
    expect([await statusOf(ctx, a), await statusOf(ctx, b)].sort()).toEqual(['APPROVED', 'SUBMITTED']);
  });

  it('forced contention: both approvals queue on the venue lock, still exactly one wins', async () => {
    const a = await createSubmitted(ctx, 6000);
    const b = await createSubmitted(ctx, 6000);

    // Hold the venue row lock so both transactions are guaranteed to be in flight together.
    const blocker = await ctx.pool.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT 1 FROM venues WHERE id = 'A1' FOR UPDATE`);

    const pending = Promise.all([approve(ctx, a), approve(ctx, b)]);
    // wait until both backends are blocked on the lock
    let blockedBoth = false;
    for (let i = 0; i < 250 && !blockedBoth; i++) {
      const { rows } = await ctx.pool.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query ILIKE 'UPDATE venues%'`,
      );
      blockedBoth = rows[0].n === 2;
      if (!blockedBoth) await new Promise((r) => setTimeout(r, 20));
    }
    await blocker.query('COMMIT');
    blocker.release();

    const results = await pending;
    expect(blockedBoth).toBe(true);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await budget(ctx)).toBe(4000);
  });

  it('parallel retries of the same approval: one debit, one audit, all 200', async () => {
    const id = await createSubmitted(ctx, 6000);
    const results = await Promise.all(Array.from({ length: 6 }, () => approve(ctx, id)));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(results.every((r) => r.body.status === 'APPROVED')).toBe(true);
    expect(await budget(ctx)).toBe(4000);
    expect((await auditOf(ctx, id)).filter((e) => e.to_status === 'APPROVED')).toHaveLength(1);
  });

  it('parallel APPROVE vs REJECT on the same request: one wins, the other 409s', async () => {
    const id = await createSubmitted(ctx, 6000);
    const [ap, rj] = await Promise.all([
      approve(ctx, id),
      ctx.http().post(`/requests/${id}/decision`).set(auth(T.approverA1)).send({ decision: 'REJECT' }),
    ]);
    expect([ap.status, rj.status].sort()).toEqual([200, 409]);
    const final = await statusOf(ctx, id);
    expect(await budget(ctx)).toBe(final === 'APPROVED' ? 4000 : 10000);
  });
});

describe('Rollback on failure mid-transaction', () => {
  class FailingAuditRepository extends AuditRepository {
    async insert(db: Queryable, e: AuditEventInput): Promise<void> {
      if (e.toStatus === 'APPROVED') throw new Error('forced audit failure');
      return super.insert(db, e);
    }
  }

  let ctx: Ctx;
  beforeAll(
    async () =>
      (ctx = await bootApp((b) => b.overrideProvider(AuditRepository).useClass(FailingAuditRepository))),
  );
  afterAll(() => shutdown(ctx));
  beforeEach(() => resetData());

  it('audit insert failure rolls back the budget debit and the status change', async () => {
    const id = await createSubmitted(ctx, 6000);
    const res = await approve(ctx, id).expect(500);
    expect(res.body).toEqual({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' });

    expect(await budget(ctx)).toBe(10000);
    expect(await statusOf(ctx, id)).toBe('SUBMITTED');
    expect((await auditOf(ctx, id)).map((e) => e.to_status)).toEqual(['DRAFT', 'SUBMITTED']);
    const row = (await ctx.pool.query('SELECT decided_by, decided_at FROM purchase_requests WHERE id = $1', [id])).rows[0];
    expect(row).toEqual({ decided_by: null, decided_at: null });
  });
});
