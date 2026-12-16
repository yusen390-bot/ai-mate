-- 004_prompt_usages: Prompt 模板调用记录（V1.1 P1）
CREATE TABLE IF NOT EXISTS prompt_usages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  prompt_id        TEXT NOT NULL,
  prompt_version   TEXT NOT NULL,
  prompt_name      TEXT NOT NULL,
  rendered_summary TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_prompt_usages_prompt
  ON prompt_usages(prompt_id, prompt_version, id DESC);
