/**
 * 文件说明：架构设计面板：查看、生成、编辑和确认项目架构设计。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { useEffect, useState } from 'react';
import { ARCHITECTURE_STATUS_LABEL, api } from '../api';
import type { Architecture, Project, RequirementStatus } from '../api';

type Props = {
  project: Project | null;
  onGoRequirement: () => void;
};

type BusyState = 'generate' | 'confirm' | null;

export default function ArchitecturePanel({ project, onGoRequirement }: Props) {
  const [architecture, setArchitecture] = useState<Architecture | null>(null);
  const [requirementStatus, setRequirementStatus] = useState<RequirementStatus | null>(null);
  const [canGenerate, setCanGenerate] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<BusyState>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const projectId = project?.id ?? null;

  useEffect(() => {
    if (projectId === null) {
      setArchitecture(null);
      setRequirementStatus(null);
      setCanGenerate(false);
      setLoading(false);
      setError(null);
      setNotice(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotice(null);
    setArchitecture(null);
    setRequirementStatus(null);
    setCanGenerate(false);

    api
      .getArchitecture(projectId)
      .then((data) => {
        if (cancelled) return;
        setArchitecture(data.architecture);
        setRequirementStatus(data.requirementStatus);
        setCanGenerate(data.canGenerate);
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

  async function generateArchitecture(): Promise<void> {
    if (!project || busy || !canGenerate) return;
    if (architecture && !window.confirm('重新生成会覆盖当前架构并重置为待确认，继续吗？')) return;
    setBusy('generate');
    setError(null);
    setNotice(null);
    try {
      const data = await api.generateArchitecture(project.id);
      setArchitecture(data.architecture);
      setRequirementStatus('confirmed');
      setCanGenerate(true);
      setNotice(
        '架构已生成（版本 v' +
          data.architecture.version +
          '，Prompt ' +
          data.promptId +
          '@' +
          data.promptVersion +
          '）',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function confirmArchitecture(): Promise<void> {
    if (!project || busy || !architecture) return;
    setBusy('confirm');
    setError(null);
    setNotice(null);
    try {
      const data = await api.confirmArchitecture(project.id);
      setArchitecture(data.architecture);
      setNotice('架构设计已确认');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  if (!project) {
    return (
      <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5">
        <h2 className="text-sm font-semibold text-slate-200">架构设计</h2>
        <p className="mt-3 text-xs text-slate-500">请先在左侧创建或选择一个项目。</p>
      </section>
    );
  }

  const disabled = busy !== null || loading;
  const statusLabel = architecture ? ARCHITECTURE_STATUS_LABEL[architecture.status] : '未生成';
  const statusClass =
    architecture?.status === 'confirmed'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      : architecture
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : 'border-slate-700 bg-slate-900 text-slate-400';

  return (
    <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-200">架构设计</h2>
          <p className="mt-1 text-[11px] text-slate-500">
            基于已确认需求生成技术栈、模块划分、数据模型、接口和风险说明。
          </p>
        </div>
        <span className={'rounded-full border px-2 py-0.5 text-[11px] ' + statusClass}>{statusLabel}</span>
      </div>

      {!canGenerate && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <p className="text-xs text-amber-300">
            生成或更新架构前，需要先确认需求。当前需求状态：{requirementStatus === 'draft' ? '待确认' : requirementStatus === 'confirmed' ? '已确认' : '未生成'}
          </p>
          <button
            type="button"
            className="rounded border border-amber-500/60 px-2 py-1 text-xs text-amber-200 hover:bg-amber-500/10"
            onClick={onGoRequirement}
          >
            前往需求
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-slate-700"
          onClick={() => void generateArchitecture()}
          disabled={disabled || !canGenerate}
        >
          {busy === 'generate' ? '生成中…' : architecture ? '重新生成' : '生成架构'}
        </button>
        <button
          type="button"
          className="rounded-lg border border-emerald-600/60 bg-emerald-600/10 px-3 py-1.5 text-sm text-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => void confirmArchitecture()}
          disabled={disabled || !architecture || architecture.status === 'confirmed'}
        >
          {busy === 'confirm' ? '确认中…' : '确认架构'}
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
        <p className="text-xs text-slate-400">正在读取架构设计…</p>
      ) : !architecture ? (
        <p className="rounded-lg border border-dashed border-slate-700 px-3 py-3 text-xs text-slate-500">
          {canGenerate
            ? '需求已确认，可以点击「生成架构」让 AI 生成架构设计。'
            : '请先在「需求」页生成并确认需求，再回来生成架构。'}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-x-3 gap-y-1 border-b border-slate-800 pb-3 text-[11px] text-slate-500">
            <span>版本：v{architecture.version}</span>
            <span>来源：{architecture.source === 'model' ? '模型生成' : '人工编辑'}</span>
            {architecture.promptId && (
              <span>
                Prompt：{architecture.promptId}@{architecture.promptVersion ?? '?'}
              </span>
            )}
            {architecture.model && <span>模型：{architecture.model}</span>}
            <span>更新时间：{architecture.updatedAt}</span>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <p className="text-[11px] uppercase tracking-wide text-slate-500">架构概述</p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-slate-200">{architecture.summary}</p>
          </div>

          <section>
            <h3 className="text-xs font-semibold text-slate-300">技术栈</h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-300">
              {architecture.techStack.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="text-xs font-semibold text-slate-300">模块划分</h3>
            <div className="mt-2 grid gap-2">
              {architecture.modules.map((module, index) => (
                <div key={index} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                  <p className="text-sm font-medium text-sky-300">{module.name}</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-slate-400">
                    {module.responsibility}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold text-slate-300">数据模型</h3>
            <div className="mt-2 grid gap-2">
              {architecture.dataModel.map((entity, index) => (
                <div key={index} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                  <p className="text-sm font-medium text-slate-200">{entity.name}</p>
                  {entity.description && <p className="mt-1 text-xs text-slate-400">{entity.description}</p>}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {entity.fields.map((field, fieldIndex) => (
                      <span
                        key={fieldIndex}
                        className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300"
                      >
                        {field}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold text-slate-300">API 设计</h3>
            <div className="mt-2 grid gap-2">
              {architecture.api.map((endpoint, index) => (
                <div
                  key={index}
                  className="flex flex-wrap items-start gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                >
                  <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
                    {endpoint.method}
                  </span>
                  <code className="text-xs text-sky-300">{endpoint.path}</code>
                  <p className="w-full text-xs text-slate-400">{endpoint.description}</p>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold text-slate-300">风险与待验证点</h3>
            {architecture.risks.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">暂无明确风险。</p>
            ) : (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-200/80">
                {architecture.risks.map((risk, index) => (
                  <li key={index}>{risk}</li>
                ))}
              </ul>
            )}
          </section>

          {architecture.confirmedAt && (
            <p className="text-[11px] text-slate-500">确认时间：{architecture.confirmedAt}</p>
          )}
        </div>
      )}
    </section>
  );
}
