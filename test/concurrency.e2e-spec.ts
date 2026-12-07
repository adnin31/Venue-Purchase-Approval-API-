import { INestApplication } from '@nestjs/common';
import { AuditEventInput, AuditRepository } from '../src/audit/audit.repository';
import { Queryable } from '../src/db/database.service';
import {
  auditCount, budget, closeAll, createApp, db, decide, repeat, requestRow, resetDb, submitted, T,
} from './helpers';

const ROUNDS = 5;

describe('Concurrency (C01–C06)', () => {
  let app: INestApplication;
  beforeAll(async () => (app = await createApp()));
  afterAll(() => closeAll(app));
  beforeEach(() => resetDb());

  /** C01 body, reused by C02/C03 which continue from its end state. */
  async function concurrentApprovals() {
    const [r1, r2] = await Promise.all([submitted(app, T.requesterA), submitted(app, T.requesterA)]);
    const res = await Promise.all([
      decide(app, T.approverA, r1, 'APPROVE'),
      decide(app, T.approverA, r2, 'APPROVE'),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.status === 409)!.body.code).toBe('INSUFFICIENT_BUDGET');
    expect(await budget('A1')).toBe(4000);
    expect([(await requestRow(r1)).status, (await requestRow(r2)).status].sort()).toEqual(['APPROVED', 'SUBMITTED']);
    expect(await auditCount({ toStatus: 'APPROVED' })).toBe(1);
    return { winner: res[0].status === 200 ? r1 : r2 };
  }

  it('C01 concurrent approvals: exactly one wins', () => repeat(ROUNDS, async () => void (await concurrentApprovals())));

  it('C02 re-APPROVE the winner -> 200 no-op, budget 4000, 1 APPROVED audit', () =>
    repeat(ROUNDS, async () => {
      const { winner } = await concurrentApprovals();
      const res = await decide(app, T.approverA, winner, 'APPROVE');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('APPROVED');
      expect(await budget('A1')).toBe(4000);
      expect(await auditCount({ requestId: winner, toStatus: 'APPROVED' })).toBe(1);
    }));

  it('C03 REJECT the approved winner -> 409 CONFLICTING_DECISION', () =>
    repeat(ROUNDS, async () => {
      const { winner } = await concurrentApprovals();
      await decide(app, T.approverA, winner, 'APPROVE');
      const res = await decide(app, T.approverA, winner, 'REJECT');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CONFLICTING_DECISION');
      expect(await budget('A1')).toBe(4000);
    }));

  it('C04 five identical parallel APPROVEs -> all 200, budget 4000, 1 APPROVED audit', () =>
    repeat(ROUNDS, async () => {
      const id = await submitted(app, T.requesterA);
      const res = await Promise.all(Array.from({ length: 5 }, () => decide(app, T.approverA, id, 'APPROVE')));
      expect(res.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(res.every((r) => r.body.status === 'APPROVED')).toBe(true);
      expect(await budget('A1')).toBe(4000);
      expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(1);
    }));

  it('C05 parallel APPROVE vs REJECT -> one 200, one 409 CONFLICTING_DECISION, budget matches final status', () =>
    repeat(ROUNDS, async () => {
      const id = await submitted(app, T.requesterA);
      const res = await Promise.all([decide(app, T.approverA, id, 'APPROVE'), decide(app, T.approverA, id, 'REJECT')]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(res.find((r) => r.status === 409)!.body.code).toBe('CONFLICTING_DECISION');
      const final = (await requestRow(id)).status;
      expect(await budget('A1')).toBe(final === 'APPROVED' ? 4000 : 10000);
      expect(await auditCount({ requestId: id })).toBe(2); // SUBMITTED + one decision
    }));

  it('C06 parallel APPROVE in A1 and A2 -> both 200 (per-venue locks do not block each other)', () =>
    repeat(ROUNDS, async () => {
      const [a1, a2] = await Promise.all([submitted(app, T.requesterA, 'A1'), submitted(app, T.requesterA2, 'A2')]);
      const res = await Promise.all([decide(app, T.approverA, a1, 'APPROVE'), decide(app, T.approverA2, a2, 'APPROVE')]);
      expect(res.map((r) => r.status)).toEqual([200, 200]);
      expect(await budget('A1')).toBe(4000);
      expect(await budget('A2')).toBe(4000);
    }));

  // Extra (beyond the scenario doc): guarantee real overlap by holding the A1 venue lock
  // until both approvals are queued on it; also shows an A2 approval is not blocked by it.
  it('X01 forced contention on the A1 venue lock: one wins, A2 unaffected', async () => {
    const [r1, r2] = await Promise.all([submitted(app, T.requesterA), submitted(app, T.requesterA)]);
    const a2 = await submitted(app, T.requesterA2, 'A2');

    const blocker = await db.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT 1 FROM venues WHERE id = 'A1' FOR UPDATE`);
    try {
      const pending = Promise.all([decide(app, T.approverA, r1, 'APPROVE'), decide(app, T.approverA, r2, 'APPROVE')]);

      let queued = 0;
      for (let i = 0; i < 250 && queued < 2; i++) {
        const { rows } = await db.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND query ILIKE 'UPDATE venues%'`,
        );
        queued = rows[0].n;
        if (queued < 2) await new Promise((r) => setTimeout(r, 20));
      }
      expect(queued).toBe(2);

      // A2 completes while A1 is still locked
      expect((await decide(app, T.approverA2, a2, 'APPROVE')).status).toBe(200);

      await blocker.query('COMMIT');
      const res = await pending;
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await budget('A1')).toBe(4000);
    } finally {
      blocker.release();
    }
  });
});

describe('Rollback (C07–C08)', () => {
  const real = new AuditRepository();
  /** Test double for AuditRepository; `failOnApproved` lets C08 switch back to normal behaviour. */
  const failingAudit = {
    failOnApproved: true,
    insert(q: Queryable, e: AuditEventInput) {
      if (this.failOnApproved && e.toStatus === 'APPROVED') return Promise.reject(new Error('forced audit failure'));
      return real.insert(q, e);
    },
    listForRequest: (q: Queryable, id: string) => real.listForRequest(q, id),
  };

  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp((b) => b.overrideProvider(AuditRepository).useValue(failingAudit));
    app.useLogger(false); // the forced 500s are expected
  });
  afterAll(() => closeAll(app));
  beforeEach(async () => {
    failingAudit.failOnApproved = true;
    await resetDb();
  });

  async function failedApproval() {
    const id = await submitted(app, T.requesterA);
    const res = await decide(app, T.approverA, id, 'APPROVE');
    expect(res.status).toBe(500);
    // asserted straight from the DB, not from the API response
    const row = await requestRow(id);
    expect(row.status).toBe('SUBMITTED');
    expect(row.decided_by).toBeNull();
    expect(await budget('A1')).toBe(10000);
    expect(await auditCount({ toStatus: 'APPROVED' })).toBe(0);
    return id;
  }

  it('C07 audit insert throws on APPROVED -> 500, status SUBMITTED, budget 10000, 0 APPROVED audits', () =>
    repeat(ROUNDS, async () => {
      failingAudit.failOnApproved = true;
      await failedApproval();
    }));

  it('C08 after restoring the normal provider, APPROVE again -> 200, budget 4000, no leftovers', () =>
    repeat(ROUNDS, async () => {
      failingAudit.failOnApproved = true;
      const id = await failedApproval();
      failingAudit.failOnApproved = false;
      const res = await decide(app, T.approverA, id, 'APPROVE');
      expect(res.status).toBe(200);
      expect(await budget('A1')).toBe(4000);
      expect(await auditCount({ requestId: id, toStatus: 'APPROVED' })).toBe(1);
    }));
});
