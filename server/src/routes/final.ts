/**
 * 文件说明：最终升级路由：提供预算设置、浏览器验证/截图和最终交付 API。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/error.ts';
import { validate, validateNonEmptyBody } from '../middleware/validate.ts';
import { idParamSchema, projectIdParamSchema } from '../schemas.ts';
import {
  getProjectBudgetSummary,
  getProjectExecutionSettings,
  updateProjectExecutionSettings,
} from '../modules/agent/repository.ts';
import { runBrowserVerification } from '../modules/browser/browserVerifier.ts';
import { browserStepSchema } from '../modules/browser/protocol.ts';
import { getBrowserScreenshot, listBrowserChecks } from '../modules/browser/repository.ts';
import { generateProjectDelivery, getDeliveryReport } from '../modules/delivery/deliveryService.ts';
import { getOrCreateWorkspace } from '../modules/workspace/workspaceManager.ts';
import { getProject } from '../db.ts';

/** 挂载在 /api 下，提供预算设置、浏览器验证和最终交付接口 */
export const finalRouter = Router();

function requireProject(projectId: number) {
  const project = getProject(projectId);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', `项目 ${projectId} 不存在`, 404);
  return project;
}

const localOrigin = z.string().trim().max(200).refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  } catch {
    return false;
  }
}, '浏览器允许来源必须是本机 http/https 地址');

const settingsSchema = z.object({
  trusted: z.boolean().optional(),
  browserVerification: z.boolean().optional(),
  reviewerEnabled: z.boolean().optional(),
  maxModelCalls: z.number().int().min(1).max(200).optional(),
  maxTokens: z.number().int().min(1).max(5_000_000).optional(),
  maxEstimatedCostUsd: z.number().min(0).max(1000).optional(),
  browserAllowedOrigins: z.array(localOrigin).max(20).optional(),
  browserDevPort: z.number().int().min(1024).max(65535).optional(),
});

const browserVerifySchema = z.object({
  baseUrl: z.string().trim().max(500).optional(),
  steps: z.array(browserStepSchema).max(20).default([]),
});

finalRouter.get('/projects/:id/settings', validate(idParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.id);
  requireProject(projectId);
  res.json(getProjectBudgetSummary(projectId));
});

finalRouter.put(
  '/projects/:id/settings',
  validate(idParamSchema, 'params'),
  validateNonEmptyBody(),
  validate(settingsSchema),
  (req, res) => {
    const projectId = Number(req.params.id);
    requireProject(projectId);
    const patch = req.body as z.infer<typeof settingsSchema>;
    const settings = updateProjectExecutionSettings(projectId, patch);
    res.json({ settings, usage: getProjectBudgetSummary(projectId).usage });
  },
);

finalRouter.get('/projects/:id/budget', validate(idParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.id);
  requireProject(projectId);
  res.json(getProjectBudgetSummary(projectId));
});

finalRouter.get('/projects/:id/browser-checks', validate(idParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.id);
  requireProject(projectId);
  res.json({ checks: listBrowserChecks(projectId) });
});

finalRouter.post('/projects/:id/browser/verify', validate(idParamSchema, 'params'), validate(browserVerifySchema), async (req, res) => {
  const projectId = Number(req.params.id);
  requireProject(projectId);
  const body = req.body as z.infer<typeof browserVerifySchema>;
  const workspace = getOrCreateWorkspace(projectId);
  const check = await runBrowserVerification({
    workspace,
    projectId,
    steps: body.steps,
    baseUrl: body.baseUrl,
    autoStart: !body.baseUrl,
  });
  res.json({ check });
});

finalRouter.get('/browser-screenshots/:id', validate(idParamSchema, 'params'), (req, res) => {
  const screenshot = getBrowserScreenshot(Number(req.params.id));
  if (!screenshot) throw new AppError('SCREENSHOT_NOT_FOUND', `浏览器截图 ${req.params.id} 不存在`, 404);
  res.setHeader('Content-Type', screenshot.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.send(screenshot.data);
});

finalRouter.get('/projects/:id/delivery', validate(idParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.id);
  requireProject(projectId);
  res.json({ delivery: getDeliveryReport(projectId) });
});

finalRouter.post('/projects/:id/delivery/generate', validate(idParamSchema, 'params'), async (req, res) => {
  const projectId = Number(req.params.id);
  requireProject(projectId);
  const delivery = await generateProjectDelivery(projectId);
  res.status(201).json({ delivery });
});
