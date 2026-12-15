import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.ts';
import { addArtifact, createProject, createTask, setTaskStatus } from '../src/db.ts';
import { resetDatabase } from './helpers.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const exportsRoot = path.join(here, '..', 'exports');

beforeEach(resetDatabase);
afterAll(() => {
  // 清理测试产生的导出目录
  try {
    for (const name of fs.readdirSync(exportsRoot)) {
      if (/^project-\d+$/.test(name)) fs.rmSync(path.join(exportsRoot, name), { recursive: true, force: true });
    }
  } catch {
    /* 忽略 */
  }
});

function seedArtifact() {
  const project = createProject({ title: '导出测试', goal: 'g' });
  const task = createTask(project.id, { title: '撰写报告', acceptanceCriteria: '含结论' });
  setTaskStatus(task.id, 'succeeded');
  const reportId = addArtifact({ taskId: task.id, projectId: project.id, type: 'report', name: '撰写报告.md', content: '# 报告\n\n## 结论\n\nok' });
  const checkId = addArtifact({ taskId: task.id, projectId: project.id, type: 'check', name: '核查.json', content: '{"ok":true}' });
  return { project, task, reportId, checkId };
}

describe('产物详情 / 下载 / 导出', () => {
  it('GET /api/artifacts/:id 返回全文；不存在 → 404', async () => {
    const { reportId } = seedArtifact();
    const res = await request(app).get(`/api/artifacts/${reportId}`).expect(200);
    expect(res.body.type).toBe('report');
    expect(res.body.content).toContain('# 报告');

    const missing = await request(app).get('/api/artifacts/9999').expect(404);
    expect(missing.body.error.code).toBe('ARTIFACT_NOT_FOUND');
  });

  it('GET /api/artifacts/:id/download 带附件头并返回内容', async () => {
    const { reportId } = seedArtifact();
    const res = await request(app).get(`/api/artifacts/${reportId}/download`).expect(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toContain('# 报告');
  });

  it('POST /api/projects/:id/export 写出文件与 00_index.md', async () => {
    const { project } = seedArtifact();
    const res = await request(app).post(`/api/projects/${project.id}/export`).expect(200);
    expect(res.body.files).toHaveLength(2);

    for (const f of res.body.files) {
      expect(fs.existsSync(f.path)).toBe(true);
      expect(fs.statSync(f.path).size).toBe(f.size);
    }
    expect(fs.existsSync(res.body.index)).toBe(true);
    const index = fs.readFileSync(res.body.index, 'utf8');
    expect(index).toContain('产物汇总');
    expect(index).toContain('撰写报告.md');
  });

  it('没有产物的项目导出 → 409 NO_ARTIFACTS', async () => {
    const project = createProject({ title: '空项目', goal: 'g' });
    const res = await request(app).post(`/api/projects/${project.id}/export`).expect(409);
    expect(res.body.error.code).toBe('NO_ARTIFACTS');
  });
});