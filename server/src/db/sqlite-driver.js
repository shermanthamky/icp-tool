import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Repositories are written once against Postgres-style `$n` placeholders.
 * SQLite binds positionally, so rewrite the text and expand params in the order
 * they appear (a placeholder may legitimately be reused).
 */
function toSqlite(sql, params) {
  const expanded = [];
  const rewritten = sql
    // A `::jsonb` cast is meaningful to Postgres only; SQLite stores JSON as text.
    .replace(/::jsonb/g, '')
    .replace(/\$(\d+)/g, (_match, index) => {
      expanded.push(params[Number(index) - 1]);
      return '?';
    });
  return { sql: rewritten, params: expanded.map(bindValue) };
}

function bindValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function createSqliteDriver({ filePath }) {
  if (filePath !== ':memory:') {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const db = new Database(filePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  function run(sql, params = []) {
    const prepared = toSqlite(sql, params);
    const statement = db.prepare(prepared.sql);
    if (statement.reader) {
      return { rows: statement.all(prepared.params), rowCount: undefined };
    }
    const info = statement.run(prepared.params);
    return { rows: [], rowCount: info.changes };
  }

  return {
    dialect: 'sqlite',
    async query(sql, params = []) {
      return run(sql, params);
    },
    async transaction(fn) {
      db.exec('BEGIN');
      try {
        const result = await fn({
          dialect: 'sqlite',
          query: async (sql, params) => run(sql, params),
        });
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    async migrate() {
      const schema = fs.readFileSync(path.join(here, 'schema.sqlite.sql'), 'utf8');
      db.exec(schema);
    },
    async close() {
      db.close();
    },
  };
}

export default createSqliteDriver;
