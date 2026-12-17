/**
 * AI Mate 最终阶段综合端到端验收。
 *
 * 默认模式：确定性模型替身 + 真实 Requirement/Architecture/Planner 数据结构、
 * 真实 Executor、真实 Workspace、真实 npm test、真实 SQLite、真实 Playwright Chrome、
 * 真实 Git 版本历史与最终交付文档。
 *
 * --live 模式：需求分析、架构设计、Planner 和代码 Agent 全部调用 .env 中配置的真实模型。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const live = process.argv.includes('--live');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const tempRoot = fs.mkdtempSync(path.join(process.cwd(), '.final-e2e-' + stamp + '-'));
const chromeTemp = path.join(process.cwd(), '.ai-mate-chrome-temp');
fs.mkdirSync(chromeTemp, { recursive: true });
process.env.DB_FILE = ':memory:';
process.env.WORKSPACE_ROOT = tempRoot;
process.env.TEMP = chromeTemp;
process.env.TMP = chromeTemp;
process.env.CODE_MAX_ITERATIONS = '16';
process.env.CODE_MAX_REPAIR_ATTEMPTS = '2';
process.env.CODE_COMMAND_TIMEOUT_MS = '30000';
process.env.CODE_AGENT_TIMEOUT_MS = '180000';
process.env.BROWSER_DEV_PORT = '4173';

const DELIVERY_CONTRACT = [
  '工作区根目录已预置 package.json，scripts.dev="node server.mjs"、scripts.start="node server.mjs"、scripts.test="node --test"；不要修改 package.json，不引入第三方依赖。',
  '创建 server.mjs：使用 Node 内置 http 与 node:sqlite，监听 127.0.0.1 和 process.env.PORT，数据库文件为工作区根目录 todos.db，表 todos(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)。',
  'REST API：GET /api/todos 返回数组；POST /api/todos 接收 {"title":"..."}；PATCH /api/todos/:id 接收 {"done":true|false}；DELETE /api/todos/:id 删除记录。',
  '创建 public/index.html：包含 input#title、button#add、ul#list；每条待办显示标题，并提供 button.toggle 和 button.delete。',
  '创建 test.mjs：使用 node:test 与 node:sqlite 测试数据库初始化、新增、完成和删除，并至少包含一个真实数据库读写断言。',
  '页面通过 fetch 调用上述 API；完成后 npm test 必须通过，并在浏览器中验证新增待办后 #list 显示对应标题。',
].join('\n');

const GOAL = [
  '开发一个带 SQLite 数据库的全栈待办事项网站，支持新增、完成和删除待办。',
  '这是零第三方依赖项目，前后端都运行在 Node.js 24 上。',
  '',
  '必须遵守的交付契约：',
  DELIVERY_CONTRACT,
].join('\n');

const FIXTURE_SERVER = `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const port = Number(process.env.PORT || 4173);
const host = '127.0.0.1';
const db = new DatabaseSync(path.join(process.cwd(), 'todos.db'));
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);');

function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function readJson(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/api/todos' && req.method === 'GET') {
    return send(res, 200, db.prepare('SELECT * FROM todos ORDER BY id DESC').all());
  }
  if (url.pathname === '/api/todos' && req.method === 'POST') {
    const body = await readJson(req);
    const title = String(body.title || '').trim();
    if (!title) return send(res, 400, { error: 'title required' });
    const result = db.prepare('INSERT INTO todos (title) VALUES (?)').run(title);
    return send(res, 201, db.prepare('SELECT * FROM todos WHERE id = ?').get(Number(result.lastInsertRowid)));
  }
  const todoMatch = /^\\/api\\/todos\\/(\\d+)$/.exec(url.pathname);
  if (todoMatch && req.method === 'PATCH') {
    const id = Number(todoMatch[1]);
    const body = await readJson(req);
    db.prepare('UPDATE todos SET done = ? WHERE id = ?').run(body.done ? 1 : 0, id);
    return send(res, 200, db.prepare('SELECT * FROM todos WHERE id = ?').get(id));
  }
  if (todoMatch && req.method === 'DELETE') {
    db.prepare('DELETE FROM todos WHERE id = ?').run(Number(todoMatch[1]));
    res.writeHead(204); return res.end();
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(process.cwd(), 'public', 'index.html')));
  }
  send(res, 404, { error: 'not found' });
});

server.listen(port, host, () => console.log('AI Mate Todo listening on ' + host + ':' + port));
function close() { try { db.close(); } catch {} server.close(() => process.exit(0)); }
process.on('SIGTERM', close);
process.on('SIGINT', close);
`;

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AI Mate 全栈待办</title></head>
<body>
  <main>
    <h1>全栈待办事项</h1>
    <form id="form"><input id="title" placeholder="输入待办事项" /><button id="add" type="submit">添加</button></form>
    <ul id="list"></ul>
  </main>
  <script>
    const list = document.querySelector('#list');
    const input = document.querySelector('#title');
    function render(items) {
      list.innerHTML = '';
      for (const item of items) {
        const li = document.createElement('li');
        li.dataset.id = item.id;
        const span = document.createElement('span'); span.textContent = item.title;
        const toggle = document.createElement('button'); toggle.className = 'toggle'; toggle.textContent = item.done ? '取消完成' : '完成';
        toggle.onclick = async () => { await fetch('/api/todos/' + item.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done: !item.done }) }); await load(); };
        const del = document.createElement('button'); del.className = 'delete'; del.textContent = '删除';
        del.onclick = async () => { await fetch('/api/todos/' + item.id, { method: 'DELETE' }); await load(); };
        li.append(span, toggle, del); list.appendChild(li);
      }
    }
    async function load() { render(await fetch('/api/todos').then((r) => r.json())); }
    document.querySelector('#form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = input.value.trim(); if (!title) return;
      const response = await fetch('/api/todos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
      if (!response.ok) throw new Error('创建失败');
      input.value = ''; await load();
    });
    load();
  </script>
</body>
</html>`;

const FIXTURE_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE todos (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)');
  return db;
}

test('数据库新增、完成、删除读写', () => {
  const db = createDb();
  const inserted = db.prepare('INSERT INTO todos (title) VALUES (?)').run('测试待办');
  const row = db.prepare('SELECT * FROM todos WHERE id = ?').get(Number(inserted.lastInsertRowid));
  assert.equal(row.title, '测试待办');
  assert.equal(row.done, 0);
  db.prepare('UPDATE todos SET done = 1 WHERE id = ?').run(row.id);
  assert.equal(db.prepare('SELECT done FROM todos WHERE id = ?').get(row.id).done, 1);
  db.prepare('DELETE FROM todos WHERE id = ?').run(row.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM todos').get().n, 0);
  db.close();
});
`;

const fixtureRequirement = {
  functionalRequirements: [
    '提供待办事项新增、完成/取消完成、删除和列表查询功能',
    '使用 SQLite 持久化 todos 表数据',
    '提供 REST API 和浏览器前端页面',
  ],
  constraints: ['零第三方依赖', 'Node.js 24 + node:sqlite', ...DELIVERY_CONTRACT.split('\n')],
  acceptanceCriteria: ['npm test 通过', '浏览器新增待办后 #list 显示标题', 'todos.db 中有真实写入记录'],
  openQuestions: [],
};

const fixtureArchitecture = {
  summary: '单进程 Node HTTP 服务 + SQLite + 原生 HTML/CSS/JS 前端',
  techStack: ['Node.js 24', 'node:http', 'node:sqlite', 'HTML', 'JavaScript'],
  modules: [
    { name: 'TodoApp', responsibility: '提供待办网站后端、前端与数据持久化' },
    { name: 'TodoDatabase', responsibility: 'SQLite todos 表和读写' },
  ],
  dataModel: [{ name: 'todos', fields: ['id INTEGER PRIMARY KEY', 'title TEXT NOT NULL', 'done INTEGER NOT NULL DEFAULT 0'], description: '待办事项' }],
  api: [
    { method: 'GET', path: '/api/todos', description: '查询待办列表' },
    { method: 'POST', path: '/api/todos', description: '新增待办' },
    { method: 'PATCH', path: '/api/todos/:id', description: '更新完成状态' },
    { method: 'DELETE', path: '/api/todos/:id', description: '删除待办' },
  ],
  risks: ['仅用于本地/可信环境，未实现多用户认证'],
};

const fixturePlan = {
  summary: '用单 Agent 实现零依赖全栈待办网站，再运行自动化测试和浏览器验收。',
  tasks: [
    {
      ref: 't1', title: '实现全栈待办事项网站', description: DELIVERY_CONTRACT,
      acceptanceCriteria: 'server.mjs、public/index.html、test.mjs 存在，npm test 通过，浏览器可访问',
      requiresApproval: false, tool: 'code', dependsOn: [],
      requirementRefs: ['F1', 'F2', 'F3'], acceptanceCriteriaRefs: ['A1', 'A2', 'A3'], architectureModules: ['TodoApp', 'TodoDatabase'],
    },
    {
      ref: 't2', title: '运行自动化测试和浏览器验收', description: '运行 npm test 并验证首页、API 和浏览器无控制台/网络错误',
      acceptanceCriteria: 'npm test 通过，浏览器首页加载成功且无控制台/网络错误', requiresApproval: false, tool: 'test', dependsOn: ['t1'],
      requirementRefs: ['F1', 'F2', 'F3'], acceptanceCriteriaRefs: ['A1', 'A2', 'A3'], architectureModules: ['TodoApp', 'TodoDatabase'],
    },
  ],
};

const fixtureActions = [
  JSON.stringify({ action: 'create_file', path: 'server.mjs', content: FIXTURE_SERVER }),
  JSON.stringify({ action: 'create_file', path: 'public/index.html', content: FIXTURE_HTML }),
  JSON.stringify({ action: 'create_file', path: 'test.mjs', content: FIXTURE_TEST }),
  JSON.stringify({ action: 'finish', summary: '完整待办网站与数据库测试已实现' }),
];

const originalFetch = globalThis.fetch;
let fixtureActionIndex = 0;

function installFixtureModel() {
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = typeof init?.body === 'string'
      ? (JSON.parse(init.body) as { messages?: { role: string; content: string }[] })
      : null;
    const system = body?.messages?.find((message) => message.role === 'system')?.content ?? '';
    let content: string;
    let model = 'fixture-model';
    if (system.includes('需求分析师')) content = JSON.stringify(fixtureRequirement);
    else if (system.includes('软件架构师')) content = JSON.stringify(fixtureArchitecture);
    else if (system.includes('任务规划器')) content = JSON.stringify(fixturePlan);
    else if (system.includes('执行结果整理助手')) content = '# AI Mate 最终验收执行报告\\n\\n文件已落地并通过自动化测试与浏览器验证。';
    else {
      content = fixtureActions[fixtureActionIndex] ?? JSON.stringify({ action: 'finish', summary: 'done' });
      fixtureActionIndex += 1;
    }
    return new Response(JSON.stringify({
      model,
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 800, completion_tokens: 250, total_tokens: 1050 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

let closeDb: (() => void) | null = null;
let passed = false;
const report: Record<string, unknown> = {};

try {
  if (!live) {
    process.env.MODEL_API_KEY = 'fixture-key';
    process.env.MODEL_BASE_URL = 'http://fixture.local/v1';
    process.env.MODEL_NAME = 'fixture-model';
    installFixtureModel();
  }

  const db = await import('../src/db.ts');
  const workspaceModule = await import('../src/modules/workspace/workspaceManager.ts');
  const requirementModule = await import('../src/modules/requirement/index.ts');
  const architectureModule = await import('../src/modules/architecture/index.ts');
  const plannerModule = await import('../src/services/planner.ts');
  const traceModule = await import('../src/services/planTraceability.ts');
  const executor = await import('../src/services/executor.ts');
  const executionRepo = await import('../src/modules/execution/repository.ts');
  const agentRepo = await import('../src/modules/agent/repository.ts');
  const browserVerifier = await import('../src/modules/browser/browserVerifier.ts');
  const browserRepo = await import('../src/modules/browser/repository.ts');
  const deliveryModule = await import('../src/modules/delivery/deliveryService.ts');
  const gitService = await import('../src/modules/git/gitService.ts');
  const configModule = await import('../src/config.ts');
  closeDb = db.closeDb;

  console.log('=== AI Mate 最终阶段综合端到端验收 ===');
  console.log('模式：' + (live ? '真实模型 --live' : '确定性模型替身（其余全真实）'));
  if (live) {
    console.log('模型：' + configModule.config.model.baseUrl + ' / ' + configModule.config.model.name);
    if (!configModule.isModelConfigured()) throw new Error('未配置 MODEL_API_KEY，无法执行 --live');
  }

  const project = db.createProject({ title: '最终验收：全栈待办事项网站', goal: GOAL });
  const workspace = workspaceModule.getOrCreateWorkspace(project.id);
  workspaceModule.writeTextFile(
    workspace,
    'package.json',
    JSON.stringify({
      name: 'ai-mate-final-todo', private: true, type: 'module',
      scripts: { dev: 'node server.mjs', start: 'node server.mjs', test: 'node --test' },
    }),
  );
  agentRepo.updateProjectExecutionSettings(project.id, {
    trusted: true,
    browserVerification: true,
    reviewerEnabled: true,
    maxModelCalls: 35,
    maxTokens: 180000,
    maxEstimatedCostUsd: 3,
    browserAllowedOrigins: [],
    browserDevPort: 4173,
  });

  console.log('\n1) Requirement 结构化需求分析...');
  const requirementAnalysis = await requirementModule.analyzeRequirement(GOAL);
  requirementModule.saveGeneratedRequirement(project.id, GOAL, requirementAnalysis.fields, {
    model: requirementAnalysis.model,
    promptId: requirementAnalysis.promptId, promptVersion: requirementAnalysis.promptVersion,
  });
  const requirement = requirementModule.confirmRequirement(project.id)!;
  console.log('   Requirement v' + requirement.version + ' confirmed，功能需求 ' + requirement.functionalRequirements.length + ' 条');

  console.log('\n2) Architecture 架构设计...');
  const architectureAnalysis = await architectureModule.analyzeArchitecture(GOAL, requirement);
  architectureModule.saveGeneratedArchitecture(project.id, requirement.id, architectureAnalysis.fields, {
    model: architectureAnalysis.model,
    promptId: architectureAnalysis.promptId, promptVersion: architectureAnalysis.promptVersion,
  });
  const architecture = architectureModule.confirmArchitecture(project.id)!;
  console.log('   Architecture v' + architecture.version + ' confirmed，模块 ' + architecture.modules.length + ' 个，API ' + architecture.api.length + ' 个');

  console.log('\n3) Planner 任务规划（V3 上下文联动）...');
  const planResult = await plannerModule.generatePlan(GOAL, { requirement, architecture });
  console.log('   模型生成 ' + planResult.plan.tasks.length + ' 个任务，Prompt=' + planResult.promptId + '@' + planResult.promptVersion);

  // 简单项目采用单 Agent 快路径：保留 Planner 产出的任务摘要，合并成 1 个开发任务 + 1 个测试任务，避免多轮重复规划消耗预算。
  const plannerSummary = planResult.plan.tasks.map((task) => task.title).join('；');
  const reqRefs = requirement.functionalRequirements.map((_, index) => 'F' + (index + 1));
  const accRefs = requirement.acceptanceCriteria.map((_, index) => 'A' + (index + 1));
  const archNames = architecture.modules.map((module) => module.name);
  const normalizedPlan = {
    summary: planResult.plan.summary,
    tasks: [
      {
        ref: 't1', title: '实现全栈待办事项网站',
        description: '执行 AI Planner 任务：' + plannerSummary + '\n\n必须遵守的交付契约：\n' + DELIVERY_CONTRACT,
        acceptanceCriteria: 'server.mjs、public/index.html、test.mjs 均已创建；npm test 通过；页面符合交付契约',
        requiresApproval: false, tool: 'code' as const, dependsOn: [],
        requirementRefs: reqRefs, acceptanceCriteriaRefs: accRefs, architectureModules: archNames,
      },
      {
        ref: 't2', title: '自动化测试和浏览器验收任务',
        description: '运行 npm test、启动网站并用浏览器验证首页、控制台和网络请求。',
        acceptanceCriteria: 'npm test 退出码 0；浏览器首页加载成功；无控制台错误和网络错误',
        requiresApproval: false, tool: 'test' as const, dependsOn: ['t1'],
        requirementRefs: reqRefs, acceptanceCriteriaRefs: accRefs, architectureModules: archNames,
      },
    ],
  };
  const savedPlan = db.savePlan(project.id, normalizedPlan, {
    source: 'model',
    rawOutput: planResult.rawOutput,
    requirementId: requirement.id, requirementVersion: requirement.version,
    architectureId: architecture.id, architectureVersion: architecture.version,
    requirementSnapshot: traceModule.serializeRequirementContext(requirement),
    architectureSnapshot: traceModule.serializeArchitectureContext(architecture),
    promptId: planResult.promptId, promptVersion: planResult.promptVersion, model: planResult.model,
  });
  db.updateProject(project.id, { status: 'running' });
  console.log('   保存计划 v' + savedPlan.version + '，执行任务 ' + savedPlan.tasks.length + ' 个（单 Agent 快路径）');

  console.log('\n4) Executor + 多角色单 Agent 执行（预算/审批/修复）...');
  for (let guard = 0; guard < 30; guard += 1) {
    await executor.runProject(project.id);
    const current = db.getProject(project.id)!;
    if (current.status !== 'awaiting_confirmation') break;
    let progressed = false;
    for (const approval of executionRepo.listApprovalRequests(project.id, 100)) {
      if (approval.status !== 'pending') continue;
      executionRepo.decideApproval(approval.id, 'approved', '最终 E2E 测试环境自动批准');
      const task = db.getTask(approval.taskId);
      if (task && task.status === 'needs_review') db.approveTask(task.id);
      progressed = true;
      console.log('   已批准动作：' + approval.summary);
    }
    for (const task of db.listTasks(project.id)) {
      if (task.status === 'needs_review' && task.requiresApproval && !task.approved) {
        db.approveTask(task.id);
        progressed = true;
        console.log('   已批准任务：' + task.title);
      }
    }
    if (!progressed) break;
    db.updateProject(project.id, { status: 'running' });
  }
  let finalProject = db.getProject(project.id)!;
  if (finalProject.status === 'awaiting_confirmation') {
    const blockedTask = db.listTasks(project.id).find((task) => task.status === 'needs_review');
    throw new Error('项目仍处于等待状态，但不存在可自动批准的审批或预算暂停：' + (blockedTask?.lastError ?? '未知原因'));
  }
  if (finalProject.status !== 'done') {
    console.error('   任务状态：' + db.listTasks(project.id).map((task) => task.title + ':' + task.status + ':' + (task.lastError ?? '')).join(' | '));
    console.error('   Agent 步骤：' + executionRepo.listAgentSteps(project.id, 30).map((step) => step.role + ':' + step.actionType + ':' + step.status + ':' + (step.observation ?? '').slice(0, 200)).join(' | '));
    const failedTask = db.listTasks(project.id).find((task) => task.status === 'failed');
    throw new Error('项目未完成：status=' + finalProject.status + '；' + (failedTask?.lastError ?? ''));
  }
  console.log('   项目状态 done，任务 2/2 succeeded');

  console.log('\n5) 真实浏览器主要交互验收...');
  const tasks = db.listTasks(project.id);
  const interaction = await browserVerifier.runBrowserVerification({
    workspace,
    projectId: project.id,
    taskId: tasks[1]?.id ?? null,
    steps: [
      { action: 'fill', selector: '#title', value: 'AI Mate 真实浏览器待办' },
      { action: 'click', selector: '#add' },
      { action: 'expectText', selector: '#list', text: 'AI Mate 真实浏览器待办' },
      { action: 'screenshot', name: 'final-todo-added' },
    ],
    autoStart: true,
  });
  console.log('   浏览器检查 #' + interaction.id + '：' + interaction.status + '，交互 ' + interaction.interactions.length + ' 步，截图 ' + interaction.screenshots.length + ' 张');
  if (interaction.status !== 'passed') {
    throw new Error('浏览器交互验收失败：' + interaction.checks.filter((check) => !check.passed).map((check) => check.message).join('；'));
  }

  console.log('\n6) SQLite 数据持久化读取验证...');
  const todoDbPath = path.join(workspace.root, 'todos.db');
  if (!fs.existsSync(todoDbPath)) throw new Error('浏览器操作后未找到 todos.db');
  const todoDb = new DatabaseSync(todoDbPath);
  const rowCount = Number((todoDb.prepare('SELECT COUNT(*) AS n FROM todos').get() as { n: number }).n);
  todoDb.close();
  console.log('   todos 表行数：' + rowCount);
  if (rowCount < 1) throw new Error('浏览器新增待办后数据库没有记录');

  console.log('\n7) 最终交付包与 Git 历史...');
  const delivery = await deliveryModule.generateProjectDelivery(project.id, { statusOverride: 'done' });
  const gitCommits = await gitService.listWorkspaceGitLog(workspace, 100);
  const gitStatus = await gitService.getWorkspaceGitStatus(workspace);
  const artifacts = db.listArtifacts(project.id);
  console.log('   Git 提交 ' + gitCommits.length + ' 个，工作区干净=' + gitStatus.clean);
  console.log('   交付文档 ' + delivery.docs.length + ' 份，Artifact ' + artifacts.length + ' 个');
  if (delivery.docs.length !== 10) throw new Error('交付文档数量不完整：' + delivery.docs.length);
  if (gitStatus.clean !== true) throw new Error('最终交付后工作区未清理：' + gitStatus.changedFiles.join(', '));

  const finalTaskList = db.listTasks(project.id);
  const commandRuns = executionRepo.listCommandRuns(project.id, 100);
  const verifications = executionRepo.listVerificationResults(project.id, 100);
  const browserChecks = browserRepo.listBrowserChecks(project.id, 100);
  const files = workspaceModule.listWorkspaceFiles(workspace);
  const requiredFiles = ['server.mjs', 'public/index.html', 'test.mjs', 'todos.db', 'docs/ai-mate-delivery/delivery-summary.md'];
  for (const file of requiredFiles) {
    if (!files.some((entry) => entry.path === file)) throw new Error('缺少交付文件：' + file);
  }
  const npmTests = commandRuns.filter((run) => run.commandId === 'npm_test' && run.status === 'succeeded' && run.exitCode === 0);
  if (npmTests.length === 0) throw new Error('没有成功的 npm_test 执行记录');
  if (!verifications.some((item) => item.passed)) throw new Error('没有通过的 Verification');
  if (!browserChecks.some((item) => item.status === 'passed')) throw new Error('没有通过的浏览器检查');

  finalProject = db.getProject(project.id)!;
  passed = finalProject.status === 'done' && finalTaskList.every((task) => task.status === 'succeeded');
  Object.assign(report, {
    mode: live ? 'live' : 'fixture-model',
    model: requirementAnalysis.model,
    projectStatus: finalProject.status,
    planVersion: savedPlan.version,
    promptVersion: planResult.promptVersion,
    npmTestRuns: npmTests.length,
    verificationsPassed: verifications.filter((item) => item.passed).length,
    browserChecks: browserChecks.length,
    screenshots: interaction.screenshots.map((item) => ({ id: item.id, name: item.name })),
    todoRows: rowCount,
    gitCommits: gitCommits.length,
    deliveryDocs: delivery.docs.length,
    files: files.map((file) => file.path),
  });
} catch (error) {
  console.error('\n综合验收异常：' + (error instanceof Error ? error.stack ?? error.message : String(error)));
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  globalThis.fetch = originalFetch;
  try { closeDb?.(); } catch { /* ignore */ }
  if (!process.env.FINAL_E2E_KEEP_TEMP) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 }); } catch { /* Chrome/Node 句柄释放偶有延迟 */ }
  }
}

console.log('\n=== 最终验收汇总 ===');
console.log(JSON.stringify({ passed, ...report }, null, 2));
if (process.env.FINAL_E2E_REPORT_PATH) {
  try { fs.writeFileSync(process.env.FINAL_E2E_REPORT_PATH, JSON.stringify({ passed, ...report }, null, 2), 'utf8'); } catch { /* ignore */ }
}
if (!passed) process.exitCode = 1;
