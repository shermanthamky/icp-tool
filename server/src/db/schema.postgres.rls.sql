-- Optional row-level security, for deployments where clients hold a database
-- role per end user (for example Supabase, which supplies auth.uid()).
--
-- The Node API in this repository connects with a single service role and
-- enforces ownership in every query (see server/src/repositories/projects.js),
-- so these policies are additive defence rather than the primary control.
-- Apply them only on a platform that provides auth.uid(); on vanilla Postgres
-- they will fail because the auth schema does not exist.

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE analysis_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_theme_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_copy_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_shares ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own profile" ON users
  FOR SELECT USING (auth.uid() = id);

CREATE POLICY "Users can update own profile" ON users
  FOR UPDATE USING (auth.uid() = id);

CREATE POLICY "Users can manage own projects" ON projects
  FOR ALL USING (auth.uid() = user_id);

CREATE POLICY "Users can view own results" ON analysis_results
  FOR SELECT USING (auth.uid() = (SELECT user_id FROM projects WHERE id = project_id));

CREATE POLICY "System can insert results" ON analysis_results
  FOR INSERT WITH CHECK (true);

CREATE POLICY "System can update results" ON analysis_results
  FOR UPDATE USING (true);

CREATE POLICY "Users can manage own theme edits" ON project_theme_edits
  FOR ALL USING (auth.uid() = (SELECT user_id FROM projects WHERE id = project_id));

CREATE POLICY "Users can manage own copy edits" ON project_copy_edits
  FOR ALL USING (auth.uid() = (SELECT user_id FROM projects WHERE id = project_id));

CREATE POLICY "Users can manage own share links" ON project_shares
  FOR ALL USING (auth.uid() = (SELECT user_id FROM projects WHERE id = project_id));
