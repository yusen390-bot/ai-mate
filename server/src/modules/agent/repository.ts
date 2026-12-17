/**
 * 文件说明：Agent 数据仓库：读写项目执行设置、模型调用账本与预算聚合。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type {
  AgentRole,
  AgentRoleUsage,
  ProjectBudgetUsage,
  ProjectExecutionSettings,
} from '../../../../shared/types.ts';
import { AGENT_ROLES } from '../../../../shared/types.ts';
import { config } from '../../config.ts';
import { getDb } from '../../db.ts';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

type SettingsRow = {
  project_id: number;
  trusted: number;
  browser_verification: number;
  reviewer_enabled: number;
  max_model_calls: number;
  max_tokens: number;
  max_estimated_cost_usd: number;
  browser_allowed_origins: string;
  browser_dev_port: number;
  updated_at: string;
};

function parseOrigins(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toSettings(row: SettingsRow): ProjectExecutionSettings {
  return {
    projectId: row.project_id,
    trusted: row.trusted === 1,
    browserVerification: row.browser_verification === 1,
    reviewerEnabled: row.reviewer_enabled === 1,
    maxModelCalls: row.max_model_calls,
    maxTokens: row.max_tokens,
    maxEstimatedCostUsd: row.max_estimated_cost_usd,
    browserAllowedOrigins: parseOrigins(row.browser_allowed_origins),
    browserDevPort: row.browser_dev_port,
    updatedAt: row.updated_at,
  };
}

export function getProjectExecutionSettings(projectId: number): ProjectExecutionSettings {
  let row = getDb()
    .prepare('SELECT * FROM project_execution_settings WHERE project_id = ?')
    .get(projectId) as SettingsRow | undefined;
  if (!row) {
    getDb()
      .prepare(
        `INSERT INTO project_execution_settings
          (project_id, trusted, browser_verification, reviewer_enabled, max_model_calls, max_tokens,
           max_estimated_cost_usd, browser_allowed_origins, browser_dev_port)
         VALUES (?, ?, 1, 1, ?, ?, ?, '[]', ?)`,
      )
      .run(
        projectId,
        config.final.trustedByDefault ? 1 : 0,
        config.budget.maxModelCalls,
        config.budget.maxTokens,
        config.budget.maxEstimatedCostUsd,
        config.browser.devPort,
      );
    row = getDb()
      .prepare('SELECT * FROM project_execution_settings WHERE project_id = ?')
      .get(projectId) as SettingsRow;
  }
  return toSettings(row);
}

export function updateProjectExecutionSettings(
  projectId: number,
  patch: Partial<{
    trusted: boolean;
    browserVerification: boolean;
    reviewerEnabled: boolean;
    maxModelCalls: number;
    maxTokens: number;
    maxEstimatedCostUsd: number;
    browserAllowedOrigins: string[];
    browserDevPort: number;
  }>,
): ProjectExecutionSettings {
  const current = getProjectExecutionSettings(projectId);
  const merged: ProjectExecutionSettings = {
    ...current,
    ...patch,
    browserAllowedOrigins: patch.browserAllowedOrigins ?? current.browserAllowedOrigins,
  };
  getDb()
    .prepare(
      `UPDATE project_execution_settings
          SET trusted = ?, browser_verification = ?, reviewer_enabled = ?,
              max_model_calls = ?, max_tokens = ?, max_estimated_cost_usd = ?,
              browser_allowed_origins = ?, browser_dev_port = ?, updated_at = ${NOW}
        WHERE project_id = ?`,
    )
    .run(
      merged.trusted ? 1 : 0,
      merged.browserVerification ? 1 : 0,
      merged.reviewerEnabled ? 1 : 0,
      merged.maxModelCalls,
      merged.maxTokens,
      merged.maxEstimatedCostUsd,
      JSON.stringify(merged.browserAllowedOrigins),
      merged.browserDevPort,
      projectId,
    );
  return getProjectExecutionSettings(projectId);
}

export type AgentModelCallRecord = {
  id: number;
  projectId: number;
  taskId: number | null;
  runId: number | null;
  role: AgentRole;
  model: string;
  promptId: string | null;
  promptVersion: string | null;
  status: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  estimatedUsage: boolean;
  durationMs: number;
  error: string | null;
  createdAt: string;
};

export function recordAgentModelCall(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  role: AgentRole;
  model: string;
  promptId?: string | null;
  promptVersion?: string | null;
  status?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  estimatedUsage?: boolean;
  durationMs: number;
  error?: string | null;
}): number {
  const info = getDb()
    .prepare(
      `INSERT INTO agent_model_calls
        (project_id, task_id, run_id, role, model, prompt_id, prompt_version, status,
         prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd, estimated_usage, duration_ms, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.role,
      input.model,
      input.promptId ?? null,
      input.promptVersion ?? null,
      input.status ?? 'completed',
      input.promptTokens,
      input.completionTokens,
      input.totalTokens,
      input.estimatedCostUsd,
      input.estimatedUsage ? 1 : 0,
      input.durationMs,
      input.error ?? null,
    );
  return Number(info.lastInsertRowid);
}

export function listAgentModelCalls(projectId: number, limit = 200): AgentModelCallRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM agent_model_calls WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(500, Math.trunc(limit)))) as {
    id: number;
    project_id: number;
    task_id: number | null;
    run_id: number | null;
    role: string;
    model: string;
    prompt_id: string | null;
    prompt_version: string | null;
    status: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
    estimated_usage: number;
    duration_ms: number;
    error: string | null;
    created_at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    runId: row.run_id,
    role: row.role as AgentRole,
    model: row.model,
    promptId: row.prompt_id,
    promptVersion: row.prompt_version,
    status: row.status,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    estimatedCostUsd: row.estimated_cost_usd,
    estimatedUsage: row.estimated_usage === 1,
    durationMs: row.duration_ms,
    error: row.error,
    createdAt: row.created_at,
  }));
}

export function getProjectBudgetUsage(projectId: number): ProjectBudgetUsage {
  const byRole: Record<string, AgentRoleUsage> = {};
  for (const role of AGENT_ROLES) {
    byRole[role] = { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
  }
  const rows = getDb()
    .prepare(
      `SELECT role, COUNT(*) AS calls,
              COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              COALESCE(SUM(estimated_cost_usd), 0) AS cost
         FROM agent_model_calls
        WHERE project_id = ?
        GROUP BY role`,
    )
    .all(projectId) as {
    role: string;
    calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cost: number;
  }[];
  for (const row of rows) {
    byRole[row.role] = {
      calls: Number(row.calls),
      promptTokens: Number(row.prompt_tokens),
      completionTokens: Number(row.completion_tokens),
      totalTokens: Number(row.total_tokens),
      estimatedCostUsd: Number(row.cost),
    };
  }
  const total = Object.values(byRole).reduce(
    (acc, item) => ({
      calls: acc.calls + item.calls,
      promptTokens: acc.promptTokens + item.promptTokens,
      completionTokens: acc.completionTokens + item.completionTokens,
      totalTokens: acc.totalTokens + item.totalTokens,
      estimatedCostUsd: acc.estimatedCostUsd + item.estimatedCostUsd,
    }),
    { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
  );
  return {
    projectId,
    modelCalls: total.calls,
    promptTokens: total.promptTokens,
    completionTokens: total.completionTokens,
    totalTokens: total.totalTokens,
    estimatedCostUsd: total.estimatedCostUsd,
    byRole,
  };
}

export function getProjectBudgetSummary(projectId: number): {
  settings: ProjectExecutionSettings;
  usage: ProjectBudgetUsage;
} {
  return { settings: getProjectExecutionSettings(projectId), usage: getProjectBudgetUsage(projectId) };
}
