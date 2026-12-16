-- 005_project_requirements: 结构化需求分析（V1.1）
CREATE TABLE IF NOT EXISTS project_requirements (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id              INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  goal                    TEXT NOT NULL,
  functional_requirements TEXT NOT NULL DEFAULT '[]',
  constraints             TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria     TEXT NOT NULL DEFAULT '[]',
  open_questions          TEXT NOT NULL DEFAULT '[]',
  status                  TEXT NOT NULL DEFAULT 'draft',
  source                  TEXT NOT NULL DEFAULT 'manual',
  prompt_id               TEXT,
  prompt_version          TEXT,
  model                   TEXT,
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  confirmed_at            TEXT
);
