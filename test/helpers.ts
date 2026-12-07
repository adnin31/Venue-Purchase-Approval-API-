import { INestApplication } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { seed } from '../scripts/db-tools';

export const T = {
  requesterA1: 'token-u1',
  approverA1: 'token-u2',
  viewerA1: 'token-u3',
  approverA2: 'token-u4',
  approverB1: 'token-u5',
} as const;

export interface Ctx {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  pool: Pool; // direct DB access for assertions
}

export async function bootApp(customize?: (b: TestingModuleBuilder) => TestingModuleBuilder): Promise<Ctx> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (customize) builder = customize(builder);
  const app = configureApp((await builder.compile()).createNestApplication());
  await app.init();
  await app.listen(0); // real socket so parallel requests are truly concurrent
  const server = app.getHttpServer();
  return {
    app,
    http: () => request(server),
    pool: new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }),
  };
}

export async function shutdown(ctx: Ctx): Promise<void> {
  await ctx.pool.end();
  await ctx.app.close();
}

export const resetData = () => seed(process.env.DATABASE_URL!);

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

export const item = (unitPriceMinor: number, quantity = 1, description = 'Coffee beans') => ({
  description,
  quantity,
  unitPriceMinor,
});

/** Creates a DRAFT in A1 (as requester by default) and returns its id. */
export async function createDraft(ctx: Ctx, amount: number, token: string = T.requesterA1, venueId = 'A1') {
  const res = await ctx
    .http()
    .post('/requests')
    .set(auth(token))
    .send({ venueId, items: [item(amount)] })
    .expect(201);
  return res.body.id as string;
}

export async function createSubmitted(ctx: Ctx, amount: number, token: string = T.requesterA1, venueId = 'A1') {
  const id = await createDraft(ctx, amount, token, venueId);
  await ctx.http().post(`/requests/${id}/submit`).set(auth(token)).expect(200);
  return id;
}

export async function budget(ctx: Ctx, venueId = 'A1'): Promise<number> {
  const { rows } = await ctx.pool.query('SELECT remaining_budget_minor FROM venues WHERE id = $1', [venueId]);
  return rows[0].remaining_budget_minor;
}

export async function auditOf(ctx: Ctx, requestId: string) {
  const { rows } = await ctx.pool.query(
    'SELECT from_status, to_status, actor_id FROM request_audit_events WHERE request_id = $1 ORDER BY id',
    [requestId],
  );
  return rows as { from_status: string | null; to_status: string; actor_id: string }[];
}
