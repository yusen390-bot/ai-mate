/**
 * 文件说明：GitHub 相似项目路由：搜索仓库并下载 zip 到受限目录。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { z } from 'zod';
import { getProject } from '../db.ts';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import { idParamSchema } from '../schemas.ts';
import { downloadRepoZip, getSimilarRepos } from '../services/github.ts';

/** 挂载在 /api 下 */
export const githubRouter = Router();

/** 按项目目标搜索 GitHub 相似开源项目（只返回候选，不写库） */
githubRouter.get('/projects/:id/github-similar', validate(idParamSchema, 'params'), async (req, res) => {
  const id = Number(req.params.id);
  const project = getProject(id);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', `项目 ${id} 不存在`, 404);

  const { queries, results } = await getSimilarRepos(project.goal, 6);
  res.json({ projectId: id, goal: project.goal, queries, results });
});

const downloadSchema = z.object({
  fullName: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'fullName 格式应为 owner/repo'),
  branch: z.string().min(1).max(100).optional(),
});

/** 下载仓库 zip 到 server/downloads/ */
githubRouter.post('/github/download', validate(downloadSchema), async (req, res) => {
  const { fullName, branch } = req.body as { fullName: string; branch?: string };
  const result = await downloadRepoZip(fullName, branch ?? 'main');
  res.json(result);
});