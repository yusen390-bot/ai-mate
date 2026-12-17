/**
 * 文件说明：最终升级工作台：展示 Git 历史、浏览器截图、预算设置和最终交付文档。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { useEffect, useState } from 'react';
import { api } from '../api';
import type {
  CodeExecutionDetails,
  DeliveryDocInfo,
  GitCommitInfo,
  GitDiffInfo,
} from '../api';

type Props = {
  projectId: number;
  data: CodeExecutionDetails;
  onRefresh: () => Promise<void> | void;
};

const ROLE_LABELS: Record<string, string> = {
  planner: 'Planner',
  developer: 'Developer',
  database: 'Database',
  tester: 'Tester',
  reviewer: 'Reviewer',
  debugger: 'Debugger',
};

function percent(used: number, limit: number): number {
  if (limit <= 0) return 100;
  return Math.max(0, Math.min(100, (used / limit) * 100));
}

function shortHash(hash: string | null): string {
  return hash ? hash.slice(0, 8) : '（无）';
}

// 最终工作台组件：把 Git、浏览器、预算和交付数据转换为可查看、可操作的界面。
export default function FinalStagePanel({ projectId, data, onRefresh }: Props) {
  const { settings, budget, gitStatus, gitCommits, browserChecks, delivery } = data;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitDiffInfo | null>(null);
  const [preview, setPreview] = useState<{ name: string; content: string } | null>(null);

  const [maxModelCalls, setMaxModelCalls] = useState(settings.maxModelCalls);
  const [maxTokens, setMaxTokens] = useState(settings.maxTokens);
  const [maxCost, setMaxCost] = useState(settings.maxEstimatedCostUsd);
  const [trusted, setTrusted] = useState(settings.trusted);
  const [browserVerification, setBrowserVerification] = useState(settings.browserVerification);
  const [reviewerEnabled, setReviewerEnabled] = useState(settings.reviewerEnabled);
  const [browserDevPort, setBrowserDevPort] = useState(settings.browserDevPort);

  useEffect(() => {
    setMaxModelCalls(settings.maxModelCalls);
    setMaxTokens(settings.maxTokens);
    setMaxCost(settings.maxEstimatedCostUsd);
    setTrusted(settings.trusted);
    setBrowserVerification(settings.browserVerification);
    setReviewerEnabled(settings.reviewerEnabled);
    setBrowserDevPort(settings.browserDevPort);
  }, [settings.updatedAt, settings.projectId]);

  // 所有异步操作统一处理 busy/error/notice，并在成功后刷新最新工作台数据。
  async function runAction(key: string, fn: () => Promise<string>): Promise<void> {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const message = await fn();
      setNotice(message);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  function saveSettings(): void {
    void runAction('settings', async () => {
      await api.updateProjectSettings(projectId, {
        trusted,
        browserVerification,
        reviewerEnabled,
        maxModelCalls: Math.max(1, Math.trunc(maxModelCalls || 1)),
        maxTokens: Math.max(1, Math.trunc(maxTokens || 1)),
        maxEstimatedCostUsd: Math.max(0, Number(maxCost) || 0),
        browserDevPort: Math.max(1024, Math.min(65535, Math.trunc(browserDevPort || 4173))),
      });
      return '执行设置与预算已保存';
    });
  }

  function runBrowserSmoke(): void {
    void runAction('browser', async () => {
      const result = await api.runBrowserVerification(projectId, { steps: [] });
      if (result.check.status !== 'passed') {
        throw new Error(result.check.checks.filter((check) => !check.passed).map((check) => check.message).join('；'));
      }
      return '浏览器冒烟验证通过：' + (result.check.title || result.check.url);
    });
  }

  function viewCommitDiff(commit: GitCommitInfo): void {
    void runAction('diff-' + commit.commitHash, async () => {
      const result = await api.getGitDiff(projectId, commit.parentHash, commit.commitHash);
      setDiff(result.diff);
      return '已加载提交 ' + shortHash(commit.commitHash) + ' 的差异';
    });
  }

  function rollback(commit: GitCommitInfo): void {
    if (!window.confirm('将创建一个新的回滚提交，把文件恢复到 ' + shortHash(commit.commitHash) + '。若工作区有未提交修改，后端会拒绝。继续吗？')) return;
    void runAction('rollback-' + commit.commitHash, async () => {
      const result = await api.rollbackGit(projectId, commit.commitHash);
      setDiff(null);
      return result.commit ? '已创建回滚提交 ' + shortHash(result.commit.commitHash) : '当前已经是目标版本';
    });
  }

  function previewDoc(doc: DeliveryDocInfo): void {
    if (doc.artifactId === null) {
      setError('该项目没有任务，文档未生成可预览 Artifact；文件已写入 ' + doc.path);
      return;
    }
    void runAction('preview-' + doc.key, async () => {
      const artifact = await api.getArtifact(doc.artifactId!);
      setPreview({ name: doc.title, content: artifact.content });
      return '';
    });
  }

  function generateDelivery(): void {
    void runAction('delivery', async () => {
      const result = await api.generateDelivery(projectId);
      return result.delivery.summary;
    });
  }

  const latestScreenshots = browserChecks.flatMap((check) =>
    check.screenshots.map((shot) => ({ ...shot, checkId: check.id, status: check.status })),
  );

  return (
    <section className="space-y-3 rounded-xl border border-indigo-900/60 bg-slate-900/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Git 版本 · 浏览器验收 · 预算 · 最终交付</h3>
          <p className="mt-1 text-[11px] text-slate-500">
            自动版本历史、受控浏览器验证、Agent 预算与完整交付文档。所有结果来自真实执行记录。
          </p>
        </div>
      </div>

      {error && <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</p>}
      {notice && <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">{notice}</p>}

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-300">Agent 预算与运行策略</h4>
            <span className="text-[10px] text-slate-500">更新于 {settings.updatedAt}</span>
          </div>
          <div className="grid gap-2 text-[11px] sm:grid-cols-3">
            {[
              ['模型调用', budget.modelCalls, settings.maxModelCalls, '次'],
              ['Token', budget.totalTokens, settings.maxTokens, ''],
              ['估算成本', budget.estimatedCostUsd, settings.maxEstimatedCostUsd, 'USD'],
            ].map(([label, used, limit, unit]) => {
              const usedNum = Number(used);
              const limitNum = Number(limit);
              const pct = percent(usedNum, limitNum);
              return (
                <div key={String(label)} className="rounded border border-slate-800 bg-slate-900/60 p-2">
                  <p className="text-slate-500">{label}</p>
                  <p className="mt-0.5 text-slate-200">
                    {label === '估算成本' ? `$${usedNum.toFixed(4)}` : usedNum}
                    <span className="text-slate-500"> / {label === '估算成本' ? `$${limitNum.toFixed(2)}` : limitNum} {unit}</span>
                  </p>
                  <div className="mt-1 h-1.5 overflow-hidden rounded bg-slate-800">
                    <div className={pct >= 90 ? 'h-full bg-rose-500' : 'h-full bg-sky-500'} style={{ width: pct + '%' }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-1 text-[10px]">
            {Object.entries(budget.byRole)
              .filter(([, value]) => value.calls > 0)
              .map(([role, value]) => (
                <span key={role} className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-400">
                  {ROLE_LABELS[role] ?? role}：{value.calls} 次 / {value.totalTokens} Token / ${value.estimatedCostUsd.toFixed(4)}
                </span>
              ))}
          </div>
          <div className="grid gap-2 text-[11px] sm:grid-cols-3">
            <label className="grid gap-1 text-slate-400">
              最大模型调用
              <input type="number" min={1} max={200} value={maxModelCalls} onChange={(e) => setMaxModelCalls(Number(e.target.value))} className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
            </label>
            <label className="grid gap-1 text-slate-400">
              最大 Token
              <input type="number" min={1} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
            </label>
            <label className="grid gap-1 text-slate-400">
              最大估算成本 USD
              <input type="number" min={0} step="0.1" value={maxCost} onChange={(e) => setMaxCost(Number(e.target.value))} className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
            </label>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
            <label className="flex items-center gap-1"><input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} /> 可信项目（允许执行项目脚本）</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={browserVerification} onChange={(e) => setBrowserVerification(e.target.checked)} /> 自动浏览器验证</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={reviewerEnabled} onChange={(e) => setReviewerEnabled(e.target.checked)} /> 确定性 Reviewer</label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-[11px] text-slate-400">
              浏览器测试端口
              <input type="number" min={1024} max={65535} value={browserDevPort} onChange={(e) => setBrowserDevPort(Number(e.target.value))} className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
            </label>
            <button type="button" disabled={busy !== null} onClick={saveSettings} className="rounded bg-sky-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
              {busy === 'settings' ? '保存中…' : '保存设置与预算'}
            </button>
          </div>
          <p className="text-[10px] leading-relaxed text-slate-500">
            成本为按当前模型价格配置估算，不等于供应商最终账单。取消可信后，后端会禁止执行项目脚本和启动开发服务器。当前宿主执行仍不是操作系统级沙箱。
          </p>
        </div>

        <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-300">浏览器验证（{browserChecks.length}）</h4>
            <button type="button" disabled={busy !== null || !trusted} onClick={runBrowserSmoke} className="rounded border border-cyan-600/60 px-2.5 py-1 text-[11px] text-cyan-300 disabled:opacity-40">
              {busy === 'browser' ? '验证中…' : '运行浏览器冒烟验证'}
            </button>
          </div>
          {browserChecks.length === 0 && <p className="text-[11px] text-slate-500">暂无浏览器验证。执行带有 dev/start 的网页任务时会自动生成，也可手动运行冒烟验证。</p>}
          <div className="space-y-2">
            {browserChecks.slice(0, 4).map((check) => (
              <div key={check.id} className="rounded border border-slate-800 bg-slate-900/50 p-2 text-[10px]">
                <p className={check.status === 'passed' ? 'text-emerald-300' : 'text-rose-300'}>
                  #{check.id} {check.status === 'passed' ? '通过' : '失败'} · {check.title || check.url} · {check.durationMs}ms
                </p>
                <p className="mt-0.5 text-slate-500">交互 {check.interactions.length} 步 · 截图 {check.screenshots.length} 张 · 控制台错误 {check.consoleErrors.length} · 网络问题 {check.networkErrors.length}</p>
                {check.consoleErrors.slice(0, 3).map((item, index) => <p key={'c' + index} className="text-rose-300">控制台：{item}</p>)}
                {check.networkErrors.slice(0, 3).map((item, index) => <p key={'n' + index} className="text-amber-300">网络：{item}</p>)}
                {check.interactions.slice(0, 8).map((item, index) => (
                  <p key={index} className={item.status === 'passed' ? 'text-slate-400' : 'text-rose-300'}>
                    {item.action} {item.target}：{item.detail}
                  </p>
                ))}
              </div>
            ))}
          </div>
          {latestScreenshots.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {latestScreenshots.slice(0, 6).map((shot) => (
                <figure key={shot.id} className="overflow-hidden rounded border border-slate-800 bg-slate-900">
                  <img src={api.browserScreenshotUrl(shot.id)} alt={shot.name} className="h-28 w-full object-cover" />
                  <figcaption className="truncate px-1.5 py-1 text-[9px] text-slate-500">{shot.name}</figcaption>
                </figure>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-300">Git 版本历史（{gitCommits.length}）</h4>
            <span className="text-[10px] text-slate-500">
              分支 {gitStatus.branch ?? 'main'} · HEAD {shortHash(gitStatus.head)} · {gitStatus.clean ? '工作区干净' : `有 ${gitStatus.changedFiles.length} 个未提交变更`}
            </span>
          </div>
          {gitCommits.length === 0 && <p className="text-[11px] text-slate-500">尚无版本记录。首次执行代码任务时会初始化项目 Git 仓库。</p>}
          <div className="max-h-72 space-y-1 overflow-auto">
            {gitCommits.slice(0, 20).map((commit) => (
              <div key={commit.commitHash} className="rounded border border-slate-800 bg-slate-900/40 p-2 text-[10px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-slate-300">
                      <span className="font-mono text-sky-300">{shortHash(commit.commitHash)}</span> {commit.message}
                    </p>
                    <p className="mt-0.5 text-slate-500">
                      <span className={commit.actor === 'agent' ? 'text-cyan-300' : commit.actor === 'user' ? 'text-amber-300' : 'text-slate-400'}>{commit.actor}</span>
                      {' · '}{commit.files.length} 文件 · +{commit.insertions}/-{commit.deletions}
                      {commit.taskId ? ` · 任务 #${commit.taskId}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button type="button" disabled={busy !== null} onClick={() => viewCommitDiff(commit)} className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-400 disabled:opacity-40">差异</button>
                    <button type="button" disabled={busy !== null || commit.commitHash === gitStatus.head} onClick={() => rollback(commit)} className="rounded border border-amber-700/60 px-1.5 py-0.5 text-amber-300 disabled:opacity-40">回滚</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
          {diff && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>差异 {shortHash(diff.from)} → {shortHash(diff.to)}</span>
                <button type="button" onClick={() => setDiff(null)} className="underline">关闭</button>
              </div>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-[10px] text-slate-400">{diff.diff || '（无差异）'}</pre>
            </div>
          )}
        </div>

        <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-300">最终交付包</h4>
            <button type="button" disabled={busy !== null} onClick={generateDelivery} className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50">
              {busy === 'delivery' ? '生成中…' : delivery ? '重新生成交付包' : '生成交付包'}
            </button>
          </div>
          {!delivery && <p className="text-[11px] text-slate-500">项目完成后会自动生成架构、数据库、API、环境、安装启动、测试、Verification、已知问题和部署文档。</p>}
          {delivery && (
            <>
              <p className="text-[11px] text-slate-300">{delivery.summary}</p>
              <p className="text-[10px] text-slate-500">Git {shortHash(delivery.gitCommit)} · 生成于 {delivery.generatedAt}</p>
              <div className="max-h-64 space-y-1 overflow-auto">
                {delivery.docs.map((doc) => (
                  <div key={doc.key} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/40 px-2 py-1.5 text-[10px]">
                    <div className="min-w-0">
                      <p className="text-slate-300">{doc.title}</p>
                      <p className="truncate text-slate-500">{doc.path} · {doc.size}B</p>
                    </div>
                    <div className="flex gap-1">
                      <button type="button" onClick={() => previewDoc(doc)} className="rounded border border-slate-700 px-1.5 py-0.5 text-sky-300">预览</button>
                      {doc.artifactId !== null && (
                        <a href={api.artifactDownloadUrl(doc.artifactId)} className="rounded border border-slate-700 px-1.5 py-0.5 text-emerald-300">导出</a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          {preview && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>{preview.name}</span>
                <button type="button" onClick={() => setPreview(null)} className="underline">关闭</button>
              </div>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-[10px] leading-relaxed text-slate-400">{preview.content}</pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
