import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject, createTask, recordRunStart } from '../src/db.ts';
import type { Task } from '../../shared/types.ts';
import { runCodeTask } from '../src/modules/coding/codeAgent.ts';
import { verifyCodeTask } from '../src/modules/coding/verification.ts';
import { inferAgentRole } from '../src/modules/agent/roles.ts';
import {
  getProjectBudgetSummary,
  listAgentModelCalls,
  updateProjectExecutionSettings,
} from '../src/modules/agent/repository.ts';
import {
  listAgentSteps,
  listCommandRuns,
  recordFileChange,
} from '../src/modules/execution/repository.ts';
import { getOrCreateWorkspace, writeTextFile } from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-final-agent-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function setup(title = '实现功能') {
  const project = createProject({ title: 'Agent 升级测试', goal: '验证预算、角色、Reviewer 与安全策略' });
  const task = createTask(project.id, { title, tool: 'code', acceptanceCriteria: '代码真实修改并通过验证' });
  const workspace = getOrCreateWorkspace(project.id);
  const runId = recordRunStart(task.id, 1, '{}');
  return { project, task, workspace, runId };
}

function action(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

function scripted(actions: string[]): (input: { mode: string }) => Promise<{ content: string; model: string }> {
  let index = 0;
  return async (input) => {
    if (input.mode === 'summary') return { content: '# 执行报告\n\n已完成。', model: 'fixture-model' };
    const next = actions[index] ?? action({ action: 'finish', summary: 'done' });
    index += 1;
    return { content: next, model: 'fixture-model' };
  };
}

describe('多 Agent 角色、预算与 Reviewer', () => {
  it('角色按任务内容推断；简单任务默认单 Developer', () => {
    const base: Task = {
      id: 0, projectId: 1, title: '', description: '', status: 'pending', dependencies: [], planVersion: 1, orderIndex: 0,
      requiresApproval: false, approved: false, tool: 'code', acceptanceCriteria: '验收', requirementRefs: [],
      acceptanceCriteriaRefs: [], architectureModules: [], attempts: 0, maxAttempts: 3, lastError: null,
      createdAt: '', updatedAt: '',
    };
    expect(inferAgentRole({ ...base, id: 1, title: '实现前端页面' })).toBe('developer');
    expect(inferAgentRole({ ...base, id: 2, title: '创建数据库迁移和表结构' })).toBe('database');
    expect(inferAgentRole({ ...base, id: 3, title: '修复登录接口 bug' })).toBe('debugger');
    expect(inferAgentRole({ ...base, id: 4, title: '编写浏览器自动化测试' })).toBe('tester');
    expect(inferAgentRole({ ...base, id: 5, title: '代码审查与质量检查' })).toBe('reviewer');
  });

  it('模型调用预算耗尽时暂停并保存进度，提高预算后可以继续完成', async () => {
    const { project, task, workspace, runId } = setup();
    updateProjectExecutionSettings(project.id, { maxModelCalls: 2, maxTokens: 500000, maxEstimatedCostUsd: 100 });

    const first = scripted([
      action({ action: 'create_file', path: 'note.txt', content: 'persisted-progress' }),
      action({ action: 'list_files', path: '.' }),
      action({ action: 'finish', summary: '不会被执行，因为预算已用尽' }),
    ]);
    const paused = await runCodeTask({ goal: 'g', task, workspace, runId, modelCall: first, maxIterations: 5 });
    expect(paused.status).toBe('needs_review');
    expect(paused.error).toContain('预算');
    expect(paused.noRetry).toBe(true);
    expect(fs.readFileSync(path.join(workspace.root, 'note.txt'), 'utf8')).toBe('persisted-progress');

    const usageAfterPause = getProjectBudgetSummary(project.id);
    expect(usageAfterPause.usage.modelCalls).toBe(2);
    expect(usageAfterPause.usage.byRole.developer?.calls).toBe(2);
    expect(listAgentModelCalls(project.id)).toHaveLength(2);

    updateProjectExecutionSettings(project.id, { maxModelCalls: 10 });
    const second = scripted([action({ action: 'finish', summary: '继续完成' })]);
    const resumed = await runCodeTask({ goal: 'g', task, workspace, runId, modelCall: second, maxIterations: 5 });
    expect(resumed.status).toBe('succeeded');
    expect(resumed.verification?.ok).toBe(true);
    expect(getProjectBudgetSummary(project.id).usage.modelCalls).toBeGreaterThanOrEqual(3);
  });

  it('Database Agent 使用专用 Prompt 并记录 agent_role', async () => {
    const { project, task, workspace, runId } = setup('创建数据库迁移和表结构');
    const model = scripted([
      action({ action: 'create_file', path: 'migrations/001_init.sql', content: 'CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT NOT NULL);' }),
    ]);
    const result = await runCodeTask({ goal: '数据库设计', task, workspace, runId, modelCall: model, maxIterations: 3 });
    expect(result.status).toBe('needs_review');
    expect(result.approval?.toolName).toBe('create_file');
    const steps = listAgentSteps(project.id);
    expect(steps[0]?.role).toBe('database');
    expect(steps[0]?.promptId).toBe('coding.database');
    expect(listAgentModelCalls(project.id)[0]?.role).toBe('database');
  });

  it('Reviewer 会基于真实文件阻止硬编码密钥和冲突标记，修复后可通过', async () => {
    const { project, task, workspace, runId } = setup('实现安全配置');
    const bad = `<<<<<<< HEAD
const key = "sk-${'A'.repeat(30)}";
=======
const safe = true;
>>>>>>> branch
`;
    const change = writeTextFile(workspace, 'config.mjs', bad);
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
    const failed = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(failed.ok).toBe(false);
    expect(failed.checks.some((check) => check.name === 'review:deterministic' && !check.passed)).toBe(true);

    const change2 = writeTextFile(workspace, 'config.mjs', 'export const mode = "safe";\n');
    recordFileChange({
      projectId: project.id,
      taskId: task.id,
      runId,
      path: change2.path,
      changeType: change2.changeType,
      beforeContent: change2.beforeContent,
      afterContent: change2.afterContent,
      diff: change2.diff,
    });
    const passed = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(passed.ok).toBe(true);
    expect(passed.checks.some((check) => check.name === 'review:deterministic' && check.passed)).toBe(true);
  });

  it('不可信项目不会在当前 Windows 用户权限下执行项目脚本', async () => {
    const { project, task, workspace, runId } = setup('运行项目测试');
    writeTextFile(workspace, 'package.json', JSON.stringify({ private: true, scripts: { test: 'node check.mjs' } }));
    writeTextFile(workspace, 'check.mjs', "console.log('should-not-run');\n");
    const change = writeTextFile(workspace, 'note.txt', 'changed');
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
    updateProjectExecutionSettings(project.id, { trusted: false });
    const result = await verifyCodeTask({ projectId: project.id, task, workspace, runId, requireChanges: true });
    expect(result.ok).toBe(false);
    expect(result.checks.find((check) => check.name === 'project_trusted')?.passed).toBe(false);
    expect(result.commands).toHaveLength(0);
    expect(listCommandRuns(project.id)).toHaveLength(0);
  });
});
