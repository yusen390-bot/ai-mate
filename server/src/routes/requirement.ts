import { Router } from 'express';
import type { RequirementFields } from '../../../shared/types.ts';
import { getProject } from '../db.ts';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import {
  analyzeRequirement,
  confirmRequirement,
  getRequirement,
  saveGeneratedRequirement,
  saveManualRequirement,
} from '../modules/requirement/index.ts';
import { projectIdParamSchema, requirementFieldsSchema } from '../schemas.ts';

/** 挂载在 /api/projects/:projectId/requirement 下 */
export const requirementRouter = Router({ mergeParams: true });

function projectOr404(projectIdRaw: unknown) {
  const projectId = Number(projectIdRaw);
  const project = getProject(projectId);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', '项目 ' + projectId + ' 不存在', 404);
  return project;
}

requirementRouter.get('/', validate(projectIdParamSchema, 'params'), (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  res.json({ projectId: project.id, requirement: getRequirement(project.id) });
});

requirementRouter.post('/generate', validate(projectIdParamSchema, 'params'), async (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  const analysis = await analyzeRequirement(project.goal);
  const requirement = saveGeneratedRequirement(project.id, project.goal, analysis.fields, {
    promptId: analysis.promptId,
    promptVersion: analysis.promptVersion,
    model: analysis.model,
  });

  res.json({
    projectId: project.id,
    requirement,
    model: analysis.model,
    promptId: analysis.promptId,
    promptVersion: analysis.promptVersion,
    rawOutput: analysis.rawOutput.slice(0, 1000),
  });
});

requirementRouter.put(
  '/',
  validate(projectIdParamSchema, 'params'),
  validate(requirementFieldsSchema),
  (req, res) => {
    const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
    const requirement = saveManualRequirement(project.id, project.goal, req.body as RequirementFields);
    res.json({ projectId: project.id, requirement });
  },
);

requirementRouter.post('/confirm', validate(projectIdParamSchema, 'params'), (req, res) => {
  const project = projectOr404((req.params as Record<string, string | undefined>).projectId);
  const requirement = confirmRequirement(project.id);
  if (!requirement) {
    throw new AppError('REQUIREMENT_NOT_FOUND', '项目还没有需求分析，无法确认', 404);
  }
  res.json({ projectId: project.id, requirement });
});
