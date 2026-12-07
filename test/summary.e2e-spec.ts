import { auth, bootApp, createDraft, createSubmitted, Ctx, resetData, shutdown, T } from './helpers';

describe('GET /venues/:venueId/summary', () => {
  let ctx: Ctx;
  beforeAll(async () => (ctx = await bootApp()));
  afterAll(() => shutdown(ctx));
  beforeEach(() => resetData());

  const zero = { count: 0, totalMinor: 0 };

  it('always returns all four statuses', async () => {
    const res = await ctx.http().get('/venues/A1/summary').set(auth(T.viewerA1)).expect(200);
    expect(res.body).toEqual({
      venueId: 'A1',
      byStatus: { DRAFT: zero, SUBMITTED: zero, APPROVED: zero, REJECTED: zero },
      remainingBudgetMinor: 10000,
    });
  });

  it('approver/viewer see venue-wide counts + budget; requester sees own counts, no budget field', async () => {
    const approved = await createSubmitted(ctx, 6000);
    await ctx.http().post(`/requests/${approved}/decision`).set(auth(T.approverA1)).send({ decision: 'APPROVE' }).expect(200);
    await createDraft(ctx, 500);
    await createDraft(ctx, 700, T.approverA1); // not visible to the requester
    await createSubmitted(ctx, 300);

    const venueWide = await ctx.http().get('/venues/A1/summary').set(auth(T.approverA1)).expect(200);
    expect(venueWide.body).toEqual({
      venueId: 'A1',
      byStatus: {
        DRAFT: { count: 2, totalMinor: 1200 },
        SUBMITTED: { count: 1, totalMinor: 300 },
        APPROVED: { count: 1, totalMinor: 6000 },
        REJECTED: zero,
      },
      remainingBudgetMinor: 4000,
    });

    const own = await ctx.http().get('/venues/A1/summary').set(auth(T.requesterA1)).expect(200);
    expect(own.body).toEqual({
      venueId: 'A1',
      byStatus: {
        DRAFT: { count: 1, totalMinor: 500 },
        SUBMITTED: { count: 1, totalMinor: 300 },
        APPROVED: { count: 1, totalMinor: 6000 },
        REJECTED: zero,
      },
    });
    expect(own.body).not.toHaveProperty('remainingBudgetMinor');
  });

  it('venue outside the token scope is 404 (same as unknown venue)', async () => {
    for (const [token, venue] of [
      [T.approverA1, 'A2'],
      [T.approverA1, 'B1'],
      [T.approverB1, 'A1'],
      [T.approverA1, 'ZZ'],
    ]) {
      const res = await ctx.http().get(`/venues/${venue}/summary`).set(auth(token)).expect(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
  });
});
