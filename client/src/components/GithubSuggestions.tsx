/**
 * 文件说明：GitHub 相似项目面板：搜索相似仓库并展示下载入口。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { GithubRepoInfo } from '../api';

type Props = {
  projectId: number;
  goal: string;
};

export default function GithubSuggestions({ projectId, goal }: Props) {
  const [loading, setLoading] = useState(true);
  const [repos, setRepos] = useState<GithubRepoInfo[]>([]);
  const [queries, setQueries] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  const search = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getGithubSimilar(projectId);
      setRepos(data.results);
      setQueries(data.queries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void search();
  }, [search]);

  async function download(repo: GithubRepoInfo) {
    setDownloading(repo.fullName);
    setError(null);
    try {
      const res = await api.downloadGithubRepo(repo.fullName, repo.defaultBranch);
      setSaved((prev) => ({ ...prev, [repo.fullName]: res.path }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(null);
    }
  }

  async function copyClone(repo: GithubRepoInfo) {
    const cmd = 'git clone ' + repo.cloneUrl;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(repo.fullName);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setError('复制失败，请手动复制：' + cmd);
    }
  }

  if (hidden) return null;

  return (
    <section className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-indigo-200">GitHub 相似项目（可直接下载使用）</h3>
        <div className="flex gap-2 text-xs">
          <button
            type="button"
            className="rounded border border-slate-600 px-2 py-1 text-slate-300 disabled:opacity-50"
            onClick={() => void search()}
            disabled={loading}
          >
            {loading ? '搜索中…' : '重新搜索'}
          </button>
          <button
            type="button"
            className="rounded border border-slate-600 px-2 py-1 text-slate-300"
            onClick={() => setHidden(true)}
          >
            收起
          </button>
        </div>
      </div>

      <p className="mt-1 text-[11px] text-slate-500">
        目标：{goal}
        {queries.length > 0 && <> · 检索词：{queries.join(' / ')}</>}
      </p>

      {loading && <p className="mt-3 text-xs text-slate-400">正在 GitHub 搜索相似项目…</p>}
      {error && (
        <p className="mt-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</p>
      )}
      {!loading && !error && repos.length === 0 && (
        <p className="mt-3 text-xs text-slate-500">没有找到合适的项目，可以直接「用 AI 生成计划」从零开始。</p>
      )}

      <ul className="mt-3 space-y-2">
        {repos.map((repo) => (
          <li key={repo.fullName} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <a
                  className="text-sm font-medium text-sky-300 hover:underline"
                  href={repo.htmlUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {repo.fullName}
                </a>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{repo.description || '（无描述）'}</p>
                <p className="mt-1 text-[10px] text-slate-500">
                  ⭐ {repo.stars} · {repo.language} · {repo.license} · 更新于 {repo.updatedAt}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1 text-[11px]">
                <button
                  type="button"
                  className="rounded bg-indigo-600 px-2 py-1 text-white disabled:bg-slate-700"
                  onClick={() => void download(repo)}
                  disabled={downloading === repo.fullName}
                >
                  {downloading === repo.fullName ? '下载中…' : '下载 ZIP'}
                </button>
                <button
                  type="button"
                  className="rounded border border-slate-600 px-2 py-1 text-slate-300"
                  onClick={() => void copyClone(repo)}
                >
                  {copied === repo.fullName ? '已复制' : '复制 clone'}
                </button>
              </div>
            </div>
            {saved[repo.fullName] && (
              <p className="mt-2 break-all text-[11px] text-emerald-400">已保存到：{saved[repo.fullName]}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}