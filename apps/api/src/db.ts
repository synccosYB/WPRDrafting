import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export function openDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 2500,
    query_timeout: 5000,
    statement_timeout: 5000,
  });
  pool.on('error',()=>console.warn('An idle database connection closed. The pool will replace it.'));
  return { db: drizzle(pool), pool };
}

export type Database = ReturnType<typeof openDatabase>['db'];
