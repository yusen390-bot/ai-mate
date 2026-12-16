import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { listPromptUsage } from '../src/modules/prompt/index.ts';
import { createProject, resetDatabase } from './helpers.ts';

const originalFetch = globalThis.fetch;
const originalModelKey = process.env.MODEL_API_KEY;
const originalModelBase = process.env.MODEL_BASE_URL;

const requirementFields = {
  functionalRequirements: ['支持创建项目', '支持生成可确认的架构设计'],
  constraints: ['使用 SQLite 存储', '采用模块化单体架构'],
  acceptanceCriteria: ['项目可以保存并重新读取', '架构设计可以被确认'],
  openQuestions: [],
};

const architectureFields = {
  summary: '采用模块化单体架构，前后端同仓部署。',
  techStack: ['前端：React + TypeScript + Vite', '后端：Node.js + Express', '数据库：SQLite'],
  modules: [
    { name: 'Requirement', responsibility: '管理结构化需求' },
    { name: 'Planning', responsibility: '根据需求与架构生成任务计划' },
  ],
  dataModel: [
    { name: 'projects', fields: ['id', 'title', 'goal'], description: '项目主表' },
  ],
  api: [
    { method: 'GET', path: '/api/projects/:id/plan', description: '读取当前计划' },
  ],
  risks: ['模型生成的任务需要人工确认'],
};

const validPlan = {
  summary: '先确认需求与架构，再执行开发任务',
  tasks: [
    {
      ref: 't1',
      title: '确认需求与架构',
      description: '读取已确认的需求与架构，整理实施范围',
      acceptanceCriteria: '任务描述覆盖已确认需求和架构模块',
      requiresApproval: false,
      tool: 'note',
      dependsOn: [],
    },
    {
      ref: 't2',
      title: '生成计划',
      description: '按照架构模块拆分可执行任务',
      acceptanceCriteria: '每个任务有可验证的完成标准',
      requiresApproval: true,
      tool: 'report',
      dependsOn: ['t1'],
    },
  ],
};

const capturedRequests: unknown[] = [];

function mockModel(): void {
  process.env.MODEL_API_KEY = 'test-key';
  process.env.MODEL_BASE_URL = 'http://mock.local/v1';
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    capturedRequests.push({
      url: String(input),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    return new Response(
      JSON.stringify({
        model: 'mock-model',
        choices: [{ message: { content: JSON.stringify(validPlan) } }],
        usage: { total_tokens: 10 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

async function createConfirmedContext(targetApp: Express) {
  const project = await createProject(targetApp);
  await request(targetApp)
    .put('/api/projects/' + project.id + '/requirement')
    .send(requirementFields)
    .expect(200);
  await request(targetApp)
    .post('/api/projects/' + project.id + '/requirement/confirm')
    .expect(200);
  await request(targetApp)
    .put('/api/projects/' + project.id + '/architecture')
    .send(architectureFields)
    .expect(200);
  await request(targetApp)
    .post('/api/projects/' + project.id + '/architecture/confirm')
    .expect(200);
  return project;
}

beforeEach(() => {
  capturedRequests.length = 0;
  resetDatabase();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv('MODEL_API_KEY', originalModelKey);
  restoreEnv('MODEL_BASE_URL', originalModelBase);
});

describe('Planner 上下文联动（V1.2 P0+P1）', () => {
  it('没有确认上下文时继续使用 planning.plan.generate@1.0.0', async () => {
    const project = await createProject(app);
    mockModel();

    const res = await request(app).post('/api/projects/' + project.id + '/plan/generate').expect(200);

    expect(res.body.promptId).toBe('planning.plan.generate');
    expect(res.body.promptVersion).toBe('1.0.0');
    expect(res.body.contextUsed).toBe(false);
    expect(res.body.plan).toEqual(validPlan);

    const captured = capturedRequests[0] as { body?: { messages?: { role: string; content: string }[] } };
    const messages = captured.body?.messages ?? [];
    expect(messages[0]?.content).toContain('你是一个严谨的任务规划器');
    expect(messages[1]?.content).toContain('目标：' + project.goal);
    expect(messages[1]?.content).not.toContain('已确认的结构化需求');

    const usages = listPromptUsage(10);
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({
      promptId: 'planning.plan.generate',
      promptVersion: '1.0.0',
    });
  });

  it('需求与架构都已确认时使用 planning.plan.generate@2.0.0，并保留原计划保存流程', async () => {
    const project = await createConfirmedContext(app);
    mockModel();

    const res = await request(app).post('/api/projects/' + project.id + '/plan/generate').expect(200);

    expect(res.body.promptId).toBe('planning.plan.generate');
    expect(res.body.promptVersion).toBe('2.0.0');
    expect(res.body.contextUsed).toBe(true);
    expect(res.body.plan).toEqual(validPlan);

    const captured = capturedRequests[0] as { body?: { messages?: { role: string; content: string }[] } };
    const messages = captured.body?.messages ?? [];
    expect(messages[0]?.content).toContain('已经确认的结构化需求和已经确认的架构设计');
    expect(messages[0]?.content).toContain('必须覆盖已确认需求');
    expect(messages[1]?.content).toContain('支持创建项目');
    expect(messages[1]?.content).toContain('Requirement');
    expect(messages[1]?.content).toContain('Planning');

    const usages = listPromptUsage(10);
    expect(usages[0]).toMatchObject({
      promptId: 'planning.plan.generate',
      promptVersion: '2.0.0',
    });

    const saved = await request(app)
      .put('/api/projects/' + project.id + '/plan')
      .send(res.body.plan)
      .expect(200);
    expect(saved.body.version).toBe(1);
    expect(saved.body.project.status).toBe('awaiting_confirmation');
    expect(saved.body.tasks).toHaveLength(2);
  });

  it('只有需求已确认、架构未确认时回退到 1.0.0', async () => {
    const project = await createProject(app);
    await request(app)
      .put('/api/projects/' + project.id + '/requirement')
      .send(requirementFields)
      .expect(200);
    await request(app)
      .post('/api/projects/' + project.id + '/requirement/confirm')
      .expect(200);
    await request(app)
      .put('/api/projects/' + project.id + '/architecture')
      .send(architectureFields)
      .expect(200);
    mockModel();

    const res = await request(app).post('/api/projects/' + project.id + '/plan/generate').expect(200);
    expect(res.body.promptVersion).toBe('1.0.0');
    expect(res.body.contextUsed).toBe(false);
  });
});
