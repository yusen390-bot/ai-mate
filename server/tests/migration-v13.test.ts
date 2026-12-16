import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'migrations');

function migrationFilesUpTo(version: number): string[] {
  return fs
    .readdirSync(migrationsDir)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .filter((file) => Number(file.slice(0, file.indexOf('_'))) <= version)
    .sort();
}

describe('008_v13_code_execution 数据库迁移', () => {
  it('在已有 001~007 旧数据上增量执行，保留全部旧记录并新增 V1.3 表', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
    for (const file of migrationFilesUpTo(7)) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      db.prepare('INSERT INTO schema_version (version, name) VALUES (?, ?)').run(
        Number(file.slice(0, file.indexOf('_'))),
        file,
      );
    }

    db.exec(`
      INSERT INTO projects (id, title, goal, status) VALUES (10, '旧项目', '保留旧数据', 'done');
      INSERT INTO tasks (id, project_id, title, description, status, tool, acceptance_criteria, requirement_refs, architecture_modules, plan_version)
        VALUES (20, 10, '旧任务', '旧说明', 'succeeded', 'report', '旧标准', '["F1"]', '["Core"]', 1);
      INSERT INTO runs (id, task_id, attempt, status, input, output) VALUES (30, 20, 1, 'succeeded', '{}', '旧输出');
      INSERT INTO artifacts (id, task_id, project_id, type, name, content) VALUES (40, 20, 10, 'report', 'old.md', '旧产物');
      INSERT INTO project_requirements (id, project_id, goal, functional_requirements, acceptance_criteria, status, version)
        VALUES (50, 10, '保留旧数据', '["旧需求"]', '["旧验收"]', 'confirmed', 1);
      INSERT INTO project_architectures (id, project_id, requirement_id, summary, tech_stack, modules, data_model, api, status)
        VALUES (60, 10, 50, '旧架构', '["Node.js"]', '[{"name":"Core","responsibility":"核心"}]', '[{"name":"Item","fields":["id"]}]', '[{"method":"GET","path":"/x","description":"x"}]', 'confirmed');
      INSERT INTO plan_versions (id, project_id, version, source, summary, requirement_id, requirement_version, architecture_id, architecture_version, prompt_id, prompt_version)
        VALUES (70, 10, 1, 'model', '旧计划', 50, 1, 60, 1, 'planning.plan.generate', '2.1.0');
    `);

    const before = db.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number };
    expect(before.n).toBe(1);

    const migration008 = fs.readFileSync(path.join(migrationsDir, '008_v13_code_execution.sql'), 'utf8');
    db.exec(migration008);

    expect((db.prepare('SELECT title, goal, status FROM projects WHERE id = 10').get() as { title: string }).title).toBe('旧项目');
    expect((db.prepare('SELECT title, tool, plan_version FROM tasks WHERE id = 20').get() as { title: string }).title).toBe('旧任务');
    expect((db.prepare('SELECT output FROM runs WHERE id = 30').get() as { output: string }).output).toBe('旧输出');
    expect((db.prepare('SELECT content FROM artifacts WHERE id = 40').get() as { content: string }).content).toBe('旧产物');
    expect((db.prepare('SELECT prompt_version FROM plan_versions WHERE id = 70').get() as { prompt_version: string }).prompt_version).toBe('2.1.0');

    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((row) => row.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'project_workspaces',
        'agent_steps',
        'tool_calls',
        'command_runs',
        'file_changes',
        'workspace_checkpoints',
        'verification_results',
        'approval_requests',
      ]),
    );

    db.prepare("INSERT INTO project_workspaces (project_id, workspace_key) VALUES (10, 'project-10')").run();
    expect((db.prepare('SELECT COUNT(*) AS n FROM project_workspaces').get() as { n: number }).n).toBe(1);
    db.prepare('DELETE FROM projects WHERE id = 10').run();
    expect((db.prepare('SELECT COUNT(*) AS n FROM project_workspaces').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM agent_steps').get() as { n: number }).n).toBe(0);
    db.close();
  });
});
