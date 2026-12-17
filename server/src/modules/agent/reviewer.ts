/**
 * 文件说明：确定性 Reviewer：检查真实修改中的冲突标记、密钥、空文件和高风险动态执行。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { Task } from '../../../../shared/types.ts';
import { listFileChanges } from '../execution/repository.ts';
import { readTextFile, WorkspaceError, type Workspace } from '../workspace/workspaceManager.ts';

export type ReviewCheck = { name: string; passed: boolean; message: string };
export type ReviewResult = { ok: boolean; checks: ReviewCheck[]; summary: string };

/** 确定性 Reviewer：不额外消耗模型预算，检查真实 diff 中的高风险与质量问题。 */
// Reviewer 只读取真实 diff 文件，不额外调用模型，节省预算并保证确定性。
export function reviewWorkspaceChanges(input: {
  projectId: number;
  task: Task;
  workspace: Workspace;
  runId: number;
}): ReviewResult {
  const allChanges = listFileChanges(input.projectId, 500).filter((change) => change.runId === input.runId || change.taskId === input.task.id);
  const latest = new Map<string, (typeof allChanges)[number]>();
  for (const change of allChanges) {
    if (!latest.has(change.path)) latest.set(change.path, change);
  }

  const failures: string[] = [];
  const findings: string[] = [];
  let reviewedFiles = 0;

  for (const change of latest.values()) {
    if (change.changeType === 'delete') continue;
    let content = change.afterContent ?? '';
    try {
      content = readTextFile(input.workspace, change.path);
    } catch (error) {
      if (!(error instanceof WorkspaceError && error.code === 'WORKSPACE_FILE_NOT_FOUND')) {
        findings.push(`${change.path}: 无法读取以进行 Review`);
        continue;
      }
    }
    reviewedFiles += 1;
    if (content.trim().length === 0) {
      failures.push(`${change.path}: 文件为空`);
    }
    if (/^(<{7}|={7}|>{7})/m.test(content)) {
      failures.push(`${change.path}: 存在 Git 冲突标记`);
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(content)) {
      failures.push(`${change.path}: 疑似包含私钥`);
    }
    if (/\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})\b/.test(content)) {
      failures.push(`${change.path}: 疑似硬编码 API Key 或 Token`);
    }
    if (/\b(?:eval|new Function)\s*\(/.test(content)) {
      failures.push(`${change.path}: 使用了动态代码执行（eval / new Function）`);
    }
    if (/\b(?:TODO|FIXME)\b/.test(content) && /(禁止|不能|不得).*(TODO|FIXME)/i.test(input.task.acceptanceCriteria)) {
      failures.push(`${change.path}: 验收标准禁止遗留 TODO/FIXME`);
    }
  }

  const checks: ReviewCheck[] = [
    {
      name: 'review:deterministic',
      passed: failures.length === 0,
      message:
        failures.length === 0
          ? `Reviewer 检查通过：已检查 ${reviewedFiles} 个修改文件，未发现冲突标记、硬编码密钥或高危动态执行`
          : 'Reviewer 发现问题：' + failures.join('；'),
    },
  ];
  if (findings.length > 0) {
    checks.push({ name: 'review:notes', passed: true, message: findings.join('；') });
  }
  return {
    ok: failures.length === 0,
    checks,
    summary: checks[0].message,
  };
}
