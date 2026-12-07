import 'dotenv/config';
import { reset } from '../scripts/db-tools';

/** Runs once per `npm run test:e2e`: fresh schema + migrations on approvals_test. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  await reset(url, () => undefined);
}
