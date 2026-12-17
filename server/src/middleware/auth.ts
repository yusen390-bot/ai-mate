/**
 * 文件说明：访问密码中间件：保护 /api 与 /health 并校验登录 Cookie。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import crypto from 'node:crypto';
import type { RequestHandler } from 'express';

/** 登录 cookie 名与 token：sha256("ai-mate::" + 密码) */
export const AUTH_COOKIE = 'ai_mate_auth';

export function authToken(password: string): string {
  return crypto.createHash('sha256').update(`ai-mate::${password}`).digest('hex');
}

export function authRequired(): boolean {
  return (process.env.APP_PASSWORD ?? '').trim().length > 0;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

const PUBLIC_PATHS = new Set(['/api/login', '/api/auth-status']);

/**
 * 设置 APP_PASSWORD 后：/api 与 /health 需要登录 cookie；未设置时直接放行（本地开发/测试）。
 */
export const requireAuth: RequestHandler = (req, res, next) => {
  const password = (process.env.APP_PASSWORD ?? '').trim();
  if (!password) {
    next();
    return;
  }
  const pathname = req.originalUrl.split('?')[0];
  if (PUBLIC_PATHS.has(pathname)) {
    next();
    return;
  }
  const cookie = readCookie(req.headers.cookie, AUTH_COOKIE);
  if (cookie && cookie === authToken(password)) {
    next();
    return;
  }
  res.status(401).json({ error: { code: 'UNAUTHORIZED', message: '需要登录：请输入访问密码' } });
};