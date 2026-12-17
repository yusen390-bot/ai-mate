import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addArtifact,
  createProject,
  createTask,
  finishRun,
  listArtifacts,
  recordRunStart,
  setTaskStatus,
  updateProject,
} from '../src/db.ts';
import {
  confirmArchitecture,
  saveManualArchitecture,
} from '../src/modules/architecture/repository.ts';
import {
  confirmRequirement,
  saveManualRequirement,
} from '../src/modules/requirement/repository.ts';
import { generateProjectDelivery, getDeliveryReport } from '../src/modules/delivery/deliveryService.ts';
import { analyzeWorkspaceDatabase } from '../src/modules/delivery/databaseInspector.ts';
import { recordBrowserCheck } from '../src/modules/browser/repository.ts';
import {
  recordCommandRun,
  recordVerification,
} from '../src/modules/execution/repository.ts';
import {
  commitWorkspaceChanges,
  ensureWorkspaceGit,
  listWorkspaceGitLog,
} from '../src/modules/git/gitService.ts';
import {
  getOrCreateWorkspace,
  listWorkspaceFiles,
  readTextFile,
  writeTextFile,
} from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-delivery-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('最终交付系统', () => {
  it('自动生成完整交付文档、Artifact、数据库/API/验证报告并纳入 Git', async () => {
    const project = createProject({ title: 'Todo 全栈网站', goal: '实现一个可测试的待办事项网站' });
    const requirement = saveManualRequirement(project.id, project.goal, {
      functionalRequirements: ['用户可以新增和完成待办事项'],
      constraints: ['使用 Node.js 与 SQLite'],
      acceptanceCriteria: ['浏览器中新增待办后列表显示该事项'],
      openQuestions: ['是否需要多用户登录？'],
    });
    confirmRequirement(project.id);
    const architecture = saveManualArchitecture(project.id, requirement.id, {
      summary: '零依赖 Node HTTP + SQLite + 静态前端',
      techStack: ['Node.js', 'SQLite', 'HTML', 'JavaScript'],
      modules: [{ name: 'TodoService', responsibility: '管理待办事项' }],
      dataModel: [{ name: 'todos', fields: ['id INTEGER', 'title TEXT'], description: '待办事项表' }],
      api: [{ method: 'GET', path: '/api/todos', description: '获取待办列表' }],
      risks: ['未实现登录鉴权'],
    });
    confirmArchitecture(project.id);

    const task = createTask(project.id, { title: '实现待办网站', tool: 'code', acceptanceCriteria: '测试与浏览器验证通过' });
    const runId = recordRunStart(task.id, 1, '{}');
    const workspace = getOrCreateWorkspace(project.id);
    writeTextFile(workspace, 'package.json', JSON.stringify({ name: 'todo-site', private: true, scripts: { dev: 'node server.mjs', test: 'node --test' } }));
    writeTextFile(workspace, 'Dockerfile', 'FROM node:24-bookworm-slim\nWORKDIR /app\nCOPY . .\nCMD ["node","server.mjs"]\n');
    writeTextFile(workspace, 'migrations/001_init.sql', 'CREATE TABLE IF NOT EXISTS todos (\n  id INTEGER PRIMARY KEY,\n  title TEXT NOT NULL,\n  done INTEGER NOT NULL DEFAULT 0\n);\n');
    writeTextFile(workspace, 'server.mjs', "console.log('todo server');\n");
    await ensureWorkspaceGit(workspace);
    await commitWorkspaceChanges(workspace, { taskId: task.id, runId, actor: 'agent', message: 'agent: implement todo site' });

    recordCommandRun({
      projectId: project.id,
      taskId: task.id,
      runId,
      commandId: 'npm_test',
      command: 'npm test',
      args: ['test'],
      cwd: '.',
      status: 'succeeded',
      exitCode: 0,
      stdout: '2 tests passed',
      stderr: '',
      timedOut: false,
      truncated: false,
      durationMs: 42,
    });
    recordVerification({
      projectId: project.id,
      taskId: task.id,
      runId,
      passed: true,
      summary: 'Verification 通过：文件修改已落地，1 个命令通过',
      checks: [{ name: 'command:npm_test', passed: true, message: 'exit 0' }],
      commands: [],
    });
    recordBrowserCheck({
      projectId: project.id,
      taskId: task.id,
      runId,
      url: 'http://127.0.0.1:4173/',
      status: 'passed',
      title: 'Todo',
      checks: [{ name: 'browser:homepage', passed: true, message: 'HTTP 200' }],
      consoleErrors: [],
      networkErrors: [],
      interactions: [{ action: 'click', status: 'passed', target: '#add', detail: '执行成功' }],
      durationMs: 120,
    });
    finishRun(runId, 'succeeded', 'done', null);
    setTaskStatus(task.id, 'succeeded');
    updateProject(project.id, { status: 'done' });
    addArtifact({ taskId: task.id, projectId: project.id, type: 'report', name: 'old.md', content: 'old' });

    const analysis = analyzeWorkspaceDatabase(workspace);
    expect(analysis.tables.find((table) => table.name === 'todos')?.columns).toContain('title TEXT');

    const delivery = await generateProjectDelivery(project.id);
    expect(delivery.docs).toHaveLength(10);
    expect(delivery.docs.map((doc) => doc.key)).toEqual(
      expect.arrayContaining(['architecture', 'database', 'api', 'environment', 'install', 'tests', 'verification', 'issues', 'deployment', 'summary']),
    );
    expect(delivery.gitCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(listWorkspaceFiles(workspace).map((file) => file.path)).toEqual(
      expect.arrayContaining([
        'docs/ai-mate-delivery/architecture.md',
        'docs/ai-mate-delivery/database.md',
        'docs/ai-mate-delivery/api.md',
        'docs/ai-mate-delivery/deployment.md',
        'docs/ai-mate-delivery/delivery-summary.md',
      ]),
    );
    expect(readTextFile(workspace, 'docs/ai-mate-delivery/database.md')).toContain('todos');
    expect(readTextFile(workspace, 'docs/ai-mate-delivery/api.md')).toContain('GET /api/todos');
    expect(readTextFile(workspace, 'docs/ai-mate-delivery/known-issues.md')).toContain('是否需要多用户登录');
    expect(readTextFile(workspace, 'docs/ai-mate-delivery/test-report.md')).toContain('npm test');
    expect(readTextFile(workspace, 'docs/ai-mate-delivery/delivery-summary.md')).toContain('最终交付报告');

    const artifacts = listArtifacts(project.id);
    expect(artifacts.filter((artifact) => artifact.type.startsWith('delivery_')).length).toBe(10);
    expect(getDeliveryReport(project.id)?.docs).toHaveLength(10);
    const gitLog = await listWorkspaceGitLog(workspace, 10);
    expect(gitLog.some((commit) => commit.message.includes('delivery'))).toBe(true);

    const again = await generateProjectDelivery(project.id);
    expect(again.docs).toHaveLength(10);
    expect(listArtifacts(project.id).filter((artifact) => artifact.type.startsWith('delivery_')).length).toBe(10);
  }, 30000);
});
