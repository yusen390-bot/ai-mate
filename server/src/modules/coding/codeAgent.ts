/**
 * 文件说明：单 Agent 代码执行核心：按模型 JSON 动作循环，调用受控工具/命令、验证、修复、审批和预算控制。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { AgentRole, Architecture, ApprovalInfo, BrowserCheckInfo, Requirement, Task } from '../../../../shared/types.ts';
import { config } from '../../config.ts';
import { chatCompletion } from '../../model.ts';
import type { ChatMessage } from '../../model.ts';
import { PROMPT_IDS, renderPromptForCall } from '../prompt/index.ts';
import { assertBudgetAvailable, BudgetExceededError, recordBudgetedCall } from '../agent/budget.ts';
import { inferAgentRole } from '../agent/roles.ts';
import { runBrowserVerification } from '../browser/browserVerifier.ts';
import { BrowserError } from '../browser/errors.ts';
import {
  createAgentStep,
  createApprovalRequest,
  createToolCall,
  finishAgentStep,
  finishToolCall,
  getApprovedPendingApproval,
  listFileChanges,
  markApprovalExecuted,
  recordFileChange,
} from '../execution/repository.ts';
import { createWorkspaceCheckpoint } from '../workspace/checkpointManager.ts';
import { executeFileTool, type FileToolName } from '../workspace/fileTools.ts';
import { COMMAND_POLICIES, runAllowedCommand, type CommandResult } from '../workspace/commandRunner.ts';
import { listWorkspaceFiles, WorkspaceError, type Workspace } from '../workspace/workspaceManager.ts';
import { verifyCodeTask, type CodeVerificationResult } from './verification.ts';
import {
  actionToArgs,
  agentActionSchema,
  describeAction,
  parseAgentAction,
  type AgentAction,
} from './protocol.ts';

export type CodeAgentModelCallInput = {
  mode: 'agent' | 'error-recovery' | 'summary';
  promptId: string;
  promptVersion: string;
  messages: ChatMessage[];
  signal?: AbortSignal;
};

export type CodeAgentModelCall = (input: CodeAgentModelCallInput) => Promise<{ content: string; model: string; usage?: unknown }>;

export type CodeAgentInput = {
  goal: string;
  task: Task;
  workspace: Workspace;
  runId: number;
  attempt?: number;
  role?: AgentRole;
  requirement?: Requirement | null;
  architecture?: Architecture | null;
  signal?: AbortSignal;
  modelCall?: CodeAgentModelCall;
  maxIterations?: number;
  maxRepairAttempts?: number;
  timeoutMs?: number;
};

export type CodeAgentResult = {
  status: 'succeeded' | 'failed' | 'needs_review' | 'cancelled';
  output: string;
  artifacts: { type: string; name: string; content: string }[];
  verification?: CodeVerificationResult;
  changedFiles: string[];
  approval?: ApprovalInfo;
  browser?: BrowserCheckInfo;
  error?: string;
  noRetry?: boolean;
};

type ActionResult = {
  status: 'ok' | 'failed' | 'needs_review' | 'cancelled';
  observation: string;
  command?: CommandResult;
  browser?: BrowserCheckInfo;
  approval?: ApprovalInfo;
  changedFiles?: string[];
  error?: string;
  noRetry?: boolean;
};

type ExecuteContext = {
  projectId: number;
  task: Task;
  workspace: Workspace;
  runId: number;
  signal?: AbortSignal;
  checkpointId: number;
  approvedApprovalId?: number;
  role: AgentRole;
  changedFiles: Set<string>;
};

const PROTECTED_FILES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'dockerfile',
  'docker-compose.yml',
  'tsconfig.json',
  '.env.example',
]);

function isProtectedPath(relativePath: string): boolean {
  const lower = relativePath.replaceAll('\\', '/').toLowerCase();
  const base = lower.split('/').pop() ?? '';
  if (PROTECTED_FILES.has(base)) return true;
  if (base.startsWith('tsconfig.') || base.startsWith('vite.config.')) return true;
  if (lower.startsWith('.github/') || lower.startsWith('.vscode/')) return true;
  if (lower.includes('/migrations/') || lower.startsWith('migrations/') || lower.startsWith('server/migrations/')) return true;
  return false;
}

function actionTouchesFiles(action: AgentAction): boolean {
  return (
    action.action === 'create_file' ||
    action.action === 'write_file' ||
    action.action === 'edit_file' ||
    action.action === 'delete_file'
  );
}

function needsApproval(task: Task, action: AgentAction): boolean {
  if (action.action === 'delete_file') return true;
  if (actionTouchesFiles(action) && task.requiresApproval && !task.approved) return true;
  if (actionTouchesFiles(action) && 'path' in action && isProtectedPath(action.path)) return true;
  if (action.action === 'run_command' && COMMAND_POLICIES[action.commandId].requiresApproval) return true;
  if (action.action === 'run_command' && task.requiresApproval && !task.approved) return true;
  return false;
}

function approvalSummary(action: AgentAction): string {
  if (action.action === 'delete_file') return '删除文件 ' + action.path;
  if (action.action === 'run_command') return '执行命令 ' + action.commandId + '（需要人工审批）';
  if (actionTouchesFiles(action)) return '修改重要文件 ' + ('path' in action ? action.path : describeAction(action));
  return describeAction(action);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '\n...[已截断]';
}

function formatFileObservation(result: ReturnType<typeof executeFileTool>): string {
  const value = result.result as Record<string, unknown>;
  if (result.tool === 'read_file' && typeof value.content === 'string') {
    return JSON.stringify({ path: value.path, bytes: value.bytes, content: truncate(value.content, 8000) });
  }
  return truncate(JSON.stringify(result.result), 6000);
}

function formatCommandObservation(command: CommandResult): string {
  return JSON.stringify(
    {
      commandId: command.commandId,
      command: command.command,
      status: command.status,
      exitCode: command.exitCode,
      timedOut: command.timedOut,
      truncated: command.truncated,
      durationMs: command.durationMs,
      stdout: truncate(command.stdout, 5000),
      stderr: truncate(command.stderr, 5000),
    },
    null,
    2,
  );
}

function verificationError(result: CodeVerificationResult): string {
  const failedChecks = result.checks.filter((check) => !check.passed).map((check) => check.name + ': ' + check.message);
  const failedCommands = result.commands
    .filter((command) => command.status !== 'succeeded' || command.exitCode !== 0)
    .map((command) => command.command + ' (exit=' + (command.exitCode ?? 'null') + ')\n' + truncate(command.stderr || command.stdout, 4000));
  return truncate([result.summary, ...failedChecks, ...failedCommands].join('\n'), 15000);
}

function resolveRequirementRef(requirement: Requirement | null | undefined, ref: string): string | null {
  const match = /^F([1-9]\d*)$/.exec(ref);
  if (!match) return null;
  return requirement?.functionalRequirements[Number(match[1]) - 1] ?? null;
}

function resolveAcceptanceRef(requirement: Requirement | null | undefined, ref: string): string | null {
  const match = /^A([1-9]\d*)$/.exec(ref);
  if (!match) return null;
  return requirement?.acceptanceCriteria[Number(match[1]) - 1] ?? null;
}

function buildContextJson(input: CodeAgentInput): string {
  const task = input.task;
  const requirement = input.requirement
    ? {
        id: input.requirement.id,
        version: input.requirement.version,
        status: input.requirement.status,
        goal: input.requirement.goal,
        functionalRequirements: input.requirement.functionalRequirements,
        constraints: input.requirement.constraints,
        acceptanceCriteria: input.requirement.acceptanceCriteria,
        openQuestions: input.requirement.openQuestions,
      }
    : null;
  const architecture = input.architecture
    ? {
        id: input.architecture.id,
        version: input.architecture.version,
        status: input.architecture.status,
        summary: input.architecture.summary,
        techStack: input.architecture.techStack,
        modules: input.architecture.modules,
        dataModel: input.architecture.dataModel,
        api: input.architecture.api,
        risks: input.architecture.risks,
      }
    : null;
  return JSON.stringify(
    {
      requirement,
      architecture,
      taskTraceability: {
        requirementRefs: task.requirementRefs.map((ref) => ({ ref, text: resolveRequirementRef(input.requirement, ref) })),
        acceptanceCriteriaRefs: task.acceptanceCriteriaRefs.map((ref) => ({ ref, text: resolveAcceptanceRef(input.requirement, ref) })),
        architectureModules: task.architectureModules.map((name) => ({
          name,
          responsibility: input.architecture?.modules.find((module) => module.name === name)?.responsibility ?? null,
        })),
      },
    },
    null,
    2,
  );
}

function defaultModelCall(): CodeAgentModelCall {
  return async (call) => {
    const result = await chatCompletion(call.messages, { temperature: 0.2, maxTokens: 2500, signal: call.signal });
    return { content: result.content, model: result.model, usage: result.usage };
  };
}

async function executeAction(action: AgentAction, ctx: ExecuteContext): Promise<ActionResult> {
  if (action.action === 'finish') return { status: 'ok', observation: 'Agent 请求结束，交由 Verification 判断。' };

  if (action.action === 'browser_check') {
    const toolCallId = createToolCall({
      projectId: ctx.projectId,
      taskId: ctx.task.id,
      runId: ctx.runId,
      toolName: 'browser_check',
      args: { steps: action.steps },
    });
    try {
      const browser = await runBrowserVerification({
        workspace: ctx.workspace,
        projectId: ctx.projectId,
        taskId: ctx.task.id,
        runId: ctx.runId,
        steps: action.steps,
        autoStart: true,
        signal: ctx.signal,
      });
      const ok = browser.status === 'passed';
      const observation = JSON.stringify({
        checkId: browser.id,
        status: browser.status,
        url: browser.url,
        title: browser.title,
        checks: browser.checks,
        consoleErrors: browser.consoleErrors,
        networkErrors: browser.networkErrors,
        interactions: browser.interactions,
        screenshots: browser.screenshots,
      }, null, 2);
      finishToolCall(
        toolCallId,
        ok ? 'completed' : 'failed',
        { checkId: browser.id, status: browser.status, consoleErrors: browser.consoleErrors, networkErrors: browser.networkErrors },
        ok ? null : truncate(observation, 2000),
      );
      return {
        status: ok ? 'ok' : 'failed',
        observation: truncate(observation, 8000),
        browser,
        error: ok ? undefined : '浏览器验证失败（check #' + browser.id + '）',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      finishToolCall(toolCallId, 'failed', { errorCode: error instanceof BrowserError ? error.code : 'BROWSER_FAILED' }, message);
      const noRetry =
        error instanceof BrowserError &&
        (error.code === 'BROWSER_PROJECT_UNTRUSTED' || error.code === 'BROWSER_RUNTIME_MISSING' || error.code === 'BROWSER_EXECUTABLE_NOT_FOUND');
      return { status: 'failed', observation: '浏览器验证未执行：' + message, error: message, noRetry };
    }
  }
  if (action.action === 'run_command') {
    const policy = COMMAND_POLICIES[action.commandId];
    const toolCallId = createToolCall({
      projectId: ctx.projectId,
      taskId: ctx.task.id,
      runId: ctx.runId,
      toolName: 'run_command',
      args: { commandId: action.commandId },
    });

    if (policy.requiresApproval && !ctx.approvedApprovalId) {
      const approval = createApprovalRequest({
        projectId: ctx.projectId,
        taskId: ctx.task.id,
        runId: ctx.runId,
        toolCallId,
        toolName: 'run_command',
        riskLevel: 'high',
        summary: approvalSummary(action),
        args: { commandId: action.commandId },
        action,
      });
      finishToolCall(toolCallId, 'awaiting_approval', { approvalId: approval.id }, approval.summary);
      return { status: 'needs_review', observation: '等待人工审批：' + approval.summary, approval };
    }

    try {
      const command = await runAllowedCommand({
        commandId: action.commandId,
        workspace: ctx.workspace,
        projectId: ctx.projectId,
        taskId: ctx.task.id,
        runId: ctx.runId,
        signal: ctx.signal,
        approved: !policy.requiresApproval || Boolean(ctx.approvedApprovalId),
      });
      if (ctx.approvedApprovalId) markApprovalExecuted(ctx.approvedApprovalId);
      const ok = command.status === 'succeeded' && command.exitCode === 0;
      finishToolCall(
        toolCallId,
        command.status === 'cancelled' ? 'cancelled' : ok ? 'completed' : 'failed',
        { command: command.command, status: command.status, exitCode: command.exitCode, timedOut: command.timedOut, durationMs: command.durationMs },
        ok ? null : truncate(command.stderr || command.stdout || '命令失败', 2000),
      );
      if (command.status === 'cancelled') {
        return { status: 'cancelled', observation: '命令执行已取消', command, error: '用户取消执行', noRetry: true };
      }
      return {
        status: ok ? 'ok' : 'failed',
        observation: formatCommandObservation(command),
        command,
        error: ok ? undefined : '命令失败（exit=' + (command.exitCode ?? 'null') + '）',
      };
    } catch (error) {
      if (ctx.approvedApprovalId) markApprovalExecuted(ctx.approvedApprovalId);
      const message = error instanceof Error ? error.message : String(error);
      finishToolCall(toolCallId, 'failed', { errorCode: error instanceof WorkspaceError ? error.code : 'COMMAND_FAILED' }, message);
      return {
        status: 'failed',
        observation: '命令未执行：' + message,
        error: message,
        noRetry: error instanceof WorkspaceError && (error.code === 'COMMAND_NOT_ALLOWED' || error.code === 'COMMAND_APPROVAL_REQUIRED'),
      };
    }
  }

  const fileTool = action.action as FileToolName;
  const args = actionToArgs(action);
  const toolCallId = createToolCall({
    projectId: ctx.projectId,
    taskId: ctx.task.id,
    runId: ctx.runId,
    toolName: fileTool,
    args,
  });

  if (needsApproval(ctx.task, action) && !ctx.approvedApprovalId) {
    const approval = createApprovalRequest({
      projectId: ctx.projectId,
      taskId: ctx.task.id,
      runId: ctx.runId,
      toolCallId,
      toolName: fileTool,
      riskLevel: action.action === 'delete_file' ? 'high' : 'medium',
      summary: approvalSummary(action),
      args,
      action,
    });
    finishToolCall(toolCallId, 'awaiting_approval', { approvalId: approval.id }, approval.summary);
    return { status: 'needs_review', observation: '等待人工审批：' + approval.summary, approval };
  }

  try {
    const result = executeFileTool(fileTool, args, ctx.workspace);
    if (ctx.approvedApprovalId) markApprovalExecuted(ctx.approvedApprovalId);
    finishToolCall(toolCallId, 'completed', result.result);
    if (result.change) {
      recordFileChange({
        projectId: ctx.projectId,
        taskId: ctx.task.id,
        runId: ctx.runId,
        toolCallId,
        checkpointId: ctx.checkpointId,
        path: result.change.path,
        changeType: result.change.changeType,
        beforeContent: result.change.beforeContent,
        afterContent: result.change.afterContent,
        diff: result.change.diff,
      });
      ctx.changedFiles.add(result.change.path);
    }
    return { status: 'ok', observation: formatFileObservation(result), changedFiles: result.change ? [result.change.path] : undefined };
  } catch (error) {
    if (ctx.approvedApprovalId) markApprovalExecuted(ctx.approvedApprovalId);
    const message = error instanceof Error ? error.message : String(error);
    finishToolCall(toolCallId, 'failed', { errorCode: error instanceof WorkspaceError ? error.code : 'FILE_TOOL_FAILED' }, message);
    const denied = error instanceof WorkspaceError && (
      error.code === 'WORKSPACE_PATH_ESCAPE' ||
      error.code === 'WORKSPACE_SYMLINK_DENIED' ||
      error.code === 'WORKSPACE_SENSITIVE_PATH'
    );
    return { status: 'failed', observation: '文件工具执行失败：' + message, error: message, noRetry: denied };
  }
}

function buildDiffSummary(projectId: number, runId: number, taskId?: number): string {
  const changes = listFileChanges(projectId, 500).filter((change) => change.runId === runId || (taskId !== undefined && change.taskId === taskId));
  const latest = new Map<string, (typeof changes)[number]>();
  for (const change of changes) {
    if (!latest.has(change.path)) latest.set(change.path, change);
  }
  return [...latest.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((change) => change.diff || ('--- ' + change.path + '\n' + change.changeType))
    .join('\n')
    .slice(0, 30000);
}

function fallbackReport(task: Task, verification: CodeVerificationResult | null, diffSummary: string, error: string | null): string {
  const fence = String.fromCharCode(96).repeat(3);
  const lines = [
    '# 任务执行报告',
    '',
    '- 任务：' + task.title,
    '- 完成标准：' + task.acceptanceCriteria,
    '- 结果：' + (verification?.ok ? 'Verification 通过' : 'Verification 未通过'),
    '',
    '## 验证结果',
    verification ? verification.summary : '尚未执行 Verification',
    '',
  ];
  if (verification) {
    for (const check of verification.checks) lines.push('- [' + (check.passed ? '通过' : '失败') + '] ' + check.name + '：' + check.message);
    for (const command of verification.commands) {
      lines.push('- 命令 ' + command.command + '：exit=' + (command.exitCode ?? 'null') + '，status=' + command.status);
      if (command.stderr.trim()) lines.push('  - stderr：' + truncate(command.stderr, 1000).replace(/\n/g, ' '));
    }
  }
  if (error) lines.push('', '## 错误', error);
  if (diffSummary) lines.push('', '## 修改摘要', fence + 'diff', truncate(diffSummary, 12000), fence);
  return lines.join('\n');
}

async function generateFinalReport(
  input: CodeAgentInput,
  modelCall: CodeAgentModelCall,
  verification: CodeVerificationResult,
  diffSummary: string,
  workspaceFiles: string,
): Promise<string> {
  const taskJson = JSON.stringify({
    id: input.task.id,
    title: input.task.title,
    description: input.task.description,
    acceptanceCriteria: input.task.acceptanceCriteria,
    requirementRefs: input.task.requirementRefs,
    acceptanceCriteriaRefs: input.task.acceptanceCriteriaRefs,
    architectureModules: input.task.architectureModules,
  });
  const verificationJson = JSON.stringify(
    {
      ok: verification.ok,
      summary: verification.summary,
      checks: verification.checks,
      commands: verification.commands.map((command) => ({
        command: command.command,
        status: command.status,
        exitCode: command.exitCode,
        timedOut: command.timedOut,
        stdout: truncate(command.stdout, 3000),
        stderr: truncate(command.stderr, 3000),
      })),
    },
    null,
    2,
  );
  try {
    const prompt = renderPromptForCall(PROMPT_IDS.codingActionValidation, {
      taskJson,
      verificationJson,
      diffSummary: truncate(diffSummary, 12000),
      workspaceFiles,
    });
    const response = await modelCall({
      mode: 'summary',
      promptId: prompt.id,
      promptVersion: prompt.version,
      messages: prompt.messages,
      signal: input.signal,
    });
    if (response.content.trim().length > 0) return response.content;
  } catch {
    /* 摘要模型失败时返回确定性报告，不影响 Verification 结论 */
  }
  return fallbackReport(input.task, verification, diffSummary, null);
}

function failedResult(
  input: CodeAgentInput,
  changedFiles: Set<string>,
  error: string,
  verification: CodeVerificationResult | null = null,
  noRetry = false,
): CodeAgentResult {
  const report = fallbackReport(input.task, verification, buildDiffSummary(input.task.projectId, input.runId, input.task.id), error);
  return {
    status: 'failed',
    output: report,
    artifacts: [{ type: 'execution_report', name: 'task-' + input.task.id + '-execution.md', content: report }],
    verification: verification ?? undefined,
    changedFiles: [...changedFiles],
    error,
    noRetry,
  };
}

// 单 Agent 主循环：检查点 → 模型 JSON 动作 → 权限/审批/工具 → Verification → 有限修复。
export async function runCodeTask(input: CodeAgentInput): Promise<CodeAgentResult> {
  const maxIterations = input.maxIterations ?? config.code.maxIterations;
  const maxRepairAttempts = input.maxRepairAttempts ?? config.code.maxRepairAttempts;
  const timeoutMs = input.timeoutMs ?? config.code.agentTimeoutMs;
  const deadline = Date.now() + timeoutMs;
  const effectiveSignal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(Math.max(1, timeoutMs))])
    : AbortSignal.timeout(Math.max(1, timeoutMs));
  const role: AgentRole = input.role ?? inferAgentRole(input.task);
  const effectiveInput: CodeAgentInput = { ...input, role, signal: effectiveSignal };
  const baseModelCall = input.modelCall ?? defaultModelCall();
  // 所有模型调用统一经过预算检查并记录 Token/估算成本，超限会抛出 BudgetExceededError。
  const modelCall: CodeAgentModelCall = async (call) => {
    assertBudgetAvailable(input.task.projectId);
    const startedAt = Date.now();
    try {
      const response = await baseModelCall(call);
      recordBudgetedCall({
        projectId: input.task.projectId,
        taskId: input.task.id,
        runId: input.runId,
        role,
        model: response.model,
        promptId: call.promptId,
        promptVersion: call.promptVersion,
        messages: call.messages,
        content: response.content,
        usage: response.usage,
        durationMs: Date.now() - startedAt,
        status: 'completed',
      });
      return response;
    } catch (error) {
      if (error instanceof BudgetExceededError) throw error;
      recordBudgetedCall({
        projectId: input.task.projectId,
        taskId: input.task.id,
        runId: input.runId,
        role,
        model: config.model.name,
        promptId: call.promptId,
        promptVersion: call.promptVersion,
        messages: call.messages,
        content: '',
        durationMs: Date.now() - startedAt,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };
  const changedFiles = new Set<string>();
  const history: string[] = [];
  let lastObservation = '';
  let errorLog = '';
  let repairAttempts = 0;

  let checkpointId: number;
  try {
    const checkpoint = createWorkspaceCheckpoint(input.workspace, {
      taskId: input.task.id,
      runId: input.runId,
      label: 'before-task-run-' + input.runId,
    });
    checkpointId = checkpoint.id;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'failed', output: '无法创建 Workspace 检查点：' + message, artifacts: [], changedFiles: [], error: message, noRetry: true };
  }

  const executeCtxBase: Omit<ExecuteContext, 'approvedApprovalId'> = {
    projectId: input.task.projectId,
    task: input.task,
    workspace: input.workspace,
    runId: input.runId,
    signal: effectiveSignal,
    checkpointId,
    role,
    changedFiles,
  };

  // 审批恢复：只执行用户批准的那一个已存储动作，执行后继续进入 Agent 循环。
  const approved = getApprovedPendingApproval(input.task.id);
  if (approved) {
    const parsed = agentActionSchema.safeParse(approved.action);
    if (!parsed.success) {
      markApprovalExecuted(approved.id);
      history.push('已批准动作无法解析，已跳过');
    } else {
      const stepId = createAgentStep({
        projectId: input.task.projectId,
        taskId: input.task.id,
        runId: input.runId,
        role,
        iteration: 0,
        actionType: parsed.data.action,
        action: parsed.data,
        status: 'running',
      });
      const result = await executeAction(parsed.data, { ...executeCtxBase, approvedApprovalId: approved.id });
      finishAgentStep(stepId, result.status, result.observation);
      if (result.status === 'needs_review') {
        return { status: 'needs_review', output: result.observation, artifacts: [], changedFiles: [...changedFiles], approval: result.approval, error: result.error };
      }
      if (result.status === 'cancelled') {
        if (!input.signal?.aborted && effectiveSignal.aborted) {
          return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', null, true);
        }
        return { status: 'cancelled', output: '用户取消执行', artifacts: [], changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
      }
      if (result.status === 'failed' && result.noRetry) {
        return failedResult(input, changedFiles, result.error ?? result.observation, null, true);
      }
      lastObservation = result.observation;
      if (result.command && (result.command.status !== 'succeeded' || result.command.exitCode !== 0)) errorLog = result.observation;
      else if (result.command) errorLog = '';
      history.push('已执行批准动作：' + describeAction(parsed.data) + ' -> ' + truncate(result.observation, 500));
    }
  }

  const taskJson = JSON.stringify({
    id: input.task.id,
    title: input.task.title,
    description: input.task.description,
    acceptanceCriteria: input.task.acceptanceCriteria,
    tool: input.task.tool,
    requiresApproval: input.task.requiresApproval,
    requirementRefs: input.task.requirementRefs,
    acceptanceCriteriaRefs: input.task.acceptanceCriteriaRefs,
    architectureModules: input.task.architectureModules,
  });
  const contextJson = buildContextJson(input);

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    if (input.signal?.aborted) {
      return { status: 'cancelled', output: '用户取消执行', artifacts: [], changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
    }
    if (effectiveSignal.aborted || Date.now() > deadline) {
      return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', null, true);
    }

    let workspaceFiles = '[]';
    try {
      workspaceFiles = JSON.stringify(listWorkspaceFiles(input.workspace).map((file) => file.path).slice(0, 300));
    } catch (error) {
      return failedResult(input, changedFiles, '读取工作区失败：' + (error as Error).message, null, true);
    }

    const rolePromptId = role === 'database' ? PROMPT_IDS.codingDatabase : role === 'tester' ? PROMPT_IDS.codingTester : PROMPT_IDS.codingAgent;
    const promptId = errorLog ? PROMPT_IDS.codingErrorRecovery : rolePromptId;
    const prompt = renderPromptForCall(promptId, {
      goal: input.goal,
      taskJson,
      contextJson,
      workspaceFiles,
      lastObservation: truncate(lastObservation, 12000),
      errorLog: truncate(errorLog, 15000),
      history: truncate(JSON.stringify(history.slice(-8)), 20000),
    });

    let response: { content: string; model: string };
    try {
      response = await modelCall({
        mode: errorLog ? 'error-recovery' : 'agent',
        promptId: prompt.id,
        promptVersion: prompt.version,
        messages: prompt.messages,
        signal: effectiveSignal,
      });
    } catch (error) {
      if (input.signal?.aborted) {
        return { status: 'cancelled', output: '用户取消执行', artifacts: [], changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
      }
      if (effectiveSignal.aborted) {
        return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', null, true);
      }
      if (error instanceof BudgetExceededError) {
        const report = fallbackReport(input.task, null, buildDiffSummary(input.task.projectId, input.runId, input.task.id), error.message);
        return {
          status: 'needs_review',
          output: report,
          artifacts: [{ type: 'execution_report', name: 'task-' + input.task.id + '-execution.md', content: report }],
          changedFiles: [...changedFiles],
          error: error.message,
          noRetry: true,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return failedResult(input, changedFiles, '模型调用失败：' + message);
    }

    let action: AgentAction;
    try {
      action = parseAgentAction(response.content);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const stepId = createAgentStep({
        projectId: input.task.projectId,
        taskId: input.task.id,
        runId: input.runId,
        role,
        iteration,
        promptId: prompt.id,
        promptVersion: prompt.version,
        actionType: 'invalid_json',
        action: { raw: truncate(response.content, 1000) },
        status: 'running',
      });
      finishAgentStep(stepId, 'failed', message);
      lastObservation = '动作 JSON 不合法，请严格返回一个合法 JSON 对象：' + message;
      history.push('第 ' + iteration + ' 步：动作解析失败：' + truncate(message, 300));
      continue;
    }

    const stepId = createAgentStep({
      projectId: input.task.projectId,
      taskId: input.task.id,
      runId: input.runId,
      role,
      iteration,
      promptId: prompt.id,
      promptVersion: prompt.version,
      actionType: action.action,
      action,
      status: 'running',
    });

    if (action.action === 'finish') {
      const verification = await verifyCodeTask({
        projectId: input.task.projectId,
        task: input.task,
        workspace: input.workspace,
        runId: input.runId,
        signal: effectiveSignal,
        requireChanges: true,
      });
      if (input.signal?.aborted || verification.summary === '验证已取消') {
        finishAgentStep(stepId, 'cancelled', verification.summary);
        if (!input.signal?.aborted && effectiveSignal.aborted) {
          return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', verification, true);
        }
        return { status: 'cancelled', output: '用户取消执行', artifacts: [], verification, changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
      }
      if (verification.ok) {
        finishAgentStep(stepId, 'verified', verification.summary);
        const diffSummary = buildDiffSummary(input.task.projectId, input.runId, input.task.id);
        const report = await generateFinalReport(effectiveInput, modelCall, verification, diffSummary, workspaceFiles);
        if (input.signal?.aborted) return { status: 'cancelled', output: '用户取消执行', artifacts: [], verification, changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
        if (effectiveSignal.aborted) return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', verification, true);
        const artifacts: { type: string; name: string; content: string }[] = [
          { type: 'execution_report', name: 'task-' + input.task.id + '-execution.md', content: report },
        ];
        if (diffSummary.trim().length > 0) artifacts.unshift({ type: 'diff', name: 'task-' + input.task.id + '.diff', content: diffSummary });
        return { status: 'succeeded', output: report, artifacts, verification, changedFiles: [...changedFiles] };
      }

      finishAgentStep(stepId, 'verification_failed', verificationError(verification));
      errorLog = verificationError(verification);
      lastObservation = errorLog;
      history.push('第 ' + iteration + ' 步：finish 后 Verification 失败：' + truncate(verification.summary, 300));
      if (repairAttempts >= maxRepairAttempts) {
        const report = fallbackReport(input.task, verification, buildDiffSummary(input.task.projectId, input.runId, input.task.id), errorLog);
        return {
          status: 'failed',
          output: report,
          artifacts: [{ type: 'execution_report', name: 'task-' + input.task.id + '-execution.md', content: report }],
          verification,
          changedFiles: [...changedFiles],
          error: '达到最大自动修复次数（' + maxRepairAttempts + '），Verification 仍未通过',
        };
      }
      repairAttempts += 1;
      continue;
    }

    const actionResult = await executeAction(action, executeCtxBase);
    finishAgentStep(stepId, actionResult.status, actionResult.observation);
    if (actionResult.status === 'needs_review') {
      return { status: 'needs_review', output: actionResult.observation, artifacts: [], changedFiles: [...changedFiles], approval: actionResult.approval, error: actionResult.error };
    }
    if (actionResult.status === 'cancelled') {
      if (!input.signal?.aborted && effectiveSignal.aborted) {
        return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', null, true);
      }
      return { status: 'cancelled', output: '用户取消执行', artifacts: [], changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
    }
    if (actionResult.status === 'failed' && actionResult.noRetry) {
      return failedResult(input, changedFiles, actionResult.error ?? actionResult.observation, null, true);
    }

    lastObservation = actionResult.observation;
    history.push('第 ' + iteration + ' 步：' + describeAction(action) + ' -> ' + truncate(actionResult.observation, 600));


    if (actionResult.browser) {
      if (actionResult.browser.status !== 'passed') {
        errorLog = '浏览器验证失败：\n' + actionResult.observation;
        if (repairAttempts >= maxRepairAttempts) {
          return failedResult(
            input,
            changedFiles,
            '达到最大自动修复次数（' + maxRepairAttempts + '），浏览器验证仍未通过：\n' + actionResult.observation,
          );
        }
        repairAttempts += 1;
      } else {
        errorLog = '';
      }
    }

    if (actionResult.command) {
      if (actionResult.command.status !== 'succeeded' || actionResult.command.exitCode !== 0) {
        errorLog = actionResult.observation;
        if (repairAttempts >= maxRepairAttempts) {
          return failedResult(
            input,
            changedFiles,
            '达到最大自动修复次数（' + maxRepairAttempts + '），命令仍未通过：\n' + errorLog,
          );
        }
        repairAttempts += 1;
      } else {
        errorLog = '';
      }
    }
  }

  const verification = await verifyCodeTask({
    projectId: input.task.projectId,
    task: input.task,
    workspace: input.workspace,
    runId: input.runId,
    signal: effectiveSignal,
    requireChanges: true,
  });
  if (input.signal?.aborted) return { status: 'cancelled', output: '用户取消执行', artifacts: [], verification, changedFiles: [...changedFiles], error: '用户取消执行', noRetry: true };
  if (effectiveSignal.aborted) return failedResult(input, changedFiles, '代码 Agent 执行超时（' + timeoutMs + 'ms）', verification, true);
  if (verification.ok) {
    const diffSummary = buildDiffSummary(input.task.projectId, input.runId, input.task.id);
    const report = await generateFinalReport(effectiveInput, modelCall, verification, diffSummary, '[]');
    const artifacts: { type: string; name: string; content: string }[] = [
      { type: 'execution_report', name: 'task-' + input.task.id + '-execution.md', content: report },
    ];
    if (diffSummary.trim().length > 0) artifacts.unshift({ type: 'diff', name: 'task-' + input.task.id + '.diff', content: diffSummary });
    return { status: 'succeeded', output: report, artifacts, verification, changedFiles: [...changedFiles] };
  }

  const report = fallbackReport(input.task, verification, buildDiffSummary(input.task.projectId, input.runId, input.task.id), '达到最大迭代次数（' + maxIterations + '）');
  return {
    status: 'failed',
    output: report,
    artifacts: [{ type: 'execution_report', name: 'task-' + input.task.id + '-execution.md', content: report }],
    verification,
    changedFiles: [...changedFiles],
    error: '达到最大迭代次数（' + maxIterations + '），Verification 未通过',
  };
}
