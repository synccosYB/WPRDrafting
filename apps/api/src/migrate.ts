import {connectAtStartup} from './runtime-health.ts';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { openDatabase } from './db.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_URL to run database migrations.');

const { pool } = openDatabase(url);
try {
  const client = await connectAtStartup(()=>pool.connect());
  try {
    const db = drizzle(client);
    await db.execute(sql`select pg_advisory_lock(818224444)`);
    try {
      await migrate(db, { migrationsFolder: fileURLToPath(new URL('../migrations', import.meta.url)) });
    } finally {
      await db.execute(sql`select pg_advisory_unlock(818224444)`);
    }
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
