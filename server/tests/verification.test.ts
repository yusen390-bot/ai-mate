import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject, createTask, recordRunStart } from '../src/db.ts';
import { verifyCodeTask } from '../src/modules/coding/verification.ts';
import { recordFileChange } from '../src/modules/execution/repository.ts';
import {
  deleteTextFile,
  getOrCreateWorkspace,
  writeTextFile,
} from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-verify-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function setup() {
  const project = createProject({ title: '验证测试', goal: '验证真实落地与命令结果' });
  const task = createTask(project.id, { title: '实现功能', tool: 'code', acceptanceCriteria: 'npm test 通过' });
  const workspace = getOrCreateWorkspace(project.id);
  const runId = recordRunStart(task.id, 1, '{}');
  return { project, task, workspace, runId };
}

function writeTracked(
  projectId: number,
  taskId: number,
  runId: number,
  workspace: ReturnType<typeof getOrCreateWorkspace>,
  relativePath: string,
  content: string,
) {
  const change = writeTextFile(workspace, relativePath, content, { mustExist: false });
  recordFileChange({
    projectId,
    taskId,
    runId,
    path: change.path,
    changeType: change.changeType,
    beforeContent: change.beforeContent,
    afterContent: change.afterContent,
    diff: change.diff,
  });
}

describe('独立代码 Verification', () => {
  it('没有真实文件修改时不会通过', async () => {
    const { project, task, workspace, runId } = setup();
    const result = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(result.ok).toBe(false);
    expect(result.checks.some((check) => check.name === 'file_changes' && !check.passed)).toBe(true);
  });

  it('文件修改已落地且没有脚本时只依据真实文件和验收标准通过', async () => {
    const { project, task, workspace, runId } = setup();
    writeTracked(project.id, task.id, runId, workspace, 'note.txt', 'implemented');
    const result = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(result.ok).toBe(true);
    expect(result.changedFiles).toEqual(['note.txt']);
    expect(result.commands).toHaveLength(0);
  });

  it('真实 npm test 失败后，修复并重新验证可以通过', async () => {
    const { project, task, workspace, runId } = setup();
    writeTracked(
      project.id,
      task.id,
      runId,
      workspace,
      'package.json',
      JSON.stringify({ type: 'module', scripts: { test: 'node test.mjs' } }),
    );
    writeTracked(project.id, task.id, runId, workspace, 'test.mjs', "import assert from 'node:assert';\nassert.equal(1 + 1, 3);\n");

    const failed = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(failed.ok).toBe(false);
    expect(failed.commands).toHaveLength(1);
    expect(failed.commands[0].exitCode).not.toBe(0);

    writeTracked(project.id, task.id, runId, workspace, 'test.mjs', "import assert from 'node:assert';\nassert.equal(1 + 1, 2);\n");
    const passed = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(passed.ok).toBe(true);
    expect(passed.commands).toHaveLength(1);
    expect(passed.commands[0].exitCode).toBe(0);
  });

  it('删除操作也按真实文件状态验证', async () => {
    const { project, task, workspace, runId } = setup();
    writeTextFile(workspace, 'obsolete.txt', 'old');
    const change = deleteTextFile(workspace, 'obsolete.txt');
    recordFileChange({
      projectId: project.id,
      taskId: task.id,
      runId,
      path: change.path,
      changeType: change.changeType,
      beforeContent: change.beforeContent,
      afterContent: change.afterContent,
      diff: change.diff,
    });
    const result = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(result.ok).toBe(true);
    expect(result.checks.some((check) => check.name === 'file:obsolete.txt' && check.passed)).toBe(true);
  });
});
