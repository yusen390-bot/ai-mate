import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  PROMPT_IDS,
  PromptNotFoundError,
  PromptRegistry,
  PromptValidationError,
  definePrompt,
  listPromptUsage,
  promptRegistry,
  renderPrompt,
  renderPromptForCall,
} from '../src/modules/prompt/index.ts';
import { resetDatabase } from './helpers.ts';

beforeEach(resetDatabase);

describe('Prompt 注册表与版本管理', () => {
  it('默认 Prompt 都已注册，并带稳定 ID、版本和变量定义', () => {
    const templates = promptRegistry.list();
    expect(templates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: PROMPT_IDS.planGenerate,
          latestVersion: '3.0.0',
          versions: ['3.0.0', '2.1.0', '2.0.0', '1.0.0'],
          variables: ['goal', 'requirementJson', 'architectureJson'],
        }),
        expect.objectContaining({
          id: PROMPT_IDS.requirementAnalyze,
          latestVersion: '1.0.0',
          variables: ['goal'],
        }),
        expect.objectContaining({
          id: PROMPT_IDS.architectureDesign,
          latestVersion: '1.0.0',
          variables: ['goal', 'requirementJson'],
        }),
        expect.objectContaining({
          id: PROMPT_IDS.githubSearchQueries,
          latestVersion: '1.0.0',
          variables: ['goal'],
        }),
        expect.objectContaining({
          id: PROMPT_IDS.modelChatSelfCheck,
          latestVersion: '1.0.0',
          variables: ['message'],
        }),
      ]),
    );
  });

  it('同一 Prompt 的多个版本共存，默认选择最高版本，也可显式指定版本', () => {
    const registry = new PromptRegistry();
    const schema = z.object({ name: z.string().min(1) });

    const v1 = definePrompt({
      id: 'test.echo',
      version: '1.0.0',
      name: '测试回显',
      description: '测试版本选择',
      variables: ['name'],
      schema,
      user: 'v1 {{name}}',
    });
    const v12 = definePrompt({
      id: 'test.echo',
      version: '1.2.0',
      name: '测试回显',
      description: '测试版本选择',
      variables: ['name'],
      schema,
      user: 'v1.2 {{name}}',
    });

    registry.register(v1);
    registry.register(v12);

    expect(registry.render('test.echo', { name: 'AI' }).version).toBe('1.2.0');
    expect(registry.render('test.echo', { name: 'AI' }, '1.0.0').messages[0].content).toBe('v1 AI');
    expect(registry.list()[0]?.versions).toEqual(['1.2.0', '1.0.0']);
    expect(() => registry.register(v1)).toThrow(/已注册/);
  });

  it('拒绝未声明、未使用或格式错误的模板变量', () => {
    const schema = z.object({ name: z.string().min(1) });
    const base = {
      id: 'test.bad',
      version: '1.0.0',
      name: '非法模板',
      description: '测试模板校验',
      schema,
    };

    expect(() => definePrompt({ ...base, variables: ['name'], user: '{{other}}' })).toThrow(/未声明/);
    expect(() => definePrompt({ ...base, variables: ['name', 'unused'], user: '{{name}}' })).toThrow(/未使用/);
    expect(() => definePrompt({ ...base, variables: ['name'], user: '{{name}} {{' })).toThrow(/格式错误/);
  });

  it('未知 Prompt 或非法变量会抛出明确错误', () => {
    expect(() => renderPrompt('missing.prompt', {})).toThrow(PromptNotFoundError);
    expect(() => renderPrompt(PROMPT_IDS.planGenerate, {})).toThrow(PromptValidationError);
    expect(() => renderPrompt(PROMPT_IDS.planGenerate, { goal: '' })).toThrow(PromptValidationError);
  });
});

describe('默认 Prompt 迁移后保持原有内容与行为', () => {
  it('计划生成保留原系统提示词和用户模板', () => {
    const rendered = renderPrompt(PROMPT_IDS.planGenerate, { goal: '整理一份报告' }, '1.0.0');
    expect(rendered.messages).toHaveLength(2);
    expect(rendered.messages[0]?.role).toBe('system');
    expect(rendered.messages[0]?.content).toContain('你是一个严谨的任务规划器');
    expect(rendered.messages[0]?.content).toContain('8. 依赖关系必须无环');
    expect(rendered.messages[1]).toEqual({
      role: 'user',
      content: '目标：整理一份报告\n\n请输出计划 JSON。',
    });
    expect(rendered.version).toBe('1.0.0');
    expect(rendered.renderedSummary.length).toBeLessThanOrEqual(240);
  });

  it('计划生成 V2 接收已确认需求与架构上下文', () => {
    const rendered = renderPrompt(
      PROMPT_IDS.planGenerate,
      {
        goal: '整理一份报告',
        requirementJson: '{"functionalRequirements":["生成技术主题报告"],"acceptanceCriteria":["包含可验证结论"]}',
        architectureJson: '{"modules":[{"name":"ReportService","responsibility":"生成报告"}],"techStack":["React","Express","SQLite"]}',
      },
      '2.0.0',
    );

    expect(rendered.version).toBe('2.0.0');
    expect(rendered.messages[0]?.content).toContain('已经确认的结构化需求和已经确认的架构设计');
    expect(rendered.messages[0]?.content).toContain('必须覆盖已确认需求');
    expect(rendered.messages[1]?.content).toContain('生成技术主题报告');
    expect(rendered.messages[1]?.content).toContain('ReportService');
    expect(rendered.messages[1]?.content).toContain('已确认的架构设计');
  });

  it('计划生成 V2.1 保留任务级追溯能力', () => {
    const rendered = renderPrompt(
      PROMPT_IDS.planGenerate,
      {
        goal: '整理一份报告',
        requirementJson: '{"functionalRequirements":["生成技术主题报告"],"acceptanceCriteria":["包含可验证结论"]}',
        architectureJson: '{"modules":[{"name":"ReportService","responsibility":"生成报告"}],"techStack":["React","Express","SQLite"]}',
      },
      '2.1.0',
    );

    expect(rendered.version).toBe('2.1.0');
    expect(rendered.messages[0]?.content).toContain('requirementRefs');
    expect(rendered.messages[0]?.content).toContain('acceptanceCriteriaRefs');
    expect(rendered.messages[0]?.content).toContain('architectureModules');
    expect(rendered.messages[0]?.content).toContain('F1');
    expect(rendered.messages[0]?.content).toContain('A1');
  });

  it('计划生成 V3 支持 code/test 工具并保留完整追溯引用', () => {
    const rendered = renderPrompt(
      PROMPT_IDS.planGenerate,
      {
        goal: '实现一个计算器',
        requirementJson: '{"functionalRequirements":["实现加减法"],"acceptanceCriteria":["npm test 通过"]}',
        architectureJson: '{"modules":[{"name":"Calculator","responsibility":"计算逻辑"}],"techStack":["TypeScript"]}',
      },
      '3.0.0',
    );
    expect(rendered.version).toBe('3.0.0');
    expect(rendered.messages[0]?.content).toContain('code / test');
    expect(rendered.messages[0]?.content).toContain('requirementRefs');
    expect(rendered.messages[0]?.content).toContain('architectureModules');
  });

  it('V1.3 代码执行 Prompt 三个模板均已注册', () => {
    const ids = promptRegistry.list().map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([
      PROMPT_IDS.codingAgent,
      PROMPT_IDS.codingErrorRecovery,
      PROMPT_IDS.codingActionValidation,
      PROMPT_IDS.codingDatabase,
      PROMPT_IDS.codingTester,
    ]));
  });

  it('GitHub 搜索与模型自检保留原消息内容', () => {
    const github = renderPrompt(PROMPT_IDS.githubSearchQueries, { goal: 'build a todo app' });
    expect(github.messages[0]?.content).toContain('GitHub 仓库搜索关键词');
    expect(github.messages[1]).toEqual({ role: 'user', content: 'build a todo app' });

    const requirement = renderPrompt(PROMPT_IDS.requirementAnalyze, { goal: '做一个任务系统' });
    expect(requirement.messages[0]?.content).toContain('需求分析师');
    expect(requirement.messages[1]?.content).toContain('项目目标：做一个任务系统');

    const architecture = renderPrompt(PROMPT_IDS.architectureDesign, {
      goal: '做一个任务系统',
      requirementJson: '{"functionalRequirements":["支持项目"]}',
    });
    expect(architecture.messages[0]?.content).toContain('软件架构师');
    expect(architecture.messages[1]?.content).toContain('已确认的结构化需求');

    const chat = renderPrompt(PROMPT_IDS.modelChatSelfCheck, { message: '测试模型连接' });
    expect(chat.messages).toEqual([{ role: 'user', content: '测试模型连接' }]);
  });
});

describe('Prompt 调用记录', () => {
  it('每次实际调用可记录 Prompt ID、版本与渲染摘要', () => {
    renderPromptForCall(PROMPT_IDS.githubSearchQueries, { goal: 'build a todo app' });

    const usages = listPromptUsage(10);
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({
      promptId: PROMPT_IDS.githubSearchQueries,
      promptVersion: '1.0.0',
      promptName: 'GitHub 搜索关键词',
    });
    expect(usages[0]?.renderedSummary).toContain('build a todo app');
    expect(usages[0]?.renderedSummary.length).toBeLessThanOrEqual(240);
  });

  it('模型自检可选择只记日志、不写数据库，保持“不写数据库”的 API 约定', () => {
    renderPromptForCall(
      PROMPT_IDS.modelChatSelfCheck,
      { message: '仅自检' },
      { persist: false },
    );
    expect(listPromptUsage()).toHaveLength(0);
  });
});
