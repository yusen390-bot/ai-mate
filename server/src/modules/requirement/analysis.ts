/**
 * 文件说明：需求分析模型调用与解析：把模型输出转换为 Zod 校验后的结构化需求。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { RequirementFields } from '../../../../shared/types.ts';
import { AppError } from '../../middleware/error.ts';
import { chatCompletion } from '../../model.ts';
import { requirementFieldsSchema } from '../../schemas.ts';
import { PROMPT_IDS, renderPromptForCall } from '../prompt/index.ts';

export type RequirementAnalysisResult = {
  fields: RequirementFields;
  model: string;
  rawOutput: string;
  promptId: string;
  promptVersion: string;
};

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();

  try {
    return JSON.parse(candidate);
  } catch {
    /* 继续尝试截取第一个对象 */
  }

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      /* 落到下面统一报错 */
    }
  }

  throw new AppError('REQUIREMENT_INVALID', '模型没有返回合法的 JSON 需求', 422, {
    raw: trimmed.slice(0, 500),
  });
}

/** 解析 + Zod 校验模型返回的结构化需求（纯函数，便于单测） */
export function parseRequirementOutput(text: string): RequirementFields {
  const raw = extractJsonObject(text);
  const parsed = requirementFieldsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError('REQUIREMENT_INVALID', '需求格式不合法', 422, {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || 'requirement',
        message: issue.message,
      })),
    });
  }
  return parsed.data as RequirementFields;
}

export async function analyzeRequirement(goal: string): Promise<RequirementAnalysisResult> {
  const prompt = renderPromptForCall(PROMPT_IDS.requirementAnalyze, { goal });
  const result = await chatCompletion(prompt.messages, { temperature: 0.2, maxTokens: 2000 });
  const fields = parseRequirementOutput(result.content);
  return {
    fields,
    model: result.model,
    rawOutput: result.content,
    promptId: prompt.id,
    promptVersion: prompt.version,
  };
}
