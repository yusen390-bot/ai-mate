/**
 * 文件说明：受控工具集合：保留 note/report/text_check，并接入代码、测试、Verification 与浏览器工具。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { Architecture, ApprovalInfo, CodeCommandId, Requirement, Task, TaskTool } from '../../../shared/types.ts';
import { runCodeTask } from '../modules/coding/codeAgent.ts';
import { recordVerification } from '../modules/execution/repository.ts';
import { runAllowedCommand } from '../modules/workspace/commandRunner.ts';
import { runBrowserVerification } from '../modules/browser/browserVerifier.ts';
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
  changedFiles?: string[];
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
      changedFiles: result.changedFiles,
      noRetry: result.noRetry,
    };
  },

  /** V1.3/V1.4 独立验证任务：真实命令 + 可选真实浏览器冒烟验证 */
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
    let hasDevScript = false;
    let hasStartScript = false;
    try {
      const pkg = JSON.parse(readTextFile(ctx.workspace, 'package.json')) as { scripts?: Record<string, unknown> };
      const scripts = pkg.scripts ?? {};
      if (typeof scripts.check === 'string' && scripts.check.trim()) commandId = 'npm_check';
      else if (typeof scripts.test === 'string' && scripts.test.trim()) commandId = 'npm_test';
      else if (typeof scripts.build === 'string' && scripts.build.trim()) commandId = 'npm_build';
      hasDevScript = typeof scripts.dev === 'string' && scripts.dev.trim().length > 0;
      hasStartScript = typeof scripts.start === 'string' && scripts.start.trim().length > 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { output: '无法读取 package.json：' + message, status: 'failed', error: message, noRetry: true };
    }

    const taskText = ctx.task.title + ' ' + ctx.task.description + ' ' + ctx.task.acceptanceCriteria;
    const needsBrowser = /(浏览器|网页|页面|前端|网站|playwright|端到端|e2e)/i.test(taskText) && (hasDevScript || hasStartScript);
    if (!commandId && !needsBrowser) {
      const message = 'package.json 中没有可执行的 test/build/check 脚本，无法完成真实验证';
      return { output: message, status: 'failed', error: message, noRetry: true };
    }

    const commands = [];
    const checks: { name: string; passed: boolean; message: string }[] = [];
    const artifacts: { type: string; name: string; content: string }[] = [];
    let command: Awaited<ReturnType<typeof runAllowedCommand>> | null = null;
    if (commandId) {
      command = await runAllowedCommand({
        commandId,
        workspace: ctx.workspace,
        projectId: ctx.task.projectId,
        taskId: ctx.task.id,
        runId: ctx.runId,
        signal: ctx.signal,
        approved: true,
      });
      commands.push(command);
      const commandOk = command.status === 'succeeded' && command.exitCode === 0;
      checks.push({
        name: 'command:' + commandId,
        passed: commandOk,
        message: command.command + ' exit=' + (command.exitCode ?? 'null'),
      });
    }

    let browser: Awaited<ReturnType<typeof runBrowserVerification>> | null = null;
    if (needsBrowser) {
      try {
        browser = await runBrowserVerification({
          workspace: ctx.workspace,
          projectId: ctx.task.projectId,
          taskId: ctx.task.id,
          runId: ctx.runId,
          steps: [],
          autoStart: true,
          signal: ctx.signal,
        });
        for (const check of browser.checks) {
          checks.push({
            name: check.name.startsWith('browser:') ? check.name : 'browser:' + check.name,
            passed: check.passed,
            message: check.message,
          });
        }
      } catch (error) {
        checks.push({
          name: 'browser:runtime',
          passed: false,
          message: '浏览器验证未执行：' + (error instanceof Error ? error.message : String(error)),
        });
      }
    }

    const ok = checks.length > 0 && checks.every((check) => check.passed);
    const output = JSON.stringify(
      {
        command: command
          ? {
              command: command.command,
              status: command.status,
              exitCode: command.exitCode,
              timedOut: command.timedOut,
              truncated: command.truncated,
              durationMs: command.durationMs,
              stdout: command.stdout.slice(-4000),
              stderr: command.stderr.slice(-4000),
            }
          : null,
        browser: browser
          ? {
              checkId: browser.id,
              status: browser.status,
              title: browser.title,
              interactions: browser.interactions,
              consoleErrors: browser.consoleErrors,
              networkErrors: browser.networkErrors,
              screenshots: browser.screenshots,
            }
          : null,
        checks,
      },
      null,
      2,
    );
    artifacts.push({ type: 'test_result', name: 'task-' + ctx.task.id + '-test.json', content: output });
    if (browser) {
      artifacts.push({
        type: 'browser_report',
        name: 'task-' + ctx.task.id + '-browser.json',
        content: JSON.stringify(browser, null, 2),
      });
    }

    const issues = checks.filter((check) => !check.passed).map((check) => check.name + ': ' + check.message);
    recordVerification({
      projectId: ctx.task.projectId,
      taskId: ctx.task.id,
      runId: ctx.runId,
      passed: ok,
      summary: ok ? '测试与浏览器验证通过' : '验证未通过：' + checks.filter((check) => !check.passed).map((check) => check.name).join('、'),
      checks,
      commands,
    });
    return {
      output,
      artifacts,
      verification: { ok, issues },
      status: command?.status === 'cancelled' ? 'cancelled' : ok ? 'succeeded' : 'failed',
      error: ok ? undefined : issues.join('；') || '测试未通过',
      noRetry: command?.status === 'timed_out',
    };
  },
};