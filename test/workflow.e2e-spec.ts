import { auditOf, auth, bootApp, budget, createDraft, createSubmitted, Ctx, resetData, shutdown, T } from './helpers';

describe('Request workflow', () => {
  let ctx: Ctx;
  beforeAll(async () => (ctx = await bootApp()));
  afterAll(() => shutdown(ctx));
  beforeEach(() => resetData());

  const decide = (id: string, decision: string, token: string = T.approverA1, note?: string) =>
    ctx.http().post(`/requests/${id}/decision`).set(auth(token)).send(note ? { decision, note } : { decision });

  it('DRAFT -> SUBMITTED -> APPROVED with audit trail and budget debit', async () => {
    const id = await createDraft(ctx, 6000);
    const sub = await ctx.http().post(`/requests/${id}/submit`).set(auth(T.requesterA1)).expect(200);
    expect(sub.body.status).toBe('SUBMITTED');
    expect(sub.body.submittedAt).toBeTruthy();
    expect(await budget(ctx)).toBe(10000); // submit does not touch budget

    const res = await decide(id, 'APPROVE', T.approverA1, 'ok').expect(200);
    expect(res.body).toMatchObject({ status: 'APPROVED', decidedBy: 'u2', decisionNote: 'ok' });
    expect(await budget(ctx)).toBe(4000);

    const got = await ctx.http().get(`/requests/${id}`).set(auth(T.viewerA1)).expect(200);
    expect(got.body.auditTrail.map((a: any) => [a.fromStatus, a.toStatus, a.actorId])).toEqual([
      [null, 'DRAFT', 'u1'],
      ['DRAFT', 'SUBMITTED', 'u1'],
      ['SUBMITTED', 'APPROVED', 'u2'],
    ]);
  });

  it('REJECT leaves budget untouched', async () => {
    const id = await createSubmitted(ctx, 6000);
    const res = await decide(id, 'REJECT', T.approverA1, 'too pricey').expect(200);
    expect(res.body.status).toBe('REJECTED');
    expect(await budget(ctx)).toBe(10000);
  });

  it('re-submitting a non-DRAFT request is 409 INVALID_TRANSITION', async () => {
    const id = await createSubmitted(ctx, 100);
    const res = await ctx.http().post(`/requests/${id}/submit`).set(auth(T.requesterA1)).expect(409);
    expect(res.body.code).toBe('INVALID_TRANSITION');
  });

  it('deciding a DRAFT is 409 INVALID_TRANSITION', async () => {
    const id = await createDraft(ctx, 100);
    expect((await decide(id, 'APPROVE').expect(409)).body.code).toBe('INVALID_TRANSITION');
  });

  it('same decision again is an idempotent no-op (no new audit, no extra debit, note kept)', async () => {
    const id = await createSubmitted(ctx, 6000);
    await decide(id, 'APPROVE', T.approverA1, 'first').expect(200);
    const again = await decide(id, 'APPROVE', T.approverA1, 'second').expect(200);
    expect(again.body).toMatchObject({ status: 'APPROVED', decisionNote: 'first' });
    expect(await budget(ctx)).toBe(4000);
    expect((await auditOf(ctx, id)).filter((a) => a.to_status === 'APPROVED')).toHaveLength(1);

    const r = await createSubmitted(ctx, 100);
    await decide(r, 'REJECT').expect(200);
    await decide(r, 'REJECT').expect(200);
    expect((await auditOf(ctx, r)).filter((a) => a.to_status === 'REJECTED')).toHaveLength(1);
  });

  it('opposite decision on a final request is 409 CONFLICTING_DECISION', async () => {
    const a = await createSubmitted(ctx, 100);
    await decide(a, 'APPROVE').expect(200);
    expect((await decide(a, 'REJECT').expect(409)).body.code).toBe('CONFLICTING_DECISION');

    const r = await createSubmitted(ctx, 100);
    await decide(r, 'REJECT').expect(200);
    expect((await decide(r, 'APPROVE').expect(409)).body.code).toBe('CONFLICTING_DECISION');
    expect(await budget(ctx)).toBe(9900);
  });

  it('insufficient budget is 409 and the request stays SUBMITTED', async () => {
    const id = await createSubmitted(ctx, 10001);
    const res = await decide(id, 'APPROVE').expect(409);
    expect(res.body).toEqual({ statusCode: 409, code: 'INSUFFICIENT_BUDGET', message: expect.any(String) });
    const got = await ctx.http().get(`/requests/${id}`).set(auth(T.approverA1)).expect(200);
    expect(got.body.status).toBe('SUBMITTED');
    expect(await budget(ctx)).toBe(10000);
    // it can still be rejected afterwards
    await decide(id, 'REJECT').expect(200);
  });

  it('exact remaining budget can be approved down to 0', async () => {
    const id = await createSubmitted(ctx, 10000);
    await decide(id, 'APPROVE').expect(200);
    expect(await budget(ctx)).toBe(0);
  });

  it('a zero-amount request can be approved', async () => {
    const id = await createSubmitted(ctx, 0);
    await decide(id, 'APPROVE').expect(200);
    expect(await budget(ctx)).toBe(10000);
  });

  it('DB constraints back up the service rules', async () => {
    const id = await createSubmitted(ctx, 100);
    // second APPROVED audit for the same request is impossible
    await decide(id, 'APPROVE').expect(200);
    await expect(
      ctx.pool.query(
        `INSERT INTO request_audit_events (request_id, actor_id, from_status, to_status) VALUES ($1, 'u2', 'SUBMITTED', 'APPROVED')`,
        [id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    // budget can never go negative
    await expect(
      ctx.pool.query(`UPDATE venues SET remaining_budget_minor = -1 WHERE id = 'A1'`),
    ).rejects.toMatchObject({ code: '23514' });
    // a request cannot reference a venue of another tenant
    await expect(
      ctx.pool.query(
        `INSERT INTO purchase_requests (tenant_id, venue_id, created_by, total_minor) VALUES ('A', 'B1', 'u1', 1)`,
      ),
    ).rejects.toMatchObject({ code: '23503' });
    // self-decision is rejected by a CHECK
    const own = await createSubmitted(ctx, 100);
    await expect(
      ctx.pool.query(
        `UPDATE purchase_requests SET status='APPROVED', decided_by = created_by, decided_at = now() WHERE id = $1`,
        [own],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
