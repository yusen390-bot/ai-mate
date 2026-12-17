/**
 * 文件说明：核心 Executor：按依赖执行任务，统一调度工具、代码 Agent、审批、重试、取消、Git 和最终交付。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { Task } from '../../../shared/types.ts';
import { config } from '../config.ts';
import {
  addArtifact,
  finishRun,
  getProject,
  listRuns,
  listTasks,
  recordRunStart,
  setTaskStatus,
  updateProject,
} from '../db.ts';
import { getArchitecture } from '../modules/architecture/index.ts';
import { getRequirement } from '../modules/requirement/index.ts';
import { getOrCreateWorkspace } from '../modules/workspace/workspaceManager.ts';
import { checkpointPendingUserChanges, commitWorkspaceChanges } from '../modules/git/gitService.ts';
import { generateProjectDelivery } from '../modules/delivery/deliveryService.ts';
import { resolveTool, tools, type ToolResult } from './tools.ts';
import { verifyOutput } from './verifier.ts';

const running = new Set<number>();
const controllers = new Map<number, AbortController>();

export function isProjectRunning(projectId: number): boolean {
  return running.has(projectId);
}

/** 取消正在执行的代码 Agent / 固定命令。状态收尾仍由执行器统一完成。 */
export function cancelProjectExecution(projectId: number): boolean {
  const controller = controllers.get(projectId);
  if (!controller) return false;
  controller.abort();
  return true;
}

export type RunOutcome = { ok: boolean; message: string };

/**
 * 执行器：按依赖顺序执行任务，失败有限重试，遇到需审批任务则暂停。
 * 模型不参与状态控制——状态只由本文件的程序逻辑和验证器修改。
 * V1.3 的 code/test 任务额外接入 Workspace、代码 Agent 与真实 Verification，旧任务行为不变。
 */
// 项目级调度循环：每轮重新读取数据库状态，任务顺序与审批状态以数据库为准。
export async function runProject(projectId: number): Promise<RunOutcome> {
  if (running.has(projectId)) return { ok: false, message: '项目正在执行中' };
  running.add(projectId);
  const controller = new AbortController();
  controllers.set(projectId, controller);

  try {
    for (;;) {
      const project = getProject(projectId);
      if (!project) return { ok: false, message: '项目不存在' };
      if (controller.signal.aborted) return { ok: true, message: '项目执行已取消' };
      if (project.status !== 'running') {
        return { ok: true, message: `项目状态为 ${project.status}，停止执行` };
      }

      const tasks = listTasks(projectId);
      const byId = new Map(tasks.map((task) => [task.id, task]));

      // 1) 找可执行任务：pending 且所有依赖已 succeeded
      const runnable = tasks.filter(
        (t) => t.status === 'pending' && t.dependencies.every((depId) => byId.get(depId)?.status === 'succeeded'),
      );

      // 2) 只有"即将执行"的任务需要审批时才暂停（不能被后面还没轮到的审批任务提前拦住）
      const needApproval = runnable.find((t) => t.requiresApproval && !t.approved);
      if (needApproval) {
        setTaskStatus(needApproval.id, 'needs_review');
        updateProject(projectId, { status: 'awaiting_confirmation' });
        return { ok: true, message: `任务「${needApproval.title}」需要人工批准，已暂停` };
      }

      if (runnable.length === 0) {
        if (tasks.length > 0 && tasks.every((t) => t.status === 'succeeded')) {
          // 所有任务成功后再生成交付文档，完成前不提前把项目标记为 done。
          if (config.final.deliveryAutoGenerate) {
            try {
              await generateProjectDelivery(projectId, { statusOverride: 'done' });
            } catch (error) {
              console.error('[delivery-generation-failed]', error);
            }
          }
          updateProject(projectId, { status: 'done' });
          return { ok: true, message: '全部任务已完成' };
        }
        if (controller.signal.aborted) return { ok: true, message: '项目执行已取消' };
        updateProject(projectId, { status: 'failed' });
        return { ok: true, message: '没有可执行的任务（依赖未满足或任务失败）' };
      }

      await executeTask(projectId, runnable[0], byId, controller.signal);
    }
  } finally {
    running.delete(projectId);
    if (controllers.get(projectId) === controller) controllers.delete(projectId);
  }
}

function saveToolArtifacts(projectId: number, taskId: number, result: ToolResult): void {
  const outputs = result.artifacts?.length
    ? result.artifacts
    : result.artifact
      ? [result.artifact]
      : [];
  for (const artifact of outputs) {
    addArtifact({
      taskId,
      projectId,
      type: artifact.type,
      name: artifact.name,
      content: artifact.content,
    });
  }
}

// 单任务执行：Executor 独占状态控制权；工具返回真实结果，Verification 决定是否成功。
async function executeTask(
  projectId: number,
  task: Task,
  byId: Map<number, Task>,
  signal: AbortSignal,
): Promise<void> {
  const attempt = task.attempts + 1;
  setTaskStatus(task.id, 'running', { attempts: attempt });

  const runId = recordRunStart(task.id, attempt, JSON.stringify({ title: task.title, tool: task.tool }));

  const dependencyOutputs = task.dependencies.map((depId) => {
    const dep = byId.get(depId);
    if (!dep) return { title: `#${depId}`, output: '' };
    const succeeded = listRuns(dep.id).filter((run) => run.status === 'succeeded');
    const last = succeeded[succeeded.length - 1];
    return { title: dep.title, output: last?.output ?? '' };
  });

  const toolName = resolveTool(task);
  const project = getProject(projectId);
  const managedCodeTool = toolName === 'code' || toolName === 'test';
  let workspace = managedCodeTool ? getOrCreateWorkspace(projectId) : undefined;

  try {
    // Agent 开始前先把外部/用户未提交改动单独记录为 user 版本，避免混入 Agent 提交。
    if (workspace && config.final.gitEnabled) {
      await checkpointPendingUserChanges(workspace);
    }
    const result = await tools[toolName]({
      goal: project?.goal ?? '',
      task,
      dependencyOutputs,
      workspace,
      runId,
      attempt,
      signal,
      requirement: managedCodeTool ? getRequirement(projectId) : null,
      architecture: managedCodeTool ? getArchitecture(projectId) : null,
    });

    saveToolArtifacts(projectId, task.id, result);

    if (workspace && config.final.gitEnabled) {
      try {
        await commitWorkspaceChanges(workspace, {
          taskId: task.id,
          runId,
          actor: 'agent',
          message: 'agent: task #' + task.id + ' ' + task.title + ' (' + (result.status ?? 'done') + ')',
        });
      } catch (error) {
        console.error('[agent-git-commit-failed]', error);
      }
    }

    if (managedCodeTool && result.status) {
      if (result.status === 'cancelled' || signal.aborted) {
        finishRun(runId, 'cancelled', result.output, result.error ?? '用户取消执行');
        setTaskStatus(task.id, 'cancelled', { lastError: result.error ?? '用户取消执行' });
        return;
      }

      if (result.status === 'needs_review') {
        finishRun(runId, 'needs_review', result.output, result.error ?? null);
        setTaskStatus(task.id, 'needs_review', { lastError: result.error ?? null });
        if (getProject(projectId)?.status === 'running') {
          updateProject(projectId, { status: 'awaiting_confirmation' });
        }
        return;
      }

      // 只有 Verification 明确通过才允许进入 succeeded，绝不采信模型自评。
      if (result.status === 'succeeded' && result.verification?.ok === true) {
        finishRun(runId, 'succeeded', result.output, null);
        setTaskStatus(task.id, 'succeeded', { lastError: null });
        return;
      }

      const issues = result.verification?.issues?.length ? result.verification.issues.join('；') : '';
      const error = result.error || issues || result.output || '代码任务未通过验证';
      finishRun(runId, 'failed', result.output, error);
      if (result.noRetry) setTaskStatus(task.id, 'failed', { lastError: error });
      else retryOrFail(task, error);
      return;
    }

    const verdict = verifyOutput(toolName, result.output, task);
    if (verdict.ok) {
      finishRun(runId, 'succeeded', result.output, null);
      setTaskStatus(task.id, 'succeeded', { lastError: null });
      return;
    }

    const error = verdict.issues.join('；');
    finishRun(runId, 'failed', result.output, error);
    retryOrFail(task, error);
  } catch (error) {
    if (signal.aborted) {
      finishRun(runId, 'cancelled', null, '用户取消执行');
      setTaskStatus(task.id, 'cancelled', { lastError: '用户取消执行' });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    finishRun(runId, 'failed', null, message);
    retryOrFail(task, message);
  }
}

function retryOrFail(task: Task, error: string): void {
  const attempt = task.attempts + 1;
  if (attempt < task.maxAttempts) {
    setTaskStatus(task.id, 'pending', { lastError: error });
  } else {
    setTaskStatus(task.id, 'failed', { lastError: error });
  }
}
