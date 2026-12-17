import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'migrations');

function filesUpTo(version: number): string[] {
  return fs
    .readdirSync(migrationsDir)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .filter((file) => Number(file.slice(0, file.indexOf('_'))) <= version)
    .sort();
}

describe('009_final_upgrade 数据库迁移', () => {
  it('在 001~008 旧数据上增量执行，保留旧记录并新增最终升级表与角色列', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
    for (const file of filesUpTo(8)) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      db.prepare('INSERT INTO schema_version (version, name) VALUES (?, ?)').run(
        Number(file.slice(0, file.indexOf('_'))),
        file,
      );
    }

    db.exec(`
      INSERT INTO projects (id, title, goal, status) VALUES (10, 'V1.3 旧项目', '保留旧数据', 'done');
      INSERT INTO tasks (id, project_id, title, description, status, tool, acceptance_criteria)
        VALUES (20, 10, '旧代码任务', 'V1.3 任务', 'succeeded', 'code', '旧验收标准');
      INSERT INTO runs (id, task_id, attempt, status, input, output) VALUES (30, 20, 1, 'succeeded', '{}', '旧输出');
      INSERT INTO artifacts (id, task_id, project_id, type, name, content) VALUES (40, 20, 10, 'report', 'old.md', '旧产物');
      INSERT INTO project_workspaces (project_id, workspace_key) VALUES (10, 'project-10');
      INSERT INTO agent_steps (id, project_id, task_id, run_id, iteration, action_type, status)
        VALUES (50, 10, 20, 30, 1, 'create_file', 'completed');
      INSERT INTO verification_results (id, project_id, task_id, run_id, passed, summary)
        VALUES (60, 10, 20, 30, 1, '旧验证通过');
    `);

    db.exec(fs.readFileSync(path.join(migrationsDir, '009_final_upgrade.sql'), 'utf8'));

    expect((db.prepare('SELECT title FROM projects WHERE id = 10').get() as { title: string }).title).toBe('V1.3 旧项目');
    expect((db.prepare('SELECT output FROM runs WHERE id = 30').get() as { output: string }).output).toBe('旧输出');
    expect((db.prepare('SELECT ai_mate_placeholder FROM (SELECT 1 AS ai_mate_placeholder)').get() as { ai_mate_placeholder: number }).ai_mate_placeholder).toBe(1);
    expect((db.prepare('SELECT content FROM artifacts WHERE id = 40').get() as { content: string }).content).toBe('旧产物');
    expect((db.prepare('SELECT agent_role FROM agent_steps WHERE id = 50').get() as { agent_role: string }).agent_role).toBe('developer');
    expect((db.prepare('SELECT summary FROM verification_results WHERE id = 60').get() as { summary: string }).summary).toBe('旧验证通过');

    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'git_version_records',
        'project_execution_settings',
        'agent_model_calls',
        'browser_checks',
        'browser_screenshots',
        'delivery_reports',
      ]),
    );

    db.prepare("INSERT INTO project_execution_settings (project_id) VALUES (10)").run();
    db.prepare("INSERT INTO git_version_records (project_id, commit_hash, actor, message) VALUES (10, 'abcdef1234567890', 'agent', 'old')").run();
    db.prepare('DELETE FROM projects WHERE id = 10').run();
    expect((db.prepare('SELECT COUNT(*) AS n FROM project_execution_settings').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM git_version_records').get() as { n: number }).n).toBe(0);
    db.close();
  });
});
