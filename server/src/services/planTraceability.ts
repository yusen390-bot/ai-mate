/**
 * 文件说明：计划追溯服务：序列化需求/架构上下文、校验引用、判断过期并计算覆盖度。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type {
  Architecture,
  ArchitectureStatus,
  PlanCoverage,
  PlanContextStatus,
  PlanDraft,
  PlanTaskDraft,
  Requirement,
  RequirementStatus,
} from '../../../shared/types.ts';
import { AppError } from '../middleware/error.ts';

export type RequirementContextData = {
  id: number;
  status: RequirementStatus;
  version: number;
  goal: string;
  functionalRequirements: string[];
  constraints: string[];
  acceptanceCriteria: string[];
  openQuestions: string[];
};

export type ArchitectureContextData = {
  id: number;
  status: ArchitectureStatus;
  version: number;
  requirementId: number | null;
  summary: string;
  techStack: string[];
  modules: Architecture['modules'];
  dataModel: Architecture['dataModel'];
  api: Architecture['api'];
  risks: string[];
};

export type PlanTraceContext = {
  requirement: RequirementContextData;
  architecture: ArchitectureContextData;
};

export type StoredPlanContext = {
  requirementId: number | null;
  requirementVersion: number | null;
  architectureId: number | null;
  architectureVersion: number | null;
};

export type PlanContextAssessment = {
  status: PlanContextStatus;
  issues: string[];
};

type CoverageTask = Pick<
  PlanTaskDraft,
  'requirementRefs' | 'acceptanceCriteriaRefs' | 'architectureModules'
>;

export function serializeRequirementContext(requirement: RequirementContextData): string {
  return JSON.stringify(
    {
      id: requirement.id,
      status: requirement.status,
      version: requirement.version,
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

export function serializeArchitectureContext(architecture: ArchitectureContextData): string {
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

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function parseRequirementSnapshot(raw: string | null): RequirementContextData | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<RequirementContextData>;
    if (
      typeof data.id !== 'number' ||
      typeof data.version !== 'number' ||
      !isStringArray(data.functionalRequirements) ||
      !isStringArray(data.acceptanceCriteria)
    ) {
      return null;
    }
    return {
      id: data.id,
      status: data.status === 'draft' ? 'draft' : 'confirmed',
      version: data.version,
      goal: typeof data.goal === 'string' ? data.goal : '',
      functionalRequirements: data.functionalRequirements,
      constraints: isStringArray(data.constraints) ? data.constraints : [],
      acceptanceCriteria: data.acceptanceCriteria,
      openQuestions: isStringArray(data.openQuestions) ? data.openQuestions : [],
    };
  } catch {
    return null;
  }
}

export function parseArchitectureSnapshot(raw: string | null): ArchitectureContextData | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<ArchitectureContextData>;
    if (typeof data.id !== 'number' || typeof data.version !== 'number' || !Array.isArray(data.modules)) {
      return null;
    }
    const modules = data.modules.filter(
      (module): module is Architecture['modules'][number] =>
        Boolean(module) && typeof module.name === 'string' && typeof module.responsibility === 'string',
    );
    return {
      id: data.id,
      status: data.status === 'draft' ? 'draft' : 'confirmed',
      version: data.version,
      requirementId: typeof data.requirementId === 'number' ? data.requirementId : null,
      summary: typeof data.summary === 'string' ? data.summary : '',
      techStack: isStringArray(data.techStack) ? data.techStack : [],
      modules,
      dataModel: Array.isArray(data.dataModel) ? data.dataModel : [],
      api: Array.isArray(data.api) ? data.api : [],
      risks: isStringArray(data.risks) ? data.risks : [],
    };
  } catch {
    return null;
  }
}

function assertNoDuplicateRefs(
  taskRef: string,
  field: string,
  refs: string[],
): void {
  if (new Set(refs).size !== refs.length) {
    throw new AppError('PLAN_TRACEABILITY_INVALID', '任务 ' + taskRef + ' 的 ' + field + ' 存在重复引用', 422, {
      taskRef,
      field,
    });
  }
}

function assertRefsExist(
  taskRef: string,
  field: string,
  refs: string[],
  allowed: Set<string>,
): void {
  assertNoDuplicateRefs(taskRef, field, refs);
  for (const ref of refs) {
    if (!allowed.has(ref)) {
      throw new AppError('PLAN_TRACEABILITY_INVALID', '任务 ' + taskRef + ' 引用了不存在的 ' + field + '：' + ref, 422, {
        taskRef,
        field,
        ref,
      });
    }
  }
}

/** 校验任务级追溯引用；没有上下文时只允许空引用（兼容旧计划） */
export function validatePlanTraceability(plan: PlanDraft, context: PlanTraceContext | null): void {
  const functionalRefs = context
    ? new Set(context.requirement.functionalRequirements.map((_, index) => 'F' + (index + 1)))
    : new Set<string>();
  const acceptanceRefs = context
    ? new Set(context.requirement.acceptanceCriteria.map((_, index) => 'A' + (index + 1)))
    : new Set<string>();
  const moduleNames = context
    ? new Set(context.architecture.modules.map((module) => module.name))
    : new Set<string>();

  for (const task of plan.tasks) {
    const requirementRefs = task.requirementRefs ?? [];
    const acceptanceCriteriaRefs = task.acceptanceCriteriaRefs ?? [];
    const architectureModules = task.architectureModules ?? [];

    if (!context) {
      if (requirementRefs.length > 0 || acceptanceCriteriaRefs.length > 0 || architectureModules.length > 0) {
        throw new AppError(
          'PLAN_TRACEABILITY_INVALID',
          '任务 ' + task.ref + ' 包含追溯引用，但计划没有已确认的需求和架构上下文',
          422,
          { taskRef: task.ref },
        );
      }
      continue;
    }

    assertRefsExist(task.ref, 'requirementRefs', requirementRefs, functionalRefs);
    assertRefsExist(task.ref, 'acceptanceCriteriaRefs', acceptanceCriteriaRefs, acceptanceRefs);
    assertRefsExist(task.ref, 'architectureModules', architectureModules, moduleNames);
  }
}

export function computePlanCoverage(
  tasks: CoverageTask[],
  requirement: RequirementContextData,
  architecture: ArchitectureContextData,
): PlanCoverage {
  const coveredFunctional = new Set<string>();
  const coveredAcceptance = new Set<string>();
  const coveredModules = new Set<string>();

  for (const task of tasks) {
    for (const ref of task.requirementRefs ?? []) coveredFunctional.add(ref);
    for (const ref of task.acceptanceCriteriaRefs ?? []) coveredAcceptance.add(ref);
    for (const moduleName of task.architectureModules ?? []) coveredModules.add(moduleName);
  }

  const functionalItems = requirement.functionalRequirements.map((text, index) => ({
    ref: 'F' + (index + 1),
    text,
  }));
  const acceptanceItems = requirement.acceptanceCriteria.map((text, index) => ({
    ref: 'A' + (index + 1),
    text,
  }));
  const moduleNames = architecture.modules.map((module) => module.name);

  const missingFunctional = functionalItems.filter((item) => !coveredFunctional.has(item.ref));
  const missingAcceptance = acceptanceItems.filter((item) => !coveredAcceptance.has(item.ref));
  const missingModules = moduleNames.filter((name) => !coveredModules.has(name));

  return {
    requirementId: requirement.id,
    architectureId: architecture.id,
    requirementVersion: requirement.version,
    architectureVersion: architecture.version,
    functionalRequirements: {
      total: functionalItems.length,
      covered: functionalItems.length - missingFunctional.length,
      missing: missingFunctional,
    },
    acceptanceCriteria: {
      total: acceptanceItems.length,
      covered: acceptanceItems.length - missingAcceptance.length,
      missing: missingAcceptance,
    },
    architectureModules: {
      total: moduleNames.length,
      covered: moduleNames.length - missingModules.length,
      missing: missingModules,
    },
    complete: missingFunctional.length === 0 && missingAcceptance.length === 0 && missingModules.length === 0,
  };
}

/** 判断计划版本保存的上下文与当前已确认的 Requirement / Architecture 是否一致 */
export function assessPlanContext(
  currentRequirement: Requirement | null,
  currentArchitecture: Architecture | null,
  stored: StoredPlanContext | null,
): PlanContextAssessment {
  if (!stored || (stored.requirementId === null && stored.architectureId === null)) {
    return { status: 'untracked', issues: [] };
  }

  const issues: string[] = [];
  const hasRequirement = stored.requirementId !== null;
  const hasArchitecture = stored.architectureId !== null;

  if (hasRequirement !== hasArchitecture) {
    issues.push('计划的需求与架构上下文不完整');
  }

  if (hasRequirement) {
    if (!currentRequirement) {
      issues.push('计划引用的需求已不存在');
    } else if (currentRequirement.status !== 'confirmed') {
      issues.push('需求当前不是已确认状态');
    } else if (currentRequirement.id !== stored.requirementId) {
      issues.push('计划引用的需求 ID 已变化');
    } else if (stored.requirementVersion === null) {
      issues.push('计划缺少需求版本信息');
    } else if (currentRequirement.version !== stored.requirementVersion) {
      issues.push(
        '需求版本已从 v' + stored.requirementVersion + ' 变为 v' + currentRequirement.version,
      );
    }
  }

  if (hasArchitecture) {
    if (!currentArchitecture) {
      issues.push('计划引用的架构已不存在');
    } else if (currentArchitecture.status !== 'confirmed') {
      issues.push('架构当前不是已确认状态');
    } else if (currentArchitecture.id !== stored.architectureId) {
      issues.push('计划引用的架构 ID 已变化');
    } else if (stored.architectureVersion === null) {
      issues.push('计划缺少架构版本信息');
    } else if (currentArchitecture.version !== stored.architectureVersion) {
      issues.push(
        '架构版本已从 v' + stored.architectureVersion + ' 变为 v' + currentArchitecture.version,
      );
    }
  }

  if (
    currentArchitecture &&
    currentRequirement &&
    currentArchitecture.requirementId !== null &&
    currentArchitecture.requirementId !== currentRequirement.id
  ) {
    issues.push('架构关联的需求与当前需求不一致');
  }

  return issues.length > 0 ? { status: 'stale', issues } : { status: 'current', issues: [] };
}
