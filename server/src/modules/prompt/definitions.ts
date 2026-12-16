import { z } from 'zod';
import { PromptRegistry, definePrompt } from './registry.ts';

export const PROMPT_IDS = {
  planGenerate: 'planning.plan.generate',
  requirementAnalyze: 'requirement.analyze',
  architectureDesign: 'architecture.design',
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

const planGenerateContextSystemPrompt = [
  '你是一个严谨的任务规划器。你会收到项目目标、已经确认的结构化需求和已经确认的架构设计，需要据此拆解可执行、可验证的子任务。',
  '',
  '输出要求（必须严格遵守）：',
  '1. 只输出一个 JSON 对象。不要输出 markdown 代码块、解释或任何多余文字。',
  '2. JSON 结构：',
  '{"summary":"一句话说明整体思路","tasks":[{"ref":"t1","title":"任务标题","description":"具体做什么","acceptanceCriteria":"可验证的完成标准","requiresApproval":false,"tool":"auto","dependsOn":[]}]}',
  '3. tasks 数量 3 到 8 个；ref 必须形如 t1、t2… 且唯一。',
  '4. 必须覆盖已确认需求中的功能需求和验收标准，并落实架构中的模块、技术栈和接口设计；任务描述和完成标准中应体现对应的需求或架构模块。',
  '5. dependsOn 只能引用其他任务的 ref；没有依赖就写 []。',
  '6. tool 只能取 auto / report / text_check / note；不确定就写 auto。',
  '7. 每个任务必须有具体、可检查的 acceptanceCriteria，不能写"完成即可"。',
  '8. 涉及外部发布、删除、付费等需要人确认的任务，requiresApproval 设为 true。',
  '9. 依赖关系必须无环；不要把无关任务串成一条长链。',
  '10. 不要新增与已确认需求和架构无关的大规模改造，也不要引入未被架构确认的额外服务或框架。',
].join('\n');

const planGenerateTraceSystemPrompt = [
  '你是一个严谨的任务规划器。你会收到项目目标、已经确认的结构化需求和已经确认的架构设计，并为每个任务建立可追溯的需求与架构引用。',
  '',
  '输出要求（必须严格遵守）：',
  '1. 只输出一个 JSON 对象。不要输出 markdown 代码块、解释或任何多余文字。',
  '2. JSON 结构：',
  '{"summary":"一句话说明整体思路","tasks":[{"ref":"t1","title":"任务标题","description":"具体做什么","acceptanceCriteria":"可验证的完成标准","requiresApproval":false,"tool":"auto","dependsOn":[],"requirementRefs":["F1"],"acceptanceCriteriaRefs":["A1"],"architectureModules":["模块名"]}]}',
  '3. tasks 数量 3 到 8 个；ref 必须形如 t1、t2… 且唯一。',
  '4. 必须覆盖已确认需求中的功能需求和验收标准，并落实架构中的模块、技术栈和接口设计。',
  '5. 需求引用规则：functionalRequirements 数组第 1 项是 F1、第 2 项是 F2，以此类推；requirementRefs 只能使用这些 F 编号；acceptanceCriteria 数组第 1 项是 A1、第 2 项是 A2，以此类推；acceptanceCriteriaRefs 只能使用这些 A 编号。',
  '6. architectureModules 只能使用 architectureJson.modules[].name 中真实存在的模块名。',
  '7. 尽量让每个任务关联至少一个需求条目或架构模块；没有关联时写 []。必须确保所有功能需求和验收标准至少被一个任务覆盖。',
  '8. dependsOn 只能引用其他任务的 ref；没有依赖就写 []。',
  '9. tool 只能取 auto / report / text_check / note；不确定就写 auto。',
  '10. 每个任务必须有具体、可检查的 acceptanceCriteria，不能写"完成即可"。',
  '11. 涉及外部发布、删除、付费等需要人确认的任务，requiresApproval 设为 true。',
  '12. 依赖关系必须无环；不要把无关任务串成一条长链。',
  '13. 不要新增与已确认需求和架构无关的大规模改造，也不要引入未被架构确认的额外服务或框架。',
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

const architectureDesignSystemPrompt = [
  '你是一个严谨的软件架构师。根据项目目标和已经确认的结构化需求，设计适合当前项目规模的模块化单体架构。',
  '',
  '输出要求（必须严格遵守）：',
  '1. 只输出一个 JSON 对象。不要输出 markdown 代码块、解释或任何多余文字。',
  '2. JSON 结构：',
  '{"summary":"架构概述","techStack":["技术选型说明"],"modules":[{"name":"模块名","responsibility":"职责"}],"dataModel":[{"name":"实体名","fields":["字段说明"],"description":"说明"}],"api":[{"method":"GET","path":"/api/...","description":"接口说明"}],"risks":["风险或待验证点"]}',
  '3. techStack 至少 1 条；不要无理由引入微服务、消息队列或多 Agent 框架。',
  '4. modules 按模块化单体划分，每个模块写明职责。',
  '5. dataModel 列出核心数据实体及字段；api 列出关键接口，method 只能是 GET / POST / PUT / PATCH / DELETE。',
  '6. risks 列出主要风险或待验证点；没有就写 []。',
  '7. 严格基于已确认需求，不要虚构没有依据的关键功能。',
].join('\n');

const githubSearchSystemPrompt =
  '把用户需求转成 2~3 个 GitHub 仓库搜索关键词（英文短词，空格分隔，每行一个）。只输出关键词，不要编号和解释。';

const goalInputSchema = z.object({
  goal: z.string().min(1, 'goal 不能为空').max(2000, 'goal 最长 2000 字'),
});

const planContextInputSchema = z.object({
  goal: z.string().min(1, 'goal 不能为空').max(2000, 'goal 最长 2000 字'),
  requirementJson: z.string().min(1, 'requirementJson 不能为空').max(200000, '需求内容过长'),
  architectureJson: z.string().min(1, 'architectureJson 不能为空').max(200000, '架构内容过长'),
});

const architectureInputSchema = z.object({
  goal: z.string().min(1, 'goal 不能为空').max(2000, 'goal 最长 2000 字'),
  requirementJson: z.string().min(1, 'requirementJson 不能为空').max(50000, '需求内容过长'),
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

export const planGenerateV2Prompt = definePrompt({
  id: PROMPT_IDS.planGenerate,
  version: '2.0.0',
  name: '计划生成（需求与架构上下文）',
  description: '基于已确认的需求和架构设计生成可执行任务计划。',
  variables: ['goal', 'requirementJson', 'architectureJson'],
  schema: planContextInputSchema,
  system: planGenerateContextSystemPrompt,
  user: '项目目标：{{goal}}\n\n已确认的结构化需求：\n{{requirementJson}}\n\n已确认的架构设计：\n{{architectureJson}}\n\n请输出计划 JSON。',
});


export const planGenerateV21Prompt = definePrompt({
  id: PROMPT_IDS.planGenerate,
  version: '2.1.0',
  name: '计划生成（完整追溯）',
  description: '基于已确认的需求和架构设计生成带任务级追溯引用的可执行任务计划。',
  variables: ['goal', 'requirementJson', 'architectureJson'],
  schema: planContextInputSchema,
  system: planGenerateTraceSystemPrompt,
  user: '项目目标：{{goal}}\n\n已确认的结构化需求：\n{{requirementJson}}\n\n已确认的架构设计：\n{{architectureJson}}\n\n请输出带任务追溯引用的计划 JSON。',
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

export const architectureDesignPrompt = definePrompt({
  id: PROMPT_IDS.architectureDesign,
  version: '1.0.0',
  name: '架构设计',
  description: '基于已确认需求生成模块化单体架构设计。',
  variables: ['goal', 'requirementJson'],
  schema: architectureInputSchema,
  system: architectureDesignSystemPrompt,
  user: '项目目标：{{goal}}\n\n已确认的结构化需求：\n{{requirementJson}}\n\n请输出架构设计 JSON。',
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
promptRegistry.register(planGenerateV2Prompt);
promptRegistry.register(planGenerateV21Prompt);
promptRegistry.register(requirementAnalyzePrompt);
promptRegistry.register(architectureDesignPrompt);
promptRegistry.register(githubSearchPrompt);
promptRegistry.register(modelChatSelfCheckPrompt);
