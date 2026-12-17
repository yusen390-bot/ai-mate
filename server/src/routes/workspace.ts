/**
 * 文件说明：Workspace HTTP 路由：工作区文件查看/编辑/搜索、检查点管理和用户提交记录。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import { projectIdParamSchema } from '../schemas.ts';
import { recordFileChange, listCheckpoints } from '../modules/execution/index.ts';
import { commitWorkspaceChanges } from '../modules/git/gitService.ts';
import {
  createWorkspaceCheckpoint,
  restoreWorkspaceCheckpoint,
} from '../modules/workspace/checkpointManager.ts';
import {
  deleteTextFile,
  editTextFile,
  getOrCreateWorkspace,
  listWorkspaceFiles,
  readTextFile,
  searchWorkspaceFiles,
  writeTextFile,
} from '../modules/workspace/workspaceManager.ts';

/** 挂载在 /api/projects/:projectId/workspace 下 */
export const workspaceRouter = Router({ mergeParams: true });

const checkpointIdSchema = z.object({
  projectId: z.coerce.number().int().positive(),
  checkpointId: z.coerce.number().int().positive(),
});
const pathQuerySchema = z.object({ path: z.string().trim().min(1).max(500) });
const writeBodySchema = z.object({
  path: z.string().trim().min(1).max(500),
  content: z.string().max(2_000_000),
  createOnly: z.boolean().optional(),
});
const editBodySchema = z.object({
  path: z.string().trim().min(1).max(500),
  oldText: z.string().min(1).max(2_000_000),
  newText: z.string().max(2_000_000),
});
const searchBodySchema = z.object({
  query: z.string().trim().min(1).max(200),
  path: z.string().trim().max(500).default('.'),
});
const checkpointBodySchema = z.object({ label: z.string().trim().min(1).max(120).optional() });

function workspaceFor(projectId: number) {
  const current = getOrCreateWorkspace(projectId);
  return { current, files: listWorkspaceFiles(current) };
}

workspaceRouter.get('/', validate(projectIdParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.projectId);
  const { current, files } = workspaceFor(projectId);
  res.json({ workspace: { ...current.record, files }, checkpoints: listCheckpoints(projectId) });
});

workspaceRouter.get('/files', validate(projectIdParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.projectId);
  const { current, files } = workspaceFor(projectId);
  res.json({ projectId, workspaceKey: current.workspaceKey, files });
});

workspaceRouter.get('/file', validate(projectIdParamSchema, 'params'), (req, res) => {
  const parsed = pathQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'path 查询参数不合法', 400, parsed.error.issues);
  const projectId = Number(req.params.projectId);
  const { current } = workspaceFor(projectId);
  const content = readTextFile(current, parsed.data.path);
  res.json({ path: parsed.data.path, content, bytes: Buffer.byteLength(content, 'utf8') });
});

/** 人工通过 API 管理 Workspace 文件；Agent 则必须走受控文件工具和审批策略。 */
workspaceRouter.put('/file', validate(projectIdParamSchema, 'params'), validate(writeBodySchema), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const { current } = workspaceFor(projectId);
  const body = req.body as z.infer<typeof writeBodySchema>;
  const change = writeTextFile(current, body.path, body.content, { createOnly: body.createOnly });
  const changeId = recordFileChange({
    projectId,
    path: change.path,
    changeType: change.changeType,
    beforeContent: change.beforeContent,
    afterContent: change.afterContent,
    diff: change.diff,
  });
  try { await commitWorkspaceChanges(current, { actor: 'user', message: 'user: ' + change.changeType + ' ' + change.path }); } catch (e) { console.error('[workspace-user-git-commit-failed]', e); }
  res.json({ changeId, ...change });
});

workspaceRouter.patch('/file', validate(projectIdParamSchema, 'params'), validate(editBodySchema), async (req, res) => {
  const projectId = Number(req.params.projectId);
  const { current } = workspaceFor(projectId);
  const body = req.body as z.infer<typeof editBodySchema>;
  const change = editTextFile(current, body.path, body.oldText, body.newText);
  const changeId = recordFileChange({
    projectId,
    path: change.path,
    changeType: change.changeType,
    beforeContent: change.beforeContent,
    afterContent: change.afterContent,
    diff: change.diff,
  });
  try { await commitWorkspaceChanges(current, { actor: 'user', message: 'user: ' + change.changeType + ' ' + change.path }); } catch (e) { console.error('[workspace-user-git-commit-failed]', e); }
  res.json({ changeId, ...change });
});

workspaceRouter.delete('/file', validate(projectIdParamSchema, 'params'), async (req, res) => {
  const parsed = pathQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'path 查询参数不合法', 400, parsed.error.issues);
  const projectId = Number(req.params.projectId);
  const { current } = workspaceFor(projectId);
  const change = deleteTextFile(current, parsed.data.path);
  const changeId = recordFileChange({
    projectId,
    path: change.path,
    changeType: change.changeType,
    beforeContent: change.beforeContent,
    afterContent: change.afterContent,
    diff: change.diff,
  });
  try { await commitWorkspaceChanges(current, { actor: 'user', message: 'user: ' + change.changeType + ' ' + change.path }); } catch (e) { console.error('[workspace-user-git-commit-failed]', e); }
  res.json({ changeId, ...change });
});

workspaceRouter.post('/search', validate(projectIdParamSchema, 'params'), validate(searchBodySchema), (req, res) => {
  const projectId = Number(req.params.projectId);
  const { current } = workspaceFor(projectId);
  const body = req.body as z.infer<typeof searchBodySchema>;
  res.json({ matches: searchWorkspaceFiles(current, body.query, body.path) });
});

workspaceRouter.get('/checkpoints', validate(projectIdParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.projectId);
  workspaceFor(projectId);
  res.json({ checkpoints: listCheckpoints(projectId) });
});

workspaceRouter.post('/checkpoints', validate(projectIdParamSchema, 'params'), validate(checkpointBodySchema), (req, res) => {
  const projectId = Number(req.params.projectId);
  const { current } = workspaceFor(projectId);
  const body = req.body as z.infer<typeof checkpointBodySchema>;
  const checkpoint = createWorkspaceCheckpoint(current, { label: body.label ?? 'manual-checkpoint' });
  res.status(201).json({ checkpoint });
});

workspaceRouter.post('/checkpoints/:checkpointId/restore', validate(checkpointIdSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.projectId);
  const checkpointId = Number(req.params.checkpointId);
  const { current } = workspaceFor(projectId);
  const result = restoreWorkspaceCheckpoint(current, checkpointId);
  res.json({ restored: true, checkpointId, ...result });
});
