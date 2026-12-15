import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { createProject } from '../src/db.ts';
import { resetDatabase } from './helpers.ts';

beforeEach(resetDatabase);

describe('GitHub 相似项目', () => {
  it('非法 fullName → 400', async () => {
    const res = await request(app).post('/api/github/download').send({ fullName: '../../etc' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('项目不存在 → 404', async () => {
    const res = await request(app).get('/api/projects/9999/github-similar').expect(404);
    expect(res.body.error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('搜索成功：去重 + 按 stars 排序 + 生成 zipUrl', async () => {
    const project = createProject({ title: 'todo', goal: 'build a todo app' });
    const originalFetch = globalThis.fetch;
    let searchCalls = 0;

    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('api.github.com/search/repositories')) {
        searchCalls += 1;
        return new Response(
          JSON.stringify({
            items: [
              {
                full_name: 'acme/low',
                description: 'low stars',
                stargazers_count: 10,
                forks_count: 1,
                language: 'TypeScript',
                license: { spdx_id: 'MIT' },
                html_url: 'https://github.com/acme/low',
                clone_url: 'https://github.com/acme/low.git',
                default_branch: 'main',
                updated_at: '2026-01-01T00:00:00Z',
              },
              {
                full_name: 'acme/top',
                description: null,
                stargazers_count: 500,
                forks_count: 20,
                language: null,
                license: null,
                html_url: 'https://github.com/acme/top',
                clone_url: 'https://github.com/acme/top.git',
                default_branch: 'master',
                updated_at: '2026-02-02T00:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    try {
      const res = await request(app).get(`/api/projects/${project.id}/github-similar`).expect(200);
      expect(searchCalls).toBeGreaterThanOrEqual(1);
      expect(res.body.results).toHaveLength(2);
      expect(res.body.results[0].fullName).toBe('acme/top');
      expect(res.body.results[0].stars).toBe(500);
      expect(res.body.results[0].zipUrl).toContain('/archive/refs/heads/master.zip');
      expect(res.body.results[0].license).toBe('未标注');
      expect(res.body.results[1].license).toBe('MIT');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('GitHub 返回错误时 → 502 GITHUB_ERROR，服务不崩', async () => {
    const project = createProject({ title: 'fail', goal: 'some unique goal for github error test' });
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async () => new Response('rate limited', { status: 403 })) as typeof fetch;

    try {
      const res = await request(app).get(`/api/projects/${project.id}/github-similar`).expect(502);
      expect(['GITHUB_ERROR', 'MODEL_ERROR']).toContain(res.body.error.code);
      const health = await request(app).get('/health').expect(200);
      expect(health.body.status).toBe('ok');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});