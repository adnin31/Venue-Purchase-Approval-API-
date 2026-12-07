import { auth, bootApp, createSubmitted, Ctx, item, resetData, shutdown, T } from './helpers';

describe('POST /requests validation', () => {
  let ctx: Ctx;
  beforeAll(async () => (ctx = await bootApp()));
  afterAll(() => shutdown(ctx));
  beforeEach(() => resetData());

  const post = (body: unknown) => ctx.http().post('/requests').set(auth(T.requesterA1)).send(body as object);

  it('creates a DRAFT with server-computed totals', async () => {
    const res = await post({
      venueId: 'A1',
      currency: 'SGD',
      items: [item(3000, 2, 'Coffee beans'), item(250, 4, '  Milk  ')],
    }).expect(201);
    expect(res.body).toMatchObject({
      venueId: 'A1',
      tenantId: 'A',
      createdBy: 'u1',
      status: 'DRAFT',
      currency: 'SGD',
      totalMinor: 7000,
      items: [
        { lineNo: 1, description: 'Coffee beans', quantity: 2, unitPriceMinor: 3000, lineTotalMinor: 6000 },
        { lineNo: 2, description: 'Milk', quantity: 4, unitPriceMinor: 250, lineTotalMinor: 1000 },
      ],
    });
  });

  it('currency defaults to SGD; other currencies -> UNSUPPORTED_CURRENCY', async () => {
    const ok = await post({ venueId: 'A1', items: [item(100)] }).expect(201);
    expect(ok.body.currency).toBe('SGD');
    const bad = await post({ venueId: 'A1', currency: 'USD', items: [item(100)] }).expect(400);
    expect(bad.body.code).toBe('UNSUPPORTED_CURRENCY');
  });

  it.each([
    ['no items', { venueId: 'A1', items: [] }],
    ['items missing', { venueId: 'A1' }],
    ['venueId missing', { items: [item(100)] }],
    ['blank description', { venueId: 'A1', items: [item(100, 1, '   ')] }],
    ['quantity 0', { venueId: 'A1', items: [item(100, 0)] }],
    ['decimal quantity', { venueId: 'A1', items: [item(100, 1.5)] }],
    ['negative price', { venueId: 'A1', items: [item(-1)] }],
    ['decimal price', { venueId: 'A1', items: [item(10.5)] }],
    ['numeric string price', { venueId: 'A1', items: [{ description: 'x', quantity: 1, unitPriceMinor: '100' }] }],
    ['numeric string quantity', { venueId: 'A1', items: [{ description: 'x', quantity: '1', unitPriceMinor: 100 }] }],
    ['client totalMinor', { venueId: 'A1', totalMinor: 1, items: [item(100)] }],
    ['client status', { venueId: 'A1', status: 'APPROVED', items: [item(100)] }],
    ['unknown item field', { venueId: 'A1', items: [{ ...item(100), lineTotalMinor: 1 }] }],
  ])('400 VALIDATION_ERROR: %s', async (_, body) => {
    const res = await post(body).expect(400);
    expect(res.body).toEqual({ statusCode: 400, code: 'VALIDATION_ERROR', message: expect.any(String) });
  });

  it('400 AMOUNT_OVERFLOW when a line or the total exceeds MAX_SAFE_INTEGER', async () => {
    const line = await post({ venueId: 'A1', items: [item(Number.MAX_SAFE_INTEGER, 2)] }).expect(400);
    expect(line.body.code).toBe('AMOUNT_OVERFLOW');
    const half = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    const total = await post({ venueId: 'A1', items: [item(half), item(half)] }).expect(400);
    expect(total.body.code).toBe('AMOUNT_OVERFLOW');
  });

  it('400 on malformed JSON', async () => {
    const res = await ctx
      .http()
      .post('/requests')
      .set(auth(T.requesterA1))
      .set('Content-Type', 'application/json')
      .send('{"venueId":')
      .expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
  });

  it('decision body is validated (decision enum, note <= 500)', async () => {
    const id = await createSubmitted(ctx, 100);
    const d = (body: object) => ctx.http().post(`/requests/${id}/decision`).set(auth(T.approverA1)).send(body);
    await d({ decision: 'MAYBE' }).expect(400);
    await d({}).expect(400);
    await d({ decision: 'APPROVE', note: 'x'.repeat(501) }).expect(400);
    await d({ decision: 'APPROVE', extra: true }).expect(400);
    await d({ decision: 'APPROVE', note: 'x'.repeat(500) }).expect(200);
  });
});
