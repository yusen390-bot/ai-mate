import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject } from '../src/db.ts';
import { getBrowserScreenshot, listBrowserChecks } from '../src/modules/browser/repository.ts';
import { updateProjectExecutionSettings } from '../src/modules/agent/repository.ts';
import { runBrowserVerification } from '../src/modules/browser/browserVerifier.ts';
import { BrowserError } from '../src/modules/browser/errors.ts';
import { getOrCreateWorkspace, writeTextFile } from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

const envKeys = ['WORKSPACE_ROOT', 'TEMP', 'TMP'];
const envBackup: Record<string, string | undefined> = {};
let tempRoot = '';
let chromeRoot = '';

beforeEach(() => {
  resetDatabase();
  for (const key of envKeys) envBackup[key] = process.env[key];
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-browser-'));
  chromeRoot = path.join(process.cwd(), '.ai-mate-chrome-temp');
  fs.mkdirSync(chromeRoot, { recursive: true });
  process.env.WORKSPACE_ROOT = tempRoot;
  process.env.TEMP = chromeRoot;
  process.env.TMP = chromeRoot;
});

afterEach(() => {
  for (const key of envKeys) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

function setupFullStackTodoSite() {
  const project = createProject({ title: '浏览器验收待办网站', goal: '验证真实浏览器交互' });
  const workspace = getOrCreateWorkspace(project.id);
  writeTextFile(
    workspace,
    'package.json',
    JSON.stringify({ name: 'browser-fixture', private: true, type: 'module', scripts: { dev: 'node server.mjs' } }),
  );
  writeTextFile(
    workspace,
    'server.mjs',
    `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const port = Number(process.env.PORT || 4173);
const todos = [];
function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
http.createServer((req, res) => {
  if (req.url === '/api/todos' && req.method === 'GET') return json(res, 200, todos);
  if (req.url === '/api/todos' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const title = String(JSON.parse(body || '{}').title || '').trim();
      if (!title) return json(res, 400, { error: 'title required' });
      const item = { id: todos.length + 1, title };
      todos.push(item);
      return json(res, 201, item);
    });
    return;
  }
  if (req.url === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (req.url === '/' || req.url === '/index.html') {
    const html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  res.writeHead(404); res.end('not found');
}).listen(port, '127.0.0.1', () => console.log('server-ready ' + port));
`,
  );
  writeTextFile(
    workspace,
    'public/index.html',
    `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>待办事项</title></head>
<body>
  <h1>我的待办</h1>
  <form id="form">
    <input id="title" name="title" placeholder="输入待办" />
    <button id="add" type="submit">添加</button>
  </form>
  <ul id="list"></ul>
  <script>
    const list = document.querySelector('#list');
    const input = document.querySelector('#title');
    function append(item) {
      const li = document.createElement('li');
      li.textContent = item.title;
      list.appendChild(li);
    }
    fetch('/api/todos').then((r) => r.json()).then((items) => items.forEach(append));
    document.querySelector('#form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      const response = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!response.ok) throw new Error('保存失败');
      append(await response.json());
      input.value = '';
    });
  </script>
</body>
</html>`,
  );
  updateProjectExecutionSettings(project.id, { trusted: true, browserVerification: true, browserDevPort: 4173 });
  return { project, workspace };
}

describe('Playwright 浏览器自动化验证', () => {
  it('真实启动开发服务器、打开页面、填写表单、点击按钮、断言文本并保存截图', async () => {
    const { project, workspace } = setupFullStackTodoSite();
    const check = await runBrowserVerification({
      workspace,
      projectId: project.id,
      steps: [
        { action: 'fill', selector: '#title', value: '买牛奶' },
        { action: 'click', selector: '#add' },
        { action: 'expectText', selector: '#list', text: '买牛奶' },
        { action: 'screenshot', name: 'todo-added' },
      ],
      autoStart: true,
    });

    expect(check.status).toBe('passed');
    expect(check.title).toBe('待办事项');
    expect(check.checks.every((item) => item.passed)).toBe(true);
    expect(check.interactions).toHaveLength(4);
    expect(check.interactions.every((item) => item.status === 'passed')).toBe(true);
    expect(check.consoleErrors).toEqual([]);
    expect(check.networkErrors).toEqual([]);
    expect(check.screenshots.length).toBeGreaterThanOrEqual(1);
    const persisted = listBrowserChecks(project.id, 5);
    expect(persisted[0]?.status).toBe('passed');
    const screenshot = getBrowserScreenshot(check.screenshots[0].id);
    expect(screenshot).not.toBeNull();
    expect(screenshot!.data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  }, 30000);

  it('不可信项目拒绝启动浏览器验证', async () => {
    const { project, workspace } = setupFullStackTodoSite();
    updateProjectExecutionSettings(project.id, { trusted: false });
    let caught: unknown = null;
    try {
      await runBrowserVerification({ workspace, projectId: project.id, steps: [], autoStart: true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BrowserError);
    expect((caught as BrowserError).code).toBe('BROWSER_PROJECT_UNTRUSTED');
  });

  it('拒绝访问本机授权范围以外的网站', async () => {
    const { project, workspace } = setupFullStackTodoSite();
    let caught: unknown = null;
    try {
      await runBrowserVerification({
        workspace,
        projectId: project.id,
        baseUrl: 'https://example.com',
        steps: [],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BrowserError);
    expect((caught as BrowserError).code).toBe('BROWSER_ORIGIN_NOT_ALLOWED');
  });
});
