import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { as, budget, closeAll, createApp, decide, draft, line, resetDb, submitted, T } from './helpers';

describe('RBAC & tenant/venue boundary (A)', () => {
  let app: INestApplication;
  let reqA1: string; // SUBMITTED, by requesterA in A1
  let reqA2: string; // SUBMITTED, in A2 (created by requesterA2, see README assumptions)
  let reqB1: string; // SUBMITTED, by approverB in B1
  let ownA1: string; // SUBMITTED, by approverA in A1

  beforeAll(async () => (app = await createApp()));
  afterAll(() => closeAll(app));
  beforeEach(async () => {
    await resetDb();
    reqA1 = await submitted(app, T.requesterA, 'A1');
    reqA2 = await submitted(app, T.requesterA2, 'A2');
    reqB1 = await submitted(app, T.approverB, 'B1');
    ownA1 = await submitted(app, T.approverA, 'A1');
  });

  const notFound = { statusCode: 404, code: 'NOT_FOUND', message: 'Request not found' };

  it('A01 approverA approves own request -> 403, budget 10000', async () => {
    const res = await decide(app, T.approverA, ownA1, 'APPROVE');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(await budget('A1')).toBe(10000);
  });

  it('A02 requesterA approves reqA1 -> 403', async () => {
    expect((await decide(app, T.requesterA, reqA1, 'APPROVE')).status).toBe(403);
    expect(await budget('A1')).toBe(10000);
  });

  it('A03 viewerA creates in A1 -> 403', async () => {
    const res = await as(app, T.viewerA).post('/requests', { venueId: 'A1', items: [line(100)] });
    expect(res.status).toBe(403);
  });

  it("A04 viewerA submits requesterA's draft -> 403", async () => {
    const id = await draft(app, T.requesterA);
    expect((await as(app, T.viewerA).post(`/requests/${id}/submit`)).status).toBe(403);
  });

  it('A05 viewerA decides reqA1 -> 403', async () => {
    expect((await decide(app, T.viewerA, reqA1, 'APPROVE')).status).toBe(403);
    expect(await budget('A1')).toBe(10000);
  });

  it('A06 viewerA GET reqA1 -> 200', async () => {
    expect((await as(app, T.viewerA).get(`/requests/${reqA1}`)).status).toBe(200);
  });

  it('A07 approverA GET reqA1 -> 200', async () => {
    expect((await as(app, T.approverA).get(`/requests/${reqA1}`)).status).toBe(200);
  });

  it("A08 approverA submits requesterA's draft -> 403 (not the creator)", async () => {
    const id = await draft(app, T.requesterA);
    expect((await as(app, T.approverA).post(`/requests/${id}/submit`)).status).toBe(403);
  });

  it('A09 approverA creates in A1 then submits -> 201 then 200', async () => {
    const created = await as(app, T.approverA).post('/requests', { venueId: 'A1', items: [line(100)] });
    expect(created.status).toBe(201);
    expect((await as(app, T.approverA).post(`/requests/${created.body.id}/submit`)).status).toBe(200);
  });

  it("A10 requesterA GET approverA's ownA1 -> 404", async () => {
    const res = await as(app, T.requesterA).get(`/requests/${ownA1}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFound);
  });

  it('A11 approverA GET reqA2 -> 404', async () => {
    const res = await as(app, T.approverA).get(`/requests/${reqA2}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFound);
  });

  it('A12 approverA APPROVE reqA2 -> 404, budget A2 10000', async () => {
    const res = await decide(app, T.approverA, reqA2, 'APPROVE');
    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFound);
    expect(await budget('A2')).toBe(10000);
  });

  it('A13 approverA GET / APPROVE reqB1 -> 404 / 404', async () => {
    expect((await as(app, T.approverA).get(`/requests/${reqB1}`)).status).toBe(404);
    expect((await decide(app, T.approverA, reqB1, 'APPROVE')).status).toBe(404);
    expect(await budget('B1')).toBe(10000);
  });

  it('A14 approverB GET / APPROVE reqA1 -> 404 / 404', async () => {
    expect((await as(app, T.approverB).get(`/requests/${reqA1}`)).status).toBe(404);
    expect((await decide(app, T.approverB, reqA1, 'APPROVE')).status).toBe(404);
    expect(await budget('A1')).toBe(10000);
  });

  it('A15 approverA GET random id -> 404, body identical to A11', async () => {
    const a11 = await as(app, T.approverA).get(`/requests/${reqA2}`);
    const a15 = await as(app, T.approverA).get(`/requests/${randomUUID()}`);
    expect(a15.status).toBe(404);
    expect(a15.body).toEqual(a11.body);
    expect(a15.text).toBe(a11.text);
  });

  it('A16 requesterA creates in venue A2 -> 404', async () => {
    const res = await as(app, T.requesterA).post('/requests', { venueId: 'A2', items: [line(100)] });
    expect(res.status).toBe(404);
  });

  it('A17 requesterA creates in venue B1 -> 404', async () => {
    const res = await as(app, T.requesterA).post('/requests', { venueId: 'B1', items: [line(100)] });
    expect(res.status).toBe(404);
  });

  it('A18 approverA2 APPROVE reqA2 -> 200, A2 debited, A1 untouched', async () => {
    const res = await decide(app, T.approverA2, reqA2, 'APPROVE');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    expect(await budget('A2')).toBe(4000);
    expect(await budget('A1')).toBe(10000);
  });
});
