/**
 * 文件说明：需求分析面板：提供需求生成、详细默认示例、编辑、保存与确认。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { useEffect, useState } from 'react';
import { REQUIREMENT_STATUS_LABEL, api } from '../api';
import type { Project, Requirement, RequirementFields } from '../api';

type Props = { project: Project | null };
type BusyState = 'generate' | 'save' | 'confirm' | null;

// 详细默认示例：仅在项目尚未保存需求时填入，已有需求不会被自动覆盖。
const REQUIREMENT_EXAMPLE: RequirementFields = {
  functionalRequirements: [
    '用户可注册、登录和退出，并能查看与修改个人资料；未登录用户只能访问公开页面。',
    '用户可创建、编辑、删除和查询业务记录（例如项目、任务或客户），列表支持关键词搜索、状态筛选和分页。',
    '详情页展示完整字段、创建时间、更新时间和关联记录，并支持新增、修改和删除关联数据。',
    '系统按角色控制菜单、按钮和数据访问权限，普通用户只能操作自己有权访问的数据。',
    '新建、修改、删除、提交审批等关键操作记录操作人、时间、操作对象和结果，形成可追溯日志。',
    '表单输入提供必填、格式、长度和重复性校验；保存失败时给出明确错误提示，并保留用户已填写的内容。',
    '提供仪表盘或统计概览，展示关键数量、近期变化和待处理事项。',
    '页面采用响应式布局，桌面浏览器和手机浏览器都能完成核心操作。',
  ],
  constraints: [
    '前端使用 React + TypeScript + Vite，后端使用 Node.js + Express + TypeScript，数据库使用 SQLite，不引入额外数据库服务。',
    '所有后端接口统一使用 /api 前缀并返回 JSON；错误响应包含 code、message，必要时附带 details。',
    '后端所有输入使用 Zod 校验；权限检查必须在服务端执行，不能只依赖前端隐藏按钮。',
    'API 密钥、访问密码和数据库配置只从服务端环境变量读取，禁止写入代码仓库或返回给浏览器。',
    '用户密码必须加盐哈希后存储；日志中不得输出明文密码、Token、API Key 等敏感信息。',
    '列表接口必须分页并限制单页最大条数；提交内容和上传文件需要设置大小上限。',
    '源代码、数据库迁移和配置说明提交到 Git；数据库文件、日志、依赖目录和 .env 不提交。',
    '首版优先保证核心流程可运行、可测试和可部署，暂不引入微服务、消息队列或复杂分布式架构。',
  ],
  acceptanceCriteria: [
    '新用户可以完成注册、登录和退出全流程；刷新页面或重启服务后，用户数据仍按预期保留。',
    '业务记录可以成功创建、编辑、查询和删除；刷新页面及后端重启后，数据与操作前一致。',
    '必填项为空、格式错误、无权限访问或重复提交时，页面显示明确错误，后端返回正确的 4xx 状态码且不写入脏数据。',
    '不同角色登录后只能看到并操作权限范围内的菜单、按钮和数据；越权 API 请求返回 403。',
    '关键操作可以在日志页面或数据库中查到操作人、时间、操作类型和结果。',
    '自动化测试覆盖核心接口和关键业务规则，类型检查、前后端构建和全部测试均通过。',
    '按照 README 或部署文档，在干净环境中可以完成安装、启动并通过健康检查访问系统。',
    '桌面和手机尺寸下核心页面无明显遮挡，主要操作流程可以完整完成。',
  ],
  openQuestions: [
    '目标用户是个人用户、企业内部团队，还是同时面向两者？首版预计支持多少并发用户？',
    '首版需要哪些角色和权限？是否需要超级管理员、普通管理员、普通用户和只读访客？',
    '业务记录的核心字段、状态流转和删除规则是什么？删除后永久删除、软删除还是进入回收站？',
    '是否需要第三方登录、短信或邮箱验证码、找回密码和多因素认证？',
    '是否需要文件上传、导出 Excel/PDF、邮件通知、定时任务或第三方系统集成？',
    '数据备份与恢复频率是什么？历史数据保留多久？是否需要导出操作审计记录？',
    '部署目标是本地局域网、单台云服务器还是公网多实例？是否需要 HTTPS、固定域名和访问密码？',
    '界面风格、品牌色和文案语言是否已有规范？是否必须支持移动端或深色模式？',
  ],
};

function exampleText(items: string[]): string {
  return items.join('\n');
}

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

  function fillExamples(): void {
    setFunctional(exampleText(REQUIREMENT_EXAMPLE.functionalRequirements));
    setConstraints(exampleText(REQUIREMENT_EXAMPLE.constraints));
    setAcceptance(exampleText(REQUIREMENT_EXAMPLE.acceptanceCriteria));
    setQuestions(exampleText(REQUIREMENT_EXAMPLE.openQuestions));
  }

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
        if (req) {
          setFunctional(toText(req.functionalRequirements));
          setConstraints(toText(req.constraints));
          setAcceptance(toText(req.acceptanceCriteria));
          setQuestions(toText(req.openQuestions));
        } else {
          fillExamples();
        }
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

  function restoreExamples(): void {
    if (busy) return;
    const hasContent = [functional, constraints, acceptance, questions].some((value) => value.trim().length > 0);
    if (hasContent && !window.confirm('会覆盖当前表单中的内容（包括尚未保存的修改），确认填入默认示例吗？')) return;
    fillExamples();
    setError(null);
    setNotice('已填入详细默认示例，请按项目实际情况逐条修改或删除，然后点击「保存草稿」。');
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
  const hasFormContent = [functional, constraints, acceptance, questions].some((value) => value.trim().length > 0);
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
          className="rounded-lg border border-amber-600/60 px-3 py-1.5 text-sm text-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={restoreExamples}
          disabled={disabled}
        >
          {hasFormContent ? '恢复示例' : '填入示例'}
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
              当前还没有保存需求，已为你填入四个方面的详细示例。可以直接修改或删除不需要的内容后保存，也可以点击「生成需求」让模型重新分析并覆盖示例。
            </p>
          )}

          <div className="grid gap-4">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-slate-300">功能需求</span>
              <textarea
                className="h-44 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm leading-relaxed outline-none focus:border-sky-500"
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
                className="h-40 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm leading-relaxed outline-none focus:border-sky-500"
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
                className="h-44 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm leading-relaxed outline-none focus:border-sky-500"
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
                className="h-40 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm leading-relaxed outline-none focus:border-sky-500"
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
