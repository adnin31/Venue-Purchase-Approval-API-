import { INestApplication } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

export const T = {
  requesterA: 'token-requester-A',
  approverA: 'token-approver-A',
  viewerA: 'token-viewer-A',
  approverA2: 'token-approver-A2',
  approverB: 'token-approver-B',
  requesterA2: 'token-requester-A2', // extra fixture, see README "Assumptions"
} as const;

/** Direct DB access for assertions (never through the API). */
export const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });

const SEED_SQL = readFileSync(join(__dirname, '..', 'seeds', 'seed.sql'), 'utf8');

/** beforeEach: TRUNCATE ... RESTART IDENTITY CASCADE, then seed (A1/A2/B1 = 10000). */
export async function resetDb(): Promise<void> {
  await db.query(
    'TRUNCATE request_audit_events, purchase_request_items, purchase_requests, venues RESTART IDENTITY CASCADE',
  );
  await db.query(SEED_SQL);
}

/** Same pipeline as main.ts via configureApp(); listens on a real port so parallel calls are concurrent. */
export async function createApp(
  customize?: (b: TestingModuleBuilder) => TestingModuleBuilder,
): Promise<INestApplication> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (customize) builder = customize(builder);
  const app = configureApp((await builder.compile()).createNestApplication());
  await app.listen(0);
  return app;
}

let dbClosed = false;
/** afterAll: close the app; the shared pool is closed once even if a file has several describe blocks. */
export async function closeAll(app: INestApplication): Promise<void> {
  await app.close();
}
afterAll(async () => {
  if (!dbClosed) {
    dbClosed = true;
    await db.end();
  }
});

export const as = (app: INestApplication, token?: string | null) => {
  const withAuth = (r: request.Test) => (token ? r.set('Authorization', `Bearer ${token}`) : r);
  return {
    post: (url: string, body?: object) => {
      const r = withAuth(request(app.getHttpServer()).post(url));
      return body === undefined ? r : r.send(body);
    },
    get: (url: string) => withAuth(request(app.getHttpServer()).get(url)),
  };
};

export const line = (unitPriceMinor: number, quantity = 1, description = 'Coffee beans') => ({
  description,
  quantity,
  unitPriceMinor,
});

/** Create a DRAFT with one line of `unitPriceMinor`, return its id. */
export async function draft(app: INestApplication, token: string, venueId = 'A1', unitPriceMinor = 6000) {
  const res = await as(app, token).post('/requests', { venueId, items: [line(unitPriceMinor)] });
  if (res.status !== 201) throw new Error(`create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

/** Create + submit, return id. */
export async function submitted(app: INestApplication, token: string, venueId = 'A1', unitPriceMinor = 6000) {
  const id = await draft(app, token, venueId, unitPriceMinor);
  const res = await as(app, token).post(`/requests/${id}/submit`);
  if (res.status !== 200) throw new Error(`submit failed: ${res.status} ${JSON.stringify(res.body)}`);
  return id;
}

export const decide = (app: INestApplication, token: string, id: string, decision: string, note?: string) =>
  as(app, token).post(`/requests/${id}/decision`, note === undefined ? { decision } : { decision, note });

export async function budget(venueId: string): Promise<number> {
  const { rows } = await db.query('SELECT remaining_budget_minor FROM venues WHERE id = $1', [venueId]);
  return rows[0].remaining_budget_minor;
}

export async function auditCount(f: { toStatus?: string; requestId?: string } = {}): Promise<number> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM request_audit_events
      WHERE ($1::text IS NULL OR to_status = $1) AND ($2::uuid IS NULL OR request_id = $2)`,
    [f.toStatus ?? null, f.requestId ?? null],
  );
  return rows[0].n;
}

export async function requestRow(id: string) {
  const { rows } = await db.query('SELECT * FROM purchase_requests WHERE id = $1', [id]);
  return rows[0];
}

export async function requestCount(): Promise<number> {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM purchase_requests');
  return rows[0].n;
}

/** Concurrency scenarios run N times with a reset in between to catch lucky passes. */
export async function repeat(times: number, fn: (round: number) => Promise<void>): Promise<void> {
  for (let i = 0; i < times; i++) {
    await resetDb();
    await fn(i);
  }
}
