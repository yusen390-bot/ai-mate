import fs from 'node:fs';
import type { Task } from '../../../../shared/types.ts';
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

function detectScripts(workspace: Workspace): { test: boolean; build: boolean; check: boolean; issue?: string } {
  try {
    const raw = readTextFile(workspace, 'package.json');
    const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
    const scripts = parsed.scripts ?? {};
    return {
      test: typeof scripts.test === 'string' && scripts.test.trim().length > 0,
      build: typeof scripts.build === 'string' && scripts.build.trim().length > 0,
      check: typeof scripts.check === 'string' && scripts.check.trim().length > 0,
    };
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'WORKSPACE_FILE_NOT_FOUND') {
      return { test: false, build: false, check: false };
    }
    if (error instanceof SyntaxError) {
      return { test: false, build: false, check: false, issue: 'package.json 不是合法 JSON' };
    }
    return { test: false, build: false, check: false, issue: (error as Error).message };
  }
}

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

  const addCheck = (name: string, passed: boolean, message: string): void => {
    checks.push({ name, passed, message });
  };

  addCheck('acceptance_criteria', input.task.acceptanceCriteria.trim().length > 0, input.task.acceptanceCriteria.trim() || '任务缺少验收标准');

  const changes = listFileChanges(input.projectId, 500).filter((change) => change.runId === input.runId);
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

  const ok = checks.every((check) => check.passed);
  const summary = ok
    ? 'Verification 通过：' + (changedFiles.length > 0 ? '文件修改已落地，' : '') + (commands.length > 0 ? commands.length + ' 个命令通过' : '未发现可运行脚本')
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
