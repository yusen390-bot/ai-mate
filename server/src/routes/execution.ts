/**
 * 文件说明：执行路由：启动/取消执行、查询执行工作台、审批动作与失败重试。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { PROJECT_TRANSITIONS, canTransition } from '../../../shared/types.ts';
import type { GitCommitInfo, GitStatusInfo } from '../../../shared/types.ts';
import {
  approveTask,
  cancelProjectWork,
  getProject,
  getTask,
  listProjectRuns,
  listTasks,
  retryTask,
  updateProject,
} from '../db.ts';
import {
  decideApproval,
  getApprovalRequest,
  getLatestExecutionReport,
  getWorkspaceRecord,
  listAgentSteps,
  listApprovalRequests,
  listCommandRuns,
  listFileChanges,
  listToolCalls,
  listVerificationResults,
} from '../modules/execution/index.ts';
import { getOrCreateWorkspace, listWorkspaceFiles } from '../modules/workspace/workspaceManager.ts';
import { config } from '../config.ts';
import { getProjectBudgetSummary, getProjectExecutionSettings } from '../modules/agent/repository.ts';
import { listBrowserChecks } from '../modules/browser/repository.ts';
import { getDeliveryReport } from '../modules/delivery/deliveryService.ts';
import { getWorkspaceGitStatus, listWorkspaceGitLog } from '../modules/git/gitService.ts';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import { idParamSchema } from '../schemas.ts';
import { cancelProjectExecution, isProjectRunning, runProject } from '../services/executor.ts';

/** 挂载在 /api 下 */
export const executionRouter = Router();

function requireProject(id: number) {
  const project = getProject(id);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', `项目 ${id} 不存在`, 404);
  return project;
}

/** 启动 / 继续执行（异步，立即返回 202） */
executionRouter.post('/projects/:id/run', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const project = requireProject(id);
  if (project.status !== 'running') {
    throw new AppError('INVALID_STATE', `项目状态「${project.status}」不能执行`, 409, { status: project.status });
  }
  if (isProjectRunning(id)) {
    res.json({ started: false, message: '项目正在执行中' });
    return;
  }
  void runProject(id);
  res.status(202).json({ started: true, projectId: id });
});

/** 执行日志：每次尝试的输入/输出/错误 */
executionRouter.get('/projects/:id/runs', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const project = requireProject(id);
  res.json({ project, runs: listProjectRuns(id), executing: isProjectRunning(id) });
});

/** V1.3：代码执行工作台详情（Workspace、Agent 步骤、工具、命令、diff、验证、审批、报告） */
executionRouter.get('/projects/:id/code-execution', validate(idParamSchema, 'params'), async (req, res) => {
  const id = Number(req.params.id);
  const project = requireProject(id);
  let workspace: ({ [key: string]: unknown; files: ReturnType<typeof listWorkspaceFiles> }) | null = null;
  let workspaceObject: ReturnType<typeof getOrCreateWorkspace> | null = null;
  if (getWorkspaceRecord(id)) {
    workspaceObject = getOrCreateWorkspace(id);
    workspace = { ...workspaceObject.record, files: listWorkspaceFiles(workspaceObject) };
  }
  let gitStatus: GitStatusInfo = { initialized: false, branch: null, head: null, clean: true, changedFiles: [] };
  let gitCommits: GitCommitInfo[] = [];
  if (workspaceObject && config.final.gitEnabled) {
    try {
      gitStatus = await getWorkspaceGitStatus(workspaceObject);
      gitCommits = await listWorkspaceGitLog(workspaceObject, 50);
    } catch (error) {
      console.error('[code-execution-git-read-failed]', error);
    }
  }
  const budget = getProjectBudgetSummary(id);
  const tasks = listTasks(id);
  const currentTask = tasks.find((task) => task.status === 'running') ?? tasks.find((task) => task.status === 'needs_review') ?? null;
  res.json({
    projectId: id,
    projectStatus: project.status,
    executing: isProjectRunning(id),
    currentTaskId: currentTask?.id ?? null,
    currentTaskTitle: currentTask?.title ?? null,
    workspace,
    agentSteps: listAgentSteps(id),
    toolCalls: listToolCalls(id),
    commandRuns: listCommandRuns(id),
    fileChanges: listFileChanges(id),
    verifications: listVerificationResults(id),
    approvals: listApprovalRequests(id),
    finalReport: getLatestExecutionReport(id),
    gitStatus,
    gitCommits,
    browserChecks: listBrowserChecks(id),
    budget: budget.usage,
    settings: getProjectExecutionSettings(id),
    delivery: getDeliveryReport(id),
  });
});

/** V1.3：取消当前项目执行；保留工作区文件和已有日志 */
executionRouter.post('/projects/:id/cancel', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const project = requireProject(id);
  if (project.status !== 'running' && project.status !== 'awaiting_confirmation') {
    throw new AppError('INVALID_STATE', `项目状态「${project.status}」不能取消`, 409, { status: project.status });
  }
  const aborted = cancelProjectExecution(id);
  const counts = cancelProjectWork(id);
  const updated = updateProject(id, { status: 'cancelled' });
  res.json({ cancelled: true, aborted, ...counts, project: updated });
});

executionRouter.get('/projects/:id/approvals', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  requireProject(id);
  res.json({ approvals: listApprovalRequests(id) });
});

/** V1.3：批准代码 Agent 提出的具体动作，然后重新进入执行器执行该动作 */
executionRouter.post('/approvals/:id/approve', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const approval = getApprovalRequest(id);
  if (!approval) throw new AppError('APPROVAL_NOT_FOUND', `审批 ${id} 不存在`, 404);
  if (approval.status !== 'pending') {
    throw new AppError('INVALID_STATE', `审批状态「${approval.status}」不是待处理`, 409, { status: approval.status });
  }
  const task = getTask(approval.taskId);
  if (!task) throw new AppError('TASK_NOT_FOUND', `任务 ${approval.taskId} 不存在`, 404);
  if (task.status !== 'needs_review') {
    throw new AppError('INVALID_STATE', `任务状态「${task.status}」不是待审批`, 409, { status: task.status });
  }

  decideApproval(id, 'approved');
  approveTask(task.id);

  const project = getProject(task.projectId);
  if (project && canTransition(PROJECT_TRANSITIONS, project.status, 'running')) {
    updateProject(project.id, { status: 'running' });
  }
  void runProject(task.projectId);

  res.json({ approval: getApprovalRequest(id), task: getTask(task.id), project: getProject(task.projectId) });
});

/** V1.3：拒绝某个动作；保留任务待复核，不删除工作区和历史记录 */
executionRouter.post('/approvals/:id/reject', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const approval = getApprovalRequest(id);
  if (!approval) throw new AppError('APPROVAL_NOT_FOUND', `审批 ${id} 不存在`, 404);
  if (approval.status !== 'pending') {
    throw new AppError('INVALID_STATE', `审批状态「${approval.status}」不是待处理`, 409, { status: approval.status });
  }
  const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : '用户拒绝该动作';
  const updated = decideApproval(id, 'rejected', note);
  res.json({ approval: updated, task: getTask(approval.taskId), project: getProject(getTask(approval.taskId)?.projectId ?? 0) });
});

/** 人工批准暂停的任务 → 回到 pending 并继续执行（保留旧 API） */
executionRouter.post('/tasks/:id/approve', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const task = getTask(id);
  if (!task) throw new AppError('TASK_NOT_FOUND', `任务 ${id} 不存在`, 404);
  if (!task.requiresApproval) throw new AppError('NOT_REQUIRES_APPROVAL', '该任务不需要人工审批', 409);
  if (task.status !== 'needs_review') {
    throw new AppError('INVALID_STATE', `任务状态「${task.status}」不是待审批`, 409, { status: task.status });
  }

  approveTask(id);

  const project = getProject(task.projectId);
  if (project && canTransition(PROJECT_TRANSITIONS, project.status, 'running')) {
    updateProject(project.id, { status: 'running' });
  }
  void runProject(task.projectId);

  res.json({ task: getTask(id), project: getProject(task.projectId) });
});

/** W4：失败任务重试 → 回 pending 并恢复项目执行 */
executionRouter.post('/tasks/:id/retry', validate(idParamSchema, 'params'), (req, res) => {
  const id = Number(req.params.id);
  const task = getTask(id);
  if (!task) throw new AppError('TASK_NOT_FOUND', `任务 ${id} 不存在`, 404);
  if (task.status !== 'failed' && task.status !== 'needs_review' && task.status !== 'cancelled') {
    throw new AppError('INVALID_STATE', `任务状态「${task.status}」不能重试`, 409, { status: task.status });
  }

  retryTask(id);

  const project = getProject(task.projectId);
  if (project && canTransition(PROJECT_TRANSITIONS, project.status, 'running')) {
    updateProject(project.id, { status: 'running' });
  }
  void runProject(task.projectId);

  res.json({ task: getTask(id), project: getProject(task.projectId) });
});
