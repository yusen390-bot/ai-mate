import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { deleteProject } from '../src/db.ts';
import { getRequirement, parseRequirementOutput } from '../src/modules/requirement/index.ts';
import { listPromptUsage } from '../src/modules/prompt/index.ts';
import { createProject, resetDatabase } from './helpers.ts';

const originalFetch = globalThis.fetch;
const originalModelKey = process.env.MODEL_API_KEY;
const originalModelBase = process.env.MODEL_BASE_URL;

const validFields = {
  functionalRequirements: ['支持创建项目', '支持查看项目结果'],
  constraints: ['使用 SQLite 存储'],
  acceptanceCriteria: ['刷新页面后项目仍可查看'],
  openQuestions: ['是否需要多用户支持？'],
};

const modelFields = {
  functionalRequirements: ['支持结构化需求展示'],
  constraints: [],
  acceptanceCriteria: ['需求可以被确认'],
  openQuestions: ['是否需要权限隔离？'],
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

beforeEach(resetDatabase);

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv('MODEL_API_KEY', originalModelKey);
  restoreEnv('MODEL_BASE_URL', originalModelBase);
});

describe('Requirement 需求分析 API', () => {
  it('没有需求时返回 null；没有需求时不能确认', async () => {
    const project = await createProject(app);

    const res = await request(app).get('/api/projects/' + project.id + '/requirement').expect(200);
    expect(res.body).toEqual({ projectId: project.id, requirement: null });

    const confirm = await request(app)
      .post('/api/projects/' + project.id + '/requirement/confirm')
      .expect(404);
    expect(confirm.body.error.code).toBe('REQUIREMENT_NOT_FOUND');
  });

  it('项目不存在时返回 404 PROJECT_NOT_FOUND', async () => {
    const get = await request(app).get('/api/projects/999999/requirement').expect(404);
    expect(get.body.error.code).toBe('PROJECT_NOT_FOUND');

    const generate = await request(app).post('/api/projects/999999/requirement/generate').expect(404);
    expect(generate.body.error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('生成需求：Zod 校验通过后保存到数据库，并记录 Prompt 版本', async () => {
    const project = await createProject(app);
    mockModel(JSON.stringify(modelFields));

    const res = await request(app).post('/api/projects/' + project.id + '/requirement/generate').expect(200);

    expect(res.body.projectId).toBe(project.id);
    expect(res.body.model).toBe('mock-model');
    expect(res.body.promptId).toBe('requirement.analyze');
    expect(res.body.promptVersion).toBe('1.0.0');
    expect(res.body.requirement).toMatchObject({
      projectId: project.id,
      goal: project.goal,
      functionalRequirements: modelFields.functionalRequirements,
      constraints: [],
      acceptanceCriteria: modelFields.acceptanceCriteria,
      openQuestions: modelFields.openQuestions,
      status: 'draft',
      source: 'model',
      promptId: 'requirement.analyze',
      promptVersion: '1.0.0',
      model: 'mock-model',
      confirmedAt: null,
    });

    const fetched = await request(app).get('/api/projects/' + project.id + '/requirement').expect(200);
    expect(fetched.body.requirement).toEqual(res.body.requirement);

    const usages = listPromptUsage(10);
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({
      promptId: 'requirement.analyze',
      promptVersion: '1.0.0',
      promptName: '需求分析',
    });
    expect(usages[0]?.renderedSummary).toContain(project.goal);
  });

  it('模型返回非法内容：422 REQUIREMENT_INVALID，且不保存需求', async () => {
    const project = await createProject(app);
    mockModel('这不是 JSON');

    const res = await request(app).post('/api/projects/' + project.id + '/requirement/generate').expect(422);
    expect(res.body.error.code).toBe('REQUIREMENT_INVALID');
    expect(getRequirement(project.id)).toBeNull();
  });

  it('支持手工创建、编辑、确认；确认后编辑会回到待确认', async () => {
    const project = await createProject(app);

    const created = await request(app).put('/api/projects/' + project.id + '/requirement').send(validFields).expect(200);
    expect(created.body.requirement).toMatchObject({
      projectId: project.id,
      goal: project.goal,
      functionalRequirements: validFields.functionalRequirements,
      constraints: validFields.constraints,
      acceptanceCriteria: validFields.acceptanceCriteria,
      openQuestions: validFields.openQuestions,
      status: 'draft',
      source: 'manual',
      promptId: null,
      promptVersion: null,
      model: null,
      confirmedAt: null,
    });

    const confirmed = await request(app)
      .post('/api/projects/' + project.id + '/requirement/confirm')
      .expect(200);
    expect(confirmed.body.requirement.status).toBe('confirmed');
    expect(confirmed.body.requirement.confirmedAt).toBeTruthy();

    const edited = {
      ...validFields,
      functionalRequirements: ['修改后的功能需求'],
      openQuestions: [],
    };
    const updated = await request(app).put('/api/projects/' + project.id + '/requirement').send(edited).expect(200);
    expect(updated.body.requirement).toMatchObject({
      functionalRequirements: ['修改后的功能需求'],
      openQuestions: [],
      status: 'draft',
      source: 'manual',
      confirmedAt: null,
    });
  });

  it('非法需求内容返回 400 VALIDATION_ERROR', async () => {
    const project = await createProject(app);
    const res = await request(app)
      .put('/api/projects/' + project.id + '/requirement')
      .send({ ...validFields, functionalRequirements: [] })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('删除项目会级联删除需求', async () => {
    const project = await createProject(app);
    await request(app).put('/api/projects/' + project.id + '/requirement').send(validFields).expect(200);
    expect(getRequirement(project.id)).not.toBeNull();

    expect(deleteProject(project.id)).toBe(true);
    expect(getRequirement(project.id)).toBeNull();
  });
});

describe('需求输出解析（纯函数）', () => {
  it('支持 json 代码块包裹，拒绝垃圾内容', () => {
    const wrapped = '\u0060\u0060\u0060json\n' + JSON.stringify(modelFields) + '\n\u0060\u0060\u0060';
    expect(parseRequirementOutput(wrapped)).toEqual(modelFields);
    expectErrorCode(() => parseRequirementOutput('不是 JSON'), 'REQUIREMENT_INVALID');
  });
});
