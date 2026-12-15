import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { resetDatabase } from './helpers.ts';

const hasDist = fs.existsSync(path.join(process.cwd(), '..', 'client', 'dist', 'index.html'));

beforeEach(() => {
  delete process.env.APP_PASSWORD;
  resetDatabase();
});

afterEach(() => {
  delete process.env.APP_PASSWORD;
});

describe('访问密码（APP_PASSWORD）', () => {
  it('未设置密码：authRequired=false，API 与 /health 可直接访问', async () => {
    const status = await request(app).get('/api/auth-status').expect(200);
    expect(status.body.authRequired).toBe(false);
    await request(app).get('/api/projects').expect(200);
    await request(app).get('/health').expect(200);
  });

  it('设置密码后：未登录 401 → 密码错 401 → 密码对拿 cookie → 可访问', async () => {
    process.env.APP_PASSWORD = 's3cret';

    const status = await request(app).get('/api/auth-status').expect(200);
    expect(status.body.authRequired).toBe(true);

    const denied = await request(app).get('/api/projects').expect(401);
    expect(denied.body.error.code).toBe('UNAUTHORIZED');
    await request(app).get('/health').expect(401);

    const wrong = await request(app).post('/api/login').send({ password: 'nope' }).expect(401);
    expect(wrong.body.error.code).toBe('INVALID_PASSWORD');

    const login = await request(app).post('/api/login').send({ password: 's3cret' }).expect(200);
    const rawCookie = login.headers['set-cookie'];
    expect(rawCookie).toBeDefined();
    const cookie = (Array.isArray(rawCookie) ? rawCookie[0] : String(rawCookie)).split(';')[0];

    await request(app).get('/api/projects').set('cookie', cookie).expect(200);
    await request(app).get('/health').set('cookie', cookie).expect(200);
  });

  it.skipIf(!hasDist)('生产模式：GET / 由 Express 托管前端页面', async () => {
    const res = await request(app).get('/').expect(200);
    expect(res.text).toContain('<div id="root">');
  });
});