-- 008_v13_code_execution: V1.3 Workspace、Agent、工具、命令、检查点、验证和审批
-- 全部为新增表，不修改现有业务表，兼容旧项目和旧数据。

CREATE TABLE IF NOT EXISTS project_workspaces (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  workspace_key TEXT NOT NULL UNIQUE,
  template     TEXT NOT NULL DEFAULT 'empty',
  status       TEXT NOT NULL DEFAULT 'ready',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS agent_steps (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id         INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  iteration      INTEGER NOT NULL,
  prompt_id      TEXT,
  prompt_version TEXT,
  action_type    TEXT,
  action_json    TEXT,
  status         TEXT NOT NULL DEFAULT 'running',
  observation    TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_steps_task ON agent_steps(task_id, id);

CREATE TABLE IF NOT EXISTS tool_calls (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id      INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  tool_name   TEXT NOT NULL,
  args_json   TEXT NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL DEFAULT 'running',
  result_json TEXT,
  error       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_task ON tool_calls(task_id, id);

CREATE TABLE IF NOT EXISTS command_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  run_id      INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  command_id  TEXT NOT NULL,
  command     TEXT NOT NULL,
  args_json   TEXT NOT NULL DEFAULT '[]',
  cwd         TEXT,
  status      TEXT NOT NULL DEFAULT 'running',
  exit_code   INTEGER,
  stdout      TEXT NOT NULL DEFAULT '',
  stderr      TEXT NOT NULL DEFAULT '',
  timed_out   INTEGER NOT NULL DEFAULT 0,
  truncated   INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_command_runs_project ON command_runs(project_id, id);

CREATE TABLE IF NOT EXISTS file_changes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id        INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  run_id         INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id   INTEGER REFERENCES tool_calls(id) ON DELETE SET NULL,
  checkpoint_id  INTEGER,
  path           TEXT NOT NULL,
  change_type    TEXT NOT NULL,
  before_content TEXT,
  after_content  TEXT,
  diff           TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_file_changes_project ON file_changes(project_id, id);

CREATE TABLE IF NOT EXISTS workspace_checkpoints (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id      INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  run_id       INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  snapshot_key TEXT NOT NULL UNIQUE,
  file_count   INTEGER NOT NULL DEFAULT 0,
  total_bytes  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_project ON workspace_checkpoints(project_id, id);

CREATE TABLE IF NOT EXISTS verification_results (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id        INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  passed        INTEGER NOT NULL DEFAULT 0,
  summary       TEXT NOT NULL DEFAULT '',
  checks_json   TEXT NOT NULL DEFAULT '[]',
  commands_json TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_verification_task ON verification_results(task_id, id);

CREATE TABLE IF NOT EXISTS approval_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id      INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id INTEGER REFERENCES tool_calls(id) ON DELETE SET NULL,
  tool_name   TEXT NOT NULL,
  risk_level  TEXT NOT NULL DEFAULT 'medium',
  summary     TEXT NOT NULL,
  args_json   TEXT NOT NULL,
  action_json TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  decision_note TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  decided_at  TEXT,
  executed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_project ON approval_requests(project_id, status, id);
CREATE INDEX IF NOT EXISTS idx_approvals_task ON approval_requests(task_id, status, id);
