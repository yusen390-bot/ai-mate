import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { createProject, createTask, getProject, getTask, updateProject } from '../src/db.ts';
import { getOrCreateWorkspace, writeTextFile } from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

const originalFetch = globalThis.fetch;
const envKeys = [
  'WORKSPACE_ROOT',
  'MODEL_API_KEY',
  'MODEL_BASE_URL',
  'MODEL_NAME',
  'MODEL_TIMEOUT_MS',
  'CODE_AGENT_TIMEOUT_MS',
];
const envBackup: Record<string, string | undefined> = {};
let tempRoot = '';

beforeEach(() => {
  resetDatabase();
  for (const key of envKeys) envBackup[key] = process.env[key];
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-exec-api-'));
  process.env.WORKSPACE_ROOT = tempRoot;
  process.env.MODEL_API_KEY = 'test-key';
  process.env.MODEL_BASE_URL = 'http://mock.local/v1';
  process.env.MODEL_NAME = 'fixture-model';
  process.env.MODEL_TIMEOUT_MS = '5000';
  process.env.CODE_AGENT_TIMEOUT_MS = '10000';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function modelResponse(content: string): Response {
  return new Response(
    JSON.stringify({ model: 'fixture-model', choices: [{ message: { content } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function mockModelActions(actions: string[], mode: 'actions' | 'hang' = 'actions'): void {
  let index = 0;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { messages?: { role: string; content: string }[] }) : null;
    const system = body?.messages?.find((message) => message.role === 'system')?.content ?? '';
    if (system.includes('执行结果整理助手')) {
      return modelResponse('# 执行报告\n\n真实 npm test 已通过，文件修改已落地。');
    }
    if (mode === 'hang') {
      const signal = init?.signal;
      return await new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }
    const content = actions[index] ?? JSON.stringify({ action: 'finish', summary: 'done' });
    index += 1;
    return modelResponse(content);
  }) as typeof fetch;
}

async function waitFor<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, timeoutMs = 12000): Promise<T> {
  const start = Date.now();
  let last: T;
  for (;;) {
    last = await read();
    if (accept(last)) return last;
    if (Date.now() - start > timeoutMs) throw new Error('等待条件超时，最后值：' + JSON.stringify(last));
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
}

async function waitProjectStatus(projectId: number, statuses: string[], timeoutMs = 12000): Promise<string> {
  const result = await waitFor(
    async () => (await request(app).get('/api/projects/' + projectId).expect(200)).body as { status: string },
    (project) => statuses.includes(project.status),
    timeoutMs,
  );
  return result.status;
}

function setupCodeProject(): { projectId: number; taskId: number } {
  const project = createProject({ title: 'V1.3 API 验收', goal: '实现加法并测试' });
  const task = createTask(project.id, {
    title: '实现加法函数和测试',
    description: '创建 math.mjs 与 math.test.mjs，运行测试',
    tool: 'code',
    acceptanceCriteria: 'npm test 通过',
  });
  const workspace = getOrCreateWorkspace(project.id);
  writeTextFile(
    workspace,
    'package.json',
    JSON.stringify({ name: 'api-fixture', private: true, type: 'module', scripts: { test: 'node --test' } }),
  );
  updateProject(project.id, { status: 'running' });
  return { projectId: project.id, taskId: task.id };
}

describe('V1.3 代码执行 API 与 Executor 完整联动', () => {
  it('code 任务经 Executor → Agent → 文件工具 → npm test → Verification → Artifact，项目最终 done', async () => {
    const { projectId, taskId } = setupCodeProject();
    mockModelActions([
      JSON.stringify({ action: 'create_file', path: 'math.mjs', content: 'export function add(a, b) { return a + b; }\n' }),
      JSON.stringify({
        action: 'create_file',
        path: 'math.test.mjs',
        content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('add', () => assert.equal(add(1, 2), 3));\n",
      }),
      JSON.stringify({ action: 'finish', summary: '实现并测试完成' }),
    ]);

    await request(app).post('/api/projects/' + projectId + '/run').expect(202);
    expect(await waitProjectStatus(projectId, ['done', 'failed'])).toBe('done');
    expect(getTask(taskId)?.status).toBe('succeeded');

    const detailsRes = await request(app).get('/api/projects/' + projectId + '/code-execution').expect(200);
    expect(detailsRes.body.workspace.workspaceKey).toBe('project-' + projectId);
    expect(detailsRes.body.workspace.files.map((file: { path: string }) => file.path)).toEqual(
      expect.arrayContaining(['math.mjs', 'math.test.mjs']),
    );
    expect(detailsRes.body.agentSteps.length).toBeGreaterThanOrEqual(3);
    expect(detailsRes.body.toolCalls.length).toBeGreaterThanOrEqual(2);
    expect(detailsRes.body.commandRuns.some((run: { commandId: string; exitCode: number }) => run.commandId === 'npm_test' && run.exitCode === 0)).toBe(true);
    expect(detailsRes.body.verifications.some((item: { passed: boolean }) => item.passed)).toBe(true);
    expect(detailsRes.body.finalReport).toContain('真实 npm test 已通过');

    const artifactsRes = await request(app).get('/api/projects/' + projectId + '/artifacts').expect(200);
    const types = artifactsRes.body.artifacts.map((artifact: { type: string }) => artifact.type);
    expect(types).toEqual(expect.arrayContaining(['diff', 'execution_report']));
    const diffArtifact = artifactsRes.body.artifacts.find((artifact: { type: string }) => artifact.type === 'diff');
    const download = await request(app).get('/api/artifacts/' + diffArtifact.id + '/download').expect(200);
    expect(download.headers['content-type']).toContain('text/x-diff');
  }, 20000);

  it('Agent 触发人工审批时项目暂停，批准接口恢复并执行被批准动作', async () => {
    const project = createProject({ title: '审批 API', goal: '删除旧文件' });
    const task = createTask(project.id, {
      title: '清理旧文件',
      tool: 'code',
      acceptanceCriteria: '旧文件已删除',
    });
    const workspace = getOrCreateWorkspace(project.id);
    writeTextFile(workspace, 'obsolete.txt', 'old');
    updateProject(project.id, { status: 'running' });
    mockModelActions([
      JSON.stringify({ action: 'delete_file', path: 'obsolete.txt' }),
      JSON.stringify({ action: 'finish', summary: '清理完成' }),
    ]);

    await request(app).post('/api/projects/' + project.id + '/run').expect(202);
    expect(await waitProjectStatus(project.id, ['awaiting_confirmation', 'failed'])).toBe('awaiting_confirmation');
    expect(getTask(task.id)?.status).toBe('needs_review');

    const pendingRes = await request(app).get('/api/projects/' + project.id + '/approvals').expect(200);
    const pending = pendingRes.body.approvals.find((item: { status: string }) => item.status === 'pending');
    expect(pending).toBeTruthy();

    const approveRes = await request(app).post('/api/approvals/' + pending.id + '/approve').expect(200);
    expect(approveRes.body.approval.status).toBe('approved');
    expect(await waitProjectStatus(project.id, ['done', 'failed'])).toBe('done');
    expect(fs.existsSync(path.join(workspace.root, 'obsolete.txt'))).toBe(false);

    const details = await request(app).get('/api/projects/' + project.id + '/code-execution').expect(200);
    const decided = details.body.approvals.find((item: { id: number }) => item.id === pending.id);
    expect(decided.status).toBe('approved');
    expect(decided.executedAt).not.toBeNull();
  }, 20000);

  it('拒绝审批后保留任务待复核、项目暂停，且不删除文件', async () => {
    const project = createProject({ title: '拒绝审批', goal: '删除旧文件' });
    const task = createTask(project.id, { title: '清理', tool: 'code', acceptanceCriteria: '旧文件已删除' });
    const workspace = getOrCreateWorkspace(project.id);
    writeTextFile(workspace, 'obsolete.txt', 'old');
    updateProject(project.id, { status: 'running' });
    mockModelActions([JSON.stringify({ action: 'delete_file', path: 'obsolete.txt' })]);

    await request(app).post('/api/projects/' + project.id + '/run').expect(202);
    await waitProjectStatus(project.id, ['awaiting_confirmation']);
    const approvals = (await request(app).get('/api/projects/' + project.id + '/approvals').expect(200)).body.approvals;
    const pending = approvals.find((item: { status: string }) => item.status === 'pending');
    await request(app).post('/api/approvals/' + pending.id + '/reject').send({ note: '不要删除' }).expect(200);
    expect(getTask(task.id)?.status).toBe('needs_review');
    expect(getProject(project.id)?.status).toBe('awaiting_confirmation');
    expect(fs.existsSync(path.join(workspace.root, 'obsolete.txt'))).toBe(true);
  }, 20000);

  it('取消接口会中止正在等待模型的任务，项目为 cancelled 且工作区/日志保留', async () => {
    const { projectId, taskId } = setupCodeProject();
    mockModelActions([], 'hang');
    await request(app).post('/api/projects/' + projectId + '/run').expect(202);

    await waitFor(
      async () => (await request(app).get('/api/projects/' + projectId + '/code-execution').expect(200)).body as { executing: boolean },
      (details) => details.executing === true,
      5000,
    );
    const cancelRes = await request(app).post('/api/projects/' + projectId + '/cancel').expect(200);
    expect(cancelRes.body.cancelled).toBe(true);
    expect(cancelRes.body.project.status).toBe('cancelled');

    const after = await waitFor(
      async () => (await request(app).get('/api/projects/' + projectId + '/code-execution').expect(200)).body as { executing: boolean; workspace: unknown },
      (details) => details.executing === false,
      5000,
    );
    expect(after.workspace).toBeTruthy();
    expect(getTask(taskId)?.status).toBe('cancelled');
    expect(getProject(projectId)?.status).toBe('cancelled');
  }, 20000);
});
