import { randomUUID } from 'node:crypto';
import { toIso } from '../db/index.js';

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    plan: row.plan,
    createdAt: toIso(row.created_at),
  };
}

/** Row including the password hash — never leaves the auth service. */
function mapUserWithSecret(row) {
  if (!row) return null;
  return { ...mapUser(row), passwordHash: row.password };
}

export function createUsersRepository(db) {
  return {
    async create({ name, email, passwordHash, plan = 'free' }) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const { rows } = await db.query(
        `INSERT INTO users (id, name, email, password, plan, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, email, plan, created_at`,
        [id, name, email, passwordHash, plan, createdAt],
      );
      // SQLite has no RETURNING support in every build path; fall back to a read.
      if (rows.length > 0) return mapUser(rows[0]);
      return this.findById(id);
    },

    async findById(id) {
      const { rows } = await db.query(
        'SELECT id, name, email, plan, created_at FROM users WHERE id = $1',
        [id],
      );
      return mapUser(rows[0]);
    },

    async findByEmail(email) {
      const { rows } = await db.query(
        'SELECT id, name, email, password, plan, created_at FROM users WHERE lower(email) = lower($1)',
        [email],
      );
      return mapUserWithSecret(rows[0]);
    },

    async updateName(id, name) {
      await db.query('UPDATE users SET name = $1 WHERE id = $2', [name, id]);
      return this.findById(id);
    },

    async deleteById(id) {
      const { rowCount } = await db.query('DELETE FROM users WHERE id = $1', [id]);
      return rowCount ?? 0;
    },
  };
}

export default createUsersRepository;
