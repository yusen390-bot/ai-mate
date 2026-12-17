/**
 * 文件说明：固定命令执行器：只运行白名单 npm 命令，过滤环境变量，处理超时、取消、输出截断和日志。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { CodeCommandId } from '../../../../shared/types.ts';
import { config } from '../../config.ts';
import { recordCommandRun } from '../execution/repository.ts';
import { getProjectExecutionSettings } from '../agent/repository.ts';
import { WorkspaceError, type Workspace } from './workspaceManager.ts';

export const COMMAND_POLICIES: Record<
  CodeCommandId,
  { args: string[]; requiresApproval: boolean; description: string }
> = {
  npm_install: {
    args: ['install', '--no-audit', '--no-fund', '--ignore-scripts'],
    requiresApproval: true,
    description: '安装项目依赖（需要人工审批）',
  },
  npm_db_test: {
    args: ['run', 'db:test'],
    requiresApproval: true,
    description: '运行项目开发数据库读写测试（需要审批）',
  },
  npm_test: { args: ['test'], requiresApproval: false, description: '运行 npm test' },
  npm_build: { args: ['run', 'build'], requiresApproval: false, description: '运行 npm run build' },
  npm_check: { args: ['run', 'check'], requiresApproval: false, description: '运行 npm run check' },
};

export type CommandResult = {
  id: number;
  commandId: CodeCommandId;
  command: string;
  args: string[];
  status: 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
};

export type RunAllowedCommandInput = {
  commandId: CodeCommandId;
  workspace: Workspace;
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  signal?: AbortSignal;
  approved?: boolean;
};

export function resolveNpmInvocation(): { command: string; prefixArgs: string[] } {
  const envPath = (process.env.npm_execpath ?? '').trim();
  if (envPath && fs.existsSync(envPath)) {
    return { command: process.execPath, prefixArgs: [envPath] };
  }
  const nodeDir = path.dirname(process.execPath);
  const siblingNpmCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(siblingNpmCli)) {
    return { command: process.execPath, prefixArgs: [siblingNpmCli] };
  }
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefixArgs: [] };
}

// 子进程只保留系统运行所需变量，主动剔除模型密钥、访问密码和 GitHub Token。
export function safeChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const allow = [
    'PATH',
    'Path',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'HOME',
    'USERPROFILE',
    'TEMP',
    'TMP',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
  ];
  for (const key of allow) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.CI = '1';
  env.NO_COLOR = '1';
  env.npm_config_update_notifier = 'false';
  return env;
}

function appendLimited(current: string, chunk: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(current, 'utf8') >= maxBytes) {
    return { text: current, truncated: true };
  }
  const currentBytes = Buffer.from(current, 'utf8');
  const remaining = Math.max(0, maxBytes - currentBytes.length);
  if (chunk.length <= remaining) {
    return { text: current + chunk.toString('utf8'), truncated: false };
  }
  const combined = Buffer.concat([currentBytes, chunk.subarray(0, remaining)]);
  return { text: combined.toString('utf8'), truncated: true };
}

export function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      });
    } catch {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    // taskkill 在某些受限环境可能没有权限；至少终止 npm 主进程，避免永久悬挂。
    setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
    }, 800).unref?.();
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }, 1000).unref();
}

// 命令执行入口只接受固定 commandId 白名单，不接收模型生成的任意 shell 字符串。
export function runAllowedCommand(input: RunAllowedCommandInput): Promise<CommandResult> {
  const policy = COMMAND_POLICIES[input.commandId];
  if (!policy) {
    return Promise.reject(new WorkspaceError('COMMAND_NOT_ALLOWED', '命令不在允许白名单中', 403));
  }
  if (policy.requiresApproval && !input.approved) {
    return Promise.reject(new WorkspaceError('COMMAND_APPROVAL_REQUIRED', '执行该命令需要人工审批', 403));
  }
  if (!getProjectExecutionSettings(input.projectId).trusted) {
    return Promise.reject(new WorkspaceError('PROJECT_UNTRUSTED', '项目尚未标记为可信，禁止执行项目脚本', 403));
  }

  const invocation = resolveNpmInvocation();
  const args = [...invocation.prefixArgs, ...policy.args];
  const displayCommand = ['npm', ...policy.args].join(' ');
  const startedAt = Date.now();
  const maxOutput = config.code.maxOutputBytes;
  const timeoutMs = config.code.commandTimeoutMs;

  return new Promise((resolve) => {
    if (input.signal?.aborted) {
      const id = recordCommandRun({
        projectId: input.projectId,
        taskId: input.taskId,
        runId: input.runId,
        commandId: input.commandId,
        command: displayCommand,
        args: policy.args,
        cwd: '.',
        status: 'cancelled',
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        truncated: false,
        durationMs: 0,
      });
      resolve({
        id,
        commandId: input.commandId,
        command: displayCommand,
        args: policy.args,
        status: 'cancelled',
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        truncated: false,
        durationMs: 0,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let child: ChildProcess | null = null;

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    };

    const finish = (status: CommandResult['status'], exitCode: number | null, errorText?: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (errorText) stderr = (stderr ? stderr + '\n' : '') + errorText;
      const durationMs = Date.now() - startedAt;
      const id = recordCommandRun({
        projectId: input.projectId,
        taskId: input.taskId,
        runId: input.runId,
        commandId: input.commandId,
        command: displayCommand,
        args: policy.args,
        cwd: '.',
        status,
        exitCode,
        stdout,
        stderr,
        timedOut,
        truncated,
        durationMs,
      });
      resolve({
        id,
        commandId: input.commandId,
        command: displayCommand,
        args: policy.args,
        status,
        exitCode,
        stdout,
        stderr,
        timedOut,
        truncated,
        durationMs,
      });
    };

    const onAbort = (): void => {
      cancelled = true;
      if (child) killProcessTree(child);
    };

    try {
      child = spawn(invocation.command, args, {
        cwd: input.workspace.root,
        env: safeChildEnv(),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish('failed', null, '启动命令失败：' + (error as Error).message);
      return;
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const next = appendLimited(stdout, chunk, maxOutput);
      stdout = next.text;
      if (next.truncated) truncated = true;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const next = appendLimited(stderr, chunk, maxOutput);
      stderr = next.text;
      if (next.truncated) truncated = true;
    });
    child.on('error', (error) => finish('failed', null, error.message));
    child.on('close', (code: number | null) => {
      if (timedOut) finish('timed_out', code, '命令执行超时');
      else if (cancelled) finish('cancelled', code, '用户取消执行');
      else finish(code === 0 ? 'succeeded' : 'failed', code);
    });

    input.signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      if (child) killProcessTree(child);
    }, timeoutMs);
    timer.unref?.();
  });
}
