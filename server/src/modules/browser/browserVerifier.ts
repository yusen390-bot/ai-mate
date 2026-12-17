/**
 * 文件说明：Playwright 浏览器验证器：启动/连接本地网站、执行交互、收集控制台/网络错误并保存截图。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import type {
  BrowserCheckInfo,
  BrowserCheckResultItem,
  BrowserInteractionResult,
  BrowserScreenshotInfo,
} from '../../../../shared/types.ts';
import { config } from '../../config.ts';
import { getProjectExecutionSettings } from '../agent/repository.ts';
import type { Workspace } from '../workspace/workspaceManager.ts';
import { startWorkspaceDevServer, type DevServerHandle } from './devServerManager.ts';
import { BrowserError } from './errors.ts';
import type { BrowserStep } from './protocol.ts';
import { recordBrowserCheck, recordBrowserScreenshot } from './repository.ts';

type PwResponse = { status(): number; url(): string };
type PwRequest = { url(): string; failure(): { errorText: string } | null };
type PwLocator = {
  first(): PwLocator;
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  press(key: string, options?: { timeout?: number }): Promise<void>;
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
};
type PwPage = {
  setDefaultTimeout(timeout: number): void;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<PwResponse | null>;
  title(): Promise<string>;
  locator(selector: string): PwLocator;
  screenshot(options?: { type?: 'png'; fullPage?: boolean; timeout?: number }): Promise<Buffer>;
  on(event: string, handler: (arg: never) => void): void;
  close(): Promise<void>;
};
type PwContext = {
  newPage(): Promise<PwPage>;
  route(url: string, handler: (route: { request(): PwRequest; continue(): Promise<void>; abort(errorCode?: string): Promise<void> }) => Promise<void>): Promise<void>;
  close(): Promise<void>;
};
type PwBrowser = {
  newContext(options: { viewport: { width: number; height: number } }): Promise<PwContext>;
  close(): Promise<void>;
};
type PwChromium = {
  launch(options: { headless: boolean; executablePath: string; args?: string[]; timeout?: number }): Promise<PwBrowser>;
};

function findBrowserExecutable(): string {
  const configured = config.browser.executablePath;
  if (configured && fs.existsSync(configured)) return configured;
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new BrowserError(
      'BROWSER_EXECUTABLE_NOT_FOUND',
      '未找到 Chrome/Edge。请安装浏览器或设置 BROWSER_EXECUTABLE_PATH。',
      503,
    );
  }
  return found;
}

function assertLoopbackOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserError('BROWSER_ORIGIN_NOT_ALLOWED', '浏览器验证地址不是合法 URL', 400);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BrowserError('BROWSER_ORIGIN_NOT_ALLOWED', '浏览器验证只允许 http/https', 403);
  }
  const host = url.hostname.toLowerCase();
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new BrowserError('BROWSER_ORIGIN_NOT_ALLOWED', '浏览器验证只允许本机测试地址，禁止访问外部网站', 403, {
      origin: url.origin,
    });
  }
  return url.origin;
}

function resolveAllowedStepUrl(baseUrl: string, pathValue: string): { url: string; origin: string } {
  const base = new URL(baseUrl);
  const target = new URL(pathValue, base);
  if (target.origin !== base.origin) {
    throw new BrowserError('BROWSER_ORIGIN_NOT_ALLOWED', '页面步骤试图跳转到未授权网站：' + target.origin, 403);
  }
  return { url: target.toString(), origin: target.origin };
}

async function waitForText(locator: PwLocator, expected: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      last = (await locator.textContent({ timeout: Math.min(1000, timeoutMs) })) ?? '';
      if (last.includes(expected)) return;
    } catch {
      /* 等待页面更新 */
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`未找到文本「${expected}」，当前文本：${last.slice(0, 300)}`);
}

function safeScreenshotName(name: string | undefined, index: number): string {
  const cleaned = (name || `step-${index}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
  return (cleaned || `step-${index}`) + (cleaned.endsWith('.png') ? '' : '.png');
}

export type BrowserVerificationInput = {
  workspace: Workspace;
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  steps?: BrowserStep[];
  baseUrl?: string;
  autoStart?: boolean;
  signal?: AbortSignal;
};

// 浏览器验证只允许本机授权来源；外部请求被拦截，真实错误和截图会落库。
export async function runBrowserVerification(input: BrowserVerificationInput): Promise<BrowserCheckInfo> {
  const settings = getProjectExecutionSettings(input.projectId);
  if (!settings.trusted) {
    throw new BrowserError(
      'BROWSER_PROJECT_UNTRUSTED',
      '项目尚未标记为可信项目，拒绝启动开发服务器和执行浏览器验证',
      403,
    );
  }

  let server: DevServerHandle | null = null;
  let origin: string;
  if (input.baseUrl) {
    origin = assertLoopbackOrigin(input.baseUrl);
  } else if (input.autoStart) {
    server = await startWorkspaceDevServer(input.workspace, {
      preferredPort: settings.browserDevPort,
      signal: input.signal,
    });
    origin = server.origin;
  } else {
    throw new BrowserError('BROWSER_TARGET_REQUIRED', '缺少浏览器验证目标地址或自动启动选项', 400);
  }

  const allowed = settings.browserAllowedOrigins.map((item) => {
    try { return new URL(item).origin; } catch { return ''; }
  }).filter(Boolean);
  if (allowed.length > 0 && !allowed.includes(origin)) {
    await server?.stop();
    throw new BrowserError('BROWSER_ORIGIN_NOT_ALLOWED', '目标地址不在项目授权的浏览器测试来源列表中', 403, {
      origin,
      allowedOrigins: allowed,
    });
  }

  const startedAt = Date.now();
  const checks: BrowserCheckResultItem[] = [];
  const consoleErrors: string[] = [];
  const networkErrors: string[] = [];
  const interactions: BrowserInteractionResult[] = [];
  const screenshots: { name: string; width: number; height: number; dataBase64: string }[] = [];
  let title: string | null = null;
  let browser: PwBrowser | null = null;
  let context: PwContext | null = null;
  let page: PwPage | null = null;
  const timeoutMs = config.browser.verifyTimeoutMs;

  const onAbort = (): void => { void browser?.close().catch(() => undefined); };
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const moduleName = 'playwright-core';
    let playwright: { chromium?: PwChromium };
    try {
      playwright = (await import(moduleName)) as { chromium?: PwChromium };
    } catch {
      throw new BrowserError('BROWSER_RUNTIME_MISSING', '未安装 playwright-core，请先在 server 目录执行 npm install', 503);
    }
    const chromium = playwright.chromium;
    if (!chromium) throw new BrowserError('BROWSER_RUNTIME_MISSING', 'Playwright 未提供 Chromium 启动器', 503);

    const executablePath = findBrowserExecutable();
    browser = await chromium.launch({
      headless: true,
      executablePath,
      timeout: Math.min(timeoutMs, 20000),
      args: ['--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking'],
    });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    // 请求拦截器限制页面只能访问测试站点本身，阻止意外访问外部网站。
    await context.route('**/*', async (route) => {
      const requestUrl = route.request().url();
      try {
        const parsed = new URL(requestUrl);
        if (parsed.origin === origin || parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
          await route.continue();
        } else {
          networkErrors.push(`已阻止未授权外部请求：${parsed.origin}${parsed.pathname}`);
          await route.abort('blockedbyclient');
        }
      } catch {
        networkErrors.push('非法请求地址：' + requestUrl.slice(0, 300));
        await route.abort('blockedbyclient');
      }
    });
    page = await context.newPage();
    page.setDefaultTimeout(Math.min(timeoutMs, 8000));
    page.on('console', (message: never) => {
      const msg = message as unknown as { type(): string; text(): string };
      if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 1000));
    });
    page.on('pageerror', (error: never) => {
      const value = error as unknown as { message?: string };
      consoleErrors.push('pageerror: ' + (value.message ?? String(value)).slice(0, 1000));
    });
    page.on('response', (response: never) => {
      const res = response as unknown as PwResponse;
      if (res.status() >= 400) networkErrors.push(`HTTP ${res.status()}：${res.url().slice(0, 500)}`);
    });
    page.on('requestfailed', (request: never) => {
      const req = request as unknown as PwRequest;
      networkErrors.push(`请求失败：${req.url().slice(0, 500)}（${req.failure()?.errorText ?? 'unknown'}）`);
    });

    const capture = async (name: string): Promise<void> => {
      if (!page) return;
      const data = await page.screenshot({ type: 'png', fullPage: false, timeout: Math.min(timeoutMs, 10000) });
      screenshots.push({ name: safeScreenshotName(name, screenshots.length + 1), width: 1280, height: 800, dataBase64: data.toString('base64') });
    };

    try {
      if (input.signal?.aborted) throw new BrowserError('BROWSER_CANCELLED', '浏览器验证已取消', 499);
      const response = await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      const status = response?.status() ?? 0;
      checks.push({
        name: 'browser:homepage',
        passed: status >= 200 && status < 400,
        message: status >= 200 && status < 400 ? `首页加载成功（HTTP ${status}）` : `首页返回 HTTP ${status || '无响应'}`,
      });
      title = await page.title();
    } catch (error) {
      checks.push({
        name: 'browser:homepage',
        passed: false,
        message: '首页打开失败：' + (error instanceof Error ? error.message : String(error)),
      });
    }

    const steps = input.steps ?? [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      if (input.signal?.aborted) break;
      const target = step.action === 'goto' ? step.path : 'selector' in step ? step.selector : step.action === 'expectText' ? (step.selector ?? 'body') : step.action === 'screenshot' ? (step.name ?? 'screenshot') : '';
      try {
        if (step.action === 'goto') {
          const targetUrl = resolveAllowedStepUrl(origin, step.path);
          const response = await page.goto(targetUrl.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
          const status = response?.status() ?? 0;
          if (status >= 400 || status === 0) throw new Error(`页面返回 HTTP ${status || '无响应'}`);
        } else if (step.action === 'click') {
          await page.locator(step.selector).first().click({ timeout: 5000 });
        } else if (step.action === 'fill') {
          await page.locator(step.selector).first().fill(step.value, { timeout: 5000 });
        } else if (step.action === 'press') {
          await page.locator(step.selector).first().press(step.key, { timeout: 5000 });
        } else if (step.action === 'expectText') {
          const locator = page.locator(step.selector ?? 'body').first();
          await locator.waitFor({ state: 'visible', timeout: 5000 });
          await waitForText(locator, step.text, Math.min(timeoutMs, 8000));
        } else if (step.action === 'expectVisible') {
          await page.locator(step.selector).first().waitFor({ state: 'visible', timeout: 5000 });
        } else if (step.action === 'screenshot') {
          await capture(step.name ?? `step-${index + 1}`);
        }
        interactions.push({ action: step.action, status: 'passed', target: String(target), detail: '执行成功' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        interactions.push({ action: step.action, status: 'failed', target: String(target), detail: message });
      }
    }

    if (screenshots.length === 0 && page) {
      try { await capture('homepage.png'); } catch { /* 忽略最终截图失败 */ }
    }
  } catch (error) {
    checks.push({
      name: 'browser:runtime',
      passed: false,
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    input.signal?.removeEventListener('abort', onAbort);
    try { await context?.close(); } catch { /* ignore */ }
    try { await browser?.close(); } catch { /* ignore */ }
    await server?.stop().catch(() => undefined);
  }

  const uniqueNetworkErrors = [...new Set(networkErrors)];
  const uniqueConsoleErrors = [...new Set(consoleErrors)];
  const failedInteractions = interactions.filter((item) => item.status === 'failed');
  checks.push({
    name: 'browser:console_errors',
    passed: uniqueConsoleErrors.length === 0,
    message: uniqueConsoleErrors.length === 0 ? '未发现浏览器控制台错误' : `发现 ${uniqueConsoleErrors.length} 个控制台错误`,
  });
  checks.push({
    name: 'browser:network_errors',
    passed: uniqueNetworkErrors.length === 0,
    message: uniqueNetworkErrors.length === 0 ? '未发现网络请求失败' : `发现 ${uniqueNetworkErrors.length} 个网络请求问题`,
  });
  if (interactions.length > 0) {
    checks.push({
      name: 'browser:interactions',
      passed: failedInteractions.length === 0,
      message: failedInteractions.length === 0 ? `主要交互步骤通过（${interactions.length} 步）` : `${failedInteractions.length} 个交互步骤失败`,
    });
  }
  const ok = checks.every((check) => check.passed) && uniqueConsoleErrors.length === 0 && uniqueNetworkErrors.length === 0;
  const status = ok ? 'passed' : 'failed';
  const summary = ok
    ? `浏览器验证通过：${title || origin}，${interactions.length} 个交互步骤，${screenshots.length} 张截图`
    : '浏览器验证失败：' + checks.filter((check) => !check.passed).map((check) => check.name + ' - ' + check.message).join('；');
  const durationMs = Date.now() - startedAt;
  const checkId = recordBrowserCheck({
    projectId: input.projectId,
    taskId: input.taskId,
    runId: input.runId,
    url: origin + '/',
    status,
    title,
    checks,
    consoleErrors: uniqueConsoleErrors,
    networkErrors: uniqueNetworkErrors,
    interactions,
    durationMs,
  });
  const screenshotInfos: BrowserScreenshotInfo[] = [];
  for (const shot of screenshots) {
    const id = recordBrowserScreenshot({
      checkId,
      projectId: input.projectId,
      taskId: input.taskId,
      runId: input.runId,
      name: shot.name,
      width: shot.width,
      height: shot.height,
      dataBase64: shot.dataBase64,
    });
    screenshotInfos.push({ id, name: shot.name, mimeType: 'image/png', width: shot.width, height: shot.height });
  }
  return {
    id: checkId,
    projectId: input.projectId,
    taskId: input.taskId ?? null,
    runId: input.runId ?? null,
    url: origin + '/',
    status,
    title,
    checks,
    consoleErrors: uniqueConsoleErrors,
    networkErrors: uniqueNetworkErrors,
    interactions,
    screenshots: screenshotInfos,
    durationMs,
    createdAt: new Date().toISOString(),
  };
}
