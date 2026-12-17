/**
 * 文件说明：Workspace 检查点：复制过滤后的工作区快照，并在用户明确操作时恢复。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getWorkspaceRoot } from '../../config.ts';
import type { WorkspaceCheckpointInfo } from '../execution/repository.ts';
import { createCheckpointRecord, getCheckpointRecord } from '../execution/repository.ts';
import { listWorkspaceFiles, resolveWorkspacePath, WorkspaceError, type Workspace } from './workspaceManager.ts';

const MAX_CHECKPOINT_BYTES = 50 * 1024 * 1024;

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function checkpointRoot(workspace: Workspace): string {
  const base = path.resolve(getWorkspaceRoot(), '.checkpoints', workspace.workspaceKey);
  const libraryRoot = path.resolve(getWorkspaceRoot(), '.checkpoints');
  if (!isInside(libraryRoot, base)) throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '检查点路径越界', 403);
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function createWorkspaceCheckpoint(
  workspace: Workspace,
  input: { taskId?: number | null; runId?: number | null; label?: string } = {},
): WorkspaceCheckpointInfo {
  const snapshotKey =
    'task-' + (input.taskId ?? 0) + '-run-' + (input.runId ?? 0) + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
  if (!/^[a-zA-Z0-9._-]+$/.test(snapshotKey)) throw new WorkspaceError('WORKSPACE_INVALID_CHECKPOINT', '检查点标识不合法', 500);
  const root = checkpointRoot(workspace);
  const snapshotDir = path.resolve(root, snapshotKey);
  if (!isInside(root, snapshotDir)) throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '检查点路径越界', 403);
  fs.mkdirSync(snapshotDir, { recursive: true });

  let totalBytes = 0;
  const files = listWorkspaceFiles(workspace);
  for (const file of files) {
    const resolved = resolveWorkspacePath(workspace, file.path);
    const data = fs.readFileSync(resolved.absolute);
    totalBytes += data.length;
    if (totalBytes > MAX_CHECKPOINT_BYTES) {
      throw new WorkspaceError('WORKSPACE_CHECKPOINT_TOO_LARGE', '工作区超过检查点大小限制', 413);
    }
    const target = path.join(snapshotDir, ...file.path.split('/'));
    if (!isInside(snapshotDir, target)) throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '检查点快照路径越界', 403);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }

  return createCheckpointRecord({
    projectId: workspace.projectId,
    taskId: input.taskId ?? null,
    runId: input.runId ?? null,
    label: input.label ?? 'workspace-checkpoint',
    snapshotKey,
    fileCount: files.length,
    totalBytes,
  });
}

export function restoreWorkspaceCheckpoint(workspace: Workspace, checkpointId: number): { restoredFiles: number; removedFiles: number } {
  const record = getCheckpointRecord(checkpointId);
  if (!record || record.projectId !== workspace.projectId) {
    throw new WorkspaceError('WORKSPACE_CHECKPOINT_NOT_FOUND', '检查点不存在或不属于当前项目', 404);
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(record.snapshotKey)) {
    throw new WorkspaceError('WORKSPACE_INVALID_CHECKPOINT', '检查点标识不合法', 500);
  }
  const root = checkpointRoot(workspace);
  const snapshotDir = path.resolve(root, record.snapshotKey);
  if (!isInside(root, snapshotDir) || !fs.existsSync(snapshotDir) || !fs.lstatSync(snapshotDir).isDirectory()) {
    throw new WorkspaceError('WORKSPACE_CHECKPOINT_NOT_FOUND', '检查点快照不存在', 404);
  }

  let removedFiles = 0;
  for (const file of listWorkspaceFiles(workspace)) {
    const resolved = resolveWorkspacePath(workspace, file.path);
    if (fs.existsSync(resolved.absolute)) {
      fs.unlinkSync(resolved.absolute);
      removedFiles += 1;
    }
  }

  let restoredFiles = 0;
  function copyTree(directory: string, prefix: string): void {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) continue;
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (stat.isDirectory()) {
        copyTree(absolute, relative);
      } else if (stat.isFile()) {
        const target = resolveWorkspacePath(workspace, relative);
        fs.mkdirSync(path.dirname(target.absolute), { recursive: true });
        fs.copyFileSync(absolute, target.absolute);
        restoredFiles += 1;
      }
    }
  }
  copyTree(snapshotDir, '');
  return { restoredFiles, removedFiles };
}
