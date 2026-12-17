-- 009_final_upgrade: Git 版本管理、浏览器验证、Agent 预算、角色与最终交付
-- 只新增表和带默认值的列，兼容 V1.1/V1.2/V1.3 历史数据。

CREATE TABLE IF NOT EXISTS git_version_records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  commit_hash TEXT NOT NULL,
  parent_hash TEXT,
  actor       TEXT NOT NULL DEFAULT 'agent',
  message     TEXT NOT NULL,
  files_json  TEXT NOT NULL DEFAULT '[]',
  insertions  INTEGER NOT NULL DEFAULT 0,
  deletions   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, commit_hash)
);
CREATE INDEX IF NOT EXISTS idx_git_versions_project ON git_version_records(project_id, id DESC);

CREATE TABLE IF NOT EXISTS project_execution_settings (
  project_id                INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  trusted                   INTEGER NOT NULL DEFAULT 1,
  browser_verification      INTEGER NOT NULL DEFAULT 1,
  reviewer_enabled          INTEGER NOT NULL DEFAULT 1,
  max_model_calls           INTEGER NOT NULL DEFAULT 40,
  max_tokens                INTEGER NOT NULL DEFAULT 200000,
  max_estimated_cost_usd    REAL NOT NULL DEFAULT 2.0,
  browser_allowed_origins   TEXT NOT NULL DEFAULT '[]',
  browser_dev_port          INTEGER NOT NULL DEFAULT 4173,
  updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS agent_model_calls (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id            INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id               INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  run_id                INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  role                  TEXT NOT NULL DEFAULT 'developer',
  model                 TEXT NOT NULL DEFAULT '',
  prompt_id             TEXT,
  prompt_version        TEXT,
  status                TEXT NOT NULL DEFAULT 'completed',
  prompt_tokens         INTEGER NOT NULL DEFAULT 0,
  completion_tokens     INTEGER NOT NULL DEFAULT 0,
  total_tokens          INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd    REAL NOT NULL DEFAULT 0,
  estimated_usage       INTEGER NOT NULL DEFAULT 0,
  duration_ms           INTEGER NOT NULL DEFAULT 0,
  error                 TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_model_calls_project ON agent_model_calls(project_id, id DESC);

CREATE TABLE IF NOT EXISTS browser_checks (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id            INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id               INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  run_id                INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  url                   TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'failed',
  title                 TEXT,
  checks_json           TEXT NOT NULL DEFAULT '[]',
  console_errors_json   TEXT NOT NULL DEFAULT '[]',
  network_errors_json   TEXT NOT NULL DEFAULT '[]',
  interactions_json     TEXT NOT NULL DEFAULT '[]',
  duration_ms           INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_browser_checks_project ON browser_checks(project_id, id DESC);

CREATE TABLE IF NOT EXISTS browser_screenshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  check_id      INTEGER NOT NULL REFERENCES browser_checks(id) ON DELETE CASCADE,
  project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id       INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  run_id        INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  mime_type     TEXT NOT NULL DEFAULT 'image/png',
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  data_base64   TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_browser_shots_check ON browser_screenshots(check_id, id);

CREATE TABLE IF NOT EXISTS delivery_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  git_commit    TEXT,
  summary       TEXT NOT NULL DEFAULT '',
  docs_json     TEXT NOT NULL DEFAULT '[]',
  generated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

ALTER TABLE agent_steps ADD COLUMN agent_role TEXT NOT NULL DEFAULT 'developer';
