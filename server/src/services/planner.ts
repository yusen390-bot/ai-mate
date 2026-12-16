import type { PlanDraft } from '../../../shared/types.ts';
import { chatCompletion } from '../model.ts';
import { PROMPT_IDS, renderPromptForCall } from '../modules/prompt/index.ts';
import { parsePlanOutput } from './planRules.ts';

export type GeneratePlanResult = { plan: PlanDraft; model: string; rawOutput: string };

/**
 * 调模型生成计划（只生成，不落库）。
 * 失败（超时 / 网络 / 非法输出）自动重试一次，仍失败则抛出原错误，
 * 由 errorHandler 转成 502/422 结构化响应，服务不崩。
 */
export async function generatePlan(goal: string): Promise<GeneratePlanResult> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const prompt = renderPromptForCall(PROMPT_IDS.planGenerate, { goal });
      const result = await chatCompletion(prompt.messages, { temperature: 0.2, maxTokens: 2000 });
      const plan = parsePlanOutput(result.content);
      return { plan, model: result.model, rawOutput: result.content.slice(0, 4000) };
    } catch (error) {
      lastError = error;
      if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  throw lastError;
}
