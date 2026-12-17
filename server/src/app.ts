/**
 * 文件说明：Express 应用组装入口：注册中间件、鉴权、全部业务路由和前端静态资源托管。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { requireAuth } from './middleware/auth.ts';
import { errorHandler, notFoundHandler } from './middleware/error.ts';
import { architectureRouter } from './routes/architecture.ts';
import { artifactsRouter } from './routes/artifacts.ts';
import { authRouter } from './routes/auth.ts';
import { executionRouter } from './routes/execution.ts';
import { gitRouter } from './routes/git.ts';
import { finalRouter } from './routes/final.ts';
import { githubRouter } from './routes/github.ts';
import { healthRouter } from './routes/health.ts';
import { modelRouter } from './routes/model.ts';
import { planRouter } from './routes/plan.ts';
import { requirementRouter } from './routes/requirement.ts';
import { projectsRouter } from './routes/projects.ts';
import { tasksRouter } from './routes/tasks.ts';
import { workspaceRouter } from './routes/workspace.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.join(here, '..', '..', 'client', 'dist');
const indexHtml = path.join(clientDist, 'index.html');

/**
 * 组装 Express 应用。
 * 注意：这里不打开数据库，保证测试可以先设置 DB_FILE=:memory: 再发请求。
 */
export function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // 登录 / 登录状态（免密码）
  app.use(authRouter);

  // 设置了 APP_PASSWORD 后，其余 /api 与 /health 需要登录 cookie
  app.use('/api', requireAuth);
  app.use('/health', requireAuth);

  app.use(healthRouter);
  app.use('/api/projects/:projectId/requirement', requirementRouter);
  app.use('/api/projects/:projectId/architecture', architectureRouter);
  app.use('/api/projects/:projectId/workspace', workspaceRouter);
  app.use('/api/projects/:projectId/git', gitRouter);
  app.use('/api/projects/:projectId/plan', planRouter);
  app.use('/api/projects', projectsRouter);
  app.use('/api/tasks', tasksRouter);
  app.use(modelRouter);
  app.use('/api', finalRouter);
  app.use('/api', executionRouter);
  app.use('/api', githubRouter);
  app.use('/api', artifactsRouter);

  // 生产模式：单端口托管前端构建产物（先 npm run build 才有 client/dist）
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(clientDist));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api') && req.path !== '/health') {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

export const app = createApp();