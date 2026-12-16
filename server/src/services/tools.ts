import type { Architecture, ApprovalInfo, CodeCommandId, Requirement, Task, TaskTool } from '../../../shared/types.ts';
import { runCodeTask } from '../modules/coding/codeAgent.ts';
import { recordVerification } from '../modules/execution/repository.ts';
import { runAllowedCommand } from '../modules/workspace/commandRunner.ts';
import { readTextFile, type Workspace } from '../modules/workspace/workspaceManager.ts';

export type ToolName = Exclude<TaskTool, 'auto'>;

export type ToolContext = {
  goal: string;
  task: Task;
  dependencyOutputs: { title: string; output: string }[];
  workspace?: Workspace;
  runId?: number;
  attempt?: number;
  signal?: AbortSignal;
  requirement?: Requirement | null;
  architecture?: Architecture | null;
};

export type ToolResult = {
  output: string;
  artifact?: { type: string; name: string; content: string };
  artifacts?: { type: string; name: string; content: string }[];
  verification?: { ok: boolean; issues: string[] };
  status?: 'succeeded' | 'failed' | 'needs_review' | 'cancelled';
  error?: string;
  approval?: ApprovalInfo;
  noRetry?: boolean;
};

export type ToolFn = (ctx: ToolContext) => Promise<ToolResult> | ToolResult;

/** auto 推断：旧文档类任务保持原规则，代码/测试任务推断到 V1.3 工具 */
export function resolveTool(task: Task): ToolName {
  if (task.tool !== 'auto') return task.tool as ToolName;
  const text = task.title + ' ' + task.description;
  if (/(运行|执行|跑).*(测试|构建|检查)|单元测试|类型检查|构建验证|(编写|写|添加|补充).*(测试用例|自动化测试)/.test(text)) return 'test';
  if (/(实现|开发|编写|修改|创建|重构|修复).*(代码|功能|组件|接口|模块|函数|文件)|写代码/.test(text) && !/报告/.test(task.title)) {
    return 'code';
  }
  if (/撰写|编写|正文|定稿|生成报告|整理成/.test(task.title)) return 'report';
  if (/核查|审校|检查|校验|验证|引用/.test(task.title)) return 'text_check';
  return 'note';
}

export const tools: Record<ToolName, ToolFn> = {
  /** 产出结构化笔记（确定性工具，不调用模型） */
  note({ task }) {
    const output = [
      '## 任务产出：' + task.title,
      '',
      task.description || '（无补充说明）',
      '',
      '完成标准：' + (task.acceptanceCriteria || '（未提供）'),
      '',
      '生成时间：' + new Date().toISOString(),
    ].join('\n');
    return { output };
  },

  /** 生成 Markdown 报告，并把报告存为 artifact */
  report({ goal, task, dependencyOutputs }) {
    const depSummary = dependencyOutputs.length
      ? dependencyOutputs
          .map((dep, index) => (index + 1) + '. ' + dep.title + '：' + (dep.output || '').replace(/\s+/g, ' ').slice(0, 120))
          .join('\n')
      : '（无前置任务产出）';

    const output = [
      '# ' + task.title,
      '',
      '## 执行范围',
      '- 任务：' + task.title,
      '- 说明：' + (task.description || '（无补充说明）'),
      '',
      '## 目标',
      goal,
      '',
      '## 前置产出摘要',
      depSummary,
      '',
      '## 交付物',
      '- 完成标准：' + (task.acceptanceCriteria || '（未提供）'),
      '- 生成时间：' + new Date().toISOString(),
      '',
      '## 结论',
      '本任务已完成「' + task.title + '」，产出已记录到 artifacts，可进入后续审校或交付。',
      '',
    ].join('\n');

    return {
      output,
      artifact: { type: 'report', name: task.title + '.md', content: output },
    };
  },

  /** 检查前置产出：非空、长度、无占位内容 */
  text_check({ task, dependencyOutputs }) {
    const issues: string[] = [];
    const joined = dependencyOutputs.map((dep) => dep.output || '').join('\n').trim();

    if (joined.length === 0) issues.push('没有可检查的前置产出');
    else if (joined.length < 60) issues.push('前置产出过短（要求 ≥60 字符）');

    for (const bad of ['TODO', '待补充', 'Lorem ipsum', '???']) {
      if (joined.includes(bad)) issues.push('发现占位内容：' + bad);
    }

    const output = JSON.stringify({
      ok: issues.length === 0,
      issues,
      checkedTasks: dependencyOutputs.length,
      checkedChars: joined.length,
    });

    return {
      output,
      artifact: { type: 'check', name: task.title + '.json', content: output },
    };
  },

  /** V1.3 单 Agent 代码任务 */
  async code(ctx) {
    if (!ctx.workspace || ctx.runId === undefined) {
      return {
        output: '代码任务缺少 Workspace 或执行上下文',
        status: 'failed',
        error: '代码任务缺少 Workspace 或执行上下文',
        noRetry: true,
      };
    }
    const result = await runCodeTask({
      goal: ctx.goal,
      task: ctx.task,
      workspace: ctx.workspace,
      runId: ctx.runId,
      attempt: ctx.attempt,
      requirement: ctx.requirement,
      architecture: ctx.architecture,
      signal: ctx.signal,
    });
    return {
      output: result.output,
      artifacts: result.artifacts,
      verification: result.verification
        ? {
            ok: result.verification.ok,
            issues: result.verification.checks.filter((check) => !check.passed).map((check) => check.name + ': ' + check.message),
          }
        : undefined,
      status: result.status === 'succeeded' ? 'succeeded' : result.status,
      error: result.error,
      approval: result.approval,
      noRetry: result.noRetry,
    };
  },

  /** V1.3 独立验证任务：按 package.json 中真实存在的脚本运行固定白名单命令 */
  async test(ctx) {
    if (!ctx.workspace || ctx.runId === undefined) {
      return {
        output: '测试任务缺少 Workspace 或执行上下文',
        status: 'failed',
        error: '测试任务缺少 Workspace 或执行上下文',
        noRetry: true,
      };
    }

    let commandId: CodeCommandId | null = null;
    try {
      const pkg = JSON.parse(readTextFile(ctx.workspace, 'package.json')) as { scripts?: Record<string, unknown> };
      const scripts = pkg.scripts ?? {};
      if (typeof scripts.check === 'string' && scripts.check.trim()) commandId = 'npm_check';
      else if (typeof scripts.test === 'string' && scripts.test.trim()) commandId = 'npm_test';
      else if (typeof scripts.build === 'string' && scripts.build.trim()) commandId = 'npm_build';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { output: '无法读取 package.json：' + message, status: 'failed', error: message, noRetry: true };
    }

    if (!commandId) {
      const message = 'package.json 中没有可执行的 test/build/check 脚本，无法完成真实验证';
      return { output: message, status: 'failed', error: message, noRetry: true };
    }

    const command = await runAllowedCommand({
      commandId,
      workspace: ctx.workspace,
      projectId: ctx.task.projectId,
      taskId: ctx.task.id,
      runId: ctx.runId,
      signal: ctx.signal,
      approved: true,
    });
    const ok = command.status === 'succeeded' && command.exitCode === 0;
    const output = JSON.stringify(
      {
        command: command.command,
        status: command.status,
        exitCode: command.exitCode,
        timedOut: command.timedOut,
        truncated: command.truncated,
        durationMs: command.durationMs,
        stdout: command.stdout.slice(-4000),
        stderr: command.stderr.slice(-4000),
      },
      null,
      2,
    );
    recordVerification({
      projectId: ctx.task.projectId,
      taskId: ctx.task.id,
      runId: ctx.runId,
      passed: ok,
      summary: ok ? command.command + ' 通过（exit 0）' : command.command + ' 未通过（exit=' + (command.exitCode ?? 'null') + '）',
      checks: [{ name: 'command:' + commandId, passed: ok, message: command.command + ' exit=' + (command.exitCode ?? 'null') }],
      commands: [command],
    });
    return {
      output,
      artifact: { type: 'test_result', name: 'task-' + ctx.task.id + '-test.json', content: output },
      verification: {
        ok,
        issues: ok ? [] : [command.command + ' 未通过（exit=' + (command.exitCode ?? 'null') + '）'],
      },
      status: command.status === 'cancelled' ? 'cancelled' : ok ? 'succeeded' : 'failed',
      error: ok ? undefined : command.command + ' 未通过',
      noRetry: command.status === 'timed_out',
    };
  },
};
