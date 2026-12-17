/**
 * 文件说明：架构设计模型调用与输出解析：用 Zod 校验模型返回的架构 JSON。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { ArchitectureFields, Requirement } from '../../../../shared/types.ts';
import { AppError } from '../../middleware/error.ts';
import { chatCompletion } from '../../model.ts';
import { architectureFieldsSchema } from '../../schemas.ts';
import { PROMPT_IDS, renderPromptForCall } from '../prompt/index.ts';

export type ArchitectureAnalysisResult = {
  fields: ArchitectureFields;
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

  throw new AppError('ARCHITECTURE_INVALID', '模型没有返回合法的 JSON 架构设计', 422, {
    raw: trimmed.slice(0, 500),
  });
}

/** 解析 + Zod 校验模型返回的架构设计（纯函数，便于单测） */
export function parseArchitectureOutput(text: string): ArchitectureFields {
  const raw = extractJsonObject(text);
  const parsed = architectureFieldsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError('ARCHITECTURE_INVALID', '架构设计格式不合法', 422, {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || 'architecture',
        message: issue.message,
      })),
    });
  }
  return parsed.data as ArchitectureFields;
}

export async function analyzeArchitecture(
  goal: string,
  requirement: Requirement,
): Promise<ArchitectureAnalysisResult> {
  const requirementJson = JSON.stringify(
    {
      goal: requirement.goal,
      functionalRequirements: requirement.functionalRequirements,
      constraints: requirement.constraints,
      acceptanceCriteria: requirement.acceptanceCriteria,
      openQuestions: requirement.openQuestions,
    },
    null,
    2,
  );
  const prompt = renderPromptForCall(PROMPT_IDS.architectureDesign, { goal, requirementJson });
  const result = await chatCompletion(prompt.messages, { temperature: 0.2, maxTokens: 3000 });
  const fields = parseArchitectureOutput(result.content);
  return {
    fields,
    model: result.model,
    rawOutput: result.content,
    promptId: prompt.id,
    promptVersion: prompt.version,
  };
}
