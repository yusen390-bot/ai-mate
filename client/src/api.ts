/**
 * 文件说明：前端统一 API 客户端：封装所有后端接口、错误处理与共享类型导出。
 * 所属范围：前端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
// 领域类型与状态词表统一来自 shared/types.ts（与后端共用同一份定义）
import {
  ARCHITECTURE_API_METHODS,
  ARCHITECTURE_SOURCES,
  ARCHITECTURE_STATUSES,
  PROJECT_STATUSES,
  PROJECT_TRANSITIONS,
  REQUIREMENT_SOURCES,
  REQUIREMENT_STATUSES,
  TASK_STATUSES,
  TASK_TRANSITIONS,
  allowedNext,
} from '@shared/types';
import type {
  Architecture,
  ArchitectureApiEndpoint,
  ArchitectureApiMethod,
  ArchitectureDataModel,
  ArchitectureFields,
  ArchitectureModule,
  ArchitectureSource,
  ArchitectureStatus,
  AgentRole,
  AgentStepInfo,
  ApprovalInfo,
  BrowserCheckInfo,
  DeliveryDocInfo,
  DeliveryReportInfo,
  GitCommitInfo,
  GitDiffInfo,
  GitStatusInfo,
  Artifact,
  CodeExecutionDetails,
  CommandRunInfo,
  FileChangeInfo,
  HealthResponse,
  PlanContextStatus,
  PlanCoverage,
  PlanDraft,
  PlanGenerationMeta,
  PlanTaskDraft,
  PlanVersionInfo,
  Project,
  ProjectBudgetUsage,
  ProjectExecutionSettings,
  ProjectPlan,
  ProjectStatus,
  Requirement,
  RequirementFields,
  RequirementSource,
  RequirementStatus,
  Task,
  TaskStats,
  TaskStatus,
  ToolCallInfo,
  VerificationInfo,
  WorkspaceCheckpointInfo,
  WorkspaceFileEntry,
  WorkspaceInfo,
} from '@shared/types';

export {
  ARCHITECTURE_API_METHODS,
  ARCHITECTURE_SOURCES,
  ARCHITECTURE_STATUSES,
  PROJECT_STATUSES,
  PROJECT_TRANSITIONS,
  REQUIREMENT_SOURCES,
  REQUIREMENT_STATUSES,
  TASK_STATUSES,
  TASK_TRANSITIONS,
  allowedNext,
};
export type {
  Architecture,
  ArchitectureApiEndpoint,
  ArchitectureApiMethod,
  ArchitectureDataModel,
  ArchitectureFields,
  ArchitectureModule,
  ArchitectureSource,
  ArchitectureStatus,
  AgentRole,
  AgentStepInfo,
  ApprovalInfo,
  BrowserCheckInfo,
  DeliveryDocInfo,
  DeliveryReportInfo,
  GitCommitInfo,
  GitDiffInfo,
  GitStatusInfo,
  Artifact,
  CodeExecutionDetails,
  CommandRunInfo,
  FileChangeInfo,
  HealthResponse,
  PlanContextStatus,
  PlanCoverage,
  PlanDraft,
  PlanGenerationMeta,
  PlanTaskDraft,
  PlanVersionInfo,
  Project,
  ProjectBudgetUsage,
  ProjectExecutionSettings,
  ProjectPlan,
  ProjectStatus,
  Requirement,
  RequirementFields,
  RequirementSource,
  RequirementStatus,
  Task,
  TaskStats,
  TaskStatus,
  ToolCallInfo,
  VerificationInfo,
  WorkspaceCheckpointInfo,
  WorkspaceFileEntry,
  WorkspaceInfo,
};

// ---- UI 文案与配色（仅前端关心，放在这里）----
export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  draft: '草稿',
  planning: '规划中',
  awaiting_confirmation: '待用户确认',
  running: '执行中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  pending: '待执行',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  needs_review: '待人工复核',
  cancelled: '已取消',
};

export const REQUIREMENT_STATUS_LABEL: Record<RequirementStatus, string> = {
  draft: '待确认',
  confirmed: '已确认',
};

export const ARCHITECTURE_STATUS_LABEL: Record<ArchitectureStatus, string> = {
  draft: '待确认',
  confirmed: '已确认',
};

export const TASK_STATUS_STYLE: Record<TaskStatus, string> = {
  pending: 'bg-slate-700/50 text-slate-300 border-slate-600',
  running: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  succeeded: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
  needs_review: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  cancelled: 'bg-slate-800 text-slate-500 border-slate-700',
};

export type ProjectRunInfo = {
  id: number;
  taskId: number;
  taskTitle: string;
  attempt: number;
  status: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};
export type GithubRepoInfo = {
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
export type CreateTaskInput = {
  title: string;
  description?: string;
  dependencies?: number[];
  acceptanceCriteria?: string;
  requiresApproval?: boolean;
  requirementRefs?: string[];
  acceptanceCriteriaRefs?: string[];
  architectureModules?: string[];
};

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as unknown;
  if (!res.ok) {
    const error = (data as { error?: { message?: string } }).error;
    const err = new Error(error?.message ?? `请求失败（HTTP ${res.status}）`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

const jsonHeaders = { 'content-type': 'application/json' };

export const api = {
  health: () => fetch('/health').then((res) => readJson<HealthResponse>(res)),

  listProjects: () =>
    fetch('/api/projects')
      .then((res) => readJson<{ projects: Project[] }>(res))
      .then((data) => data.projects),

  createProject: (input: { title: string; goal: string }) =>
    fetch('/api/projects', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(input) }).then((res) =>
      readJson<Project>(res),
    ),

  updateProject: (id: number, patch: Partial<{ title: string; goal: string; status: ProjectStatus }>) =>
    fetch(`/api/projects/${id}`, { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(patch) }).then((res) =>
      readJson<Project>(res),
    ),

  deleteProject: async (id: number) => {
    const res = await fetch(`/api/projects/${id}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 204) throw new Error(`删除失败（HTTP ${res.status}）`);
  },

  listTasks: (projectId: number) =>
    fetch(`/api/projects/${projectId}/tasks`)
      .then((res) => readJson<{ tasks: Task[] }>(res))
      .then((data) => data.tasks),

  createTask: (projectId: number, input: CreateTaskInput) =>
    fetch(`/api/projects/${projectId}/tasks`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(input) }).then(
      (res) => readJson<Task>(res),
    ),

  updateTask: (
    id: number,
    patch: Partial<{
      title: string;
      description: string;
      status: TaskStatus;
      dependencies: number[];
      acceptanceCriteria: string;
      requiresApproval: boolean;
    }>,
  ) =>
    fetch(`/api/tasks/${id}`, { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(patch) }).then((res) =>
      readJson<Task>(res),
    ),

  deleteTask: async (id: number) => {
    const res = await fetch(`/api/tasks/${id}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 204) throw new Error(`删除失败（HTTP ${res.status}）`);
  },

  chat: (message: string) =>
    fetch('/api/chat', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ message }) }).then((res) =>
      readJson<{ reply: string; model: string }>(res),
    ),

  // ---------- 计划（W2）----------
  generatePlan: (projectId: number) =>
    fetch(`/api/projects/${projectId}/plan/generate`, { method: 'POST' }).then((res) =>
      readJson<{
        projectId: number;
        plan: PlanDraft;
        model: string;
        rawOutput: string;
        promptId: string;
        promptVersion: string;
        contextUsed: boolean;
        generation: PlanGenerationMeta;
      }>(res),
    ),

  savePlan: (projectId: number, plan: PlanDraft, generation?: PlanGenerationMeta) =>
    fetch(`/api/projects/${projectId}/plan`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify(generation ? { ...plan, generation } : plan),
    }).then((res) =>
      readJson<{
        version: number;
        tasks: Task[];
        project: Project;
        contextStatus: PlanContextStatus;
        contextIssues: string[];
        coverage: PlanCoverage | null;
      }>(res),
    ),

  getPlan: (projectId: number) =>
    fetch(`/api/projects/${projectId}/plan`).then((res) => readJson<ProjectPlan>(res)),

  confirmPlan: (projectId: number) =>
    fetch(`/api/projects/${projectId}/plan/confirm`, { method: 'POST' }).then((res) =>
      readJson<{ project: Project; version: number; note: string }>(res),
    ),
  // ---------- 执行（W3）----------
  runProject: (projectId: number) =>
    fetch(`/api/projects/${projectId}/run`, { method: 'POST' }).then((res) =>
      readJson<{ started: boolean; message?: string }>(res),
    ),

  getProjectRuns: (projectId: number) =>
    fetch(`/api/projects/${projectId}/runs`).then((res) =>
      readJson<{ project: Project; runs: ProjectRunInfo[]; executing: boolean }>(res),
    ),

  approveTask: (taskId: number) =>
    fetch(`/api/tasks/${taskId}/approve`, { method: 'POST' }).then((res) =>
      readJson<{ task: Task; project: Project }>(res),
    ),  // ---------- W4：产物 / 重试 ----------
  listArtifacts: (projectId: number) =>
    fetch(`/api/projects/${projectId}/artifacts`)
      .then((res) => readJson<{ artifacts: Artifact[] }>(res))
      .then((data) => data.artifacts),

  retryTask: (taskId: number) =>
    fetch(`/api/tasks/${taskId}/retry`, { method: 'POST' }).then((res) =>
      readJson<{ task: Task; project: Project }>(res),
    ),

  // ---------- V1.3：代码执行工作台 / Workspace ----------
  getCodeExecution: (projectId: number) =>
    fetch(`/api/projects/${projectId}/code-execution`).then((res) => readJson<CodeExecutionDetails>(res)),

  cancelProject: (projectId: number) =>
    fetch(`/api/projects/${projectId}/cancel`, { method: 'POST' }).then((res) =>
      readJson<{ cancelled: boolean; aborted: boolean; project: Project }>(res),
    ),

  approveExecutionRequest: (approvalId: number) =>
    fetch(`/api/approvals/${approvalId}/approve`, { method: 'POST' }).then((res) =>
      readJson<{ approval: ApprovalInfo; task: Task; project: Project }>(res),
    ),

  rejectExecutionRequest: (approvalId: number, note?: string) =>
    fetch(`/api/approvals/${approvalId}/reject`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ note }),
    }).then((res) => readJson<{ approval: ApprovalInfo; task: Task; project: Project }>(res)),

  getWorkspace: (projectId: number) =>
    fetch(`/api/projects/${projectId}/workspace`).then((res) =>
      readJson<{
        workspace: WorkspaceInfo & { files: WorkspaceFileEntry[] };
        checkpoints: WorkspaceCheckpointInfo[];
      }>(res),
    ),

  readWorkspaceFile: (projectId: number, filePath: string) =>
    fetch(`/api/projects/${projectId}/workspace/file?path=${encodeURIComponent(filePath)}`).then((res) =>
      readJson<{ path: string; content: string; bytes: number }>(res),
    ),

  createWorkspaceCheckpoint: (projectId: number, label?: string) =>
    fetch(`/api/projects/${projectId}/workspace/checkpoints`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ label }),
    }).then((res) => readJson<{ checkpoint: WorkspaceCheckpointInfo }>(res)),

  restoreWorkspaceCheckpoint: (projectId: number, checkpointId: number) =>
    fetch(`/api/projects/${projectId}/workspace/checkpoints/${checkpointId}/restore`, { method: 'POST' }).then((res) =>
      readJson<{ restored: boolean; restoredFiles: number; removedFiles: number }>(res),
    ),  // ---------- GitHub 相似项目 ----------
  getGithubSimilar: (projectId: number) =>
    fetch(`/api/projects/${projectId}/github-similar`).then((res) =>
      readJson<{ projectId: number; goal: string; queries: string[]; results: GithubRepoInfo[] }>(res),
    ),

  downloadGithubRepo: (fullName: string, branch?: string) =>
    fetch('/api/github/download', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ fullName, branch }),
    }).then((res) => readJson<{ path: string; size: number; zipUrl: string }>(res)),  // ---------- 产物详情 / 导出 ----------
  getArtifact: (id: number) =>
    fetch(`/api/artifacts/${id}`).then((res) =>
      readJson<{ id: number; taskId: number; projectId: number; type: string; name: string; content: string; createdAt: string }>(res),
    ),

  exportProjectArtifacts: (projectId: number) =>
    fetch(`/api/projects/${projectId}/export`, { method: 'POST' }).then((res) =>
      readJson<{
        projectId: number;
        title: string;
        dir: string;
        files: { id: number; name: string; type: string; path: string; size: number }[];
        index: string;
      }>(res),
    ),

  artifactDownloadUrl: (id: number) => `/api/artifacts/${id}/download`,  // ---------- 需求分析（V1.1）----------
  getRequirement: (projectId: number) =>
    fetch(`/api/projects/${projectId}/requirement`).then((res) =>
      readJson<{ projectId: number; requirement: Requirement | null }>(res),
    ),

  generateRequirement: (projectId: number) =>
    fetch(`/api/projects/${projectId}/requirement/generate`, { method: 'POST' }).then((res) =>
      readJson<{
        projectId: number;
        requirement: Requirement;
        model: string;
        promptId: string;
        promptVersion: string;
        rawOutput: string;
      }>(res),
    ),

  saveRequirement: (projectId: number, fields: RequirementFields) =>
    fetch(`/api/projects/${projectId}/requirement`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify(fields),
    }).then((res) => readJson<{ projectId: number; requirement: Requirement }>(res)),

  confirmRequirement: (projectId: number) =>
    fetch(`/api/projects/${projectId}/requirement/confirm`, { method: 'POST' }).then((res) =>
      readJson<{ projectId: number; requirement: Requirement }>(res),
    ),

  // ---------- 架构设计（V1.1）----------
  getArchitecture: (projectId: number) =>
    fetch(`/api/projects/${projectId}/architecture`).then((res) =>
      readJson<{
        projectId: number;
        architecture: Architecture | null;
        requirementStatus: RequirementStatus | null;
        canGenerate: boolean;
      }>(res),
    ),

  generateArchitecture: (projectId: number) =>
    fetch(`/api/projects/${projectId}/architecture/generate`, { method: 'POST' }).then((res) =>
      readJson<{
        projectId: number;
        architecture: Architecture;
        model: string;
        promptId: string;
        promptVersion: string;
        rawOutput: string;
      }>(res),
    ),

  saveArchitecture: (projectId: number, fields: ArchitectureFields) =>
    fetch(`/api/projects/${projectId}/architecture`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify(fields),
    }).then((res) => readJson<{ projectId: number; architecture: Architecture }>(res)),

  confirmArchitecture: (projectId: number) =>
    fetch(`/api/projects/${projectId}/architecture/confirm`, { method: 'POST' }).then((res) =>
      readJson<{ projectId: number; architecture: Architecture }>(res),
    ),


  // ---------- 最终升级：Git / 预算 / 浏览器 / 交付 ----------
  getGitStatus: (projectId: number) =>
    fetch(`/api/projects/${projectId}/git/status`).then((res) =>
      readJson<{ status: GitStatusInfo; head: string | null }>(res),
    ),

  getGitCommits: (projectId: number, limit = 50) =>
    fetch(`/api/projects/${projectId}/git/commits?limit=${limit}`)
      .then((res) => readJson<{ commits: GitCommitInfo[] }>(res))
      .then((data) => data.commits),

  getGitDiff: (projectId: number, from?: string | null, to?: string | null) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return fetch(`/api/projects/${projectId}/git/diff${suffix}`).then((res) =>
      readJson<{ diff: GitDiffInfo }>(res),
    );
  },

  rollbackGit: (projectId: number, commitHash: string) =>
    fetch(`/api/projects/${projectId}/git/rollback`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ commitHash }),
    }).then((res) => readJson<{ rolledBack: boolean; commit: GitCommitInfo | null; status: GitStatusInfo }>(res)),

  getProjectBudget: (projectId: number) =>
    fetch(`/api/projects/${projectId}/budget`).then((res) =>
      readJson<{ settings: ProjectExecutionSettings; usage: ProjectBudgetUsage }>(res),
    ),

  updateProjectSettings: (
    projectId: number,
    patch: Partial<{
      trusted: boolean;
      browserVerification: boolean;
      reviewerEnabled: boolean;
      maxModelCalls: number;
      maxTokens: number;
      maxEstimatedCostUsd: number;
      browserAllowedOrigins: string[];
      browserDevPort: number;
    }>,
  ) =>
    fetch(`/api/projects/${projectId}/settings`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify(patch),
    }).then((res) => readJson<{ settings: ProjectExecutionSettings; usage: ProjectBudgetUsage }>(res)),

  runBrowserVerification: (projectId: number, input: { baseUrl?: string; steps?: unknown[] } = {}) =>
    fetch(`/api/projects/${projectId}/browser/verify`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ ...input, steps: input.steps ?? [] }),
    }).then((res) => readJson<{ check: BrowserCheckInfo }>(res)),

  getBrowserChecks: (projectId: number) =>
    fetch(`/api/projects/${projectId}/browser-checks`).then((res) =>
      readJson<{ checks: BrowserCheckInfo[] }>(res),
    ),

  browserScreenshotUrl: (id: number) => `/api/browser-screenshots/${id}`,

  getDelivery: (projectId: number) =>
    fetch(`/api/projects/${projectId}/delivery`).then((res) =>
      readJson<{ delivery: DeliveryReportInfo | null }>(res),
    ),

  generateDelivery: (projectId: number) =>
    fetch(`/api/projects/${projectId}/delivery/generate`, { method: 'POST' }).then((res) =>
      readJson<{ delivery: DeliveryReportInfo }>(res),
    ),

  // ---------- 访问密码 ----------
  login: (password: string) =>
    fetch('/api/login', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ password }) }).then((res) =>
      readJson<{ ok: boolean; authDisabled?: boolean }>(res),
    ),};