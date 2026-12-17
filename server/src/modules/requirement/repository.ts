/**
 * 文件说明：需求数据仓库：保存模型/手工需求、版本号、草稿/确认状态。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type {
  Requirement,
  RequirementFields,
  RequirementSource,
  RequirementStatus,
} from '../../../../shared/types.ts';
import { getDb } from '../../db.ts';

type RequirementRow = {
  id: number;
  project_id: number;
  version: number;
  goal: string;
  functional_requirements: string;
  constraints: string;
  acceptance_criteria: string;
  open_questions: string;
  status: string;
  source: string;
  prompt_id: string | null;
  prompt_version: string | null;
  model: string | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
};

export type RequirementGenerationMeta = {
  promptId: string;
  promptVersion: string;
  model: string;
};

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function parseStringArray(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toRequirement(row: RequirementRow): Requirement {
  return {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    goal: row.goal,
    functionalRequirements: parseStringArray(row.functional_requirements),
    constraints: parseStringArray(row.constraints),
    acceptanceCriteria: parseStringArray(row.acceptance_criteria),
    openQuestions: parseStringArray(row.open_questions),
    status: row.status as RequirementStatus,
    source: row.source as RequirementSource,
    promptId: row.prompt_id,
    promptVersion: row.prompt_version,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    confirmedAt: row.confirmed_at,
  };
}

export function getRequirement(projectId: number): Requirement | null {
  const row = getDb()
    .prepare('SELECT * FROM project_requirements WHERE project_id = ?')
    .get(projectId) as RequirementRow | undefined;
  return row ? toRequirement(row) : null;
}

export function saveGeneratedRequirement(
  projectId: number,
  goal: string,
  fields: RequirementFields,
  meta: RequirementGenerationMeta,
): Requirement {
  getDb()
    .prepare(
      'INSERT INTO project_requirements ' +
        '(project_id, goal, functional_requirements, constraints, acceptance_criteria, open_questions, ' +
        'status, source, prompt_id, prompt_version, model, confirmed_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, 'draft', 'model', ?, ?, ?, NULL) " +
        'ON CONFLICT(project_id) DO UPDATE SET ' +
        'goal = excluded.goal, ' +
        'functional_requirements = excluded.functional_requirements, ' +
        'constraints = excluded.constraints, ' +
        'acceptance_criteria = excluded.acceptance_criteria, ' +
        'open_questions = excluded.open_questions, ' +
        "status = 'draft', " +
        "source = 'model', " +
        'prompt_id = excluded.prompt_id, ' +
        'prompt_version = excluded.prompt_version, ' +
        'model = excluded.model, ' +
        'confirmed_at = NULL, ' +
        'version = project_requirements.version + 1, ' +
        'updated_at = ' + NOW,
    )
    .run(
      projectId,
      goal,
      JSON.stringify(fields.functionalRequirements),
      JSON.stringify(fields.constraints),
      JSON.stringify(fields.acceptanceCriteria),
      JSON.stringify(fields.openQuestions),
      meta.promptId,
      meta.promptVersion,
      meta.model,
    );
  return getRequirement(projectId)!;
}

export function saveManualRequirement(projectId: number, goal: string, fields: RequirementFields): Requirement {
  getDb()
    .prepare(
      'INSERT INTO project_requirements ' +
        '(project_id, goal, functional_requirements, constraints, acceptance_criteria, open_questions, status, source, confirmed_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, 'draft', 'manual', NULL) " +
        'ON CONFLICT(project_id) DO UPDATE SET ' +
        'goal = excluded.goal, ' +
        'functional_requirements = excluded.functional_requirements, ' +
        'constraints = excluded.constraints, ' +
        'acceptance_criteria = excluded.acceptance_criteria, ' +
        'open_questions = excluded.open_questions, ' +
        "status = 'draft', " +
        "source = 'manual', " +
        'confirmed_at = NULL, ' +
        'version = project_requirements.version + 1, ' +
        'updated_at = ' + NOW,
    )
    .run(
      projectId,
      goal,
      JSON.stringify(fields.functionalRequirements),
      JSON.stringify(fields.constraints),
      JSON.stringify(fields.acceptanceCriteria),
      JSON.stringify(fields.openQuestions),
    );
  return getRequirement(projectId)!;
}

export function confirmRequirement(projectId: number): Requirement | null {
  if (!getRequirement(projectId)) return null;
  getDb()
    .prepare(
      "UPDATE project_requirements SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, " +
        NOW +
        '), updated_at = ' +
        NOW +
        ' WHERE project_id = ?',
    )
    .run(projectId);
  return getRequirement(projectId);
}
