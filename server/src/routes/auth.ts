/**
 * 文件说明：鉴权路由：处理登录、退出和登录状态检查。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { Router } from 'express';
import { z } from 'zod';
import { AUTH_COOKIE, authRequired, authToken } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';

export const authRouter = Router();

const loginSchema = z.object({ password: z.string().min(1, '请输入密码').max(200) });

/** 当前是否需要密码（前端据此决定是否显示登录页） */
authRouter.get('/api/auth-status', (_req, res) => {
  res.json({ authRequired: authRequired() });
});

/** 用 APP_PASSWORD 换一个 HttpOnly cookie（7 天有效） */
authRouter.post('/api/login', validate(loginSchema), (req, res) => {
  const password = (process.env.APP_PASSWORD ?? '').trim();
  const supplied = (req.body as { password: string }).password.trim();

  if (!password) {
    res.json({ ok: true, authDisabled: true });
    return;
  }
  if (supplied !== password) {
    res.status(401).json({ error: { code: 'INVALID_PASSWORD', message: '密码不正确' } });
    return;
  }

  res.setHeader(
    'Set-Cookie',
    `${AUTH_COOKIE}=${authToken(password)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
  );
  res.json({ ok: true });
});