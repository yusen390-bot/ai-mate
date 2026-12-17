import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { createProject, createTask } from '../src/db.ts';
import {
  getOrCreateWorkspace,
  readTextFile,
  writeTextFile,
} from '../src/modules/workspace/workspaceManager.ts';
import { updateProjectExecutionSettings } from '../src/modules/agent/repository.ts';
import { resetDatabase } from './helpers.ts';

const envKeys = ['WORKSPACE_ROOT', 'TEMP', 'TMP'];
const envBackup: Record<string, string | undefined> = {};
let tempRoot = '';
let chromeRoot = '';

beforeEach(() => {
  resetDatabase();
  for (const key of envKeys) envBackup[key] = process.env[key];
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-final-api-'));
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
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
});

describe('最终升级 API', () => {
  it('Workspace 人工修改自动形成 user Git 提交，支持差异与受保护回滚', async () => {
    const project = createProject({ title: 'Git API', goal: '验证 Git API' });
    await request(app).get(`/api/projects/${project.id}/git/status`).expect(200);

    await request(app)
      .put(`/api/projects/${project.id}/workspace/file`)
      .send({ path: 'note.txt', content: 'first-version' })
      .expect(200);
    const commits1 = (await request(app).get(`/api/projects/${project.id}/git/commits`).expect(200)).body.commits;
    const firstVersion = commits1.find((commit: { actor: string }) => commit.actor === 'user');
    expect(firstVersion).toBeTruthy();

    await request(app)
      .put(`/api/projects/${project.id}/workspace/file`)
      .send({ path: 'note.txt', content: 'second-version' })
      .expect(200);
    const commits2 = (await request(app).get(`/api/projects/${project.id}/git/commits`).expect(200)).body.commits;
    const secondVersion = commits2.find((commit: { actor: string; commitHash: string }) => commit.actor === 'user' && commit.commitHash !== firstVersion.commitHash);
    const diff = await request(app)
      .get(`/api/projects/${project.id}/git/diff?from=${firstVersion.commitHash}&to=${secondVersion.commitHash}`)
      .expect(200);
    expect(diff.body.diff.diff).toContain('-first-version');
    expect(diff.body.diff.diff).toContain('+second-version');

    const workspace = getOrCreateWorkspace(project.id);
    fs.writeFileSync(path.join(workspace.root, 'note.txt'), 'dirty-external-change', 'utf8');
    const blocked = await request(app)
      .post(`/api/projects/${project.id}/git/rollback`)
      .send({ commitHash: firstVersion.commitHash })
      .expect(409);
    expect(blocked.body.error.code).toBe('GIT_WORKTREE_DIRTY');
    expect(readTextFile(workspace, 'note.txt')).toBe('dirty-external-change');

    await request(app)
      .put(`/api/projects/${project.id}/workspace/file`)
      .send({ path: 'note.txt', content: 'second-version' })
      .expect(200);
    const rolled = await request(app)
      .post(`/api/projects/${project.id}/git/rollback`)
      .send({ commitHash: firstVersion.commitHash })
      .expect(200);
    expect(rolled.body.rolledBack).toBe(true);
    expect(rolled.body.commit.actor).toBe('user');
    expect(readTextFile(workspace, 'note.txt')).toBe('first-version');
  }, 30000);

  it('设置/预算 API 校验输入并保存信任开关与预算', async () => {
    const project = createProject({ title: '设置 API', goal: '验证设置' });
    const initial = await request(app).get(`/api/projects/${project.id}/budget`).expect(200);
    expect(initial.body.settings.trusted).toBe(true);
    expect(initial.body.settings.maxModelCalls).toBeGreaterThan(0);

    const updated = await request(app)
      .put(`/api/projects/${project.id}/settings`)
      .send({ trusted: false, maxModelCalls: 7, maxTokens: 12345, maxEstimatedCostUsd: 0.5, reviewerEnabled: false })
      .expect(200);
    expect(updated.body.settings).toMatchObject({
      trusted: false,
      maxModelCalls: 7,
      maxTokens: 12345,
      maxEstimatedCostUsd: 0.5,
      reviewerEnabled: false,
    });

    await request(app)
      .put(`/api/projects/${project.id}/settings`)
      .send({ browserAllowedOrigins: ['https://example.com'] })
      .expect(400);

    const workspace = getOrCreateWorkspace(project.id);
    writeTextFile(workspace, 'package.json', JSON.stringify({ scripts: { dev: 'node server.mjs' } }));
    const blocked = await request(app)
      .post(`/api/projects/${project.id}/browser/verify`)
      .send({ steps: [] })
      .expect(403);
    expect(blocked.body.error.code).toBe('BROWSER_PROJECT_UNTRUSTED');
  });

  it('浏览器验证 API 返回真实截图，交付 API 返回完整文档包', async () => {
    const project = createProject({ title: '浏览器与交付 API', goal: '验证 API 集成' });
    const task = createTask(project.id, { title: '网站任务', tool: 'code', acceptanceCriteria: '页面可用' });
    const workspace = getOrCreateWorkspace(project.id);
    writeTextFile(workspace, 'package.json', JSON.stringify({ name: 'api-site', private: true, type: 'module', scripts: { dev: 'node server.mjs' } }));
    writeTextFile(
      workspace,
      'server.mjs',
      `import http from 'node:http';
const port = Number(process.env.PORT || 4173);
const html = '<!doctype html><html><head><title>API Browser Page</title></head><body><h1 id="title">API 浏览器验证</h1></body></html>';
http.createServer((req, res) => {
  if (req.url === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html);
}).listen(port, '127.0.0.1');
`,
    );
    updateProjectExecutionSettings(project.id, { trusted: true, browserVerification: true, browserDevPort: 4173 });

    const browser = await request(app)
      .post(`/api/projects/${project.id}/browser/verify`)
      .send({
        steps: [
          { action: 'expectText', selector: '#title', text: 'API 浏览器验证' },
          { action: 'screenshot', name: 'api-browser' },
        ],
      })
      .expect(200);
    expect(browser.body.check.status).toBe('passed');
    expect(browser.body.check.screenshots.length).toBeGreaterThanOrEqual(1);
    const shotId = browser.body.check.screenshots[0].id;
    const screenshot = await request(app).get(`/api/browser-screenshots/${shotId}`).expect(200);
    expect(screenshot.headers['content-type']).toContain('image/png');
    expect(Buffer.isBuffer(screenshot.body)).toBe(true);
    expect(screenshot.body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    const before = await request(app).get(`/api/projects/${project.id}/delivery`).expect(200);
    expect(before.body.delivery).toBeNull();
    const generated = await request(app).post(`/api/projects/${project.id}/delivery/generate`).expect(201);
    expect(generated.body.delivery.docs).toHaveLength(10);
    const after = await request(app).get(`/api/projects/${project.id}/delivery`).expect(200);
    expect(after.body.delivery.docs).toHaveLength(10);
    expect(task.id).toBeGreaterThan(0);
  }, 30000);
});
