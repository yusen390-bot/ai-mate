/**
 * V1.3 端到端验收
 *
 * 默认模式（确定性模型替身）：
 *   - 使用真实 SQLite、真实 Workspace、真实文件工具、真实 Executor、真实 npm test、真实 Verification
 *   - 仅模型 HTTP 响应由固定 JSON 动作序列提供，便于离线、可重复验收
 *
 * --live 模式：
 *   - 不替换 fetch，使用 .env 中配置的真实 OpenAI 兼容模型（默认 DeepSeek）
 *   - 仍然使用内存数据库和独立临时 Workspace，不污染正式项目数据
 */
import fs from 'node:fs';
import path from 'node:path';

const live = process.argv.includes('--live');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const tempRoot = fs.mkdtempSync(path.join(process.cwd(), '.v13-e2e-' + stamp + '-'));
process.env.DB_FILE = ':memory:';
process.env.WORKSPACE_ROOT = tempRoot;
process.env.CODE_MAX_ITERATIONS = process.env.CODE_MAX_ITERATIONS || '8';
process.env.CODE_MAX_REPAIR_ATTEMPTS = process.env.CODE_MAX_REPAIR_ATTEMPTS || '2';
process.env.CODE_COMMAND_TIMEOUT_MS = process.env.CODE_COMMAND_TIMEOUT_MS || '30000';
process.env.CODE_AGENT_TIMEOUT_MS = process.env.CODE_AGENT_TIMEOUT_MS || '120000';

const originalFetch = globalThis.fetch;
let fixtureIndex = 0;
const fixtureActions = [
  JSON.stringify({
    action: 'create_file',
    path: 'math.mjs',
    content: 'export function multiply(a, b) { return a * b; }\n',
  }),
  JSON.stringify({
    action: 'create_file',
    path: 'math.test.mjs',
    content:
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { multiply } from './math.mjs';\ntest('multiply', () => assert.equal(multiply(6, 7), 42));\n",
  }),
  JSON.stringify({ action: 'finish', summary: '实现乘法函数并通过测试' }),
];

function installFixtureModel() {
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as { messages?: { role: string; content: string }[] })
        : null;
    const system = body?.messages?.find((message) => message.role === 'system')?.content ?? '';
    const content = system.includes('执行结果整理助手')
      ? '# V1.3 E2E 执行报告\n\n已创建 math.mjs 与 math.test.mjs，真实运行 npm test 并通过 Verification。'
      : fixtureActions[fixtureIndex++] ?? JSON.stringify({ action: 'finish', summary: 'done' });
    return new Response(
      JSON.stringify({ model: 'fixture-model', choices: [{ message: { content } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
}

let closeDb: (() => void) | null = null;
let passed = false;

try {
  if (!live) {
    process.env.MODEL_API_KEY = 'fixture-key';
    process.env.MODEL_BASE_URL = 'http://fixture.local/v1';
    process.env.MODEL_NAME = 'fixture-model';
    installFixtureModel();
  }

  const db = await import('../src/db.ts');
  const workspaceModule = await import('../src/modules/workspace/workspaceManager.ts');
  const executor = await import('../src/services/executor.ts');
  const executionRepo = await import('../src/modules/execution/repository.ts');
  const configModule = await import('../src/config.ts');
  closeDb = db.closeDb;

  console.log('=== AI Mate V1.3 端到端验收 ===');
  console.log('模式：' + (live ? '真实模型（--live）' : '确定性模型替身（真实文件/命令/验证）'));
  if (live) {
    console.log('模型服务：' + configModule.config.model.baseUrl + ' / ' + configModule.config.model.name);
    if (!configModule.isModelConfigured()) {
      throw new Error('未配置 MODEL_API_KEY；请先在项目根目录 .env 设置密钥，或去掉 --live 运行离线验收');
    }
  }

  const project = db.createProject({ title: 'V1.3 E2E：乘法函数', goal: '在隔离工作区实现 multiply(a,b) 并通过自动化测试' });
  const workspace = workspaceModule.getOrCreateWorkspace(project.id);
  workspaceModule.writeTextFile(
    workspace,
    'package.json',
    JSON.stringify({ name: 'ai-mate-v13-e2e', private: true, type: 'module', scripts: { test: 'node --test' } }),
  );
  const task = db.createTask(project.id, {
    title: '实现乘法函数并编写自动化测试',
    description: '在 Workspace 创建 math.mjs（导出 multiply）和 math.test.mjs（验证 6*7=42），运行 npm test。',
    tool: 'code',
    acceptanceCriteria: 'npm test 退出码为 0，math.mjs 与 math.test.mjs 真实存在',
  });
  db.updateProject(project.id, { status: 'running' });

  console.log('项目 #' + project.id + '，任务 #' + task.id + '，Workspace=' + workspace.workspaceKey);
  const outcome = await executor.runProject(project.id);
  console.log('执行器：' + outcome.message);

  const finalProject = db.getProject(project.id);
  const finalTask = db.getTask(task.id);
  const files = workspaceModule.listWorkspaceFiles(workspace);
  const runs = db.listRuns(task.id);
  const artifacts = db.listArtifacts(project.id);
  const commands = executionRepo.listCommandRuns(project.id);
  const verifications = executionRepo.listVerificationResults(project.id);
  const changes = executionRepo.listFileChanges(project.id);
  const steps = executionRepo.listAgentSteps(project.id);

  console.log('项目状态：' + finalProject?.status + '；任务状态：' + finalTask?.status);
  if (finalTask?.lastError) console.log('失败原因：' + finalTask.lastError);
  for (const run of runs) {
    if (run.error) console.log('Run #' + run.id + ' 错误：' + run.error);
  }
  console.log('Workspace 文件：' + files.map((file) => file.path + '(' + file.size + 'B)').join(', '));
  console.log('Agent 步骤：' + steps.length + '；工具调用记录：' + executionRepo.listToolCalls(project.id).length);
  console.log('文件修改记录：' + changes.length + '；Artifact：' + artifacts.length);
  for (const command of commands) {
    console.log('命令：' + command.command + '；status=' + command.status + '；exit=' + String(command.exitCode));
  }
  for (const verification of verifications) {
    console.log('Verification：' + (verification.passed ? '通过' : '未通过') + '；' + verification.summary);
  }

  passed =
    finalProject?.status === 'done' &&
    finalTask?.status === 'succeeded' &&
    files.some((file) => file.path === 'math.mjs') &&
    files.some((file) => file.path === 'math.test.mjs') &&
    commands.some((command) => command.commandId === 'npm_test' && command.exitCode === 0 && command.status === 'succeeded') &&
    verifications.some((verification) => verification.passed) &&
    runs.some((run) => run.status === 'succeeded') &&
    artifacts.some((artifact) => artifact.type === 'diff') &&
    artifacts.some((artifact) => artifact.type === 'execution_report');
} catch (error) {
  console.error('E2E 执行异常：' + (error instanceof Error ? error.stack ?? error.message : String(error)));
} finally {
  globalThis.fetch = originalFetch;
  try {
    closeDb?.();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    /* Windows 文件句柄释放偶有延迟，不覆盖验收结论 */
  }
}

if (passed) {
  console.log('✅ V1.3 E2E 通过');
} else {
  console.error('❌ V1.3 E2E 未通过');
  process.exitCode = 1;
}
