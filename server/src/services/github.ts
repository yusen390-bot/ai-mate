/**
 * 文件说明：GitHub 服务：生成搜索关键词、调用 GitHub API 并安全下载仓库压缩包。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '../middleware/error.ts';
import { chatCompletion } from '../model.ts';
import { PROMPT_IDS, renderPromptForCall } from '../modules/prompt/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const DOWNLOADS_DIR = path.join(here, '..', '..', 'downloads');

export type GithubRepo = {
  fullName: string;
  description: string;
  stars: number;
  forks: number;
  language: string;
  license: string;
  htmlUrl: string;
  cloneUrl: string;
  defaultBranch: string;
  zipUrl: string;
  updatedAt: string;
  topics: string[];
};

type GithubApiRepo = {
  full_name: string;
  description?: string | null;
  stargazers_count?: number;
  forks_count?: number;
  language?: string | null;
  license?: { spdx_id?: string; name?: string } | null;
  html_url: string;
  clone_url?: string;
  default_branch?: string;
  updated_at?: string;
  topics?: string[];
};

function mapRepo(r: GithubApiRepo): GithubRepo {
  const branch = r.default_branch || 'main';
  return {
    fullName: r.full_name,
    description: r.description ?? '',
    stars: r.stargazers_count ?? 0,
    forks: r.forks_count ?? 0,
    language: r.language ?? '未知',
    license: r.license?.spdx_id ?? r.license?.name ?? '未标注',
    htmlUrl: r.html_url,
    cloneUrl: r.clone_url ?? `https://github.com/${r.full_name}.git`,
    defaultBranch: branch,
    zipUrl: `https://github.com/${r.full_name}/archive/refs/heads/${branch}.zip`,
    updatedAt: r.updated_at ? r.updated_at.slice(0, 10) : '',
    topics: r.topics ?? [],
  };
}

/** 把用户目标转成 2~3 个英文检索词；模型不可用时用原文分词兜底 */
export async function buildQueries(goal: string): Promise<string[]> {
  const fallback = (): string[] => {
    const tokens = goal
      .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 4);
    return tokens.length ? [tokens.join(' ')] : [goal.slice(0, 50)];
  };

  try {
    const prompt = renderPromptForCall(PROMPT_IDS.githubSearchQueries, { goal });
    const res = await chatCompletion(prompt.messages, { temperature: 0.2, maxTokens: 100 });
    const lines = res.content
      .split('\n')
      .map((line) => line.replace(/^[\s\d.\-*]+/, '').trim())
      .filter((line) => line.length >= 2 && line.length <= 80);
    if (lines.length > 0) return lines.slice(0, 3);
  } catch {
    /* 模型不可用 → 走兜底 */
  }
  return fallback();
}

export async function searchGithubRepos(queries: string[], limit = 6, token = process.env.GITHUB_TOKEN ?? ''): Promise<GithubRepo[]> {
  const seen = new Map<string, GithubRepo>();

  for (const query of queries.slice(0, 2)) {
    const url =
      'https://api.github.com/search/repositories?q=' +
      encodeURIComponent(query) +
      '&sort=stars&order=desc&per_page=' +
      limit;

    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'ai-mate',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      throw new AppError('GITHUB_ERROR', `无法连接 GitHub：${(error as Error).message}（如网络需要代理：设置 NODE_USE_ENV_PROXY=1 与 HTTPS_PROXY=http://127.0.0.1:端口 后重启服务）`, 502);
    }

    if (!res.ok) {
      throw new AppError('GITHUB_ERROR', `GitHub 搜索失败（HTTP ${res.status}）`, 502);
    }

    const data = (await res.json()) as { items?: GithubApiRepo[] };
    for (const item of data.items ?? []) {
      if (!seen.has(item.full_name)) seen.set(item.full_name, mapRepo(item));
    }
  }

  return [...seen.values()].sort((a, b) => b.stars - a.stars).slice(0, limit);
}

type CacheEntry = { at: number; queries: string[]; results: GithubRepo[] };
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 10 * 60 * 1000;

/** 同一目标 10 分钟内不重复请求 GitHub（节省搜索 API 速率） */
export async function getSimilarRepos(goal: string, limit = 6): Promise<{ queries: string[]; results: GithubRepo[] }> {
  const key = `${limit}:${goal}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { queries: hit.queries, results: hit.results };
  }
  const queries = await buildQueries(goal);
  const results = await searchGithubRepos(queries, limit);
  cache.set(key, { at: Date.now(), queries, results });
  return { queries, results };
}

/** 下载仓库 zip 到 server/downloads/ */
export async function downloadRepoZip(
  fullName: string,
  branch = 'main',
): Promise<{ path: string; size: number; zipUrl: string }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) {
    throw new AppError('VALIDATION_ERROR', 'fullName 格式应为 owner/repo', 400);
  }

  const zipUrl = `https://github.com/${fullName}/archive/refs/heads/${encodeURIComponent(branch)}.zip`;
  let res: Response;
  try {
    res = await fetch(zipUrl, { headers: { 'user-agent': 'ai-mate' }, signal: AbortSignal.timeout(60000) });
  } catch (error) {
    throw new AppError('GITHUB_DOWNLOAD_ERROR', `下载失败：${(error as Error).message}`, 502);
  }
  if (!res.ok) {
    throw new AppError('GITHUB_DOWNLOAD_ERROR', `下载失败（HTTP ${res.status}）`, 502);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
  const safeName = fullName.replace('/', '__').replace(/[^\w.-]/g, '_');
  const file = path.join(DOWNLOADS_DIR, `${safeName}.zip`);
  fs.writeFileSync(file, buf);
  return { path: file, size: buf.length, zipUrl };
}