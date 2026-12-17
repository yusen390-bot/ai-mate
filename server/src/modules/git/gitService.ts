/**
 * 文件说明：项目 Git 服务：初始化独立仓库、区分提交来源、生成 diff、创建 revert 回滚并保护脏工作区。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { GitActor, GitCommitInfo, GitDiffInfo, GitStatusInfo } from '../../../../shared/types.ts';
import { config } from '../../config.ts';
import type { Workspace } from '../workspace/workspaceManager.ts';
import {
  getGitVersionByHash,
  listGitVersionRecords,
  recordGitVersion,
} from './repository.ts';

export class GitError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'GitError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

type GitRunOptions = { timeoutMs?: number; maxBytes?: number; allowFailure?: boolean };
type GitRunResult = { stdout: string; stderr: string; exitCode: number | null; truncated: boolean };

const GIT_PREFIX = [
  '--no-pager',
  '-c', 'core.hooksPath=.git/ai-mate-no-hooks',
  '-c', 'core.autocrlf=false',
  '-c', 'user.name=AI Mate',
  '-c', 'user.email=ai-mate@local',
  '-c', 'commit.gpgsign=false',
  '-c', 'tag.gpgSign=false',
];

const EXCLUDE_LINES = [
  'node_modules/',
  '.env',
  '.env.*',
  '!.env.example',
  '*.log',
  '*.db',
  '*.db-wal',
  '*.db-shm',
  '*.sqlite',
  '*.sqlite3',
  '.DS_Store',
  'Thumbs.db',
];

function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  env.GIT_AUTHOR_NAME = 'AI Mate';
  env.GIT_AUTHOR_EMAIL = 'ai-mate@local';
  env.GIT_COMMITTER_NAME = 'AI Mate';
  env.GIT_COMMITTER_EMAIL = 'ai-mate@local';
  env.LC_ALL = 'C';
  return { ...env, ...extra };
}

function appendLimited(current: string, chunk: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.byteLength(current, 'utf8');
  if (bytes >= maxBytes) return { text: current, truncated: true };
  const remaining = maxBytes - bytes;
  if (chunk.length <= remaining) return { text: current + chunk.toString('utf8'), truncated: false };
  return { text: Buffer.concat([Buffer.from(current, 'utf8'), chunk.subarray(0, remaining)]).toString('utf8'), truncated: true };
}

function runGit(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitRunResult> {
  const timeoutMs = options.timeoutMs ?? 20000;
  const maxBytes = options.maxBytes ?? 250000;
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    const child = spawn('git', [...GIT_PREFIX, ...args], {
      cwd,
      env: gitEnv(),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = (exitCode: number | null, spawnError?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (spawnError) {
        reject(new GitError('GIT_UNAVAILABLE', '无法启动 Git：' + spawnError.message, 503));
        return;
      }
      if (exitCode !== 0 && !options.allowFailure) {
        reject(
          new GitError(
            'GIT_COMMAND_FAILED',
            'Git 操作失败：' + (stderr.trim() || stdout.trim() || 'exit=' + String(exitCode)).slice(0, 2000),
            409,
            { args: args.slice(0, 5), exitCode },
          ),
        );
        return;
      }
      resolve({ stdout, stderr, exitCode, truncated });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      if (!settled) {
        settled = true;
        reject(new GitError('GIT_TIMEOUT', 'Git 操作超时', 504));
      }
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk: Buffer) => {
      const next = appendLimited(stdout, chunk, maxBytes);
      stdout = next.text;
      truncated = truncated || next.truncated;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const next = appendLimited(stderr, chunk, maxBytes);
      stderr = next.text;
      truncated = truncated || next.truncated;
    });
    child.on('error', (error) => finish(null, error));
    child.on('close', (code) => finish(code));
  });
}

function assertGitEnabled(): void {
  if (!config.final.gitEnabled) throw new GitError('GIT_DISABLED', '当前配置已禁用项目 Git 版本管理', 409);
}

function ensureGitIgnoreExclude(root: string): void {
  const infoDir = path.join(root, '.git', 'info');
  fs.mkdirSync(infoDir, { recursive: true });
  const exclude = path.join(infoDir, 'exclude');
  const existing = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  let changed = false;
  for (const line of EXCLUDE_LINES) {
    if (!lines.has(line)) {
      lines.add(line);
      changed = true;
    }
  }
  if (changed || !fs.existsSync(exclude)) {
    fs.writeFileSync(exclude, [...lines].join('\n') + '\n', 'utf8');
  }
}

async function headHash(root: string): Promise<string | null> {
  const result = await runGit(root, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true });
  const hash = result.stdout.trim();
  return result.exitCode === 0 && /^[0-9a-f]{40}$/i.test(hash) ? hash : null;
}

async function parentHash(root: string): Promise<string | null> {
  const result = await runGit(root, ['rev-parse', '--verify', 'HEAD^'], { allowFailure: true });
  const hash = result.stdout.trim();
  return result.exitCode === 0 && /^[0-9a-f]{40}$/i.test(hash) ? hash : null;
}

// 初始化独立仓库并写入本地 exclude，防止依赖、环境密钥和数据库进入版本历史。
export async function ensureWorkspaceGit(workspace: Workspace): Promise<string> {
  assertGitEnabled();
  const root = workspace.root;
  if (!fs.existsSync(root)) throw new GitError('WORKSPACE_NOT_FOUND', '项目工作区不存在', 404);
  if (!fs.existsSync(path.join(root, '.git'))) {
    await runGit(root, ['init', '-b', 'main']);
  }
  ensureGitIgnoreExclude(root);
  let head = await headHash(root);
  if (!head) {
    await runGit(root, [
      'commit', '--allow-empty', '-m', 'chore: initialize AI Mate workspace',
      '-m', `AI-Mate-Actor: system\nAI-Mate-Project: ${workspace.projectId}`,
    ]);
    head = (await headHash(root))!;
    recordGitVersion({
      projectId: workspace.projectId,
      commitHash: head,
      parentHash: null,
      actor: 'system',
      message: 'chore: initialize AI Mate workspace',
      files: [],
      insertions: 0,
      deletions: 0,
    });
  }
  return head;
}

function parseStatusPaths(output: string): string[] {
  const parts = output.split('\0');
  const files: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const entry = parts[index];
    if (!entry || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    if (file) files.push(file.replaceAll('\\', '/'));
    if (code.includes('R') || code.includes('C')) index += 1;
  }
  return [...new Set(files)].sort();
}

export async function getWorkspaceGitStatus(workspace: Workspace): Promise<GitStatusInfo> {
  await ensureWorkspaceGit(workspace);
  const head = await headHash(workspace.root);
  const branchResult = await runGit(workspace.root, ['symbolic-ref', '--short', 'HEAD'], { allowFailure: true });
  const statusResult = await runGit(workspace.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const changedFiles = parseStatusPaths(statusResult.stdout);
  return {
    initialized: true,
    branch: branchResult.exitCode === 0 ? branchResult.stdout.trim() : null,
    head,
    clean: changedFiles.length === 0,
    changedFiles,
  };
}

async function commitStaged(
  workspace: Workspace,
  input: { taskId?: number | null; runId?: number | null; actor: GitActor; message: string },
): Promise<GitCommitInfo | null> {
  const quiet = await runGit(workspace.root, ['diff', '--cached', '--quiet'], { allowFailure: true });
  if (quiet.exitCode === 0) return null;
  const names = await runGit(workspace.root, ['diff', '--cached', '--name-only', '-z']);
  const files = names.stdout.split('\0').map((item) => item.trim()).filter(Boolean).map((item) => item.replaceAll('\\', '/'));
  const numstat = await runGit(workspace.root, ['diff', '--cached', '--numstat', '-z'], { allowFailure: true });
  let insertions = 0;
  let deletions = 0;
  for (const entry of numstat.stdout.split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t/.exec(entry);
    if (!match) continue;
    if (match[1] !== '-') insertions += Number(match[1]);
    if (match[2] !== '-') deletions += Number(match[2]);
  }
  const message = input.message.trim().replace(/\s+/g, ' ').slice(0, 180) || 'chore: workspace update';
  const trailers = [
    `AI-Mate-Actor: ${input.actor}`,
    `AI-Mate-Project: ${workspace.projectId}`,
    input.taskId ? `AI-Mate-Task: ${input.taskId}` : '',
    input.runId ? `AI-Mate-Run: ${input.runId}` : '',
  ].filter(Boolean).join('\n');
  await runGit(workspace.root, ['commit', '-m', message, '-m', trailers]);
  const hash = (await headHash(workspace.root))!;
  const parent = await parentHash(workspace.root);
  return recordGitVersion({
    projectId: workspace.projectId,
    taskId: input.taskId ?? null,
    runId: input.runId ?? null,
    commitHash: hash,
    parentHash: parent,
    actor: input.actor,
    message,
    files,
    insertions,
    deletions,
  });
}

export async function commitWorkspaceChanges(
  workspace: Workspace,
  input: { taskId?: number | null; runId?: number | null; actor: GitActor; message: string },
): Promise<GitCommitInfo | null> {
  await ensureWorkspaceGit(workspace);
  await runGit(workspace.root, ['add', '-A', '--', '.']);
  return commitStaged(workspace, input);
}

/** 在 Agent 开始前，把工作区里尚未保存的外部/用户修改单独记为 user 版本，避免混入 Agent 提交。 */
export async function checkpointPendingUserChanges(workspace: Workspace): Promise<GitCommitInfo | null> {
  const status = await getWorkspaceGitStatus(workspace);
  if (status.clean) return null;
  return commitWorkspaceChanges(workspace, {
    actor: 'user',
    message: 'chore: checkpoint user changes before agent execution',
  });
}

function parseLog(output: string, projectId: number): GitCommitInfo[] {
  const dbRecords = new Map(listGitVersionRecords(projectId, 500).map((record) => [record.commitHash, record]));
  const commits: GitCommitInfo[] = [];
  for (const chunk of output.split('\x1e').map((item) => item.trim()).filter(Boolean)) {
    const fields = chunk.split('\x1f');
    if (fields.length < 6) continue;
    const [hash, parents, authorName, _authorEmail, subject, body] = fields;
    if (!/^[0-9a-f]{40}$/i.test(hash)) continue;
    const actorMatch = /AI-Mate-Actor:\s*(agent|user|system)/i.exec(body);
    const actor: GitActor = actorMatch ? (actorMatch[1].toLowerCase() as GitActor) : 'user';
    const record = dbRecords.get(hash);
    commits.push(
      record ?? {
        id: null,
        projectId,
        taskId: null,
        runId: null,
        commitHash: hash,
        parentHash: parents.trim().split(/\s+/)[0] || null,
        actor,
        message: subject || '(no message)',
        files: [],
        insertions: 0,
        deletions: 0,
        createdAt: new Date().toISOString(),
      },
    );
  }
  return commits;
}

export async function listWorkspaceGitLog(workspace: Workspace, limit = 100): Promise<GitCommitInfo[]> {
  await ensureWorkspaceGit(workspace);
  const result = await runGit(workspace.root, [
    'log', '-n', String(Math.max(1, Math.min(300, Math.trunc(limit)))),
    '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%s%x1f%b%x1e',
  ], { maxBytes: 500000 });
  return parseLog(result.stdout, workspace.projectId);
}

function validateCommitRef(value: string): string {
  if (value === 'HEAD') return value;
  if (!/^[0-9a-f]{7,40}$/i.test(value)) throw new GitError('GIT_INVALID_REF', '提交标识格式不合法', 400);
  return value;
}

async function resolveCommit(root: string, ref: string): Promise<string> {
  const valid = validateCommitRef(ref);
  const result = await runGit(root, ['rev-parse', '--verify', `${valid}^{commit}`], { allowFailure: true });
  const hash = result.stdout.trim();
  if (result.exitCode !== 0 || !/^[0-9a-f]{40}$/i.test(hash)) throw new GitError('GIT_COMMIT_NOT_FOUND', `提交 ${ref} 不存在`, 404);
  return hash;
}

export async function getWorkspaceGitDiff(
  workspace: Workspace,
  input: { from?: string | null; to?: string | null } = {},
): Promise<GitDiffInfo> {
  await ensureWorkspaceGit(workspace);
  const toRaw = input.to || 'HEAD';
  const to = await resolveCommit(workspace.root, toRaw);
  let diff = '';
  let from: string | null = null;
  if (input.from) {
    from = await resolveCommit(workspace.root, input.from);
    const result = await runGit(workspace.root, ['diff', '--no-ext-diff', '--unified=3', from, to, '--'], { maxBytes: 200000 });
    diff = result.stdout;
  } else {
    const result = await runGit(workspace.root, ['show', '--format=', '--no-ext-diff', '--unified=3', to, '--'], { maxBytes: 200000 });
    diff = result.stdout;
  }
  return { from, to, diff, truncated: diff.length >= 200000 };
}

/** 回滚会创建新的 revert 提交，保留完整历史；工作区有未提交修改时拒绝执行。 */
// 回滚通过 revert 创建新提交而不重写历史；脏工作区直接拒绝，绝不覆盖用户修改。
export async function rollbackWorkspaceToCommit(workspace: Workspace, targetRef: string): Promise<GitCommitInfo | null> {
  await ensureWorkspaceGit(workspace);
  const target = await resolveCommit(workspace.root, targetRef);
  const head = (await headHash(workspace.root))!;
  if (target === head) return null;
  const status = await getWorkspaceGitStatus(workspace);
  if (!status.clean) {
    throw new GitError('GIT_WORKTREE_DIRTY', '工作区存在未提交的用户修改，禁止自动回滚覆盖。请先保存或提交这些修改。', 409, {
      changedFiles: status.changedFiles,
    });
  }
  const ancestor = await runGit(workspace.root, ['merge-base', '--is-ancestor', target, head], { allowFailure: true });
  if (ancestor.exitCode !== 0) throw new GitError('GIT_INVALID_TARGET', '目标提交不是当前分支的祖先，无法回滚', 409);
  const revert = await runGit(workspace.root, ['revert', '--no-commit', `${target}..${head}`], { allowFailure: true });
  if (revert.exitCode !== 0) {
    await runGit(workspace.root, ['revert', '--abort'], { allowFailure: true });
    throw new GitError('GIT_ROLLBACK_CONFLICT', '回滚发生冲突，已尝试取消回滚并保留当前文件', 409, {
      stderr: revert.stderr.slice(0, 2000),
    });
  }
  await runGit(workspace.root, ['add', '-A', '--', '.']);
  return commitStaged(workspace, {
    actor: 'user',
    message: `rollback: 回滚到 ${target.slice(0, 8)}`,
  });
}

export async function getWorkspaceHeadCommit(workspace: Workspace): Promise<string | null> {
  await ensureWorkspaceGit(workspace);
  return headHash(workspace.root);
}
