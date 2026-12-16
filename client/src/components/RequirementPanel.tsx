import { useEffect, useState } from 'react';
import { REQUIREMENT_STATUS_LABEL, api } from '../api';
import type { Project, Requirement, RequirementFields } from '../api';

type Props = { project: Project | null };
type BusyState = 'generate' | 'save' | 'confirm' | null;

function toText(items: string[] | undefined): string {
  return (items ?? []).join('\n');
}

function toItems(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export default function RequirementPanel({ project }: Props) {
  const [requirement, setRequirement] = useState<Requirement | null>(null);
  const [functional, setFunctional] = useState('');
  const [constraints, setConstraints] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [questions, setQuestions] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<BusyState>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const projectId = project?.id ?? null;

  useEffect(() => {
    if (projectId === null) {
      setRequirement(null);
      setFunctional('');
      setConstraints('');
      setAcceptance('');
      setQuestions('');
      setLoading(false);
      setError(null);
      setNotice(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotice(null);
    setRequirement(null);
    setFunctional('');
    setConstraints('');
    setAcceptance('');
    setQuestions('');

    api
      .getRequirement(projectId)
      .then((data) => {
        if (cancelled) return;
        const req = data.requirement;
        setRequirement(req);
        setFunctional(toText(req?.functionalRequirements));
        setConstraints(toText(req?.constraints));
        setAcceptance(toText(req?.acceptanceCriteria));
        setQuestions(toText(req?.openQuestions));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  function applyRequirement(req: Requirement): void {
    setRequirement(req);
    setFunctional(toText(req.functionalRequirements));
    setConstraints(toText(req.constraints));
    setAcceptance(toText(req.acceptanceCriteria));
    setQuestions(toText(req.openQuestions));
  }

  function currentFields(): RequirementFields {
    return {
      functionalRequirements: toItems(functional),
      constraints: toItems(constraints),
      acceptanceCriteria: toItems(acceptance),
      openQuestions: toItems(questions),
    };
  }

  async function generateRequirement(): Promise<void> {
    if (!project || busy) return;
    if (requirement && !window.confirm('重新生成会覆盖当前需求并重置为待确认，继续吗？')) return;
    setBusy('generate');
    setError(null);
    setNotice(null);
    try {
      const data = await api.generateRequirement(project.id);
      applyRequirement(data.requirement);
      setNotice('需求已生成并保存为草稿（Prompt ' + data.promptId + '@' + data.promptVersion + '）');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function saveRequirement(): Promise<void> {
    if (!project || busy) return;
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const data = await api.saveRequirement(project.id, currentFields());
      applyRequirement(data.requirement);
      setNotice('需求已保存为待确认');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function confirmRequirement(): Promise<void> {
    if (!project || busy) return;
    setBusy('confirm');
    setError(null);
    setNotice(null);
    try {
      await api.saveRequirement(project.id, currentFields());
      const data = await api.confirmRequirement(project.id);
      applyRequirement(data.requirement);
      setNotice('需求已确认');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  if (!project) {
    return (
      <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5">
        <h2 className="text-sm font-semibold text-slate-200">需求分析</h2>
        <p className="mt-3 text-xs text-slate-500">请先在左侧创建或选择一个项目。</p>
      </section>
    );
  }

  const disabled = busy !== null || loading;
  const statusLabel = requirement ? REQUIREMENT_STATUS_LABEL[requirement.status] : '未生成';
  const statusClass =
    requirement?.status === 'confirmed'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      : requirement
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : 'border-slate-700 bg-slate-900 text-slate-400';

  return (
    <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-200">需求分析</h2>
          <p className="mt-1 text-[11px] text-slate-500">
            把项目目标整理为可编辑、可确认的结构化需求。
          </p>
        </div>
        <span className={'rounded-full border px-2 py-0.5 text-[11px] ' + statusClass}>{statusLabel}</span>
      </div>

      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
        <p className="text-[11px] uppercase tracking-wide text-slate-500">项目目标</p>
        <p className="mt-1 whitespace-pre-wrap text-sm text-slate-200">{project.goal}</p>
        {requirement && requirement.goal !== project.goal && (
          <p className="mt-2 whitespace-pre-wrap text-[11px] text-slate-500">分析时目标：{requirement.goal}</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-slate-700"
          onClick={() => void generateRequirement()}
          disabled={disabled}
        >
          {busy === 'generate' ? '生成中…' : requirement ? '重新生成' : '生成需求'}
        </button>
        <button
          type="button"
          className="rounded-lg border border-slate-600 px-3 py-1.5 text-sm text-slate-300 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => void saveRequirement()}
          disabled={disabled}
        >
          {busy === 'save' ? '保存中…' : '保存草稿'}
        </button>
        <button
          type="button"
          className="rounded-lg border border-emerald-600/60 bg-emerald-600/10 px-3 py-1.5 text-sm text-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => void confirmRequirement()}
          disabled={disabled || !functional.trim() || !acceptance.trim()}
        >
          {busy === 'confirm' ? '确认中…' : '确认需求'}
        </button>
      </div>

      {error && (
        <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</p>
      )}
      {notice && (
        <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {notice}
        </p>
      )}

      {loading ? (
        <p className="text-xs text-slate-400">正在读取需求分析…</p>
      ) : (
        <>
          {!requirement && (
            <p className="rounded-lg border border-dashed border-slate-700 px-3 py-2 text-xs text-slate-500">
              还没有需求分析。可以点击「生成需求」，也可以直接手工填写后保存。
            </p>
          )}

          <div className="grid gap-4">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-slate-300">功能需求</span>
              <textarea
                className="h-28 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
                placeholder="每行一条，例如：支持创建和查看项目"
                value={functional}
                onChange={(event) => setFunctional(event.target.value)}
                disabled={disabled}
              />
              <span className="text-[11px] text-slate-500">每行一条，至少 1 条。</span>
            </label>

            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-slate-300">约束条件</span>
              <textarea
                className="h-24 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
                placeholder="每行一条，例如：使用 SQLite 存储；没有可以留空"
                value={constraints}
                onChange={(event) => setConstraints(event.target.value)}
                disabled={disabled}
              />
              <span className="text-[11px] text-slate-500">每行一条，可留空。</span>
            </label>

            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-slate-300">验收标准</span>
              <textarea
                className="h-28 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
                placeholder="每行一条可验证的标准，例如：创建项目后刷新页面仍能看到"
                value={acceptance}
                onChange={(event) => setAcceptance(event.target.value)}
                disabled={disabled}
              />
              <span className="text-[11px] text-slate-500">每行一条，至少 1 条。</span>
            </label>

            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-slate-300">待确认问题</span>
              <textarea
                className="h-24 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
                placeholder="每行一条，例如：是否需要多用户支持？"
                value={questions}
                onChange={(event) => setQuestions(event.target.value)}
                disabled={disabled}
              />
              <span className="text-[11px] text-slate-500">每行一条，可留空。</span>
            </label>
          </div>

          {requirement && (
            <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-800 pt-3 text-[11px] text-slate-500">
              <span>来源：{requirement.source === 'model' ? '模型生成' : '人工编辑'}</span>
              {requirement.promptId && (
                <span>
                  Prompt：{requirement.promptId}@{requirement.promptVersion ?? '?'}
                </span>
              )}
              {requirement.model && <span>模型：{requirement.model}</span>}
              {requirement.confirmedAt && <span>确认时间：{requirement.confirmedAt}</span>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
