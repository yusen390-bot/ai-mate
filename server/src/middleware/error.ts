/**
 * 文件说明：统一错误处理中间件：把业务、Workspace、Git、浏览器和模型错误转换为标准 JSON。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ModelError } from '../model.ts';
import { WorkspaceError } from '../modules/workspace/workspaceManager.ts';
import { GitError } from '../modules/git/gitService.ts';
import { BrowserError } from '../modules/browser/errors.ts';

/** 业务错误：统一携带 code / status / details */
export class AppError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `找不到接口 ${req.method} ${req.path}` } });
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  // express.json 解析失败
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: '请求体不是合法 JSON' } });
    return;
  }
  if (err instanceof WorkspaceError || err instanceof GitError || err instanceof BrowserError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof ModelError) {
    res.status(err.status).json({ error: { code: 'MODEL_ERROR', message: err.message } });
    return;
  }

  console.error('[unhandled-error]', err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } });
};