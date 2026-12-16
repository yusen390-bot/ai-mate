import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { getLatestPlanContext } from '../src/db.ts';
import { listPromptUsage } from '../src/modules/prompt/index.ts';
import { createProject, resetDatabase } from './helpers.ts';

const originalFetch = globalThis.fetch;
const originalModelKey = process.env.MODEL_API_KEY;
const originalModelBase = process.env.MODEL_BASE_URL;

const requirementFields = {
  functionalRequirements: ['支持创建项目', '支持生成带追溯的任务计划'],
  constraints: ['使用 SQLite 存储'],
  acceptanceCriteria: ['项目可以保存并读取', '计划任务包含有效追溯引用'],
  openQuestions: [],
};

const architectureFields = {
  summary: '采用模块化单体架构。',
  techStack: ['前端：React + TypeScript + Vite', '后端：Node.js + Express', '数据库：SQLite'],
  modules: [
    { name: 'Requirement', responsibility: '需求管理' },
    { name: 'Planning', responsibility: '计划生成' },
    { name: 'Architecture', responsibility: '架构设计' },
  ],
  dataModel: [{ name: 'projects', fields: ['id', 'title', 'goal'], description: '项目表' }],
  api: [{ method: 'GET', path: '/api/projects/:id/plan', description: '读取计划' }],
  risks: ['需要保持旧计划兼容'],
};

const tracePlan = {
  summary: '按需求和架构拆分并实现任务',
  tasks: [
    {
      ref: 't1',
      title: '实现需求与计划模块',
      description: '实现 Requirement 和 Planning 模块',
      acceptanceCriteria: '需求与计划模块存在且可以读取',
      requiresApproval: false,
      tool: 'auto',
      dependsOn: [],
      requirementRefs: ['F1', 'F2'],
      acceptanceCriteriaRefs: ['A1', 'A2'],
      architectureModules: ['Requirement', 'Planning'],
    },
    {
      ref: 't2',
      title: '实现架构接口',
      description: '实现 Architecture 模块接口',
      acceptanceCriteria: '架构接口可以返回数据',
      requiresApproval: false,
      tool: 'auto',
      dependsOn: ['t1'],
      requirementRefs: ['F1'],
      acceptanceCriteriaRefs: ['A1'],
      architectureModules: ['Architecture'],
    },
  ],
};

const partialPlan = {
  summary: '只覆盖部分需求和架构',
  tasks: [
    {
      ref: 't1',
      title: '只实现 Requirement',
      description: '部分实现',
      acceptanceCriteria: '模块存在',
      requiresApproval: false,
      tool: 'auto',
      dependsOn: [],
      requirementRefs: ['F1'],
      acceptanceCriteriaRefs: ['A1'],
      architectureModules: ['Requirement'],
    },
  ],
};

const legacyPlan = {
  summary: '旧计划',
  tasks: [
    {
      ref: 't1',
      title: '旧任务',
      description: '没有追溯信息',
      acceptanceCriteria: '产出有效内容',
      requiresApproval: false,
      tool: 'note',
      dependsOn: [],
    },
  ],
};

const capturedRequests: unknown[] = [];

function mockModel(content: string): void {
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
        choices: [{ message: { content } }],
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
  const requirementRes = await request(targetApp)
    .put('/api/projects/' + project.id + '/requirement')
    .send(requirementFields)
    .expect(200);
  await request(targetApp)
    .post('/api/projects/' + project.id + '/requirement/confirm')
    .expect(200);
  const architectureRes = await request(targetApp)
    .put('/api/projects/' + project.id + '/architecture')
    .send(architectureFields)
    .expect(200);
  await request(targetApp)
    .post('/api/projects/' + project.id + '/architecture/confirm')
    .expect(200);
  return {
    project,
    requirement: requirementRes.body.requirement,
    architecture: architectureRes.body.architecture,
  };
}

async function generateAndSave(targetApp: Express, projectId: number, plan: unknown) {
  mockModel(JSON.stringify(plan));
  const generated = await request(targetApp).post('/api/projects/' + projectId + '/plan/generate').expect(200);
  const saved = await request(targetApp)
    .put('/api/projects/' + projectId + '/plan')
    .send({ ...generated.body.plan, generation: generated.body.generation })
    .expect(200);
  return { generated, saved };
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

describe('V1.2 P2 计划与任务追溯', () => {
  it('Requirement 内容版本在保存时递增，确认不会改变内容版本', async () => {
    const project = await createProject(app);
    const first = await request(app)
      .put('/api/projects/' + project.id + '/requirement')
      .send(requirementFields)
      .expect(200);
    expect(first.body.requirement.version).toBe(1);

    const second = await request(app)
      .put('/api/projects/' + project.id + '/requirement')
      .send({ ...requirementFields, functionalRequirements: ['修改后的功能需求'] })
      .expect(200);
    expect(second.body.requirement.version).toBe(2);

    const confirmed = await request(app)
      .post('/api/projects/' + project.id + '/requirement/confirm')
      .expect(200);
    expect(confirmed.body.requirement.status).toBe('confirmed');
    expect(confirmed.body.requirement.version).toBe(2);
  });

  it('完整追溯：保存 Requirement/Architecture 版本、Prompt、模型、原始结果和任务引用', async () => {
    const { project, requirement, architecture } = await createConfirmedContext(app);
    mockModel(JSON.stringify(tracePlan));

    const generated = await request(app)
      .post('/api/projects/' + project.id + '/plan/generate')
      .expect(200);
    expect(generated.body.promptVersion).toBe('2.1.0');
    expect(generated.body.generation).toMatchObject({
      promptId: 'planning.plan.generate',
      promptVersion: '2.1.0',
      model: 'mock-model',
      contextUsed: true,
      requirementId: requirement.id,
      requirementVersion: requirement.version,
      architectureId: architecture.id,
      architectureVersion: architecture.version,
    });
    expect(generated.body.generation.rawOutput).toContain('"t1"');

    const saved = await request(app)
      .put('/api/projects/' + project.id + '/plan')
      .send({ ...generated.body.plan, generation: generated.body.generation })
      .expect(200);
    expect(saved.body.version).toBe(1);
    expect(saved.body.contextStatus).toBe('current');
    expect(saved.body.coverage).toMatchObject({ complete: true });
    expect(saved.body.tasks[0]).toMatchObject({
      requirementRefs: ['F1', 'F2'],
      acceptanceCriteriaRefs: ['A1', 'A2'],
      architectureModules: ['Requirement', 'Planning'],
    });

    const fetched = await request(app).get('/api/projects/' + project.id + '/plan').expect(200);
    expect(fetched.body.contextStatus).toBe('current');
    expect(fetched.body.coverage).toMatchObject({ complete: true });
    expect(fetched.body.versions[0]).toMatchObject({
      requirementId: requirement.id,
      requirementVersion: requirement.version,
      architectureId: architecture.id,
      architectureVersion: architecture.version,
      promptId: 'planning.plan.generate',
      promptVersion: '2.1.0',
      model: 'mock-model',
    });

    const latest = getLatestPlanContext(project.id);
    expect(latest?.requirementSnapshot).toContain('"version": 1');
    expect(latest?.architectureSnapshot).toContain('"Requirement"');
    expect(latest?.rawOutput).toContain('"t1"');

    const usages = listPromptUsage(10);
    expect(usages.some((usage) => usage.promptVersion === '2.1.0')).toBe(true);
  });

  it('拒绝不存在的需求条目、验收标准和架构模块引用，且不写入计划', async () => {
    const { project } = await createConfirmedContext(app);
    mockModel(JSON.stringify(tracePlan));
    const generated = await request(app)
      .post('/api/projects/' + project.id + '/plan/generate')
      .expect(200);

    const invalidPlans = [
      {
        ...generated.body.plan,
        tasks: [
          { ...generated.body.plan.tasks[0], requirementRefs: ['F99'] },
          generated.body.plan.tasks[1],
        ],
      },
      {
        ...generated.body.plan,
        tasks: [
          { ...generated.body.plan.tasks[0], acceptanceCriteriaRefs: ['A99'] },
          generated.body.plan.tasks[1],
        ],
      },
      {
        ...generated.body.plan,
        tasks: [
          { ...generated.body.plan.tasks[0], architectureModules: ['MissingModule'] },
          generated.body.plan.tasks[1],
        ],
      },
    ];

    for (const invalidPlan of invalidPlans) {
      const res = await request(app)
        .put('/api/projects/' + project.id + '/plan')
        .send({ ...invalidPlan, generation: generated.body.generation })
        .expect(422);
      expect(res.body.error.code).toBe('PLAN_TRACEABILITY_INVALID');
    }

    const plan = await request(app).get('/api/projects/' + project.id + '/plan').expect(200);
    expect(plan.body.version).toBe(0);
    expect(plan.body.tasks).toHaveLength(0);
  });

  it('模型生成无效引用时在生成阶段返回 422 PLAN_TRACEABILITY_INVALID', async () => {
    const { project } = await createConfirmedContext(app);
    const invalid = {
      ...tracePlan,
      tasks: [{ ...tracePlan.tasks[0], architectureModules: ['MissingModule'] }],
    };
    mockModel(JSON.stringify(invalid));

    const res = await request(app)
      .post('/api/projects/' + project.id + '/plan/generate')
      .expect(422);
    expect(res.body.error.code).toBe('PLAN_TRACEABILITY_INVALID');
  });

  it('返回需求覆盖情况，允许保存但标出缺失项', async () => {
    const { project } = await createConfirmedContext(app);
    const { saved } = await generateAndSave(app, project.id, partialPlan);

    expect(saved.body.contextStatus).toBe('current');
    expect(saved.body.coverage).toMatchObject({
      complete: false,
      functionalRequirements: {
        total: 2,
        covered: 1,
        missing: [{ ref: 'F2', text: '支持生成带追溯的任务计划' }],
      },
      acceptanceCriteria: {
        total: 2,
        covered: 1,
        missing: [{ ref: 'A2', text: '计划任务包含有效追溯引用' }],
      },
      architectureModules: {
        total: 3,
        covered: 1,
        missing: ['Planning', 'Architecture'],
      },
    });
  });

  it('旧 API 客户端不传 generation 时，带引用的计划仍可保存', async () => {
    const { project } = await createConfirmedContext(app);
    mockModel(JSON.stringify(tracePlan));
    const generated = await request(app).post('/api/projects/' + project.id + '/plan/generate').expect(200);

    const saved = await request(app)
      .put('/api/projects/' + project.id + '/plan')
      .send(generated.body.plan)
      .expect(200);
    expect(saved.body.version).toBe(1);
    expect(saved.body.contextStatus).toBe('current');
    expect(saved.body.tasks[0]).toMatchObject({
      requirementRefs: ['F1', 'F2'],
      acceptanceCriteriaRefs: ['A1', 'A2'],
      architectureModules: ['Requirement', 'Planning'],
    });
    const latest = getLatestPlanContext(project.id);
    expect(latest).toMatchObject({ promptId: null, promptVersion: null, model: null });
    expect(latest?.requirementId).toEqual(expect.any(Number));
    expect(latest?.architectureId).toEqual(expect.any(Number));
  });

  it('手工编辑保存不会丢失任务引用，并保留已追踪的计划上下文', async () => {
    const { project, requirement, architecture } = await createConfirmedContext(app);
    const { generated } = await generateAndSave(app, project.id, tracePlan);

    const editedPlan = {
      ...generated.body.plan,
      tasks: [
        { ...generated.body.plan.tasks[0], title: '人工调整后的标题' },
        generated.body.plan.tasks[1],
      ],
    };
    const saved = await request(app)
      .put('/api/projects/' + project.id + '/plan')
      .send(editedPlan)
      .expect(200);
    expect(saved.body.version).toBe(2);
    expect(saved.body.contextStatus).toBe('current');
    expect(saved.body.tasks[0]).toMatchObject({
      title: '人工调整后的标题',
      requirementRefs: ['F1', 'F2'],
      acceptanceCriteriaRefs: ['A1', 'A2'],
      architectureModules: ['Requirement', 'Planning'],
    });

    const latest = getLatestPlanContext(project.id);
    expect(latest).toMatchObject({
      requirementId: requirement.id,
      requirementVersion: requirement.version,
      architectureId: architecture.id,
      architectureVersion: architecture.version,
      promptId: null,
      promptVersion: null,
      model: null,
    });
  });

  it('需求版本变化后旧计划标记为过期，确认返回 409 且不删除旧计划', async () => {
    const { project } = await createConfirmedContext(app);
    await generateAndSave(app, project.id, tracePlan);

    await request(app)
      .put('/api/projects/' + project.id + '/requirement')
      .send({ ...requirementFields, functionalRequirements: ['修改后的功能需求', '第二个功能需求'] })
      .expect(200);
    await request(app)
      .post('/api/projects/' + project.id + '/requirement/confirm')
      .expect(200);

    const fetched = await request(app).get('/api/projects/' + project.id + '/plan').expect(200);
    expect(fetched.body.version).toBe(1);
    expect(fetched.body.tasks).toHaveLength(2);
    expect(fetched.body.contextStatus).toBe('stale');
    expect(fetched.body.contextIssues.join(' ')).toContain('需求版本已从 v1 变为 v2');

    const confirm = await request(app)
      .post('/api/projects/' + project.id + '/plan/confirm')
      .expect(409);
    expect(confirm.body.error.code).toBe('PLAN_CONTEXT_STALE');

    const after = await request(app).get('/api/projects/' + project.id + '/plan').expect(200);
    expect(after.body.version).toBe(1);
    expect(after.body.tasks).toHaveLength(2);
  });

  it('架构版本变化后旧计划标记为过期，确认返回 409', async () => {
    const { project } = await createConfirmedContext(app);
    await generateAndSave(app, project.id, tracePlan);

    await request(app)
      .put('/api/projects/' + project.id + '/architecture')
      .send({ ...architectureFields, summary: '人工修改后的架构' })
      .expect(200);
    await request(app)
      .post('/api/projects/' + project.id + '/architecture/confirm')
      .expect(200);

    const fetched = await request(app).get('/api/projects/' + project.id + '/plan').expect(200);
    expect(fetched.body.contextStatus).toBe('stale');
    expect(fetched.body.contextIssues.join(' ')).toContain('架构版本已从 v1 变为 v2');

    const confirm = await request(app)
      .post('/api/projects/' + project.id + '/plan/confirm')
      .expect(409);
    expect(confirm.body.error.code).toBe('PLAN_CONTEXT_STALE');
  });

  it('旧计划没有追溯字段时仍可保存、读取和确认', async () => {
    const project = await createProject(app);
    mockModel(JSON.stringify(legacyPlan));
    const generated = await request(app)
      .post('/api/projects/' + project.id + '/plan/generate')
      .expect(200);
    expect(generated.body.promptVersion).toBe('1.0.0');
    expect(generated.body.contextUsed).toBe(false);

    const saved = await request(app)
      .put('/api/projects/' + project.id + '/plan')
      .send(generated.body.plan)
      .expect(200);
    expect(saved.body.contextStatus).toBe('untracked');
    expect(saved.body.tasks[0]).toMatchObject({
      requirementRefs: [],
      acceptanceCriteriaRefs: [],
      architectureModules: [],
    });

    const fetched = await request(app).get('/api/projects/' + project.id + '/plan').expect(200);
    expect(fetched.body.contextStatus).toBe('untracked');
    expect(fetched.body.coverage).toBeNull();

    const confirm = await request(app)
      .post('/api/projects/' + project.id + '/plan/confirm')
      .expect(200);
    expect(confirm.body.project.status).toBe('running');
  });
});
