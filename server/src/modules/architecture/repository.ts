/**
 * 文件说明：架构设计数据仓库：保存生成/手工架构、版本控制与确认状态。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type {
  Architecture,
  ArchitectureApiEndpoint,
  ArchitectureDataModel,
  ArchitectureFields,
  ArchitectureModule,
  ArchitectureSource,
  ArchitectureStatus,
} from '../../../../shared/types.ts';
import { getDb } from '../../db.ts';

type ArchitectureRow = {
  id: number;
  project_id: number;
  requirement_id: number | null;
  version: number;
  summary: string;
  tech_stack: string;
  modules: string;
  data_model: string;
  api: string;
  risks: string;
  status: string;
  source: string;
  prompt_id: string | null;
  prompt_version: string | null;
  model: string | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
};

export type ArchitectureGenerationMeta = {
  promptId: string;
  promptVersion: string;
  model: string;
};

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function parseArray<T>(raw: string): T[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

function toArchitecture(row: ArchitectureRow): Architecture {
  return {
    id: row.id,
    projectId: row.project_id,
    requirementId: row.requirement_id,
    version: row.version,
    summary: row.summary,
    techStack: parseArray<string>(row.tech_stack),
    modules: parseArray<ArchitectureModule>(row.modules),
    dataModel: parseArray<ArchitectureDataModel>(row.data_model),
    api: parseArray<ArchitectureApiEndpoint>(row.api),
    risks: parseArray<string>(row.risks),
    status: row.status as ArchitectureStatus,
    source: row.source as ArchitectureSource,
    promptId: row.prompt_id,
    promptVersion: row.prompt_version,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    confirmedAt: row.confirmed_at,
  };
}

export function getArchitecture(projectId: number): Architecture | null {
  const row = getDb()
    .prepare('SELECT * FROM project_architectures WHERE project_id = ?')
    .get(projectId) as ArchitectureRow | undefined;
  return row ? toArchitecture(row) : null;
}

function nextVersion(projectId: number): number {
  const row = getDb()
    .prepare('SELECT version FROM project_architectures WHERE project_id = ?')
    .get(projectId) as { version: number } | undefined;
  return Number(row?.version ?? 0) + 1;
}

function serializeFields(fields: ArchitectureFields): [string, string, string, string, string, string] {
  return [
    fields.summary,
    JSON.stringify(fields.techStack),
    JSON.stringify(fields.modules),
    JSON.stringify(fields.dataModel),
    JSON.stringify(fields.api),
    JSON.stringify(fields.risks),
  ];
}

export function saveGeneratedArchitecture(
  projectId: number,
  requirementId: number,
  fields: ArchitectureFields,
  meta: ArchitectureGenerationMeta,
): Architecture {
  const version = nextVersion(projectId);
  const values = serializeFields(fields);
  getDb()
    .prepare(
      'INSERT INTO project_architectures ' +
        '(project_id, requirement_id, version, summary, tech_stack, modules, data_model, api, risks, ' +
        'status, source, prompt_id, prompt_version, model, confirmed_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'model', ?, ?, ?, NULL) " +
        'ON CONFLICT(project_id) DO UPDATE SET ' +
        'requirement_id = excluded.requirement_id, ' +
        'version = excluded.version, ' +
        'summary = excluded.summary, ' +
        'tech_stack = excluded.tech_stack, ' +
        'modules = excluded.modules, ' +
        'data_model = excluded.data_model, ' +
        'api = excluded.api, ' +
        'risks = excluded.risks, ' +
        "status = 'draft', " +
        "source = 'model', " +
        'prompt_id = excluded.prompt_id, ' +
        'prompt_version = excluded.prompt_version, ' +
        'model = excluded.model, ' +
        'confirmed_at = NULL, ' +
        'updated_at = ' + NOW,
    )
    .run(
      projectId,
      requirementId,
      version,
      values[0],
      values[1],
      values[2],
      values[3],
      values[4],
      values[5],
      meta.promptId,
      meta.promptVersion,
      meta.model,
    );
  return getArchitecture(projectId)!;
}

export function saveManualArchitecture(
  projectId: number,
  requirementId: number,
  fields: ArchitectureFields,
): Architecture {
  const version = nextVersion(projectId);
  const values = serializeFields(fields);
  getDb()
    .prepare(
      'INSERT INTO project_architectures ' +
        '(project_id, requirement_id, version, summary, tech_stack, modules, data_model, api, risks, status, source, confirmed_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'manual', NULL) " +
        'ON CONFLICT(project_id) DO UPDATE SET ' +
        'requirement_id = excluded.requirement_id, ' +
        'version = excluded.version, ' +
        'summary = excluded.summary, ' +
        'tech_stack = excluded.tech_stack, ' +
        'modules = excluded.modules, ' +
        'data_model = excluded.data_model, ' +
        'api = excluded.api, ' +
        'risks = excluded.risks, ' +
        "status = 'draft', " +
        "source = 'manual', " +
        'confirmed_at = NULL, ' +
        'updated_at = ' + NOW,
    )
    .run(
      projectId,
      requirementId,
      version,
      values[0],
      values[1],
      values[2],
      values[3],
      values[4],
      values[5],
    );
  return getArchitecture(projectId)!;
}

export function confirmArchitecture(projectId: number): Architecture | null {
  if (!getArchitecture(projectId)) return null;
  getDb()
    .prepare(
      "UPDATE project_architectures SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, " +
        NOW +
        '), updated_at = ' +
        NOW +
        ' WHERE project_id = ?',
    )
    .run(projectId);
  return getArchitecture(projectId);
}
