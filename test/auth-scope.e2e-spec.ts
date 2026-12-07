import { auth, bootApp, createDraft, createSubmitted, Ctx, item, resetData, shutdown, T } from './helpers';

describe('Auth, tenant & venue scope', () => {
  let ctx: Ctx;
  beforeAll(async () => (ctx = await bootApp()));
  afterAll(() => shutdown(ctx));
  beforeEach(() => resetData());

  it('401 without token, with unknown token, or with a non-Bearer scheme', async () => {
    for (const headers of [{}, auth('nope'), { Authorization: 'Basic token-u1' }]) {
      const res = await ctx.http().get('/venues/A1/summary').set(headers).expect(401);
      expect(res.body).toEqual({ statusCode: 401, code: 'UNAUTHORIZED', message: expect.any(String) });
    }
  });

  it('401 is checked before validation', async () => {
    await ctx.http().post('/requests').send({ totalMinor: 1 }).expect(401);
  });

  it('other tenant / other venue / unknown id all get the same 404', async () => {
    const id = await createDraft(ctx, 1000);
    const unknown = '00000000-0000-4000-8000-000000000000';
    const bodies = [];
    for (const [token, target] of [
      [T.approverB1, id], // other tenant
      [T.approverA2, id], // same tenant, other venue
      [T.approverA1, unknown], // does not exist
      [T.approverA1, 'not-a-uuid'],
    ]) {
      const res = await ctx.http().get(`/requests/${target}`).set(auth(token)).expect(404);
      bodies.push(res.body);
    }
    for (const b of bodies) expect(b).toEqual({ statusCode: 404, code: 'NOT_FOUND', message: 'Request not found' });
  });

  it('out-of-scope request returns 404 on submit/decision too (no 403 leak)', async () => {
    const id = await createSubmitted(ctx, 1000);
    await ctx.http().post(`/requests/${id}/decision`).set(auth(T.approverB1)).send({ decision: 'APPROVE' }).expect(404);
    await ctx.http().post(`/requests/${id}/decision`).set(auth(T.approverA2)).send({ decision: 'REJECT' }).expect(404);
    await ctx.http().post(`/requests/${id}/submit`).set(auth(T.approverA2)).expect(404);
  });

  it('requester only sees own requests; approver/viewer see the venue', async () => {
    const byApprover = await createDraft(ctx, 1000, T.approverA1);
    const byRequester = await createDraft(ctx, 1000, T.requesterA1);
    await ctx.http().get(`/requests/${byApprover}`).set(auth(T.requesterA1)).expect(404);
    await ctx.http().get(`/requests/${byRequester}`).set(auth(T.requesterA1)).expect(200);
    await ctx.http().get(`/requests/${byRequester}`).set(auth(T.approverA1)).expect(200);
    await ctx.http().get(`/requests/${byApprover}`).set(auth(T.viewerA1)).expect(200);
  });

  it('creating in a venue outside the token scope is 404; tenantId in body is 400', async () => {
    await ctx.http().post('/requests').set(auth(T.requesterA1)).send({ venueId: 'A2', items: [item(100)] }).expect(404);
    await ctx.http().post('/requests').set(auth(T.requesterA1)).send({ venueId: 'B1', items: [item(100)] }).expect(404);
    const res = await ctx
      .http()
      .post('/requests')
      .set(auth(T.requesterA1))
      .send({ venueId: 'A1', tenantId: 'B', items: [item(100)] })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('403 only for visible resources with a forbidden action', async () => {
    await ctx.http().post('/requests').set(auth(T.viewerA1)).send({ venueId: 'A1', items: [item(100)] }).expect(403);

    const draft = await createDraft(ctx, 1000);
    await ctx.http().post(`/requests/${draft}/submit`).set(auth(T.viewerA1)).expect(403);
    await ctx.http().post(`/requests/${draft}/submit`).set(auth(T.approverA1)).expect(403); // not the creator

    const submitted = await createSubmitted(ctx, 1000);
    await ctx.http().post(`/requests/${submitted}/decision`).set(auth(T.viewerA1)).send({ decision: 'APPROVE' }).expect(403);
    await ctx.http().post(`/requests/${submitted}/decision`).set(auth(T.requesterA1)).send({ decision: 'APPROVE' }).expect(403);

    const own = await createSubmitted(ctx, 1000, T.approverA1);
    const res = await ctx.http().post(`/requests/${own}/decision`).set(auth(T.approverA1)).send({ decision: 'APPROVE' }).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});
