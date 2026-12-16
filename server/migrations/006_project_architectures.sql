-- 006_project_architectures: 架构设计模块（V1.1）
CREATE TABLE IF NOT EXISTS project_architectures (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id       INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  requirement_id   INTEGER REFERENCES project_requirements(id) ON DELETE SET NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  summary          TEXT NOT NULL,
  tech_stack       TEXT NOT NULL DEFAULT '[]',
  modules          TEXT NOT NULL DEFAULT '[]',
  data_model       TEXT NOT NULL DEFAULT '[]',
  api              TEXT NOT NULL DEFAULT '[]',
  risks            TEXT NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL DEFAULT 'draft',
  source           TEXT NOT NULL DEFAULT 'manual',
  prompt_id        TEXT,
  prompt_version   TEXT,
  model            TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  confirmed_at     TEXT
);
