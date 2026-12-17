/**
 * 文件说明：任务详情面板：展示完成标准、运行记录、产物预览和任务操作。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { useState } from 'react';
import type { Artifact, ProjectRunInfo, Task } from '../api';
import { TASK_STATUS_LABEL, TASK_STATUS_STYLE, api } from '../api';

type Props = {
  task: Task;
  runs: ProjectRunInfo[];
  artifacts: Artifact[];
  onClose: () => void;
  onRetry: (id: number) => void;
  onApprove: (id: number) => void;
};

export default function TaskDetail({ task, runs, artifacts, onClose, onRetry, onApprove }: Props) {
  const taskRuns = runs.filter((run) => run.taskId === task.id);

  const [preview, setPreview] = useState<{ id: number; name: string; content: string } | null>(null);

  async function openPreview(id: number) {
    try {
      const detail = await api.getArtifact(id);
      setPreview({ id: detail.id, name: detail.name, content: detail.content });
    } catch {
      setPreview({ id, name: '加载失败', content: '无法读取产物内容' });
    }
  }

  const taskArtifacts = artifacts.filter((artifact) => artifact.taskId === task.id);

  return (
    <section className="rounded-xl border border-sky-500/40 bg-sky-500/5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-sky-200">
            #{task.id} {task.title}
          </h3>
          <p className="mt-1 text-[11px] text-slate-400">
            {task.description || '（无说明）'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full border px-2 py-0.5 text-[11px] ${TASK_STATUS_STYLE[task.status]}`}>
            {TASK_STATUS_LABEL[task.status]}
          </span>
          <button
            className="rounded border border-slate-600 px-2 py-0.5 text-[11px] text-slate-300"
            type="button"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>

      <dl className="mt-3 grid gap-2 text-[11px] text-slate-400 md:grid-cols-2">
        <div>
          <dt className="text-slate-500">完成标准</dt>
          <dd className="text-slate-300">{task.acceptanceCriteria || '（未设置）'}</dd>
        </div>
        <div>
          <dt className="text-slate-500">工具 / 尝试</dt>
          <dd className="text-slate-300">
            {task.tool} · {task.attempts}/{task.maxAttempts}
            {task.requiresApproval ? ` · 审批=${task.approved ? '已批准' : '待批准'}` : ''}
          </dd>
        </div>
        <div className="md:col-span-2">
          <dt className="text-slate-500">最近错误</dt>
          <dd className={task.lastError ? 'text-rose-300' : 'text-slate-500'}>{task.lastError || '（无）'}</dd>
        </div>
      </dl>

      {(task.requirementRefs.length > 0 || task.acceptanceCriteriaRefs.length > 0 || task.architectureModules.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-1 text-[11px]">
          <span className="text-slate-500">追溯：</span>
          {task.requirementRefs.map((ref) => (
            <span key={`req-${ref}`} className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
              {ref}
            </span>
          ))}
          {task.acceptanceCriteriaRefs.map((ref) => (
            <span key={`acc-${ref}`} className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
              {ref}
            </span>
          ))}
          {task.architectureModules.map((module) => (
            <span key={`mod-${module}`} className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-indigo-300">
              {module}
            </span>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {task.status === 'needs_review' && task.requiresApproval && (
          <button
            className="rounded bg-emerald-600 px-3 py-1 text-xs font-medium text-white"
            type="button"
            onClick={() => onApprove(task.id)}
          >
            批准并继续
          </button>
        )}
        {(task.status === 'failed' || task.status === 'needs_review') && (
          <button
            className="rounded bg-amber-600 px-3 py-1 text-xs font-medium text-white"
            type="button"
            onClick={() => onRetry(task.id)}
          >
            重试任务
          </button>
        )}
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div>
          <h4 className="text-[11px] font-semibold text-slate-400">执行记录（{taskRuns.length}）</h4>
          <ul className="mt-1 space-y-1 text-[11px]">
            {taskRuns.length === 0 && <li className="text-slate-500">暂无</li>}
            {taskRuns.map((run) => (
              <li key={run.id} className="text-slate-400">
                #{run.id} 第{run.attempt}次{' '}
                <span className={run.status === 'succeeded' ? 'text-emerald-400' : 'text-rose-400'}>{run.status}</span>
                {run.error && <span className="text-rose-300">（{run.error.slice(0, 60)}）</span>}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h4 className="text-[11px] font-semibold text-slate-400">产物（{taskArtifacts.length}）</h4>
          <ul className="mt-1 space-y-1 text-[11px]">
            {taskArtifacts.length === 0 && <li className="text-slate-500">暂无</li>}
            {taskArtifacts.map((artifact) => (
              <li key={artifact.id} className="flex flex-wrap items-center gap-2 text-slate-400">
                <span>
                  [{artifact.type}] {artifact.name}（{artifact.content.length} 字符）
                </span>
                <button
                  type="button"
                  className="rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-sky-300 hover:border-sky-500"
                  onClick={() => void openPreview(artifact.id)}
                >
                  查看
                </button>
                <a
                  className="rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:border-emerald-500"
                  href={api.artifactDownloadUrl(artifact.id)}
                >
                  导出
                </a>
              </li>
            ))}
          </ul>

          {preview && (
            <div className="mt-2 rounded-lg border border-slate-700 bg-slate-950 p-2">
              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                <span>预览：{preview.name}</span>
                <span className="flex gap-2">
                  <a className="text-emerald-300 underline" href={api.artifactDownloadUrl(preview.id)}>
                    下载
                  </a>
                  <button type="button" className="text-slate-400 underline" onClick={() => setPreview(null)}>
                    关闭
                  </button>
                </span>
              </div>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-300">
                {preview.content}
              </pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}