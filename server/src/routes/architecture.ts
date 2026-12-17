/**
 * 文件说明：Architecture HTTP 路由：提供架构生成、查询、手工保存和确认接口。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import type { ArchitectureFields, Requirement } from '../../../shared/types.ts';
import { getProject } from '../db.ts';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import {
  analyzeArchitecture,
  confirmArchitecture,
  getArchitecture,
  saveGeneratedArchitecture,
  saveManualArchitecture,
} from '../modules/architecture/index.ts';
import { getRequirement } from '../modules/requirement/index.ts';
import { architectureFieldsSchema, projectIdParamSchema } from '../schemas.ts';

/** 挂载在 /api/projects/:projectId/architecture 下 */
export const architectureRouter = Router({ mergeParams: true });

function projectOr404(projectIdRaw: unknown) {
  const projectId = Number(projectIdRaw);
  const project = getProject(projectId);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', '项目 ' + projectId + ' 不存在', 404);
  return project;
}

function confirmedRequirementOr409(projectId: number): Requirement {
  const requirement = getRequirement(projectId);
  if (!requirement || requirement.status !== 'confirmed') {
    throw new AppError('REQUIREMENT_NOT_CONFIRMED', '生成架构前需要先确认需求', 409, {
      requirementStatus: requirement?.status ?? null,
    });
  }
  return requirement;
}

architectureRouter.get('/', validate(projectIdParamSchema, 'params'), (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  const requirement = getRequirement(project.id);
  res.json({
    projectId: project.id,
    architecture: getArchitecture(project.id),
    requirementStatus: requirement?.status ?? null,
    canGenerate: requirement?.status === 'confirmed',
  });
});

architectureRouter.post('/generate', validate(projectIdParamSchema, 'params'), async (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  const requirement = confirmedRequirementOr409(project.id);
  const analysis = await analyzeArchitecture(project.goal, requirement);
  const architecture = saveGeneratedArchitecture(project.id, requirement.id, analysis.fields, {
    promptId: analysis.promptId,
    promptVersion: analysis.promptVersion,
    model: analysis.model,
  });

  res.json({
    projectId: project.id,
    architecture,
    model: analysis.model,
    promptId: analysis.promptId,
    promptVersion: analysis.promptVersion,
    rawOutput: analysis.rawOutput.slice(0, 1000),
  });
});

architectureRouter.put(
  '/',
  validate(projectIdParamSchema, 'params'),
  validate(architectureFieldsSchema),
  (req, res) => {
    const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
    const requirement = confirmedRequirementOr409(project.id);
    const architecture = saveManualArchitecture(project.id, requirement.id, req.body as ArchitectureFields);
    res.json({ projectId: project.id, architecture });
  },
);

architectureRouter.post('/confirm', validate(projectIdParamSchema, 'params'), (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  const architecture = confirmArchitecture(project.id);
  if (!architecture) {
    throw new AppError('ARCHITECTURE_NOT_FOUND', '项目还没有架构设计，无法确认', 404);
  }
  res.json({ projectId: project.id, architecture });
});
