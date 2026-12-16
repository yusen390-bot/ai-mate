import { z } from 'zod';
import { PromptRegistry, definePrompt } from './registry.ts';

export const PROMPT_IDS = {
  planGenerate: 'planning.plan.generate',
  requirementAnalyze: 'requirement.analyze',
  githubSearchQueries: 'github.search.queries',
  modelChatSelfCheck: 'model.chat.self-check',
} as const;

const planGenerateSystemPrompt = [
  '你是一个严谨的任务规划器。用户给出一个目标，你要把它拆成可执行、可验证的子任务。',
  '',
  '输出要求（必须严格遵守）：',
  '1. 只输出一个 JSON 对象。不要输出 markdown 代码块、解释或任何多余文字。',
  '2. JSON 结构：',
  '{"summary":"一句话说明整体思路","tasks":[{"ref":"t1","title":"任务标题","description":"具体做什么","acceptanceCriteria":"可验证的完成标准","requiresApproval":false,"tool":"auto","dependsOn":[]}]}',
  '3. tasks 数量 3 到 8 个；ref 必须形如 t1、t2… 且唯一。',
  '4. dependsOn 只能引用其他任务的 ref；没有依赖就写 []。',
  '5. tool 只能取 auto / report / text_check / note；不确定就写 auto。',
  '6. 每个任务必须有具体、可检查的 acceptanceCriteria（例如"包含 3 个可访问的来源链接"），不能写"完成即可"。',
  '7. 涉及外部发布、删除、付费等需要人确认的任务，requiresApproval 设为 true。',
  '8. 依赖关系必须无环；不要把无关任务串成一条长链。',
].join('\n');

const requirementAnalyzeSystemPrompt = [
  '你是一个严谨的需求分析师。根据用户给出的项目目标，整理出功能需求、约束条件、验收标准和待确认问题。',
  '',
  '输出要求（必须严格遵守）：',
  '1. 只输出一个 JSON 对象。不要输出 markdown 代码块、解释或任何多余文字。',
  '2. JSON 结构：',
  '{"functionalRequirements":["..."],"constraints":["..."],"acceptanceCriteria":["..."],"openQuestions":["..."]}',
  '3. functionalRequirements 至少 1 条，描述系统必须提供的能力。',
  '4. constraints 列出技术、时间、合规或范围限制；没有就写 []。',
  '5. acceptanceCriteria 至少 1 条，每条都必须可验证。',
  '6. openQuestions 列出仍需向用户确认的问题；没有就写 []。',
  '7. 不要虚构用户未提供的关键事实；不确定的内容放入 openQuestions。',
].join('\n');

const githubSearchSystemPrompt =
  '把用户需求转成 2~3 个 GitHub 仓库搜索关键词（英文短词，空格分隔，每行一个）。只输出关键词，不要编号和解释。';

const goalInputSchema = z.object({
  goal: z.string().min(1, 'goal 不能为空').max(2000, 'goal 最长 2000 字'),
});

const chatInputSchema = z.object({
  message: z.string().min(1, 'message 不能为空').max(4000, 'message 最长 4000 字'),
});

export const planGeneratePrompt = definePrompt({
  id: PROMPT_IDS.planGenerate,
  version: '1.0.0',
  name: '计划生成',
  description: '把项目目标拆成可执行、可验证的结构化任务计划。',
  variables: ['goal'],
  schema: goalInputSchema,
  system: planGenerateSystemPrompt,
  user: '目标：{{goal}}\n\n请输出计划 JSON。',
});

export const requirementAnalyzePrompt = definePrompt({
  id: PROMPT_IDS.requirementAnalyze,
  version: '1.0.0',
  name: '需求分析',
  description: '把项目目标整理为功能需求、约束条件、验收标准和待确认问题。',
  variables: ['goal'],
  schema: goalInputSchema,
  system: requirementAnalyzeSystemPrompt,
  user: '项目目标：{{goal}}\n\n请输出结构化需求 JSON。',
});

export const githubSearchPrompt = definePrompt({
  id: PROMPT_IDS.githubSearchQueries,
  version: '1.0.0',
  name: 'GitHub 搜索关键词',
  description: '把项目目标转换成 GitHub 仓库搜索关键词。',
  variables: ['goal'],
  schema: goalInputSchema,
  system: githubSearchSystemPrompt,
  user: '{{goal}}',
});

export const modelChatSelfCheckPrompt = definePrompt({
  id: PROMPT_IDS.modelChatSelfCheck,
  version: '1.0.0',
  name: '模型连通性自检',
  description: '将用户的测试消息原样发送给模型，用于验证连接是否正常。',
  variables: ['message'],
  schema: chatInputSchema,
  user: '{{message}}',
});

export const promptRegistry = new PromptRegistry();
promptRegistry.register(planGeneratePrompt);
promptRegistry.register(requirementAnalyzePrompt);
promptRegistry.register(githubSearchPrompt);
promptRegistry.register(modelChatSelfCheckPrompt);
