import { randomBytes, randomUUID } from 'node:crypto';
import { parseJson, serializeJson, toBool, toIso } from '../db/index.js';
import { countKeywords, THEME_KEYS } from '../services/analysis/themes.js';

const SUMMARY_COLUMNS = `
  p.id, p.user_id, p.name, p.url, p.linkedin, p.twitter, p.goal,
  p.privacy_consent, p.status, p.error_message, p.created_at,
  r.total_keywords, te.themes AS edited_themes`;

function mapSummary(row) {
  if (!row) return null;
  const editedThemes = parseJson(row.edited_themes);
  const summary = {
    id: row.id,
    name: row.name,
    url: row.url,
    linkedin: row.linkedin ?? null,
    twitter: row.twitter ?? null,
    goal: row.goal,
    status: row.status,
    privacyConsent: toBool(row.privacy_consent),
    createdAt: toIso(row.created_at),
    totalKeywords: editedThemes ? countKeywords(editedThemes) : (row.total_keywords ?? 0),
  };
  if (row.status === 'failed') {
    summary.errorMessage = row.error_message ?? 'Analysis failed';
  }
  return summary;
}

/**
 * Postgres JSONB does not preserve object key order, so themes are rebuilt in the
 * documented order to keep responses identical across storage drivers.
 */
function orderThemes(themes) {
  if (!themes) return null;
  const ordered = {};
  for (const key of THEME_KEYS) ordered[key] = themes[key] ?? [];
  return ordered;
}

/**
 * Full project payload for GET /projects/:id. Themes and insights are null while
 * an analysis is in flight, which is the contract the frontend polls against.
 * User edits are overlaid here so the analysed original stays resettable.
 */
function mapFull(row) {
  const summary = mapSummary(row);
  if (!summary) return null;
  const originalThemes = orderThemes(parseJson(row.themes));
  const editedThemes = orderThemes(parseJson(row.edited_themes));
  const themes = editedThemes ?? originalThemes;
  const insights = parseJson(row.insights);
  return {
    ...summary,
    themes: row.status === 'complete' ? themes : null,
    themesEdited: row.status === 'complete' && Boolean(editedThemes),
    insights: row.status === 'complete' ? insights : null,
    sources: row.status === 'complete' ? parseJson(row.sources) : null,
  };
}

function mapCopyEdit(row) {
  if (!row) return null;
  return {
    payload: parseJson(row.payload),
    stale: toBool(row.stale),
    updatedAt: toIso(row.updated_at),
  };
}

export function createProjectsRepository(db) {
  return {
    async create({ userId, name, url, linkedin, twitter, goal, privacyConsent }) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      await db.query(
        `INSERT INTO projects
           (id, user_id, name, url, linkedin, twitter, goal, privacy_consent, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'processing', $9)`,
        [id, userId, name, url, linkedin ?? null, twitter ?? null, goal, privacyConsent, createdAt],
      );
      return this.findById(id, userId);
    },

    async listByUser(userId, { status } = {}) {
      const params = [userId];
      let sql = `SELECT ${SUMMARY_COLUMNS}
                 FROM projects p
                 LEFT JOIN analysis_results r ON r.project_id = p.id
                 LEFT JOIN project_theme_edits te ON te.project_id = p.id
                 WHERE p.user_id = $1`;
      if (status) {
        params.push(status);
        sql += ` AND p.status = $${params.length}`;
      }
      sql += ' ORDER BY p.created_at DESC, p.id DESC';
      const { rows } = await db.query(sql, params);
      return rows.map(mapSummary);
    },

    /** Ownership is part of the WHERE clause on every read (handoff section 2.8). */
    async findById(id, userId) {
      const { rows } = await db.query(
        `SELECT ${SUMMARY_COLUMNS}, r.themes, r.insights, r.sources
         FROM projects p
         LEFT JOIN analysis_results r ON r.project_id = p.id
         LEFT JOIN project_theme_edits te ON te.project_id = p.id
         WHERE p.id = $1 AND p.user_id = $2`,
        [id, userId],
      );
      return mapFull(rows[0]);
    },

    /** Used by the analysis worker, which already resolved ownership. */
    async findByIdUnscoped(id) {
      const { rows } = await db.query(
        `SELECT ${SUMMARY_COLUMNS}, r.themes, r.insights, r.sources
         FROM projects p
         LEFT JOIN analysis_results r ON r.project_id = p.id
         LEFT JOIN project_theme_edits te ON te.project_id = p.id
         WHERE p.id = $1`,
        [id],
      );
      const project = mapFull(rows[0]);
      if (!project) return null;
      return { ...project, userId: rows[0].user_id };
    },

    async updateMetadata(id, userId, patch) {
      const fields = [];
      const params = [];
      for (const [column, value] of Object.entries(patch)) {
        params.push(value);
        fields.push(`${column} = $${params.length}`);
      }
      if (fields.length === 0) return this.findById(id, userId);
      params.push(id, userId);
      await db.query(
        `UPDATE projects SET ${fields.join(', ')}
         WHERE id = $${params.length - 1} AND user_id = $${params.length}`,
        params,
      );
      return this.findById(id, userId);
    },

    async setStatus(id, status, errorMessage = null) {
      await db.query('UPDATE projects SET status = $1, error_message = $2 WHERE id = $3', [
        status,
        errorMessage,
        id,
      ]);
    },

    async saveAnalysisResult(projectId, { themes, insights, sources, totalKeywords }) {
      const existing = await db.query('SELECT id FROM analysis_results WHERE project_id = $1', [
        projectId,
      ]);
      const payload = [
        serializeJson(themes),
        serializeJson(insights),
        serializeJson(sources),
        totalKeywords,
      ];
      if (existing.rows.length > 0) {
        await db.query(
          `UPDATE analysis_results
           SET themes = $1::jsonb, insights = $2::jsonb, sources = $3::jsonb, total_keywords = $4
           WHERE project_id = $5`,
          [...payload, projectId],
        );
        return;
      }
      await db.query(
        `INSERT INTO analysis_results
           (id, project_id, themes, insights, sources, total_keywords, created_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7)`,
        [randomUUID(), projectId, ...payload, new Date().toISOString()],
      );
    },

    async clearAnalysisResult(projectId) {
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM project_theme_edits WHERE project_id = $1', [projectId]);
        await tx.query('DELETE FROM analysis_results WHERE project_id = $1', [projectId]);
      });
    },

    async saveThemeEdit(projectId, userId, themes) {
      const { rowCount } = await db.query(
        `INSERT INTO project_theme_edits (project_id, themes, updated_at)
         SELECT $1, $3::jsonb, $4
         FROM projects
         WHERE id = $1 AND user_id = $2
         ON CONFLICT (project_id) DO UPDATE
         SET themes = excluded.themes, updated_at = excluded.updated_at`,
        [projectId, userId, serializeJson(themes), new Date().toISOString()],
      );
      return (rowCount ?? 0) > 0;
    },

    async resetThemeEdit(projectId, userId) {
      const { rowCount } = await db.query(
        `DELETE FROM project_theme_edits
         WHERE project_id = $1
           AND EXISTS (
             SELECT 1 FROM projects WHERE id = $1 AND user_id = $2
           )`,
        [projectId, userId],
      );
      return rowCount ?? 0;
    },

    async findCopyEdit(projectId, userId, goal) {
      const { rows } = await db.query(
        `SELECT ce.payload, ce.stale, ce.updated_at
         FROM project_copy_edits ce
         JOIN projects p ON p.id = ce.project_id
         WHERE ce.project_id = $1 AND p.user_id = $2 AND ce.goal = $3`,
        [projectId, userId, goal],
      );
      return mapCopyEdit(rows[0]);
    },

    async saveCopyEdit(projectId, userId, goal, payload) {
      const { rowCount } = await db.query(
        `INSERT INTO project_copy_edits (project_id, goal, payload, stale, updated_at)
         SELECT $1, $3, $4::jsonb, $5, $6
         FROM projects
         WHERE id = $1 AND user_id = $2
         ON CONFLICT (project_id, goal) DO UPDATE
         SET payload = excluded.payload, stale = excluded.stale, updated_at = excluded.updated_at`,
        [projectId, userId, goal, serializeJson(payload), false, new Date().toISOString()],
      );
      return (rowCount ?? 0) > 0;
    },

    async resetCopyEdit(projectId, userId, goal) {
      const { rowCount } = await db.query(
        `DELETE FROM project_copy_edits
         WHERE project_id = $1 AND goal = $3
           AND EXISTS (
             SELECT 1 FROM projects WHERE id = $1 AND user_id = $2
           )`,
        [projectId, userId, goal],
      );
      return rowCount ?? 0;
    },

    async markCopyEditsStale(projectId, userId) {
      const { rowCount } = await db.query(
        `UPDATE project_copy_edits
         SET stale = $3
         WHERE project_id = $1
           AND EXISTS (
             SELECT 1 FROM projects WHERE id = $1 AND user_id = $2
           )`,
        [projectId, userId, true],
      );
      return rowCount ?? 0;
    },

    async getOrCreateShare(projectId, userId) {
      const existing = await this.findShare(projectId, userId);
      if (existing) return existing;

      const token = randomBytes(32).toString('base64url');
      const createdAt = new Date().toISOString();
      await db.query(
        `INSERT INTO project_shares (project_id, token, created_at)
         SELECT $1, $3, $4
         FROM projects
         WHERE id = $1 AND user_id = $2
         ON CONFLICT (project_id) DO NOTHING`,
        [projectId, userId, token, createdAt],
      );
      return this.findShare(projectId, userId);
    },

    async findShare(projectId, userId) {
      const { rows } = await db.query(
        `SELECT s.token, s.created_at
         FROM project_shares s
         JOIN projects p ON p.id = s.project_id
         WHERE s.project_id = $1 AND p.user_id = $2`,
        [projectId, userId],
      );
      if (!rows[0]) return null;
      return { token: rows[0].token, createdAt: toIso(rows[0].created_at) };
    },

    async revokeShare(projectId, userId) {
      const { rowCount } = await db.query(
        `DELETE FROM project_shares
         WHERE project_id = $1
           AND EXISTS (
             SELECT 1 FROM projects WHERE id = $1 AND user_id = $2
           )`,
        [projectId, userId],
      );
      return rowCount ?? 0;
    },

    async findSharedByToken(token) {
      const { rows } = await db.query(
        `SELECT ${SUMMARY_COLUMNS}, r.themes, r.insights, r.sources,
                ce.payload AS copy_payload, ce.stale AS copy_stale, ce.updated_at AS copy_updated_at
         FROM project_shares s
         JOIN projects p ON p.id = s.project_id
         LEFT JOIN analysis_results r ON r.project_id = p.id
         LEFT JOIN project_theme_edits te ON te.project_id = p.id
         LEFT JOIN project_copy_edits ce ON ce.project_id = p.id AND ce.goal = p.goal
         WHERE s.token = $1`,
        [token],
      );
      const project = mapFull(rows[0]);
      if (!project) return null;
      return {
        project,
        copyEdit: mapCopyEdit(
          rows[0]?.copy_payload
            ? {
                payload: rows[0].copy_payload,
                stale: rows[0].copy_stale,
                updated_at: rows[0].copy_updated_at,
              }
            : null,
        ),
      };
    },

    async deleteById(id, userId) {
      const { rowCount } = await db.query('DELETE FROM projects WHERE id = $1 AND user_id = $2', [
        id,
        userId,
      ]);
      return rowCount ?? 0;
    },

    async deleteAllByUser(userId) {
      const { rows } = await db.query('SELECT id FROM projects WHERE user_id = $1', [userId]);
      await db.query('DELETE FROM projects WHERE user_id = $1', [userId]);
      return rows.length;
    },

    async countByUser(userId) {
      const { rows } = await db.query(
        'SELECT COUNT(*) AS count FROM projects WHERE user_id = $1',
        [userId],
      );
      return Number(rows[0]?.count ?? 0);
    },

    async countProcessingByUser(userId) {
      const { rows } = await db.query(
        "SELECT COUNT(*) AS count FROM projects WHERE user_id = $1 AND status = 'processing'",
        [userId],
      );
      return Number(rows[0]?.count ?? 0);
    },
  };
}

export default createProjectsRepository;
