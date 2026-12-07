import { INestApplication } from '@nestjs/common';
import { as, closeAll, createApp, db, decide, draft, resetDb, submitted, T } from './helpers';

describe('Summary & audit trail (S)', () => {
  let app: INestApplication;
  let approvedId: string;

  beforeAll(async () => (app = await createApp()));
  afterAll(() => closeAll(app));
  // Fixture A1: requesterA has 1 DRAFT (1000) + 1 APPROVED (6000); approverA has 1 SUBMITTED (2000). Budget 4000.
  beforeEach(async () => {
    await resetDb();
    await draft(app, T.requesterA, 'A1', 1000);
    approvedId = await submitted(app, T.requesterA, 'A1', 6000);
    expect((await decide(app, T.approverA, approvedId, 'APPROVE')).status).toBe(200);
    await submitted(app, T.approverA, 'A1', 2000);
  });

  const summary = (token: string, venue: string) => as(app, token).get(`/venues/${venue}/summary`);
  const zero = { count: 0, totalMinor: 0 };
  const s01 = {
    venueId: 'A1',
    byStatus: {
      DRAFT: { count: 1, totalMinor: 1000 },
      SUBMITTED: { count: 1, totalMinor: 2000 },
      APPROVED: { count: 1, totalMinor: 6000 },
      REJECTED: zero,
    },
    remainingBudgetMinor: 4000,
  };

  it('S01 approverA summary A1 -> venue-wide counts + remainingBudgetMinor 4000', async () => {
    const res = await summary(T.approverA, 'A1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(s01);
  });

  it('S02 viewerA summary A1 -> same as S01', async () => {
    const res = await summary(T.viewerA, 'A1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(s01);
  });

  it('S03 requesterA summary A1 -> own requests only, no remainingBudgetMinor field', async () => {
    const res = await summary(T.requesterA, 'A1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      venueId: 'A1',
      byStatus: {
        DRAFT: { count: 1, totalMinor: 1000 },
        SUBMITTED: zero,
        APPROVED: { count: 1, totalMinor: 6000 },
        REJECTED: zero,
      },
    });
    expect(res.body).not.toHaveProperty('remainingBudgetMinor');
  });

  it('S04 approverA summary A2 -> 404', async () => {
    const res = await summary(T.approverA, 'A2');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  it('S05 approverB summary A1 -> 404', async () => {
    expect((await summary(T.approverB, 'A1')).status).toBe(404);
  });

  it('S06 approverA2 summary A2 (empty) -> all four statuses 0/0, budget 10000', async () => {
    const res = await summary(T.approverA2, 'A2');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      venueId: 'A2',
      byStatus: { DRAFT: zero, SUBMITTED: zero, APPROVED: zero, REJECTED: zero },
      remainingBudgetMinor: 10000,
    });
  });

  it('S07 approverA GET approved request -> audit has 2 ordered events with actors and timestamps', async () => {
    const res = await as(app, T.approverA).get(`/requests/${approvedId}`);
    expect(res.status).toBe(200);
    expect(res.body.audit).toHaveLength(2);
    expect(res.body.audit).toEqual([
      expect.objectContaining({ fromStatus: 'DRAFT', toStatus: 'SUBMITTED', actorId: 'u1' }),
      expect.objectContaining({ fromStatus: 'SUBMITTED', toStatus: 'APPROVED', actorId: 'u2' }),
    ]);
    for (const e of res.body.audit) expect(Number.isNaN(Date.parse(e.createdAt))).toBe(false);
    expect(Date.parse(res.body.audit[0].createdAt)).toBeLessThanOrEqual(Date.parse(res.body.audit[1].createdAt));
  });

  it('S08 second APPROVED audit row via SQL -> unique violation', async () => {
    await expect(
      db.query(
        `INSERT INTO request_audit_events (request_id, actor_id, from_status, to_status)
         VALUES ($1, 'u2', 'SUBMITTED', 'APPROVED')`,
        [approvedId],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'request_audit_events_once_per_status' });
  });

  it('S09 UPDATE venues SET remaining_budget_minor = -1 -> check violation', async () => {
    await expect(db.query(`UPDATE venues SET remaining_budget_minor = -1 WHERE id = 'A1'`)).rejects.toMatchObject({
      code: '23514',
    });
  });
});
