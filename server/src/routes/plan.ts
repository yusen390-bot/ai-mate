/**
 * 文件说明：计划 HTTP 路由：生成、保存、读取、确认计划并返回追溯覆盖度。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { PROJECT_TRANSITIONS, canTransition } from '../../../shared/types.ts';
import type {
  Architecture,
  PlanCoverage,
  PlanContextStatus,
  PlanDraft,
  PlanGenerationMeta,
  PlanSaveRequest,
  Requirement,
  Task,
} from '../../../shared/types.ts';
import { getLatestPlanContext, getPlan, getProject, savePlan, updateProject } from '../db.ts';
import { getArchitecture } from '../modules/architecture/index.ts';
import { getRequirement } from '../modules/requirement/index.ts';
import { PROMPT_IDS, promptRegistry } from '../modules/prompt/index.ts';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import { planSaveSchema } from '../schemas.ts';
import { generatePlan } from '../services/planner.ts';
import { runProject } from '../services/executor.ts';
import { assertPlanConsistent } from '../services/planRules.ts';
import {
  assessPlanContext,
  computePlanCoverage,
  parseArchitectureSnapshot,
  parseRequirementSnapshot,
  serializeArchitectureContext,
  serializeRequirementContext,
  validatePlanTraceability,
} from '../services/planTraceability.ts';

/** 挂载在 /api/projects/:projectId/plan 下 */
export const planRouter = Router({ mergeParams: true });

// 确认前都允许（重新）生成/保存计划；进入 running 之后必须走重新规划流程
const PLANNABLE: string[] = ['draft', 'planning', 'awaiting_confirmation', 'failed'];

type ConfirmedContext = {
  requirement: Requirement;
  architecture: Architecture;
};

type PlanTraceEvaluation = {
  contextStatus: PlanContextStatus;
  contextIssues: string[];
  coverage: PlanCoverage | null;
};

type PlanSaveTrace = {
  requirementId: number | null;
  requirementVersion: number | null;
  architectureId: number | null;
  architectureVersion: number | null;
  requirementSnapshot: string | null;
  architectureSnapshot: string | null;
  promptId: string | null;
  promptVersion: string | null;
  model: string | null;
  rawOutput: string | null;
  contextStatus: PlanContextStatus;
  contextIssues: string[];
  coverage: PlanCoverage | null;
};

function projectOr404(projectIdRaw: unknown) {
  const projectId = Number(projectIdRaw);
  const project = getProject(projectId);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', '项目 ' + projectId + ' 不存在', 404);
  return project;
}

function getConfirmedContext(projectId: number): ConfirmedContext | null {
  const requirement = getRequirement(projectId);
  const architecture = getArchitecture(projectId);
  if (
    requirement &&
    architecture &&
    requirement.status === 'confirmed' &&
    architecture.status === 'confirmed'
  ) {
    return { requirement, architecture };
  }
  return null;
}

function validateGenerationMeta(meta: PlanGenerationMeta): void {
  if (meta.promptId !== PROMPT_IDS.planGenerate) {
    throw new AppError('PLAN_TRACEABILITY_INVALID', '计划生成的 Prompt ID 不合法', 422, {
      promptId: meta.promptId,
    });
  }
  try {
    promptRegistry.get(meta.promptId, meta.promptVersion);
  } catch {
    throw new AppError('PLAN_TRACEABILITY_INVALID', '计划生成的 Prompt 版本不存在', 422, {
      promptVersion: meta.promptVersion,
    });
  }

  const hasRequirementContext = meta.requirementId !== null || meta.requirementVersion !== null;
  const hasArchitectureContext = meta.architectureId !== null || meta.architectureVersion !== null;

  if (meta.contextUsed) {
    if (
      meta.requirementId === null ||
      meta.requirementVersion === null ||
      meta.architectureId === null ||
      meta.architectureVersion === null
    ) {
      throw new AppError('PLAN_TRACEABILITY_INVALID', '上下文计划缺少需求或架构版本信息', 422);
    }
  } else if (hasRequirementContext || hasArchitectureContext) {
    throw new AppError('PLAN_TRACEABILITY_INVALID', '未使用上下文的计划不能携带需求或架构版本信息', 422);
  }
}

function evaluateStoredPlan(projectId: number, tasks: Task[]): PlanTraceEvaluation {
  const latest = getLatestPlanContext(projectId);
  const currentRequirement = getRequirement(projectId);
  const currentArchitecture = getArchitecture(projectId);
  const assessment = assessPlanContext(currentRequirement, currentArchitecture, latest);

  let coverage: PlanCoverage | null = null;
  if (latest && (latest.requirementId !== null || latest.architectureId !== null)) {
    const requirementSnapshot = parseRequirementSnapshot(latest.requirementSnapshot) ?? currentRequirement;
    const architectureSnapshot = parseArchitectureSnapshot(latest.architectureSnapshot) ?? currentArchitecture;
    if (requirementSnapshot && architectureSnapshot) {
      coverage = computePlanCoverage(tasks, requirementSnapshot, architectureSnapshot);
    }
  }

  return {
    contextStatus: assessment.status,
    contextIssues: assessment.issues,
    coverage,
  };
}

function resolveSaveTrace(
  projectId: number,
  plan: PlanDraft,
  generation?: PlanGenerationMeta,
): PlanSaveTrace {
  if (generation) {
    validateGenerationMeta(generation);

    if (generation.contextUsed) {
      const requirement = getRequirement(projectId);
      const architecture = getArchitecture(projectId);
      const assessment = assessPlanContext(requirement, architecture, generation);

      if (assessment.status === 'stale' || !requirement || !architecture) {
        throw new AppError(
          'PLAN_CONTEXT_STALE',
          '需求或架构在计划生成后已发生变化，请重新生成计划',
          409,
          { issues: assessment.issues },
        );
      }

      validatePlanTraceability(plan, { requirement, architecture });
      return {
        requirementId: requirement.id,
        requirementVersion: requirement.version,
        architectureId: architecture.id,
        architectureVersion: architecture.version,
        requirementSnapshot: serializeRequirementContext(requirement),
        architectureSnapshot: serializeArchitectureContext(architecture),
        promptId: generation.promptId,
        promptVersion: generation.promptVersion,
        model: generation.model,
        rawOutput: generation.rawOutput,
        contextStatus: 'current',
        contextIssues: [],
        coverage: computePlanCoverage(plan.tasks, requirement, architecture),
      };
    }

    validatePlanTraceability(plan, null);
    return {
      requirementId: null,
      requirementVersion: null,
      architectureId: null,
      architectureVersion: null,
      requirementSnapshot: null,
      architectureSnapshot: null,
      promptId: generation.promptId,
      promptVersion: generation.promptVersion,
      model: generation.model,
      rawOutput: generation.rawOutput,
      contextStatus: 'untracked',
      contextIssues: [],
      coverage: null,
    };
  }

  const latest = getLatestPlanContext(projectId);
  const requirement = getRequirement(projectId);
  const architecture = getArchitecture(projectId);
  const assessment = assessPlanContext(requirement, architecture, latest);

  if (assessment.status === 'stale') {
    throw new AppError(
      'PLAN_CONTEXT_STALE',
      '计划使用的需求或架构已过期，请重新生成计划',
      409,
      { issues: assessment.issues },
    );
  }

  if (latest && (latest.requirementId !== null || latest.architectureId !== null)) {
    if (!requirement || !architecture) {
      throw new AppError('PLAN_CONTEXT_STALE', '计划使用的需求或架构已不存在', 409, {
        issues: assessment.issues,
      });
    }
    validatePlanTraceability(plan, { requirement, architecture });
    return {
      requirementId: requirement.id,
      requirementVersion: requirement.version,
      architectureId: architecture.id,
      architectureVersion: architecture.version,
      requirementSnapshot: latest.requirementSnapshot ?? serializeRequirementContext(requirement),
      architectureSnapshot: latest.architectureSnapshot ?? serializeArchitectureContext(architecture),
      promptId: null,
      promptVersion: null,
      model: null,
      rawOutput: null,
      contextStatus: 'current',
      contextIssues: [],
      coverage: computePlanCoverage(plan.tasks, requirement, architecture),
    };
  }

  const hasTraceRefs = plan.tasks.some(
    (task) =>
      (task.requirementRefs?.length ?? 0) > 0 ||
      (task.acceptanceCriteriaRefs?.length ?? 0) > 0 ||
      (task.architectureModules?.length ?? 0) > 0,
  );
  if (
    hasTraceRefs &&
    requirement &&
    architecture &&
    requirement.status === 'confirmed' &&
    architecture.status === 'confirmed'
  ) {
    // 兼容旧客户端：不传 generation 时，按当前已确认上下文补全计划追溯
    validatePlanTraceability(plan, { requirement, architecture });
    return {
      requirementId: requirement.id,
      requirementVersion: requirement.version,
      architectureId: architecture.id,
      architectureVersion: architecture.version,
      requirementSnapshot: serializeRequirementContext(requirement),
      architectureSnapshot: serializeArchitectureContext(architecture),
      promptId: null,
      promptVersion: null,
      model: null,
      rawOutput: null,
      contextStatus: 'current',
      contextIssues: [],
      coverage: computePlanCoverage(plan.tasks, requirement, architecture),
    };
  }

  validatePlanTraceability(plan, null);
  return {
    requirementId: null,
    requirementVersion: null,
    architectureId: null,
    architectureVersion: null,
    requirementSnapshot: null,
    architectureSnapshot: null,
    promptId: null,
    promptVersion: null,
    model: null,
    rawOutput: null,
    contextStatus: 'untracked',
    contextIssues: [],
    coverage: null,
  };
}

/** 生成计划（只预览，不落库） */
planRouter.post('/generate', async (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  if (!PLANNABLE.includes(project.status)) {
    throw new AppError('INVALID_STATE', '项目当前状态「' + project.status + '」不能生成计划', 409, {
      status: project.status,
      allowed: PLANNABLE,
    });
  }

  const context = getConfirmedContext(project.id);
  const result = await generatePlan(project.goal, context ?? undefined);

  // 首次生成时把项目推进到 planning（draft -> planning 合法）
  if (project.status === 'draft') {
    updateProject(project.id, { status: 'planning' });
  }

  const generation: PlanGenerationMeta = {
    promptId: result.promptId,
    promptVersion: result.promptVersion,
    model: result.model,
    rawOutput: result.rawOutput.slice(0, 4000),
    contextUsed: result.contextUsed,
    requirementId: context?.requirement.id ?? null,
    requirementVersion: context?.requirement.version ?? null,
    architectureId: context?.architecture.id ?? null,
    architectureVersion: context?.architecture.version ?? null,
  };

  res.json({
    projectId: project.id,
    plan: result.plan,
    model: result.model,
    rawOutput: result.rawOutput.slice(0, 1000),
    promptId: result.promptId,
    promptVersion: result.promptVersion,
    contextUsed: result.contextUsed,
    generation,
  });
});

/** 保存用户编辑后的计划（写库 + 版本 +1 + 待确认） */
planRouter.put('/', validate(planSaveSchema), (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  if (!PLANNABLE.includes(project.status)) {
    throw new AppError('INVALID_STATE', '项目当前状态「' + project.status + '」不能保存计划', 409, {
      status: project.status,
      allowed: PLANNABLE,
    });
  }

  const body = req.body as PlanSaveRequest;
  const { generation, ...draft } = body;
  const plan = assertPlanConsistent(draft as PlanDraft);
  const trace = resolveSaveTrace(project.id, plan, generation);

  const saved = savePlan(project.id, plan, {
    source: 'manual',
    rawOutput: trace.rawOutput,
    requirementId: trace.requirementId,
    requirementVersion: trace.requirementVersion,
    architectureId: trace.architectureId,
    architectureVersion: trace.architectureVersion,
    requirementSnapshot: trace.requirementSnapshot,
    architectureSnapshot: trace.architectureSnapshot,
    promptId: trace.promptId,
    promptVersion: trace.promptVersion,
    model: trace.model,
  });

  res.json({
    version: saved.version,
    tasks: saved.tasks,
    project: getProject(project.id),
    contextStatus: trace.contextStatus,
    contextIssues: trace.contextIssues,
    coverage: trace.coverage,
  });
});

/** 当前计划 + 历史版本 + 上下文状态与覆盖度 */
planRouter.get('/', (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  const plan = getPlan(project.id);
  const trace = evaluateStoredPlan(project.id, plan.tasks);
  res.json({ projectId: project.id, ...plan, ...trace });
});

/** 确认执行：awaiting_confirmation -> running */
planRouter.post('/confirm', (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);

  if (!canTransition(PROJECT_TRANSITIONS, project.status, 'running')) {
    throw new AppError('INVALID_TRANSITION', '项目状态不能从「' + project.status + '」进入「running」', 409, {
      from: project.status,
      to: 'running',
      allowed: PROJECT_TRANSITIONS[project.status],
    });
  }

  const plan = getPlan(project.id);
  if (plan.tasks.length === 0) {
    throw new AppError('PLAN_EMPTY', '还没有已保存的计划任务，无法确认执行', 409);
  }

  const trace = evaluateStoredPlan(project.id, plan.tasks);
  if (trace.contextStatus === 'stale') {
    throw new AppError(
      'PLAN_CONTEXT_STALE',
      '计划使用的需求或架构已发生变化，请重新生成计划后再确认',
      409,
      { issues: trace.contextIssues },
    );
  }

  const started = updateProject(project.id, { status: 'running' });
  void runProject(project.id);

  res.json({
    project: started,
    version: plan.version,
    note: '已确认，执行引擎已启动',
  });
});
