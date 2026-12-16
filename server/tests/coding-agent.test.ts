import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject, createTask, recordRunStart } from '../src/db.ts';
import { runCodeTask, type CodeAgentModelCall } from '../src/modules/coding/codeAgent.ts';
import {
  decideApproval,
  listAgentSteps,
  listApprovalRequests,
  listCheckpoints,
  listCommandRuns,
  listFileChanges,
  listVerificationResults,
} from '../src/modules/execution/repository.ts';
import { getOrCreateWorkspace, writeTextFile } from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-agent-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function setup(title = '实现加法并编写测试') {
  const project = createProject({ title: 'Agent 测试', goal: '实现可测试的代码功能' });
  const task = createTask(project.id, {
    title,
    description: '在 Workspace 中创建代码并运行测试',
    tool: 'code',
    acceptanceCriteria: 'npm test 通过且文件真实存在',
  });
  const workspace = getOrCreateWorkspace(project.id);
  const runId = recordRunStart(task.id, 1, '{}');
  return { project, task, workspace, runId };
}

function scripted(actions: string[], summary = '# 执行报告\n\nVerification 已通过。'): { call: CodeAgentModelCall; count: () => number } {
  let index = 0;
  return {
    call: async (input) => {
      if (input.mode === 'summary') return { content: summary, model: 'fixture-model' };
      const next = actions[index] ?? JSON.stringify({ action: 'finish', summary: 'done' });
      index += 1;
      return { content: next, model: 'fixture-model' };
    },
    count: () => index,
  };
}

function action(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

function prewritePackage(workspace: ReturnType<typeof getOrCreateWorkspace>) {
  writeTextFile(
    workspace,
    'package.json',
    JSON.stringify({ name: 'agent-fixture', private: true, type: 'module', scripts: { test: 'node --test' } }),
  );
}

describe('单 Agent 代码执行循环', () => {
  it('真实写入代码和测试，运行 npm test，由 Verification 判定成功并保存 Artifact', async () => {
    const { project, task, workspace, runId } = setup();
    prewritePackage(workspace);
    const model = scripted([
      action({ action: 'create_file', path: 'math.mjs', content: 'export function add(a, b) { return a + b; }\n' }),
      action({
        action: 'create_file',
        path: 'math.test.mjs',
        content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n",
      }),
      action({ action: 'finish', summary: '实现并测试加法' }),
    ]);

    const result = await runCodeTask({
      goal: '实现加法',
      task,
      workspace,
      runId,
      modelCall: model.call,
      maxIterations: 8,
    });

    expect(result.status).toBe('succeeded');
    expect(result.verification?.ok).toBe(true);
    expect(result.noRetry).not.toBe(true);
    expect(result.artifacts.map((artifact) => artifact.type)).toEqual(expect.arrayContaining(['diff', 'execution_report']));
    expect(listFileChanges(project.id).length).toBeGreaterThanOrEqual(2);
    expect(listCommandRuns(project.id).some((run) => run.commandId === 'npm_test' && run.exitCode === 0)).toBe(true);
    expect(listVerificationResults(project.id).some((item) => item.passed)).toBe(true);
    expect(listCheckpoints(project.id).length).toBe(1);
    expect(listAgentSteps(project.id)).toHaveLength(3);
    model.count();
  });

  it('达到最大迭代次数会停止，不能靠模型 finish 冒充成功', async () => {
    const { project, task, workspace, runId } = setup();
    const model = scripted([
      action({ action: 'list_files', path: '.' }),
      action({ action: 'list_files', path: '.' }),
      action({ action: 'list_files', path: '.' }),
    ]);
    const result = await runCodeTask({ goal: 'g', task, workspace, runId, modelCall: model.call, maxIterations: 3 });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('最大迭代次数');
    expect(listAgentSteps(project.id)).toHaveLength(3);
    expect(listVerificationResults(project.id).at(-1)?.passed).toBe(false);
  });

  it('非法 JSON 动作不会执行，并受最大迭代次数约束', async () => {
    const { project, task, workspace, runId } = setup();
    const model = scripted(['not-json', 'still-not-json']);
    const result = await runCodeTask({ goal: 'g', task, workspace, runId, modelCall: model.call, maxIterations: 2 });
    expect(result.status).toBe('failed');
    expect(listAgentSteps(project.id)).toHaveLength(2);
    expect(listAgentSteps(project.id).every((step) => step.actionType === 'invalid_json')).toBe(true);
  });

  it('测试失败后分析错误并在修复次数内自动修复通过', async () => {
    const { project, task, workspace, runId } = setup();
    prewritePackage(workspace);
    const model = scripted([
      action({ action: 'create_file', path: 'math.mjs', content: 'export const add = (a, b) => a - b;\n' }),
      action({
        action: 'create_file',
        path: 'math.test.mjs',
        content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n",
      }),
      action({ action: 'finish', summary: '第一次尝试' }),
      action({ action: 'edit_file', path: 'math.mjs', oldText: 'a - b', newText: 'a + b' }),
      action({ action: 'finish', summary: '修复后完成' }),
    ]);
    const result = await runCodeTask({
      goal: '实现加法',
      task,
      workspace,
      runId,
      modelCall: model.call,
      maxIterations: 8,
      maxRepairAttempts: 2,
    });
    expect(result.status).toBe('succeeded');
    expect(result.verification?.ok).toBe(true);
    expect(listVerificationResults(project.id).filter((item) => item.passed === false).length).toBeGreaterThanOrEqual(1);
    expect(listVerificationResults(project.id).some((item) => item.passed)).toBe(true);
  });

  it('超过最大自动修复次数后停止并报告失败', async () => {
    const { project, task, workspace, runId } = setup();
    prewritePackage(workspace);
    const model = scripted([
      action({ action: 'create_file', path: 'math.mjs', content: 'export const add = (a, b) => a - b;\n' }),
      action({
        action: 'create_file',
        path: 'math.test.mjs',
        content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n",
      }),
      action({ action: 'finish', summary: '第一次' }),
      action({ action: 'finish', summary: '没有修复' }),
    ]);
    const result = await runCodeTask({
      goal: '实现加法',
      task,
      workspace,
      runId,
      modelCall: model.call,
      maxIterations: 8,
      maxRepairAttempts: 1,
    });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('最大自动修复次数');
    expect(result.verification?.ok).toBe(false);
  });

  it('删除文件与 npm install 必须等待人工审批，批准后恢复执行', async () => {
    const { project, task, workspace, runId } = setup('清理旧文件');
    writeTextFile(workspace, 'obsolete.txt', 'old content');
    const first = scripted([action({ action: 'delete_file', path: 'obsolete.txt' })]);
    const waiting = await runCodeTask({ goal: '清理旧文件', task, workspace, runId, modelCall: first.call });
    expect(waiting.status).toBe('needs_review');
    expect(waiting.approval?.status).toBe('pending');
    expect(fs.existsSync(path.join(workspace.root, 'obsolete.txt'))).toBe(true);
    expect(listApprovalRequests(project.id)).toHaveLength(1);

    decideApproval(waiting.approval!.id, 'approved');
    const second = scripted([action({ action: 'finish', summary: '已清理' })]);
    const resumed = await runCodeTask({ goal: '清理旧文件', task, workspace, runId, modelCall: second.call });
    expect(resumed.status).toBe('succeeded');
    expect(fs.existsSync(path.join(workspace.root, 'obsolete.txt'))).toBe(false);
    expect(listApprovalRequests(project.id)[0]?.executedAt).not.toBeNull();
  });

  it('npm install 动作本身会触发审批，未批准前不会启动命令', async () => {
    const { project, task, workspace, runId } = setup('安装依赖');
    const model = scripted([action({ action: 'run_command', commandId: 'npm_install' })]);
    const result = await runCodeTask({ goal: '安装依赖', task, workspace, runId, modelCall: model.call });
    expect(result.status).toBe('needs_review');
    expect(result.approval?.toolName).toBe('run_command');
    expect(listCommandRuns(project.id)).toHaveLength(0);
  });

  it('单次 Agent 总超时会中止在途模型调用', async () => {
    const { task, workspace, runId } = setup();
    let signalAborted = false;
    const result = await runCodeTask({
      goal: 'g',
      task,
      workspace,
      runId,
      timeoutMs: 60,
      modelCall: async (input) =>
        await new Promise((_resolve, reject) => {
          input.signal?.addEventListener(
            'abort',
            () => {
              signalAborted = true;
              reject(new Error('in-flight model call aborted'));
            },
            { once: true },
          );
        }),
    });
    expect(signalAborted).toBe(true);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('超时');
    expect(result.noRetry).toBe(true);
  });

  it('取消信号会被及时检查，模型不会被调用', async () => {
    const { task, workspace, runId } = setup();
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const result = await runCodeTask({
      goal: 'g',
      task,
      workspace,
      runId,
      signal: controller.signal,
      modelCall: async () => {
        calls += 1;
        return { content: action({ action: 'finish', summary: 'x' }), model: 'fixture' };
      },
    });
    expect(result.status).toBe('cancelled');
    expect(calls).toBe(0);
  });

  it('模型尝试越界写文件会被工作区权限拒绝', async () => {
    const { task, workspace, runId } = setup();
    const model = scripted([action({ action: 'create_file', path: '../escape.txt', content: 'bad' })]);
    const result = await runCodeTask({ goal: 'g', task, workspace, runId, modelCall: model.call, maxIterations: 3 });
    expect(result.status).toBe('failed');
    expect(result.noRetry).toBe(true);
    expect(fs.existsSync(path.join(tempRoot, 'escape.txt'))).toBe(false);
  });
});
