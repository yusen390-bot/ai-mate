/**
 * 文件说明：健康检查路由：返回服务、模型配置与 SQLite schema 信息。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { config, getDbFile, isModelConfigured } from '../config.ts';
import { counts, getDb, schemaInfo } from '../db.ts';

export const healthRouter = Router();

healthRouter.get('/health', (_req, res) => {
  let ok = true;
  let dbError: string | null = null;
  let tableCounts = { projects: 0, tasks: 0, runs: 0, artifacts: 0 };
  let schemaVersion = 0;

  try {
    getDb();
    tableCounts = counts();
    schemaVersion = schemaInfo().version;
  } catch (error) {
    ok = false;
    dbError = error instanceof Error ? error.message : String(error);
  }

  res.json({
    status: ok ? 'ok' : 'degraded',
    service: 'ai-mate-api',
    version: '0.2.0',
    time: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    model: {
      baseUrl: config.model.baseUrl,
      name: config.model.name,
      configured: isModelConfigured(),
    },
    db: { ok, file: getDbFile(), counts: tableCounts, schemaVersion, error: dbError },
  });
});