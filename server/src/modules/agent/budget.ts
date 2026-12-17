/**
 * 文件说明：Agent 预算控制：检查调用次数/Token/成本上限并记录每次模型调用估算。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { AgentRole } from '../../../../shared/types.ts';
import { config } from '../../config.ts';
import {
  getProjectBudgetUsage,
  getProjectExecutionSettings,
  recordAgentModelCall,
} from './repository.ts';

export class BudgetExceededError extends Error {
  code = 'BUDGET_EXCEEDED';
  status = 409;
  details: unknown;
  constructor(message: string, details?: unknown) {
    super(message);
    this.name = 'BudgetExceededError';
    this.details = details;
  }
}

export type NormalizedModelUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  estimatedUsage: boolean;
};

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function estimatePromptTokens(messages: { role: string; content: string }[]): number {
  const chars = messages.reduce((sum, message) => sum + message.content.length + message.role.length + 8, 0);
  return Math.max(1, Math.ceil(chars / 4));
}

// 优先使用模型返回的真实 usage；缺失时按字符数估算并标记 estimatedUsage。
export function normalizeModelUsage(input: {
  messages: { role: string; content: string }[];
  content: string;
  usage?: unknown;
}): NormalizedModelUsage {
  const raw = (input.usage && typeof input.usage === 'object' ? input.usage : {}) as Record<string, unknown>;
  const promptRaw = toFiniteNumber(raw.prompt_tokens);
  const completionRaw = toFiniteNumber(raw.completion_tokens);
  const totalRaw = toFiniteNumber(raw.total_tokens);
  const estimatedUsage = promptRaw === null || completionRaw === null;
  const promptTokens = promptRaw ?? estimatePromptTokens(input.messages);
  const completionTokens = completionRaw ?? Math.max(1, Math.ceil(input.content.length / 4));
  const totalTokens = totalRaw ?? promptTokens + completionTokens;
  const estimatedCostUsd =
    (promptTokens / 1_000_000) * config.budget.inputPricePerMillion +
    (completionTokens / 1_000_000) * config.budget.outputPricePerMillion;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(8)),
    estimatedUsage,
  };
}

// 模型调用前检查调用次数、Token 和估算成本，任一达到上限就暂停执行。
export function assertBudgetAvailable(projectId: number): void {
  const settings = getProjectExecutionSettings(projectId);
  const usage = getProjectBudgetUsage(projectId);
  if (usage.modelCalls >= settings.maxModelCalls) {
    throw new BudgetExceededError('项目模型调用次数预算已用尽，已暂停执行，请提高预算后重试。', {
      dimension: 'model_calls',
      used: usage.modelCalls,
      limit: settings.maxModelCalls,
    });
  }
  if (usage.totalTokens >= settings.maxTokens) {
    throw new BudgetExceededError('项目 Token 预算已用尽，已暂停执行，请提高预算后重试。', {
      dimension: 'tokens',
      used: usage.totalTokens,
      limit: settings.maxTokens,
    });
  }
  if (usage.estimatedCostUsd >= settings.maxEstimatedCostUsd) {
    throw new BudgetExceededError('项目估算成本预算已用尽，已暂停执行，请提高预算后重试。', {
      dimension: 'estimated_cost_usd',
      used: usage.estimatedCostUsd,
      limit: settings.maxEstimatedCostUsd,
    });
  }
}

export function recordBudgetedCall(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  role: AgentRole;
  model: string;
  promptId?: string | null;
  promptVersion?: string | null;
  messages: { role: string; content: string }[];
  content: string;
  usage?: unknown;
  durationMs: number;
  status?: string;
  error?: string | null;
}): NormalizedModelUsage {
  const usage = normalizeModelUsage({
    messages: input.messages,
    content: input.content,
    usage: input.usage,
  });
  recordAgentModelCall({
    projectId: input.projectId,
    taskId: input.taskId,
    runId: input.runId,
    role: input.role,
    model: input.model,
    promptId: input.promptId,
    promptVersion: input.promptVersion,
    status: input.status ?? 'completed',
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    estimatedCostUsd: usage.estimatedCostUsd,
    estimatedUsage: usage.estimatedUsage,
    durationMs: input.durationMs,
    error: input.error ?? null,
  });
  return usage;
}
