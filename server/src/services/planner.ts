import type { Architecture, PlanDraft, Requirement } from '../../../shared/types.ts';
import { chatCompletion } from '../model.ts';
import { PROMPT_IDS, renderPromptForCall } from '../modules/prompt/index.ts';
import { parsePlanOutput } from './planRules.ts';

export type PlanGenerationContext = {
  requirement: Requirement;
  architecture: Architecture;
};

export type GeneratePlanResult = {
  plan: PlanDraft;
  model: string;
  rawOutput: string;
  promptId: string;
  promptVersion: string;
  contextUsed: boolean;
};

const PLAN_PROMPT_V1 = '1.0.0';
const PLAN_PROMPT_V2 = '2.0.0';

type PlanPromptSelection = {
  version: string;
  contextUsed: boolean;
  variables: Record<string, string>;
};

function hasConfirmedContext(context?: PlanGenerationContext): context is PlanGenerationContext {
  return Boolean(
    context &&
      context.requirement.status === 'confirmed' &&
      context.architecture.status === 'confirmed',
  );
}

function serializeRequirementContext(requirement: Requirement): string {
  return JSON.stringify(
    {
      id: requirement.id,
      status: requirement.status,
      goal: requirement.goal,
      functionalRequirements: requirement.functionalRequirements,
      constraints: requirement.constraints,
      acceptanceCriteria: requirement.acceptanceCriteria,
      openQuestions: requirement.openQuestions,
    },
    null,
    2,
  );
}

function serializeArchitectureContext(architecture: Architecture): string {
  return JSON.stringify(
    {
      id: architecture.id,
      status: architecture.status,
      version: architecture.version,
      requirementId: architecture.requirementId,
      summary: architecture.summary,
      techStack: architecture.techStack,
      modules: architecture.modules,
      dataModel: architecture.dataModel,
      api: architecture.api,
      risks: architecture.risks,
    },
    null,
    2,
  );
}

function selectPlanPrompt(goal: string, context?: PlanGenerationContext): PlanPromptSelection {
  if (hasConfirmedContext(context)) {
    return {
      version: PLAN_PROMPT_V2,
      contextUsed: true,
      variables: {
        goal,
        requirementJson: serializeRequirementContext(context.requirement),
        architectureJson: serializeArchitectureContext(context.architecture),
      },
    };
  }

  return {
    version: PLAN_PROMPT_V1,
    contextUsed: false,
    variables: { goal },
  };
}

/**
 * 调模型生成计划（只生成，不落库）。
 * 有已确认的 Requirement + Architecture 时使用 V2 Prompt；
 * 否则保留 V1 Prompt，兼容旧项目和旧计划。
 * 失败（超时 / 网络 / 非法输出）自动重试一次，仍失败则抛出原错误，
 * 由 errorHandler 转成 502/422 结构化响应，服务不崩。
 */
export async function generatePlan(
  goal: string,
  context?: PlanGenerationContext,
): Promise<GeneratePlanResult> {
  const selection = selectPlanPrompt(goal, context);
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const prompt = renderPromptForCall(PROMPT_IDS.planGenerate, selection.variables, {
        version: selection.version,
      });
      const result = await chatCompletion(prompt.messages, { temperature: 0.2, maxTokens: 2000 });
      const plan = parsePlanOutput(result.content);
      return {
        plan,
        model: result.model,
        rawOutput: result.content.slice(0, 4000),
        promptId: prompt.id,
        promptVersion: prompt.version,
        contextUsed: selection.contextUsed,
      };
    } catch (error) {
      lastError = error;
      if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  throw lastError;
}
