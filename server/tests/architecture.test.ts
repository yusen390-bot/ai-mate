import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { deleteProject } from '../src/db.ts';
import { getArchitecture, parseArchitectureOutput } from '../src/modules/architecture/index.ts';
import { listPromptUsage } from '../src/modules/prompt/index.ts';
import { createProject, resetDatabase } from './helpers.ts';

const originalFetch = globalThis.fetch;
const originalModelKey = process.env.MODEL_API_KEY;
const originalModelBase = process.env.MODEL_BASE_URL;

const requirementFields = {
  functionalRequirements: ['支持创建项目', '支持查看架构设计'],
  constraints: ['使用 SQLite 存储'],
  acceptanceCriteria: ['架构设计可以保存并确认'],
  openQuestions: [],
};

const architectureFields = {
  summary: '采用模块化单体架构，前后端分离开发、单端口部署。',
  techStack: ['前端：React + TypeScript + Vite', '后端：Node.js + Express', '数据库：SQLite'],
  modules: [
    { name: 'Requirement', responsibility: '结构化需求分析与确认' },
    { name: 'Architecture', responsibility: '根据确认需求生成架构设计' },
  ],
  dataModel: [
    {
      name: 'project_architectures',
      fields: ['id', 'project_id', 'version', 'status'],
      description: '保存项目架构设计及版本',
    },
  ],
  api: [
    { method: 'GET', path: '/api/projects/:id/architecture', description: '查看架构设计' },
    { method: 'POST', path: '/api/projects/:id/architecture/confirm', description: '确认架构设计' },
  ],
  risks: ['模型建议的技术选型需要结合部署环境复核'],
};

function mockModel(content: string): void {
  process.env.MODEL_API_KEY = 'test-key';
  process.env.MODEL_BASE_URL = 'http://mock.local/v1';
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).endsWith('/chat/completions')) {
      return new Response(
        JSON.stringify({
          model: 'mock-model',
          choices: [{ message: { content } }],
          usage: { total_tokens: 10 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function expectErrorCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error('期望抛出 ' + code + '，但没有抛错');
}

async function createConfirmedRequirement(targetApp: Express) {
  const project = await createProject(targetApp);
  await request(targetApp)
    .put('/api/projects/' + project.id + '/requirement')
    .send(requirementFields)
    .expect(200);
  const confirmed = await request(targetApp)
    .post('/api/projects/' + project.id + '/requirement/confirm')
    .expect(200);
  return { project, requirement: confirmed.body.requirement };
}

beforeEach(resetDatabase);

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv('MODEL_API_KEY', originalModelKey);
  restoreEnv('MODEL_BASE_URL', originalModelBase);
});

describe('Architecture 架构设计 API', () => {
  it('未确认需求时不能生成或手工保存架构', async () => {
    const project = await createProject(app);

    const get = await request(app).get('/api/projects/' + project.id + '/architecture').expect(200);
    expect(get.body).toMatchObject({
      projectId: project.id,
      architecture: null,
      requirementStatus: null,
      canGenerate: false,
    });

    const generate = await request(app).post('/api/projects/' + project.id + '/architecture/generate').expect(409);
    expect(generate.body.error.code).toBe('REQUIREMENT_NOT_CONFIRMED');

    const put = await request(app)
      .put('/api/projects/' + project.id + '/architecture')
      .send(architectureFields)
      .expect(409);
    expect(put.body.error.code).toBe('REQUIREMENT_NOT_CONFIRMED');

    const confirm = await request(app).post('/api/projects/' + project.id + '/architecture/confirm').expect(404);
    expect(confirm.body.error.code).toBe('ARCHITECTURE_NOT_FOUND');

    await request(app).put('/api/projects/' + project.id + '/requirement').send(requirementFields).expect(200);
    const draftGenerate = await request(app)
      .post('/api/projects/' + project.id + '/architecture/generate')
      .expect(409);
    expect(draftGenerate.body.error.code).toBe('REQUIREMENT_NOT_CONFIRMED');
  });

  it('项目不存在时返回 404 PROJECT_NOT_FOUND', async () => {
    const res = await request(app).get('/api/projects/999999/architecture').expect(404);
    expect(res.body.error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('需求确认后生成架构，保存版本并记录 Prompt 版本', async () => {
    const { project, requirement } = await createConfirmedRequirement(app);
    mockModel(JSON.stringify(architectureFields));

    const res = await request(app)
      .post('/api/projects/' + project.id + '/architecture/generate')
      .expect(200);

    expect(res.body.projectId).toBe(project.id);
    expect(res.body.model).toBe('mock-model');
    expect(res.body.promptId).toBe('architecture.design');
    expect(res.body.promptVersion).toBe('1.0.0');
    expect(res.body.architecture).toMatchObject({
      projectId: project.id,
      requirementId: requirement.id,
      version: 1,
      summary: architectureFields.summary,
      techStack: architectureFields.techStack,
      modules: architectureFields.modules,
      dataModel: architectureFields.dataModel,
      api: architectureFields.api,
      risks: architectureFields.risks,
      status: 'draft',
      source: 'model',
      promptId: 'architecture.design',
      promptVersion: '1.0.0',
      model: 'mock-model',
      confirmedAt: null,
    });

    const fetched = await request(app).get('/api/projects/' + project.id + '/architecture').expect(200);
    expect(fetched.body.architecture).toEqual(res.body.architecture);
    expect(fetched.body.requirementStatus).toBe('confirmed');
    expect(fetched.body.canGenerate).toBe(true);

    const usages = listPromptUsage(10);
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({
      promptId: 'architecture.design',
      promptVersion: '1.0.0',
      promptName: '架构设计',
    });
    expect(usages[0]?.renderedSummary).toContain(project.goal);
  });

  it('模型返回非法内容：422 ARCHITECTURE_INVALID，且不保存架构', async () => {
    const { project } = await createConfirmedRequirement(app);
    mockModel('这不是 JSON');

    const res = await request(app)
      .post('/api/projects/' + project.id + '/architecture/generate')
      .expect(422);
    expect(res.body.error.code).toBe('ARCHITECTURE_INVALID');
    expect(getArchitecture(project.id)).toBeNull();
  });

  it('手工保存会递增版本，保留 Prompt 追溯信息，确认后编辑回到待确认', async () => {
    const { project } = await createConfirmedRequirement(app);
    mockModel(JSON.stringify(architectureFields));
    await request(app).post('/api/projects/' + project.id + '/architecture/generate').expect(200);

    const manual = await request(app)
      .put('/api/projects/' + project.id + '/architecture')
      .send({ ...architectureFields, summary: '人工修改后的架构概述' })
      .expect(200);
    expect(manual.body.architecture).toMatchObject({
      version: 2,
      summary: '人工修改后的架构概述',
      status: 'draft',
      source: 'manual',
      promptId: 'architecture.design',
      promptVersion: '1.0.0',
      model: 'mock-model',
      confirmedAt: null,
    });

    const confirmed = await request(app)
      .post('/api/projects/' + project.id + '/architecture/confirm')
      .expect(200);
    expect(confirmed.body.architecture.status).toBe('confirmed');
    expect(confirmed.body.architecture.confirmedAt).toBeTruthy();

    const edited = await request(app)
      .put('/api/projects/' + project.id + '/architecture')
      .send({ ...architectureFields, summary: '再次编辑' })
      .expect(200);
    expect(edited.body.architecture).toMatchObject({
      version: 3,
      summary: '再次编辑',
      status: 'draft',
      confirmedAt: null,
    });
  });

  it('需求被修改回待确认后，不能重新生成架构', async () => {
    const { project } = await createConfirmedRequirement(app);

    await request(app)
      .put('/api/projects/' + project.id + '/requirement')
      .send({ ...requirementFields, functionalRequirements: ['修改后的需求'] })
      .expect(200);

    const res = await request(app)
      .post('/api/projects/' + project.id + '/architecture/generate')
      .expect(409);
    expect(res.body.error.code).toBe('REQUIREMENT_NOT_CONFIRMED');
  });

  it('删除项目会级联删除架构', async () => {
    const { project } = await createConfirmedRequirement(app);
    await request(app)
      .put('/api/projects/' + project.id + '/architecture')
      .send(architectureFields)
      .expect(200);
    expect(getArchitecture(project.id)).not.toBeNull();

    expect(deleteProject(project.id)).toBe(true);
    expect(getArchitecture(project.id)).toBeNull();
  });
});

describe('架构输出解析（纯函数）', () => {
  it('支持 json 代码块包裹，并拒绝不符合结构的架构', () => {
    const wrapped = '\u0060\u0060\u0060json\n' + JSON.stringify(architectureFields) + '\n\u0060\u0060\u0060';
    expect(parseArchitectureOutput(wrapped)).toEqual(architectureFields);
    expectErrorCode(
      () => parseArchitectureOutput(JSON.stringify({ ...architectureFields, modules: [] })),
      'ARCHITECTURE_INVALID',
    );
    expectErrorCode(() => parseArchitectureOutput('不是 JSON'), 'ARCHITECTURE_INVALID');
  });
});
