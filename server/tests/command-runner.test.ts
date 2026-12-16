import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodeCommandId } from '../../shared/types.ts';
import { createProject } from '../src/db.ts';
import { listCommandRuns } from '../src/modules/execution/repository.ts';
import { runAllowedCommand } from '../src/modules/workspace/commandRunner.ts';
import { getOrCreateWorkspace, writeTextFile } from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

const envKeys = ['WORKSPACE_ROOT', 'CODE_COMMAND_TIMEOUT_MS', 'CODE_MAX_OUTPUT_BYTES', 'MODEL_API_KEY'];
const envBackup: Record<string, string | undefined> = {};
let tempRoot = '';

beforeEach(() => {
  resetDatabase();
  for (const key of envKeys) envBackup[key] = process.env[key];
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-command-'));
  process.env.WORKSPACE_ROOT = tempRoot;
  delete process.env.CODE_COMMAND_TIMEOUT_MS;
  delete process.env.CODE_MAX_OUTPUT_BYTES;
});

afterEach(() => {
  for (const key of envKeys) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function setup() {
  const project = createProject({ title: '命令测试', goal: '测试固定命令白名单' });
  const workspace = getOrCreateWorkspace(project.id);
  return { project, workspace };
}

describe('固定命令执行器', () => {
  it('拒绝白名单外命令；未获审批时拒绝 npm install', async () => {
    const { project, workspace } = setup();
    await expect(
      runAllowedCommand({ commandId: 'rm_rf' as CodeCommandId, workspace, projectId: project.id }),
    ).rejects.toMatchObject({ code: 'COMMAND_NOT_ALLOWED' });
    await expect(
      runAllowedCommand({ commandId: 'npm_install', workspace, projectId: project.id, approved: false }),
    ).rejects.toMatchObject({ code: 'COMMAND_APPROVAL_REQUIRED' });
    expect(listCommandRuns(project.id)).toHaveLength(0);
  });

  it('真实运行 npm test，过滤模型密钥并记录退出码与输出', async () => {
    const { project, workspace } = setup();
    process.env.MODEL_API_KEY = 'must-not-reach-child';
    writeTextFile(
      workspace,
      'package.json',
      JSON.stringify({ name: 'command-test', private: true, scripts: { test: 'node check.mjs' } }),
    );
    writeTextFile(
      workspace,
      'check.mjs',
      "if (process.env.MODEL_API_KEY) { console.error('SECRET_LEAKED'); process.exit(9); }\nconsole.log('child-safe-ok');\n",
    );

    const result = await runAllowedCommand({
      commandId: 'npm_test',
      workspace,
      projectId: project.id,
      approved: true,
    });
    expect(result.status).toBe('succeeded');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('child-safe-ok');
    expect(result.stderr).not.toContain('SECRET_LEAKED');

    const records = listCommandRuns(project.id);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ commandId: 'npm_test', exitCode: 0, status: 'succeeded' });
  });

  it('失败退出码被保留，超时会终止命令，输出会被截断', async () => {
    const { project, workspace } = setup();
    writeTextFile(workspace, 'fail.mjs', 'process.exit(3);\n');
    writeTextFile(workspace, 'package.json', JSON.stringify({ private: true, scripts: { test: 'node fail.mjs' } }));
    const failed = await runAllowedCommand({ commandId: 'npm_test', workspace, projectId: project.id });
    expect(failed.status).toBe('failed');
    expect(failed.exitCode).toBe(3);

    writeTextFile(workspace, 'slow.mjs', "setTimeout(() => console.log('late'), 250);\n");
    writeTextFile(workspace, 'package.json', JSON.stringify({ private: true, scripts: { test: 'node slow.mjs' } }));
    process.env.CODE_COMMAND_TIMEOUT_MS = '50';
    const timedOut = await runAllowedCommand({ commandId: 'npm_test', workspace, projectId: project.id });
    expect(timedOut.status).toBe('timed_out');
    expect(timedOut.timedOut).toBe(true);
    delete process.env.CODE_COMMAND_TIMEOUT_MS;

    writeTextFile(workspace, 'loud.mjs', "console.log('x'.repeat(500));\n");
    writeTextFile(workspace, 'package.json', JSON.stringify({ private: true, scripts: { test: 'node loud.mjs' } }));
    process.env.CODE_MAX_OUTPUT_BYTES = '24';
    const truncated = await runAllowedCommand({ commandId: 'npm_test', workspace, projectId: project.id });
    expect(truncated.status).toBe('succeeded');
    expect(truncated.truncated).toBe(true);
    expect(Buffer.byteLength(truncated.stdout, 'utf8')).toBeLessThanOrEqual(24);
  });

  it('取消信号能够终止正在执行的命令', async () => {
    const { project, workspace } = setup();
    writeTextFile(workspace, 'slow.mjs', "setTimeout(() => console.log('late'), 300);\n");
    writeTextFile(workspace, 'package.json', JSON.stringify({ private: true, scripts: { test: 'node slow.mjs' } }));
    const controller = new AbortController();
    const running = runAllowedCommand({
      commandId: 'npm_test',
      workspace,
      projectId: project.id,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 30);
    const result = await running;
    expect(result.status).toBe('cancelled');
  });
});
