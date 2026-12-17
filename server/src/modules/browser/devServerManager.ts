/**
 * 文件说明：开发服务器管理器：安全启动 Workspace 的 dev/start 脚本、等待就绪并在验证后终止。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { config } from '../../config.ts';
import {
  killProcessTree,
  resolveNpmInvocation,
  safeChildEnv,
} from '../workspace/commandRunner.ts';
import { readTextFile, WorkspaceError, type Workspace } from '../workspace/workspaceManager.ts';
import { BrowserError } from './errors.ts';

export type DevServerHandle = {
  origin: string;
  port: number;
  command: string;
  stop: () => Promise<void>;
  logs: () => string;
};

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

async function findFreePort(start: number): Promise<number> {
  for (let port = start; port <= Math.min(start + 50, 65535); port += 1) {
    if (await canListen(port)) return port;
  }
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}


function splitScript(script: string): string[] {
  const matches = script.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return matches.map((item) => item.replace(/^['"]|['"]$/g, ''));
}

function resolveDevInvocation(
  workspace: Workspace,
  scripts: Record<string, unknown>,
  hasDev: boolean,
  port: number,
): { command: string; args: string[]; displayCommand: string } {
  const npmArgs = hasDev
    ? ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port)]
    : ['start'];
  const scriptName = hasDev ? 'dev' : 'start';
  const script = typeof scripts[scriptName] === 'string' ? String(scripts[scriptName]).trim() : '';
  const tokens = splitScript(script);
  const first = path.basename(tokens[0] ?? '').toLowerCase();
  if (first === 'node' || first === 'node.exe') {
    return {
      command: process.execPath,
      args: tokens.slice(1),
      displayCommand: 'node ' + tokens.slice(1).join(' '),
    };
  }
  if (first === 'vite' || first === 'vite.cmd') {
    const viteBin = path.join(workspace.root, 'node_modules', 'vite', 'bin', 'vite.js');
    if (fs.existsSync(viteBin)) {
      const args = [viteBin, ...tokens.slice(1), '--host', '127.0.0.1', '--port', String(port)];
      return { command: process.execPath, args, displayCommand: 'vite ' + tokens.slice(1).join(' ') + ' --host 127.0.0.1 --port ' + port };
    }
  }
  const invocation = resolveNpmInvocation();
  return {
    command: invocation.command,
    args: [...invocation.prefixArgs, ...npmArgs],
    displayCommand: ['npm', ...npmArgs].join(' '),
  };
}

function appendLimited(current: string, chunk: Buffer, maxBytes = 30000): string {
  if (Buffer.byteLength(current, 'utf8') >= maxBytes) return current;
  return (current + chunk.toString('utf8')).slice(-maxBytes);
}

// 启动项目自带 dev/start 脚本；优先直接启动 node/vite，减少 npm 包装和进程残留。
export async function startWorkspaceDevServer(
  workspace: Workspace,
  input: { preferredPort?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<DevServerHandle> {
  let scripts: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(readTextFile(workspace, 'package.json')) as { scripts?: Record<string, unknown> };
    scripts = pkg.scripts ?? {};
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'WORKSPACE_FILE_NOT_FOUND') {
      throw new BrowserError('BROWSER_SERVER_SCRIPT_MISSING', '项目没有 package.json，无法启动开发服务器', 409);
    }
    throw error;
  }

  const hasDev = typeof scripts.dev === 'string' && scripts.dev.trim().length > 0;
  const hasStart = typeof scripts.start === 'string' && scripts.start.trim().length > 0;
  if (!hasDev && !hasStart) {
    throw new BrowserError('BROWSER_SERVER_SCRIPT_MISSING', 'package.json 中没有 dev 或 start 脚本，无法启动网站', 409);
  }

  const port = await findFreePort(input.preferredPort ?? config.browser.devPort);
  const { command: executable, args, displayCommand } = resolveDevInvocation(workspace, scripts, hasDev, port);
  const env = safeChildEnv();
  env.PORT = String(port);
  env.HOST = '127.0.0.1';
  env.BROWSER = 'none';
  env.VITE_HOST = '127.0.0.1';

  let stdout = '';
  let stderr = '';
  let exited = false;
  let exitCode: number | null = null;
  let stopRequested = false;
  const child: ChildProcess = spawn(executable, args, {
    cwd: workspace.root,
    env,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => { stdout = appendLimited(stdout, chunk); });
  child.stderr?.on('data', (chunk: Buffer) => { stderr = appendLimited(stderr, chunk); });
  child.on('close', (code) => { exited = true; exitCode = code; });

  const stop = async (): Promise<void> => {
    if (exited) return;
    stopRequested = true;
    killProcessTree(child);
    setTimeout(() => {
      if (child.exitCode === null) {
        try { child.kill(); } catch { /* ignore */ }
      }
    }, 250).unref?.();
    await new Promise<void>((resolve) => {
      if (exited) return resolve();
      const timer = setTimeout(resolve, 1500);
      child.once('close', () => { clearTimeout(timer); resolve(); });
    });
  };

  const origin = `http://127.0.0.1:${port}`;
  const timeoutMs = input.timeoutMs ?? config.browser.devStartTimeoutMs;
  const deadline = Date.now() + timeoutMs;
  const onAbort = (): void => { void stop(); };
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (Date.now() < deadline) {
      if (input.signal?.aborted) throw new BrowserError('BROWSER_SERVER_CANCELLED', '开发服务器启动已取消', 499);
      if (exited && !stopRequested) {
        throw new BrowserError('BROWSER_SERVER_FAILED', '开发服务器提前退出（exit=' + String(exitCode) + '）', 502, {
          stdout: stdout.slice(-4000),
          stderr: stderr.slice(-4000),
          command: displayCommand,
        });
      }
      try {
        const response = await fetch(origin + '/', { signal: AbortSignal.timeout(1000) });
        if (response.status >= 100 && response.status < 600) {
          return {
            origin,
            port,
            command: displayCommand,
            stop,
            logs: () => (stdout + (stderr ? '\n[stderr]\n' + stderr : '')).slice(-8000),
          };
        }
      } catch {
        /* 服务尚未监听 */
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new BrowserError('BROWSER_SERVER_TIMEOUT', `开发服务器在 ${timeoutMs}ms 内未就绪`, 504, {
      stdout: stdout.slice(-4000),
      stderr: stderr.slice(-4000),
      command: displayCommand,
    });
  } catch (error) {
    await stop();
    throw error;
  } finally {
    input.signal?.removeEventListener('abort', onAbort);
  }
}
