/**
 * 文件说明：代码执行工作台：展示当前任务、Agent 步骤、工具、命令、diff、Verification、审批和取消入口。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { PROJECT_STATUS_LABEL, api } from '../api';
import type { CodeExecutionDetails, ProjectStatus } from '../api';
import FinalStagePanel from './FinalStagePanel';

type Props = {
  projectId: number;
  projectStatus: ProjectStatus;
  onProjectChanged: () => void;
};

function pretty(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function statusTone(status: string): string {
  if (status === 'succeeded' || status === 'completed' || status === 'verified') return 'text-emerald-300';
  if (status === 'failed' || status === 'timed_out' || status === 'verification_failed') return 'text-rose-300';
  if (status === 'needs_review' || status === 'awaiting_approval' || status === 'pending') return 'text-amber-300';
  if (status === 'cancelled') return 'text-slate-400';
  return 'text-sky-300';
}

// 执行工作台容器：轮询当前执行状态，并组合展示 Agent 活动、审批与最终升级面板。
export default function CodeExecutionPanel({ projectId, projectStatus, onProjectChanged }: Props) {
  const [data, setData] = useState<CodeExecutionDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const wasExecuting = useRef(false);
  const onChangedRef = useRef(onProjectChanged);
  const projectStatusRef = useRef(projectStatus);
  onChangedRef.current = onProjectChanged;
  projectStatusRef.current = projectStatus;

  const load = useCallback(
    async (silent = false) => {
      try {
        const next = await api.getCodeExecution(projectId);
        setData(next);
        if (!silent || !next.executing) setError(null);
        if (next.projectStatus !== projectStatusRef.current || (wasExecuting.current && !next.executing)) {
          onChangedRef.current();
        }
        wasExecuting.current = next.executing;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [projectId],
  );

  useEffect(() => {
    void load();
  }, [load, projectStatus]);

  const pendingApprovals = data?.approvals.filter((approval) => approval.status === 'pending') ?? [];
  const shouldPoll = projectStatus === 'running' || Boolean(data?.executing) || pendingApprovals.length > 0;
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => void load(true), 2000);
    return () => window.clearInterval(timer);
  }, [load, shouldPoll]);

  async function decide(approvalId: number, action: 'approve' | 'reject') {
    const key = action + '-' + approvalId;
    setBusyId(key);
    setError(null);
    try {
      if (action === 'approve') await api.approveExecutionRequest(approvalId);
      else await api.rejectExecutionRequest(approvalId);
      await load();
      onChangedRef.current();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function cancelExecution() {
    setBusyId('cancel');
    setError(null);
    try {
      await api.cancelProject(projectId);
      await load();
      onChangedRef.current();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  const canCancel = projectStatus === 'running' || projectStatus === 'awaiting_confirmation';

  return (
    <section className="space-y-3 rounded-xl border border-sky-900/60 bg-slate-900/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">AI Mate 最终工程工作台</h3>
          <p className="mt-1 text-[11px] text-slate-500">
            受控文件工具 · 固定命令白名单 · 独立 Verification · 检查点与人工审批
          </p>
          <p className="mt-1 text-[10px] text-amber-400/80">
            安全提示：命令白名单不是操作系统沙箱，npm 脚本仍以当前系统用户权限运行；仅对可信项目执行。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-300">
            项目：{PROJECT_STATUS_LABEL[projectStatus]}
          </span>
          {data && (
            <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-300">
              {data.executing ? 'Agent 正在执行' : '当前未执行'}
            </span>
          )}
          {canCancel && (
            <button
              type="button"
              disabled={busyId === 'cancel'}
              onClick={() => void cancelExecution()}
              className="rounded border border-rose-600/60 px-2 py-1 text-rose-300 disabled:opacity-50"
            >
              {busyId === 'cancel' ? '取消中…' : '取消执行'}
            </button>
          )}
        </div>
      </div>

      {error && <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</p>}

      {data?.currentTaskTitle && (
        <p className="rounded-lg border border-sky-800/60 bg-sky-950/30 px-3 py-2 text-xs text-sky-200">
          当前任务：{data.currentTaskTitle}
        </p>
      )}

      {pendingApprovals.length > 0 && (
        <div className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3">
          <h4 className="text-xs font-semibold text-amber-200">等待人工审批（{pendingApprovals.length}）</h4>
          {pendingApprovals.map((approval) => (
            <div key={approval.id} className="rounded-lg border border-amber-500/30 bg-slate-950/60 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-medium text-amber-100">
                    #{approval.id} {approval.summary}
                  </p>
                  <p className="mt-1 text-[10px] text-slate-500">
                    工具 {approval.toolName} · 风险 {approval.riskLevel} · {approval.createdAt}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void decide(approval.id, 'approve')}
                    className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                  >
                    批准并执行
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void decide(approval.id, 'reject')}
                    className="rounded border border-rose-600/60 px-2.5 py-1 text-[11px] text-rose-300 disabled:opacity-50"
                  >
                    拒绝
                  </button>
                </div>
              </div>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-950 p-2 text-[10px] text-slate-400">
                {pretty(approval.action)}
              </pre>
            </div>
          ))}
        </div>
      )}

      {!data && !error && <p className="text-xs text-slate-500">正在读取代码执行记录…</p>}

      {data && (
        <>
          <div className="grid gap-2 text-[11px] sm:grid-cols-2 lg:grid-cols-6">
            {[
              ['工作区文件', data.workspace?.files.length ?? 0],
              ['Agent 步骤', data.agentSteps.length],
              ['工具调用', data.toolCalls.length],
              ['命令执行', data.commandRuns.length],
              ['文件修改', data.fileChanges.length],
              ['Verification', data.verifications.length],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                <p className="text-slate-500">{label}</p>
                <p className="mt-0.5 text-base font-semibold text-slate-200">{value}</p>
              </div>
            ))}
          </div>

          {!data.workspace && (
            <p className="rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2 text-xs text-slate-500">
              尚未创建 Workspace。首次执行 code / test 任务时，系统会为当前项目创建独立目录。
            </p>
          )}

          {data.workspace && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <p className="text-xs text-slate-300">
                工作区标识：<span className="font-mono text-sky-300">{data.workspace.workspaceKey}</span>
                <span className="ml-2 text-slate-500">（仅显示项目相对路径，不暴露服务器绝对路径）</span>
              </p>
              <div className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-auto text-[10px]">
                {data.workspace.files.length === 0 && <span className="text-slate-500">工作区为空</span>}
                {data.workspace.files.slice(0, 100).map((file) => (
                  <span key={file.path} className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-400">
                    {file.path} · {file.size}B
                  </span>
                ))}
              </div>
            </div>
          )}

          {data.finalReport && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <h4 className="text-xs font-semibold text-slate-300">最近执行报告</h4>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-300">
                {data.finalReport}
              </pre>
            </div>
          )}

          <div className="grid gap-3 lg:grid-cols-2">
            <details open={data.fileChanges.length > 0} className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">文件修改记录（{data.fileChanges.length}）</summary>
              <div className="mt-2 space-y-2">
                {data.fileChanges.length === 0 && <p className="text-[11px] text-slate-500">暂无文件修改</p>}
                {data.fileChanges.slice(0, 8).map((change) => (
                  <div key={change.id} className="rounded border border-slate-800 bg-slate-900/50 p-2">
                    <p className="text-[11px] text-slate-300">
                      <span className="font-mono">{change.path}</span>
                      <span className="ml-2 text-slate-500">{change.changeType}</span>
                    </p>
                    {change.diff && (
                      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap text-[10px] leading-relaxed text-slate-400">{change.diff}</pre>
                    )}
                  </div>
                ))}
              </div>
            </details>

            <details open={data.commandRuns.length > 0} className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">命令执行（{data.commandRuns.length}）</summary>
              <div className="mt-2 space-y-2">
                {data.commandRuns.length === 0 && <p className="text-[11px] text-slate-500">暂无命令执行</p>}
                {data.commandRuns.slice(0, 8).map((run) => (
                  <div key={run.id} className="rounded border border-slate-800 bg-slate-900/50 p-2 text-[10px]">
                    <p className="font-mono text-slate-300">{run.command}</p>
                    <p className="mt-0.5 text-slate-500">
                      <span className={statusTone(run.status)}>{run.status}</span> · exit={run.exitCode ?? 'null'} · {run.durationMs ?? 0}ms
                      {run.timedOut ? ' · 已超时' : ''}{run.truncated ? ' · 输出已截断' : ''}
                    </p>
                    {(run.stdout || run.stderr) && (
                      <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap text-slate-400">
                        {[run.stdout, run.stderr].filter(Boolean).join('\n').slice(-4000)}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            </details>

            <details open={data.verifications.length > 0} className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">Verification 结果（{data.verifications.length}）</summary>
              <div className="mt-2 space-y-2">
                {data.verifications.length === 0 && <p className="text-[11px] text-slate-500">暂无验证记录</p>}
                {data.verifications.slice(0, 5).map((item) => (
                  <div key={item.id} className="rounded border border-slate-800 bg-slate-900/50 p-2 text-[10px]">
                    <p className={item.passed ? 'text-emerald-300' : 'text-rose-300'}>
                      {item.passed ? '通过' : '未通过'} · {item.summary}
                    </p>
                    <ul className="mt-1 space-y-0.5 text-slate-400">
                      {item.checks.map((check, index) => {
                        const value = check as { name?: string; passed?: boolean; message?: string };
                        return (
                          <li key={index} className={value.passed ? 'text-emerald-400/80' : 'text-rose-300/90'}>
                            [{value.passed ? '✓' : '×'}] {value.name}：{value.message}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            </details>

            <details open={data.agentSteps.length > 0} className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">Agent 步骤（{data.agentSteps.length}）</summary>
              <div className="mt-2 max-h-80 space-y-1 overflow-auto">
                {data.agentSteps.length === 0 && <p className="text-[11px] text-slate-500">暂无 Agent 步骤</p>}
                {data.agentSteps.slice(0, 20).map((step) => (
                  <div key={step.id} className="rounded border border-slate-800 bg-slate-900/40 p-2 text-[10px]">
                    <p className="text-slate-300">
                      第 {step.iteration} 轮 · <span className="text-cyan-300">{step.role}</span> · {step.actionType ?? '未知动作'} · <span className={statusTone(step.status)}>{step.status}</span>
                    </p>
                    {step.promptId && <p className="mt-0.5 text-slate-500">{step.promptId}@{step.promptVersion}</p>}
                    {step.observation && <p className="mt-1 whitespace-pre-wrap text-slate-400">{step.observation.slice(0, 600)}</p>}
                  </div>
                ))}
              </div>
            </details>
          </div>

          {data.approvals.length > 0 && (
            <details className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">审批历史（{data.approvals.length}）</summary>
              <ul className="mt-2 space-y-1 text-[11px]">
                {data.approvals.slice(0, 20).map((approval) => (
                  <li key={approval.id} className="text-slate-400">
                    #{approval.id} {approval.summary} · <span className={statusTone(approval.status)}>{approval.status}</span>
                    {approval.executedAt ? ' · 已执行' : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <FinalStagePanel
            projectId={projectId}
            data={data}
            onRefresh={async () => {
              await load();
              onChangedRef.current();
            }}
          />
        </>
      )}
    </section>
  );
}
