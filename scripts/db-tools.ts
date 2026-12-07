import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');
const SEED_FILE = join(__dirname, '..', 'seeds', 'seed.sql');

export function requireUrl(name = 'DATABASE_URL'): string {
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return url;
}

async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Applies every migrations/NNN_*.sql not yet recorded, each in its own transaction. */
export async function migrate(url: string, log = console.log): Promise<void> {
  await withClient(url, async (c) => {
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set(
      (await c.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
    );
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      await c.query('BEGIN');
      try {
        await c.query(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await c.query('COMMIT');
        log(`applied ${file}`);
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    }
  });
}

export async function seed(url: string): Promise<void> {
  await withClient(url, (c) => c.query(readFileSync(SEED_FILE, 'utf8')).then(() => undefined));
}

/** Drops everything in the public schema, then migrates and seeds from scratch. */
export async function reset(url: string, log = console.log): Promise<void> {
  await withClient(url, (c) => c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'));
  await migrate(url, log);
  await seed(url);
}
