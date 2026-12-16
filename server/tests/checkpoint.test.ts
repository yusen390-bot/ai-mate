import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject } from '../src/db.ts';
import { createWorkspaceCheckpoint, restoreWorkspaceCheckpoint } from '../src/modules/workspace/checkpointManager.ts';
import {
  deleteTextFile,
  editTextFile,
  getOrCreateWorkspace,
  listWorkspaceFiles,
  readTextFile,
  WorkspaceError,
  writeTextFile,
} from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-checkpoint-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('Workspace 检查点与恢复', () => {
  it('恢复后文件集合与内容与检查点完全一致', () => {
    const project = createProject({ title: '检查点', goal: '验证回滚' });
    const ws = getOrCreateWorkspace(project.id);
    writeTextFile(ws, 'src/a.txt', 'original-a', { createOnly: true });
    writeTextFile(ws, 'README.md', '# Original', { createOnly: true });

    const checkpoint = createWorkspaceCheckpoint(ws, { label: 'before-change' });
    expect(checkpoint.fileCount).toBe(2);

    editTextFile(ws, 'src/a.txt', 'original-a', 'changed-a');
    writeTextFile(ws, 'src/new.txt', 'new-file', { createOnly: true });
    deleteTextFile(ws, 'README.md');

    const restored = restoreWorkspaceCheckpoint(ws, checkpoint.id);
    expect(restored).toEqual({ restoredFiles: 2, removedFiles: 2 });
    expect(listWorkspaceFiles(ws).map((file) => file.path)).toEqual(['README.md', 'src/a.txt']);
    expect(readTextFile(ws, 'README.md')).toBe('# Original');
    expect(readTextFile(ws, 'src/a.txt')).toBe('original-a');
    expect(fs.existsSync(path.join(ws.root, 'src/new.txt'))).toBe(false);
  });

  it('不能恢复其他项目的检查点', () => {
    const first = createProject({ title: 'A', goal: 'a' });
    const second = createProject({ title: 'B', goal: 'b' });
    const wsFirst = getOrCreateWorkspace(first.id);
    const wsSecond = getOrCreateWorkspace(second.id);
    writeTextFile(wsFirst, 'a.txt', 'a');
    const checkpoint = createWorkspaceCheckpoint(wsFirst);
    try {
      restoreWorkspaceCheckpoint(wsSecond, checkpoint.id);
      throw new Error('应该拒绝跨项目恢复');
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceError);
      expect((error as WorkspaceError).code).toBe('WORKSPACE_CHECKPOINT_NOT_FOUND');
    }
  });
});
