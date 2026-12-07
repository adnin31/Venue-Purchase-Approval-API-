import { INestApplication } from '@nestjs/common';
import { as, closeAll, createApp, line, requestCount, resetDb, submitted, T } from './helpers';

describe('Validation (V)', () => {
  let app: INestApplication;
  beforeAll(async () => (app = await createApp()));
  afterAll(() => closeAll(app));
  beforeEach(() => resetDb());

  const create = (body: object, token: string | null = T.requesterA) => as(app, token).post('/requests', body);
  const a1 = (items: unknown, extra: object = {}) => ({ venueId: 'A1', items, ...extra });

  /** Every 4xx case also asserts no new purchase_requests row. */
  async function rejected(body: object, status: number, code?: string, token: string | null = T.requesterA) {
    const before = await requestCount();
    const res = await create(body, token);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ statusCode: status, code: code ?? expect.any(String), message: expect.any(String) });
    expect(await requestCount()).toBe(before);
    return res;
  }

  it('V01 two valid items -> 201 DRAFT, totalMinor 6500', async () => {
    const res = await create(a1([line(3000, 2), line(500, 1, 'Milk')]));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'DRAFT', totalMinor: 6500, currency: 'SGD', venueId: 'A1' });
    expect(res.body.items.map((i: any) => i.lineTotalMinor)).toEqual([6000, 500]);
  });

  it('V02 items: [] -> 400', () => rejected(a1([]), 400, 'VALIDATION_ERROR'));
  it('V03 items missing -> 400', () => rejected({ venueId: 'A1' }, 400, 'VALIDATION_ERROR'));
  it('V04 quantity 0 -> 400', () => rejected(a1([line(100, 0)]), 400, 'VALIDATION_ERROR'));
  it('V05 quantity -1 -> 400', () => rejected(a1([line(100, -1)]), 400, 'VALIDATION_ERROR'));
  it('V06 quantity 1.5 -> 400', () => rejected(a1([line(100, 1.5)]), 400, 'VALIDATION_ERROR'));
  it('V07 unitPriceMinor -100 -> 400', () => rejected(a1([line(-100)]), 400, 'VALIDATION_ERROR'));
  it('V08 unitPriceMinor 10.5 -> 400', () => rejected(a1([line(10.5)]), 400, 'VALIDATION_ERROR'));
  it('V09 unitPriceMinor "100" (string) -> 400', () =>
    rejected(a1([{ description: 'x', quantity: 1, unitPriceMinor: '100' }]), 400, 'VALIDATION_ERROR'));

  it('V10 unitPriceMinor 0 -> 201, totalMinor 0', async () => {
    const res = await create(a1([line(0)]));
    expect(res.status).toBe(201);
    expect(res.body.totalMinor).toBe(0);
  });

  it('V11 description "" or whitespace only -> 400', async () => {
    await rejected(a1([line(100, 1, '')]), 400, 'VALIDATION_ERROR');
    await rejected(a1([line(100, 1, '   ')]), 400, 'VALIDATION_ERROR');
  });

  it('V12 quantity 2 x 9007199254740991 -> 400 AMOUNT_OVERFLOW', () =>
    rejected(a1([line(Number.MAX_SAFE_INTEGER, 2)]), 400, 'AMOUNT_OVERFLOW'));

  it('V13 two safe items whose sum > MAX_SAFE_INTEGER -> 400 AMOUNT_OVERFLOW', () => {
    const half = Math.ceil(Number.MAX_SAFE_INTEGER / 2);
    return rejected(a1([line(half), line(half)]), 400, 'AMOUNT_OVERFLOW');
  });

  it('V14 currency USD -> 400 UNSUPPORTED_CURRENCY', () =>
    rejected(a1([line(100)], { currency: 'USD' }), 400, 'UNSUPPORTED_CURRENCY'));

  it('V15 explicit currency SGD -> 201', async () => {
    const res = await create(a1([line(100)], { currency: 'SGD' }));
    expect(res.status).toBe(201);
    expect(res.body.currency).toBe('SGD');
  });

  it('V16 body with totalMinor -> 400 (rejected, not ignored)', async () => {
    const res = await rejected(a1([line(100)], { totalMinor: 1 }), 400, 'VALIDATION_ERROR');
    expect(res.body.message).toContain('totalMinor');
  });

  it('V17 body with tenantId "B" -> 400', async () => {
    const res = await rejected(a1([line(100)], { tenantId: 'B' }), 400, 'VALIDATION_ERROR');
    expect(res.body.message).toContain('tenantId');
  });

  it('V18 no Authorization header -> 401', () => rejected(a1([line(100)]), 401, 'UNAUTHORIZED', null));
  it('V19 unknown token -> 401', () => rejected(a1([line(100)]), 401, 'UNAUTHORIZED', 'token-nope'));

  it('V20 decision "MAYBE" -> 400', async () => {
    const id = await submitted(app, T.requesterA);
    const res = await as(app, T.approverA).post(`/requests/${id}/decision`, { decision: 'MAYBE' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });
});
