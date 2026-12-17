/**
 * 文件说明：Git HTTP 路由：提供项目 Git 状态、提交历史、差异和回滚接口。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import { projectIdParamSchema } from '../schemas.ts';
import {
  getWorkspaceGitDiff,
  getWorkspaceGitStatus,
  getWorkspaceHeadCommit,
  listWorkspaceGitLog,
  rollbackWorkspaceToCommit,
} from '../modules/git/gitService.ts';
import { getOrCreateWorkspace } from '../modules/workspace/workspaceManager.ts';
import { getProject } from '../db.ts';

/** 挂载在 /api/projects/:projectId/git 下 */
export const gitRouter = Router({ mergeParams: true });

const limitSchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const diffQuerySchema = z.object({
  from: z.string().trim().max(80).optional(),
  to: z.string().trim().max(80).optional(),
});
const rollbackSchema = z.object({ commitHash: z.string().trim().min(7).max(40) });

function workspaceFor(projectId: number) {
  if (!getProject(projectId)) throw new AppError('PROJECT_NOT_FOUND', `项目 ${projectId} 不存在`, 404);
  return getOrCreateWorkspace(projectId);
}

gitRouter.get('/status', validate(projectIdParamSchema, 'params'), async (req, res) => {
  const workspace = workspaceFor(Number(req.params.projectId));
  res.json({ status: await getWorkspaceGitStatus(workspace), head: await getWorkspaceHeadCommit(workspace) });
});

gitRouter.get('/commits', validate(projectIdParamSchema, 'params'), async (req, res) => {
  const parsed = limitSchema.safeParse(req.query);
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'limit 参数不合法', 400, parsed.error.issues);
  const workspace = workspaceFor(Number(req.params.projectId));
  res.json({ commits: await listWorkspaceGitLog(workspace, parsed.data.limit) });
});

gitRouter.get('/diff', validate(projectIdParamSchema, 'params'), async (req, res) => {
  const parsed = diffQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'diff 查询参数不合法', 400, parsed.error.issues);
  const workspace = workspaceFor(Number(req.params.projectId));
  res.json({ diff: await getWorkspaceGitDiff(workspace, parsed.data) });
});

gitRouter.post('/rollback', validate(projectIdParamSchema, 'params'), validate(rollbackSchema), async (req, res) => {
  const workspace = workspaceFor(Number(req.params.projectId));
  const body = req.body as z.infer<typeof rollbackSchema>;
  const commit = await rollbackWorkspaceToCommit(workspace, body.commitHash);
  res.json({ rolledBack: true, commit, status: await getWorkspaceGitStatus(workspace) });
});
