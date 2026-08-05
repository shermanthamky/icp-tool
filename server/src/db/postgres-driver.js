import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));

export function createPostgresDriver({ connectionString }) {
  const pool = new pg.Pool({
    connectionString,
    max: Number.parseInt(process.env.PGPOOL_MAX ?? '10', 10),
  });

  return {
    dialect: 'postgres',
    async query(sql, params = []) {
      const result = await pool.query(sql, params);
      return { rows: result.rows, rowCount: result.rowCount };
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({
          dialect: 'postgres',
          query: async (sql, params = []) => {
            const res = await client.query(sql, params);
            return { rows: res.rows, rowCount: res.rowCount };
          },
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async migrate() {
      const schema = fs.readFileSync(path.join(here, 'schema.postgres.sql'), 'utf8');
      await pool.query(schema);
    },
    async close() {
      await pool.end();
    },
  };
}

export default createPostgresDriver;
