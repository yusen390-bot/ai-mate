/**
 * 文件说明：Git 版本记录仓库：把提交哈希、来源、文件统计与任务/运行关联写入 SQLite。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { GitActor, GitCommitInfo } from '../../../../shared/types.ts';
import { getDb } from '../../db.ts';

type GitVersionRow = {
  id: number;
  project_id: number;
  task_id: number | null;
  run_id: number | null;
  commit_hash: string;
  parent_hash: string | null;
  actor: string;
  message: string;
  files_json: string;
  insertions: number;
  deletions: number;
  created_at: string;
};

function parseFiles(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toCommitInfo(row: GitVersionRow): GitCommitInfo {
  return {
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    runId: row.run_id,
    commitHash: row.commit_hash,
    parentHash: row.parent_hash,
    actor: row.actor as GitActor,
    message: row.message,
    files: parseFiles(row.files_json),
    insertions: row.insertions,
    deletions: row.deletions,
    createdAt: row.created_at,
  };
}

export function recordGitVersion(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  commitHash: string;
  parentHash?: string | null;
  actor: GitActor;
  message: string;
  files: string[];
  insertions: number;
  deletions: number;
}): GitCommitInfo {
  getDb()
    .prepare(
      `INSERT INTO git_version_records
        (project_id, task_id, run_id, commit_hash, parent_hash, actor, message, files_json, insertions, deletions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, commit_hash) DO UPDATE SET
         task_id = excluded.task_id,
         run_id = excluded.run_id,
         actor = excluded.actor,
         message = excluded.message,
         files_json = excluded.files_json,
         insertions = excluded.insertions,
         deletions = excluded.deletions`,
    )
    .run(
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.commitHash,
      input.parentHash ?? null,
      input.actor,
      input.message,
      JSON.stringify(input.files),
      input.insertions,
      input.deletions,
    );
  return getGitVersionByHash(input.projectId, input.commitHash)!;
}

export function getGitVersionByHash(projectId: number, commitHash: string): GitCommitInfo | null {
  const row = getDb()
    .prepare('SELECT * FROM git_version_records WHERE project_id = ? AND commit_hash = ?')
    .get(projectId, commitHash) as GitVersionRow | undefined;
  return row ? toCommitInfo(row) : null;
}

export function listGitVersionRecords(projectId: number, limit = 100): GitCommitInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM git_version_records WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(500, Math.trunc(limit)))) as GitVersionRow[];
  return rows.map(toCommitInfo);
}
