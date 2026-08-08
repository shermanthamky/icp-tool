import config from '../config.js';
import { createSqliteDriver } from './sqlite-driver.js';
import { createPostgresDriver } from './postgres-driver.js';

/**
 * Chooses the storage driver: Postgres when DATABASE_URL is configured (the
 * production target described in handoff section 2.9), SQLite otherwise so the
 * app runs with zero setup.
 */
export function createDb(overrides = {}) {
  const url = overrides.url ?? config.db.url;
  if (url) {
    return createPostgresDriver({ connectionString: url });
  }
  return createSqliteDriver({ filePath: overrides.sqlitePath ?? config.db.sqlitePath });
}

/** Values read back from JSONB (object) or SQLite TEXT (string) columns. */
export function parseJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

export function serializeJson(value) {
  if (value === null || value === undefined) return null;
  return JSON.stringify(value);
}

/** SQLite stores booleans as integers; Postgres returns real booleans. */
export function toBool(value) {
  return value === true || value === 1 || value === '1' || value === 't';
}

/** Postgres returns Date objects for TIMESTAMPTZ; SQLite returns ISO strings. */
export function toIso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

export default createDb;
