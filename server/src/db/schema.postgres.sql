-- Convert schema (PostgreSQL dialect), per handoff section 4.6.
-- Ids and timestamps are supplied by the application so that the SQLite and
-- Postgres drivers can execute identical query text; the defaults below exist
-- for manual inserts and ad-hoc fixtures.

CREATE TABLE IF NOT EXISTS users (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(100) NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  email      VARCHAR(255) NOT NULL UNIQUE,
  password   VARCHAR(255) NOT NULL,
  plan       VARCHAR(20) NOT NULL DEFAULT 'free' CHECK (plan IN ('free','solo','pro','agency')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(lower(email));

CREATE TABLE IF NOT EXISTS projects (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            VARCHAR(200) NOT NULL,
  url             VARCHAR(500) NOT NULL,
  linkedin        VARCHAR(500),
  twitter         VARCHAR(500),
  goal            VARCHAR(20) NOT NULL CHECK (goal IN ('demo','leads','purchase','awareness')),
  privacy_consent BOOLEAN NOT NULL DEFAULT FALSE CHECK (privacy_consent = TRUE),
  status          VARCHAR(20) NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','complete','failed')),
  error_message   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects(user_id);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);

CREATE TABLE IF NOT EXISTS analysis_results (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     UUID NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  themes         JSONB,
  insights       JSONB,
  sources        JSONB,
  total_keywords INTEGER DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_theme_edits (
  project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  themes     JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_copy_edits (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  goal       VARCHAR(20) NOT NULL CHECK (goal IN ('demo','leads','purchase','awareness')),
  payload    JSONB NOT NULL,
  stale      BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, goal)
);

CREATE TABLE IF NOT EXISTS project_shares (
  project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  token      VARCHAR(128) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_project_shares_token ON project_shares(token);
