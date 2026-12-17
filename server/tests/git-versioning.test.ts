import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject, createTask, recordRunStart } from '../src/db.ts';
import {
  checkpointPendingUserChanges,
  commitWorkspaceChanges,
  ensureWorkspaceGit,
  getWorkspaceGitDiff,
  getWorkspaceGitStatus,
  GitError,
  listWorkspaceGitLog,
  rollbackWorkspaceToCommit,
} from '../src/modules/git/gitService.ts';
import { getOrCreateWorkspace, writeTextFile } from '../src/modules/workspace/workspaceManager.ts';
import { recordGitVersion } from '../src/modules/git/repository.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-git-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function setup() {
  const project = createProject({ title: 'Git 版本测试', goal: '验证项目独立版本管理' });
  const task = createTask(project.id, { title: '修改文件', tool: 'code', acceptanceCriteria: '文件正确' });
  const workspace = getOrCreateWorkspace(project.id);
  const runId = recordRunStart(task.id, 1, '{}');
  return { project, task, workspace, runId };
}

describe('项目级 Git 版本管理', () => {
  it('初始化独立仓库，区分 system / user / agent 提交并生成真实差异', async () => {
    const { project, task, workspace, runId } = setup();
    const initialHead = await ensureWorkspaceGit(workspace);
    expect(initialHead).toMatch(/^[0-9a-f]{40}$/);

    writeTextFile(workspace, 'note.txt', 'version-one');
    const userCommit = await checkpointPendingUserChanges(workspace);
    expect(userCommit?.actor).toBe('user');
    expect(userCommit?.files).toEqual(['note.txt']);

    writeTextFile(workspace, 'note.txt', 'version-two');
    const agentCommit = await commitWorkspaceChanges(workspace, {
      taskId: task.id,
      runId,
      actor: 'agent',
      message: 'agent: update note',
    });
    expect(agentCommit?.actor).toBe('agent');
    expect(agentCommit?.taskId).toBe(task.id);
    expect(agentCommit?.runId).toBe(runId);
    expect(agentCommit?.insertions).toBeGreaterThan(0);

    const diff = await getWorkspaceGitDiff(workspace, {
      from: userCommit!.commitHash,
      to: agentCommit!.commitHash,
    });
    expect(diff.diff).toContain('-version-one');
    expect(diff.diff).toContain('+version-two');

    const log = await listWorkspaceGitLog(workspace, 10);
    expect(log.slice(0, 3).map((item) => item.actor)).toEqual(['agent', 'user', 'system']);
    expect((await getWorkspaceGitStatus(workspace)).clean).toBe(true);
  }, 30000);

  it('回滚创建新的 revert 提交并保留全部历史', async () => {
    const { workspace } = setup();
    await ensureWorkspaceGit(workspace);
    writeTextFile(workspace, 'note.txt', 'first');
    const firstVersion = await commitWorkspaceChanges(workspace, { actor: 'user', message: 'user: first' });
    writeTextFile(workspace, 'note.txt', 'second');
    const secondVersion = await commitWorkspaceChanges(workspace, { actor: 'agent', message: 'agent: second' });
    const beforeCount = (await listWorkspaceGitLog(workspace, 20)).length;

    const rollback = await rollbackWorkspaceToCommit(workspace, firstVersion!.commitHash);
    expect(rollback?.actor).toBe('user');
    expect(rollback?.message).toContain('rollback');
    expect(fs.readFileSync(path.join(workspace.root, 'note.txt'), 'utf8')).toBe('first');
    const log = await listWorkspaceGitLog(workspace, 20);
    expect(log.length).toBe(beforeCount + 1);
    expect(log.some((item) => item.commitHash === secondVersion!.commitHash)).toBe(true);
    expect(log.some((item) => item.commitHash === firstVersion!.commitHash)).toBe(true);
  }, 30000);

  it('工作区存在未提交修改时拒绝回滚，不覆盖用户内容', async () => {
    const { workspace } = setup();
    await ensureWorkspaceGit(workspace);
    writeTextFile(workspace, 'note.txt', 'saved');
    const savedCommit = await commitWorkspaceChanges(workspace, { actor: 'agent', message: 'agent: saved' });
    const initial = (await listWorkspaceGitLog(workspace, 20)).at(-1)!;
    writeTextFile(workspace, 'note.txt', 'unsaved-user-change');
    let caught: unknown = null;
    try {
      await rollbackWorkspaceToCommit(workspace, initial.commitHash);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GitError);
    expect((caught as GitError).code).toBe('GIT_WORKTREE_DIRTY');
    expect(fs.readFileSync(path.join(workspace.root, 'note.txt'), 'utf8')).toBe('unsaved-user-change');
  }, 30000);
});
