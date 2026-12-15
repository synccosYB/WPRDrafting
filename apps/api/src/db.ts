import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export function openDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 2500,
    query_timeout: 5000,
    statement_timeout: 5000,
  });
  return { db: drizzle(pool), pool };
}

export type Database = ReturnType<typeof openDatabase>['db'];
