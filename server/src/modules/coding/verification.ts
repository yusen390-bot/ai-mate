/**
 * 文件说明：独立 Verification：依据真实文件变化、npm 命令、Reviewer 和浏览器结果判断任务是否完成。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import type { Task } from '../../../../shared/types.ts';
import { getProjectExecutionSettings } from '../agent/repository.ts';
import { reviewWorkspaceChanges } from '../agent/reviewer.ts';
import { runBrowserVerification } from '../browser/browserVerifier.ts';
import { recordVerification, listFileChanges } from '../execution/repository.ts';
import { runAllowedCommand, type CommandResult } from '../workspace/commandRunner.ts';
import {
  readTextFile,
  resolveWorkspacePath,
  WorkspaceError,
  type Workspace,
} from '../workspace/workspaceManager.ts';

export type VerificationCheck = { name: string; passed: boolean; message: string };

export type CodeVerificationResult = {
  ok: boolean;
  summary: string;
  checks: VerificationCheck[];
  commands: CommandResult[];
  changedFiles: string[];
};

function detectScripts(workspace: Workspace): {
  test: boolean;
  build: boolean;
  check: boolean;
  dev: boolean;
  start: boolean;
  issue?: string;
} {
  try {
    const raw = readTextFile(workspace, 'package.json');
    const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
    const scripts = parsed.scripts ?? {};
    const has = (name: string): boolean => typeof scripts[name] === 'string' && String(scripts[name]).trim().length > 0;
    return {
      test: has('test'),
      build: has('build'),
      check: has('check'),
      dev: has('dev'),
      start: has('start'),
    };
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'WORKSPACE_FILE_NOT_FOUND') {
      return { test: false, build: false, check: false, dev: false, start: false };
    }
    if (error instanceof SyntaxError) {
      return { test: false, build: false, check: false, dev: false, start: false, issue: 'package.json 不是合法 JSON' };
    }
    return { test: false, build: false, check: false, dev: false, start: false, issue: (error as Error).message };
  }
}

function isWebVerificationTask(task: Task): boolean {
  const text = `${task.title} ${task.description} ${task.acceptanceCriteria}`;
  return /(浏览器|网页|页面|前端|网站|ui|playwright|端到端|e2e)/i.test(text);
}

// Verification 不采信模型自评：依据真实文件内容、命令退出码、Reviewer 与浏览器结果判定。
export async function verifyCodeTask(input: {
  projectId: number;
  task: Task;
  workspace: Workspace;
  runId: number;
  signal?: AbortSignal;
  requireChanges?: boolean;
}): Promise<CodeVerificationResult> {
  const checks: VerificationCheck[] = [];
  const commands: CommandResult[] = [];
  const requireChanges = input.requireChanges !== false;
  const settings = getProjectExecutionSettings(input.projectId);

  const addCheck = (name: string, passed: boolean, message: string): void => {
    checks.push({ name, passed, message });
  };

  addCheck('acceptance_criteria', input.task.acceptanceCriteria.trim().length > 0, input.task.acceptanceCriteria.trim() || '任务缺少验收标准');
  // 不可信项目在宿主模式下不得执行项目脚本，这是应用层安全闸门。
  addCheck(
    'project_trusted',
    settings.trusted,
    settings.trusted
      ? '项目已标记为可信，允许在受控策略下运行命令'
      : '项目未标记为可信，已拒绝在当前用户权限下运行项目脚本；请在项目设置中确认可信后再执行',
  );

  const changes = listFileChanges(input.projectId, 500).filter((change) => change.runId === input.runId || change.taskId === input.task.id);
  const latestByPath = new Map<string, (typeof changes)[number]>();
  for (const change of changes) {
    if (!latestByPath.has(change.path)) latestByPath.set(change.path, change);
  }
  const changedFiles = [...latestByPath.keys()].sort();

  if (requireChanges) {
    addCheck('file_changes', changedFiles.length > 0, changedFiles.length > 0 ? '检测到 ' + changedFiles.length + ' 个文件修改' : '没有检测到实际文件修改');
  }

  for (const [relativePath, change] of latestByPath.entries()) {
    const resolved = resolveWorkspacePath(input.workspace, relativePath);
    if (change.changeType === 'delete') {
      const deleted = !fs.existsSync(resolved.absolute);
      addCheck('file:' + relativePath, deleted, deleted ? '文件已删除' : '删除操作未生效');
    } else {
      const exists = fs.existsSync(resolved.absolute);
      if (!exists) {
        addCheck('file:' + relativePath, false, '修改过的文件不存在');
        continue;
      }
      const current = readTextFile(input.workspace, relativePath);
      const matched = change.afterContent === null || current === change.afterContent;
      addCheck('file:' + relativePath, matched, matched ? '文件修改已落地' : '当前文件内容与记录的修改结果不一致');
    }
  }

  const scripts = detectScripts(input.workspace);
  if (scripts.issue) addCheck('package_json', false, scripts.issue);
  else addCheck('package_json', true, 'package.json 可读取');

  const commandIds: Array<'npm_check' | 'npm_test' | 'npm_build'> = [];
  if (scripts.check) {
    commandIds.push('npm_check');
  } else {
    if (scripts.test) commandIds.push('npm_test');
    if (scripts.build) commandIds.push('npm_build');
  }

  if (commandIds.length === 0 && !scripts.issue) {
    addCheck('test_scripts', true, '未发现 test/build/check 脚本，仅验证文件修改与验收标准');
  }

  if (settings.trusted) {
    for (const commandId of commandIds) {
      if (input.signal?.aborted) {
        return {
          ok: false,
          summary: '验证已取消',
          checks,
          commands,
          changedFiles,
        };
      }
      const result = await runAllowedCommand({
        commandId,
        workspace: input.workspace,
        projectId: input.projectId,
        taskId: input.task.id,
        runId: input.runId,
        signal: input.signal,
        approved: false,
      });
      commands.push(result);
      addCheck(
        'command:' + commandId,
        result.status === 'succeeded' && result.exitCode === 0,
        result.status === 'succeeded'
          ? '命令通过（exit 0）'
          : '命令失败（status=' + result.status + ', exit=' + (result.exitCode ?? 'null') + '）',
      );
    }
  } else {
    addCheck('command:skipped', false, '未可信项目禁止执行项目脚本');
  }

  if (settings.reviewerEnabled) {
    try {
      const review = reviewWorkspaceChanges({
        projectId: input.projectId,
        task: input.task,
        workspace: input.workspace,
        runId: input.runId,
      });
      for (const check of review.checks) addCheck(check.name, check.passed, check.message);
    } catch (error) {
      addCheck('review:deterministic', false, 'Reviewer 执行失败：' + (error instanceof Error ? error.message : String(error)));
    }
  }

  if (
    settings.trusted &&
    settings.browserVerification &&
    isWebVerificationTask(input.task) &&
    (scripts.dev || scripts.start) &&
    !scripts.issue
  ) {
    if (input.signal?.aborted) {
      return { ok: false, summary: '验证已取消', checks, commands, changedFiles };
    }
    try {
      const browser = await runBrowserVerification({
        workspace: input.workspace,
        projectId: input.projectId,
        taskId: input.task.id,
        runId: input.runId,
        steps: [],
        autoStart: true,
        signal: input.signal,
      });
      for (const check of browser.checks) {
        const name = check.name.startsWith('browser:') ? check.name : 'browser:' + check.name;
        addCheck(name, check.passed, check.message);
      }
    } catch (error) {
      addCheck('browser:runtime', false, '浏览器验证未执行：' + (error instanceof Error ? error.message : String(error)));
    }
  } else if (isWebVerificationTask(input.task) && !scripts.dev && !scripts.start && !scripts.issue) {
    addCheck('browser:dev_server', false, '网页/浏览器验证任务需要 package.json 中的 dev 或 start 脚本');
  }

  const ok = checks.every((check) => check.passed);
  const summary = ok
    ? 'Verification 通过：' +
      (changedFiles.length > 0 ? '文件修改已落地，' : '') +
      (commands.length > 0 ? commands.length + ' 个命令通过，' : '未发现可运行脚本，') +
      (settings.reviewerEnabled ? 'Reviewer 通过' : 'Reviewer 已关闭')
    : 'Verification 失败：' + checks.filter((check) => !check.passed).map((check) => check.name).join('、');

  recordVerification({
    projectId: input.projectId,
    taskId: input.task.id,
    runId: input.runId,
    passed: ok,
    summary,
    checks,
    commands,
  });

  return { ok, summary, checks, commands, changedFiles };
}
