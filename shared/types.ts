/**
 * 文件说明：前后端共享类型：状态枚举、流转规则、DTO、工作台、Git、浏览器、预算和交付结构。
 * 所属范围：前后端共享类型
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
// ===========================================================================
// 前后端共用的领域类型 + 状态流转规则（单一事实来源）
// server 与 client 都从这里 import，避免两边各写一份导致漂移
// ===========================================================================

export const PROJECT_STATUSES = [
  'draft',
  'planning',
  'awaiting_confirmation',
  'running',
  'done',
  'failed',
  'cancelled',
] as const;

export const TASK_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'needs_review',
  'cancelled',
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** 受控工具：auto = 由执行器按标题推断 */
export const TASK_TOOLS = ['auto', 'report', 'text_check', 'note', 'code', 'test'] as const;
export type TaskTool = (typeof TASK_TOOLS)[number];
export const CODE_COMMAND_IDS = ['npm_install', 'npm_db_test', 'npm_test', 'npm_build', 'npm_check'] as const;
export type CodeCommandId = (typeof CODE_COMMAND_IDS)[number];

/**
 * 项目状态允许的流转（"当前 -> 允许的下一个"）。
 * 未列出的跳转一律视为非法（例如 draft 不能直接跳到 done）。
 */
export const PROJECT_TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  draft: ['planning', 'awaiting_confirmation', 'cancelled'],
  planning: ['awaiting_confirmation', 'running', 'draft', 'cancelled'],
  awaiting_confirmation: ['running', 'planning', 'cancelled'],
  running: ['done', 'failed', 'cancelled', 'awaiting_confirmation'],
  done: [],
  failed: ['planning', 'running', 'cancelled'],
  cancelled: ['draft'],
};

/**
 * 任务状态允许的流转。
 * 注意：W1/W2 还没有执行引擎，所以允许 pending 直接 marked succeeded（手工确认）；
 * W3 引入执行器后，正常链路是 pending -> running -> succeeded。
 */
export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  pending: ['running', 'succeeded', 'cancelled'],
  running: ['succeeded', 'failed', 'needs_review', 'cancelled'],
  succeeded: [],
  failed: ['pending', 'cancelled'],
  needs_review: ['succeeded', 'failed', 'cancelled'],
  cancelled: ['pending'],
};

export function canTransition<S extends string>(map: Record<S, S[]>, from: S, to: S): boolean {
  if (from === to) return true;
  return (map[from] ?? []).includes(to);
}

/** 返回"当前状态 + 允许的下一个状态"，用于前端下拉只显示合法选项 */
export function allowedNext<S extends string>(map: Record<S, S[]>, from: S): S[] {
  return [from, ...(map[from] ?? [])];
}

// ---------------- 对外数据结构（API 返回值） ----------------

export type TaskStats = { total: number; done: number };

export type Project = {
  id: number;
  title: string;
  goal: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  taskStats: TaskStats;
};

export type Task = {
  id: number;
  projectId: number;
  title: string;
  description: string;
  status: TaskStatus;
  dependencies: number[];
  planVersion: number;
  orderIndex: number;
  requiresApproval: boolean;
  approved: boolean;
  tool: TaskTool;
  acceptanceCriteria: string;
  requirementRefs: string[];
  acceptanceCriteriaRefs: string[];
  architectureModules: string[];
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Run = {
  id: number;
  taskId: number;
  attempt: number;
  status: string;
  input: string | null;
  output: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export type Artifact = {
  id: number;
  taskId: number;
  projectId: number;
  type: string;
  name: string;
  content: string;
  createdAt: string;
};

export type HealthResponse = {
  status: string;
  service: string;
  version: string;
  time: string;
  uptimeSec: number;
  model: { baseUrl: string; name: string; configured: boolean };
  db: {
    ok: boolean;
    file: string;
    counts: { projects: number; tasks: number; runs: number; artifacts: number };
    schemaVersion?: number;
    error: string | null;
  };
};
// ---------------- 需求分析（V1.1）----------------

export const REQUIREMENT_STATUSES = ['draft', 'confirmed'] as const;
export type RequirementStatus = (typeof REQUIREMENT_STATUSES)[number];

export const REQUIREMENT_SOURCES = ['model', 'manual'] as const;
export type RequirementSource = (typeof REQUIREMENT_SOURCES)[number];

export type RequirementFields = {
  functionalRequirements: string[];
  constraints: string[];
  acceptanceCriteria: string[];
  openQuestions: string[];
};

export type Requirement = RequirementFields & {
  id: number;
  projectId: number;
  version: number;
  goal: string;
  status: RequirementStatus;
  source: RequirementSource;
  promptId: string | null;
  promptVersion: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
};

// ---------------- 架构设计（V1.1）----------------

export const ARCHITECTURE_STATUSES = ['draft', 'confirmed'] as const;
export type ArchitectureStatus = (typeof ARCHITECTURE_STATUSES)[number];

export const ARCHITECTURE_SOURCES = ['model', 'manual'] as const;
export type ArchitectureSource = (typeof ARCHITECTURE_SOURCES)[number];

export const ARCHITECTURE_API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type ArchitectureApiMethod = (typeof ARCHITECTURE_API_METHODS)[number];

export type ArchitectureModule = {
  name: string;
  responsibility: string;
};

export type ArchitectureDataModel = {
  name: string;
  fields: string[];
  description: string;
};

export type ArchitectureApiEndpoint = {
  method: ArchitectureApiMethod;
  path: string;
  description: string;
};

export type ArchitectureFields = {
  summary: string;
  techStack: string[];
  modules: ArchitectureModule[];
  dataModel: ArchitectureDataModel[];
  api: ArchitectureApiEndpoint[];
  risks: string[];
};

export type Architecture = ArchitectureFields & {
  id: number;
  projectId: number;
  requirementId: number | null;
  version: number;
  status: ArchitectureStatus;
  source: ArchitectureSource;
  promptId: string | null;
  promptVersion: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
};

// ---------------- 计划（W2）----------------

/** 模型/用户编辑阶段的任务草稿：用 ref（t1/t2…）表达任务之间的依赖 */
export type PlanTaskDraft = {
  ref: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  requiresApproval: boolean;
  tool: TaskTool;
  dependsOn: string[];
  /** 需求功能条目引用，例如 F1、F2 */
  requirementRefs?: string[];
  /** 需求验收标准引用，例如 A1、A2 */
  acceptanceCriteriaRefs?: string[];
  /** 架构模块名称，必须存在于对应 Architecture.modules */
  architectureModules?: string[];
};

export type PlanDraft = {
  summary: string;
  tasks: PlanTaskDraft[];
};

export type PlanGenerationMeta = {
  promptId: string;
  promptVersion: string;
  model: string;
  rawOutput: string;
  contextUsed: boolean;
  requirementId: number | null;
  requirementVersion: number | null;
  architectureId: number | null;
  architectureVersion: number | null;
};

export type PlanSaveRequest = PlanDraft & {
  generation?: PlanGenerationMeta;
};

export type PlanVersionSource = 'model' | 'manual';

export type PlanContextStatus = 'current' | 'stale' | 'untracked';

export type PlanCoverageItem = {
  ref: string;
  text: string;
};

export type PlanCoverage = {
  requirementId: number | null;
  architectureId: number | null;
  requirementVersion: number | null;
  architectureVersion: number | null;
  functionalRequirements: {
    total: number;
    covered: number;
    missing: PlanCoverageItem[];
  };
  acceptanceCriteria: {
    total: number;
    covered: number;
    missing: PlanCoverageItem[];
  };
  architectureModules: {
    total: number;
    covered: number;
    missing: string[];
  };
  complete: boolean;
};

export type PlanVersionInfo = {
  id: number;
  projectId: number;
  version: number;
  source: PlanVersionSource;
  summary: string;
  createdAt: string;
  requirementId: number | null;
  requirementVersion: number | null;
  architectureId: number | null;
  architectureVersion: number | null;
  promptId: string | null;
  promptVersion: string | null;
  model: string | null;
};

export type ProjectPlan = {
  projectId: number;
  version: number;
  tasks: Task[];
  versions: PlanVersionInfo[];
  contextStatus: PlanContextStatus;
  contextIssues: string[];
  coverage: PlanCoverage | null;
};

// ---------------- V1.3 代码执行 ----------------

export type WorkspaceInfo = {
  id: number;
  projectId: number;
  workspaceKey: string;
  template: string;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceFileEntry = { path: string; type: 'file' | 'dir'; size: number };

export type WorkspaceCheckpointInfo = {
  id: number;
  projectId: number;
  taskId: number | null;
  runId: number | null;
  label: string;
  snapshotKey: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
};

export type AgentStepInfo = {
  id: number;
  taskId: number;
  runId: number | null;
  role: AgentRole;
  iteration: number;
  promptId: string | null;
  promptVersion: string | null;
  actionType: string | null;
  action: unknown;
  status: string;
  observation: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export type ToolCallInfo = {
  id: number;
  taskId: number;
  runId: number | null;
  toolName: string;
  args: unknown;
  status: string;
  result: unknown;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export type CommandRunInfo = {
  id: number;
  taskId: number | null;
  runId: number | null;
  commandId: string;
  command: string;
  args: string[];
  cwd: string | null;
  status: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number | null;
  createdAt: string;
  finishedAt: string | null;
};

export type FileChangeInfo = {
  id: number;
  taskId: number | null;
  runId: number | null;
  path: string;
  changeType: string;
  beforeContent: string | null;
  afterContent: string | null;
  diff: string;
  createdAt: string;
};

export type VerificationInfo = {
  id: number;
  taskId: number;
  runId: number | null;
  passed: boolean;
  summary: string;
  checks: unknown[];
  commands: unknown[];
  createdAt: string;
};

export type ApprovalInfo = {
  id: number;
  taskId: number;
  runId: number | null;
  toolName: string;
  riskLevel: string;
  summary: string;
  args: unknown;
  action: unknown;
  status: string;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  executedAt: string | null;
};

export type CodeExecutionDetails = {
  projectId: number;
  projectStatus: ProjectStatus;
  executing: boolean;
  currentTaskId: number | null;
  currentTaskTitle: string | null;
  workspace: (WorkspaceInfo & { files: WorkspaceFileEntry[] }) | null;
  agentSteps: AgentStepInfo[];
  toolCalls: ToolCallInfo[];
  commandRuns: CommandRunInfo[];
  fileChanges: FileChangeInfo[];
  verifications: VerificationInfo[];
  approvals: ApprovalInfo[];
  finalReport: string | null;
  gitStatus: GitStatusInfo;
  gitCommits: GitCommitInfo[];
  browserChecks: BrowserCheckInfo[];
  budget: ProjectBudgetUsage;
  settings: ProjectExecutionSettings;
  delivery: DeliveryReportInfo | null;
};

// ---------------- 最终升级：角色 / Git / 浏览器 / 预算 / 交付 ----------------

export const AGENT_ROLES = ['planner', 'developer', 'database', 'tester', 'reviewer', 'debugger'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];
export const GIT_ACTORS = ['agent', 'user', 'system'] as const;
export type GitActor = (typeof GIT_ACTORS)[number];

export type GitStatusInfo = {
  initialized: boolean;
  branch: string | null;
  head: string | null;
  clean: boolean;
  changedFiles: string[];
};

export type GitCommitInfo = {
  id: number | null;
  projectId: number;
  taskId: number | null;
  runId: number | null;
  commitHash: string;
  parentHash: string | null;
  actor: GitActor;
  message: string;
  files: string[];
  insertions: number;
  deletions: number;
  createdAt: string;
};

export type GitDiffInfo = {
  from: string | null;
  to: string;
  diff: string;
  truncated: boolean;
};

export type BrowserCheckResultItem = { name: string; passed: boolean; message: string };
export type BrowserInteractionResult = {
  action: string;
  status: 'passed' | 'failed';
  target: string;
  detail: string;
};
export type BrowserScreenshotInfo = {
  id: number;
  name: string;
  mimeType: string;
  width: number;
  height: number;
};
export type BrowserCheckInfo = {
  id: number;
  projectId: number;
  taskId: number | null;
  runId: number | null;
  url: string;
  status: 'passed' | 'failed';
  title: string | null;
  checks: BrowserCheckResultItem[];
  consoleErrors: string[];
  networkErrors: string[];
  interactions: BrowserInteractionResult[];
  screenshots: BrowserScreenshotInfo[];
  durationMs: number;
  createdAt: string;
};

export type ProjectExecutionSettings = {
  projectId: number;
  trusted: boolean;
  browserVerification: boolean;
  reviewerEnabled: boolean;
  maxModelCalls: number;
  maxTokens: number;
  maxEstimatedCostUsd: number;
  browserAllowedOrigins: string[];
  browserDevPort: number;
  updatedAt: string;
};

export type AgentRoleUsage = {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
};

export type ProjectBudgetUsage = {
  projectId: number;
  modelCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  byRole: Record<string, AgentRoleUsage>;
};

export type DeliveryDocInfo = {
  key: string;
  title: string;
  artifactId: number | null;
  artifactType: string;
  name: string;
  path: string;
  size: number;
};

export type DeliveryReportInfo = {
  projectId: number;
  gitCommit: string | null;
  summary: string;
  docs: DeliveryDocInfo[];
  generatedAt: string;
};
