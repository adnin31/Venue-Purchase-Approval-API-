import { INestApplication } from '@nestjs/common';
import {
  as, auditCount, budget, closeAll, createApp, decide, draft, line, requestRow, resetDb, submitted, T,
} from './helpers';

describe('Transitions & idempotency (T)', () => {
  let app: INestApplication;
  beforeAll(async () => (app = await createApp()));
  afterAll(() => closeAll(app));
  beforeEach(() => resetDb());

  const submit = (id: string, token: string = T.requesterA) => as(app, token).post(`/requests/${id}/submit`);
  const approved = async () => {
    const id = await submitted(app, T.requesterA);
    expect((await decide(app, T.approverA, id, 'APPROVE')).status).toBe(200);
    return id;
  };
  const rejectedReq = async () => {
    const id = await submitted(app, T.requesterA);
    expect((await decide(app, T.approverA, id, 'REJECT')).status).toBe(200);
    return id;
  };

  it('T01 DRAFT -> submit by creator: 200 SUBMITTED, budget 10000, 1 SUBMITTED audit', async () => {
    const id = await draft(app, T.requesterA);
    const res = await submit(id);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('SUBMITTED');
    expect(await budget('A1')).toBe(10000);
    expect(await auditCount({ requestId: id, toStatus: 'SUBMITTED' })).toBe(1);
    expect(await auditCount({ requestId: id })).toBe(1);
  });

  it('T02 create + submit never debit the budget', async () => {
    const id = await draft(app, T.requesterA);
    expect(await budget('A1')).toBe(10000);
    await submit(id);
    expect(await budget('A1')).toBe(10000);
  });

  it('T03 SUBMITTED -> submit again: 409 INVALID_TRANSITION', async () => {
    const id = await submitted(app, T.requesterA);
    const res = await submit(id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_TRANSITION');
    expect(await auditCount({ requestId: id })).toBe(1);
  });

  it('T04 DRAFT -> APPROVE: 409 INVALID_TRANSITION, budget 10000', async () => {
    const id = await draft(app, T.requesterA);
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_TRANSITION');
    expect(await budget('A1')).toBe(10000);
    expect(await auditCount({ requestId: id })).toBe(0);
  });

  it('T05 SUBMITTED -> APPROVE: 200 APPROVED, budget 4000, 1 APPROVED audit', async () => {
    const id = await submitted(app, T.requesterA);
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    expect(await budget('A1')).toBe(4000);
    expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(1);
  });

  it('T06 APPROVED -> APPROVE again: 200 no-op, budget 4000, still 1 APPROVED audit', async () => {
    const id = await approved();
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    expect(await budget('A1')).toBe(4000);
    expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(1);
  });

  it('T07 APPROVED -> APPROVE with a different note: 200 no-op, first note kept', async () => {
    const id = await submitted(app, T.requesterA);
    expect((await decide(app, T.approverA, id, 'APPROVE', 'first')).status).toBe(200);
    const res = await decide(app, T.approverA, id, 'APPROVE', 'second');
    expect(res.status).toBe(200);
    expect(res.body.decisionNote).toBe('first');
    expect((await requestRow(id)).decision_note).toBe('first');
    expect(await budget('A1')).toBe(4000);
    expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(1);
  });

  it('T08 APPROVED -> REJECT: 409 CONFLICTING_DECISION, budget 4000', async () => {
    const id = await approved();
    const res = await decide(app, T.approverA, id, 'REJECT');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFLICTING_DECISION');
    expect(await budget('A1')).toBe(4000);
    expect(await auditCount({ requestId: id, toStatus: 'REJECTED' })).toBe(0);
  });

  it('T09 SUBMITTED -> REJECT: 200 REJECTED, budget 10000', async () => {
    const id = await submitted(app, T.requesterA);
    const res = await decide(app, T.approverA, id, 'REJECT');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('REJECTED');
    expect(await budget('A1')).toBe(10000);
    expect(await auditCount({ requestId: id, toStatus: 'REJECTED' })).toBe(1);
  });

  it('T10 REJECTED -> REJECT again: 200 no-op, still 1 REJECTED audit', async () => {
    const id = await rejectedReq();
    const res = await decide(app, T.approverA, id, 'REJECT');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('REJECTED');
    expect(await auditCount({ requestId: id, toStatus: 'REJECTED' })).toBe(1);
    expect(await budget('A1')).toBe(10000);
  });

  it('T11 REJECTED -> APPROVE: 409 CONFLICTING_DECISION, budget 10000', async () => {
    const id = await rejectedReq();
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFLICTING_DECISION');
    expect(await budget('A1')).toBe(10000);
    expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(0);
  });

  it('T12 APPROVED -> submit: 409 INVALID_TRANSITION', async () => {
    const id = await approved();
    const res = await submit(id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_TRANSITION');
    expect(await auditCount({ requestId: id })).toBe(2);
  });

  it('T13 SUBMITTED total 12000 -> APPROVE: 409 INSUFFICIENT_BUDGET, stays SUBMITTED, no APPROVED audit', async () => {
    const id = await submitted(app, T.requesterA, 'A1', 12000);
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INSUFFICIENT_BUDGET');
    expect((await requestRow(id)).status).toBe('SUBMITTED');
    expect(await budget('A1')).toBe(10000);
    expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(0);
  });

  it('T14 SUBMITTED total exactly 10000 -> APPROVE: 200, budget 0 (inclusive bound)', async () => {
    const id = await submitted(app, T.requesterA, 'A1', 10000);
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(200);
    expect(await budget('A1')).toBe(0);
    expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(1);
  });

  it('T15 SUBMITTED -> GET: items identical to create (frozen)', async () => {
    const created = await as(app, T.requesterA).post('/requests', {
      venueId: 'A1',
      items: [line(3000, 2, 'Coffee beans'), line(500, 1, 'Milk')],
    });
    expect(created.status).toBe(201);
    await submit(created.body.id);
    const got = await as(app, T.requesterA).get(`/requests/${created.body.id}`);
    expect(got.status).toBe(200);
    expect(got.body.status).toBe('SUBMITTED');
    expect(got.body.items).toEqual(created.body.items);
    expect(got.body.totalMinor).toBe(created.body.totalMinor);
  });
});
