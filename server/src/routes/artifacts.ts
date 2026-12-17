/**
 * 文件说明：产物路由：查看、下载单产物并把整个项目产物导出为文件目录。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { getDb } from '../db.ts';
import { AppError } from '../middleware/error.ts';
import { validate } from '../middleware/validate.ts';
import { idParamSchema } from '../schemas.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXPORTS_DIR = path.join(here, '..', '..', 'exports');

type ArtifactRow = {
  id: number;
  task_id: number;
  project_id: number;
  type: string;
  name: string;
  content: string;
  created_at: string;
};

function getArtifact(id: number): ArtifactRow | undefined {
  return getDb().prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined;
}

function safeBase(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'artifact';
}

function extOf(type: string): string {
  if (type === 'check' || type === 'test_result') return '.json';
  if (type === 'diff') return '.diff';
  return '.md';
}

function contentTypeOf(type: string): string {
  if (type === 'check' || type === 'test_result') return 'application/json; charset=utf-8';
  if (type === 'diff') return 'text/x-diff; charset=utf-8';
  return 'text/markdown; charset=utf-8';
}

/** 挂载在 /api 下 */
export const artifactsRouter = Router();

/** 单个产物详情（含全文） */
artifactsRouter.get('/artifacts/:id', validate(idParamSchema, 'params'), (req, res) => {
  const a = getArtifact(Number(req.params.id));
  if (!a) throw new AppError('ARTIFACT_NOT_FOUND', `产物 ${req.params.id} 不存在`, 404);
  res.json({
    id: a.id,
    taskId: a.task_id,
    projectId: a.project_id,
    type: a.type,
    name: a.name,
    content: a.content,
    createdAt: a.created_at,
  });
});

/** 下载单个产物（.md / .json） */
artifactsRouter.get('/artifacts/:id/download', validate(idParamSchema, 'params'), (req, res) => {
  const a = getArtifact(Number(req.params.id));
  if (!a) throw new AppError('ARTIFACT_NOT_FOUND', `产物 ${req.params.id} 不存在`, 404);

  const filename = `${safeBase(a.name)}${extOf(a.type)}`;
  res.setHeader('Content-Type', contentTypeOf(a.type));
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(a.content);
});

/** 把项目的全部产物导出到 server/exports/project-<id>/，并生成 00_index.md */
artifactsRouter.post('/projects/:id/export', validate(idParamSchema, 'params'), (req, res) => {
  const projectId = Number(req.params.id);
  const project = getDb().prepare('SELECT id, title FROM projects WHERE id = ?').get(projectId) as
    | { id: number; title: string }
    | undefined;
  if (!project) throw new AppError('PROJECT_NOT_FOUND', `项目 ${projectId} 不存在`, 404);

  const rows = getDb().prepare('SELECT * FROM artifacts WHERE project_id = ? ORDER BY id ASC').all(projectId) as ArtifactRow[];
  if (rows.length === 0) {
    throw new AppError('NO_ARTIFACTS', '这个项目还没有产物（先执行任务）', 409);
  }

  const dir = path.join(EXPORTS_DIR, `project-${projectId}`);
  fs.mkdirSync(dir, { recursive: true });

  const files = rows.map((a, index) => {
    const file = path.join(dir, `${String(index + 1).padStart(2, '0')}_${safeBase(a.name)}${extOf(a.type)}`);
    fs.writeFileSync(file, a.content, 'utf8');
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      path: file,
      size: Buffer.byteLength(a.content, 'utf8'),
    };
  });

  const indexLines = [
    `# ${project.title} · 产物汇总`,
    '',
    `导出时间：${new Date().toISOString()}`,
    '',
    ...files.map((f, i) => `${i + 1}. [${f.type}] ${f.name}（${f.size} 字节）→ ${path.basename(f.path)}`),
    '',
  ];
  const indexPath = path.join(dir, '00_index.md');
  fs.writeFileSync(indexPath, indexLines.join('\n'), 'utf8');

  res.json({ projectId, title: project.title, dir, files, index: indexPath });
});