/**
 * 文件说明：浏览器数据仓库：保存和查询浏览器检查与 PNG 截图。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type {
  BrowserCheckInfo,
  BrowserCheckResultItem,
  BrowserInteractionResult,
  BrowserScreenshotInfo,
} from '../../../../shared/types.ts';
import { getDb } from '../../db.ts';

function parseArray<T>(raw: string): T[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

type BrowserCheckRow = {
  id: number;
  project_id: number;
  task_id: number | null;
  run_id: number | null;
  url: string;
  status: string;
  title: string | null;
  checks_json: string;
  console_errors_json: string;
  network_errors_json: string;
  interactions_json: string;
  duration_ms: number;
  created_at: string;
};

type ScreenshotRow = {
  id: number;
  check_id: number;
  project_id: number;
  task_id: number | null;
  run_id: number | null;
  name: string;
  mime_type: string;
  width: number;
  height: number;
  data_base64: string;
  created_at: string;
};

export function recordBrowserCheck(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  url: string;
  status: 'passed' | 'failed';
  title?: string | null;
  checks: BrowserCheckResultItem[];
  consoleErrors: string[];
  networkErrors: string[];
  interactions: BrowserInteractionResult[];
  durationMs: number;
}): number {
  const info = getDb()
    .prepare(
      `INSERT INTO browser_checks
        (project_id, task_id, run_id, url, status, title, checks_json, console_errors_json,
         network_errors_json, interactions_json, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.url,
      input.status,
      input.title ?? null,
      JSON.stringify(input.checks),
      JSON.stringify(input.consoleErrors),
      JSON.stringify(input.networkErrors),
      JSON.stringify(input.interactions),
      input.durationMs,
    );
  return Number(info.lastInsertRowid);
}

export function recordBrowserScreenshot(input: {
  checkId: number;
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  name: string;
  width: number;
  height: number;
  dataBase64: string;
}): number {
  const info = getDb()
    .prepare(
      `INSERT INTO browser_screenshots
        (check_id, project_id, task_id, run_id, name, width, height, data_base64)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.checkId,
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.name,
      input.width,
      input.height,
      input.dataBase64,
    );
  return Number(info.lastInsertRowid);
}

export function listBrowserChecks(projectId: number, limit = 50): BrowserCheckInfo[] {
  const checks = getDb()
    .prepare('SELECT * FROM browser_checks WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(200, Math.trunc(limit)))) as BrowserCheckRow[];
  if (checks.length === 0) return [];
  const shots = getDb()
    .prepare('SELECT * FROM browser_screenshots WHERE project_id = ? ORDER BY id ASC')
    .all(projectId) as ScreenshotRow[];
  const byCheck = new Map<number, BrowserScreenshotInfo[]>();
  for (const shot of shots) {
    const list = byCheck.get(shot.check_id) ?? [];
    list.push({ id: shot.id, name: shot.name, mimeType: shot.mime_type, width: shot.width, height: shot.height });
    byCheck.set(shot.check_id, list);
  }
  return checks.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    runId: row.run_id,
    url: row.url,
    status: row.status === 'passed' ? 'passed' : 'failed',
    title: row.title,
    checks: parseArray<BrowserCheckResultItem>(row.checks_json),
    consoleErrors: parseArray<string>(row.console_errors_json),
    networkErrors: parseArray<string>(row.network_errors_json),
    interactions: parseArray<BrowserInteractionResult>(row.interactions_json),
    screenshots: byCheck.get(row.id) ?? [],
    durationMs: row.duration_ms,
    createdAt: row.created_at,
  }));
}

export function getBrowserScreenshot(id: number): { id: number; mimeType: string; data: Buffer; name: string } | null {
  const row = getDb().prepare('SELECT id, mime_type, data_base64, name FROM browser_screenshots WHERE id = ?').get(id) as
    | { id: number; mime_type: string; data_base64: string; name: string }
    | undefined;
  return row ? { id: row.id, mimeType: row.mime_type, data: Buffer.from(row.data_base64, 'base64'), name: row.name } : null;
}
