/**
 * 文件说明：执行记录仓库：持久化 Agent 步骤、工具调用、命令、文件修改、检查点、验证和审批。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type {
  AgentRole,
  AgentStepInfo,
  ApprovalInfo,
  CommandRunInfo,
  FileChangeInfo,
  ToolCallInfo,
  VerificationInfo,
  WorkspaceInfo,
} from '../../../../shared/types.ts';
import { getDb } from '../../db.ts';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function clampLimit(limit: number, max = 200): number {
  return Math.max(1, Math.min(max, Math.trunc(limit)));
}

type WorkspaceRow = {
  id: number;
  project_id: number;
  workspace_key: string;
  template: string;
  status: string;
  created_at: string;
  updated_at: string;
};

function toWorkspaceInfo(row: WorkspaceRow): WorkspaceInfo {
  return {
    id: row.id,
    projectId: row.project_id,
    workspaceKey: row.workspace_key,
    template: row.template,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getWorkspaceRecord(projectId: number): WorkspaceInfo | null {
  const row = getDb()
    .prepare('SELECT * FROM project_workspaces WHERE project_id = ?')
    .get(projectId) as WorkspaceRow | undefined;
  return row ? toWorkspaceInfo(row) : null;
}

export function ensureWorkspaceRecord(projectId: number, workspaceKey: string, template = 'empty'): WorkspaceInfo {
  const existing = getWorkspaceRecord(projectId);
  if (existing) return existing;
  getDb()
    .prepare('INSERT INTO project_workspaces (project_id, workspace_key, template) VALUES (?, ?, ?)')
    .run(projectId, workspaceKey, template);
  return getWorkspaceRecord(projectId)!;
}

export function touchWorkspace(projectId: number): void {
  getDb().prepare(`UPDATE project_workspaces SET updated_at = ${NOW} WHERE project_id = ?`).run(projectId);
}

export function recordFileChange(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  toolCallId?: number | null;
  checkpointId?: number | null;
  path: string;
  changeType: string;
  beforeContent?: string | null;
  afterContent?: string | null;
  diff?: string;
}): number {
  const info = getDb()
    .prepare(
      `INSERT INTO file_changes
         (project_id, task_id, run_id, tool_call_id, checkpoint_id, path, change_type, before_content, after_content, diff)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.toolCallId ?? null,
      input.checkpointId ?? null,
      input.path,
      input.changeType,
      input.beforeContent ?? null,
      input.afterContent ?? null,
      input.diff ?? '',
    );
  return Number(info.lastInsertRowid);
}

export function listFileChanges(projectId: number, limit = 100): FileChangeInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM file_changes WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit)) as {
    id: number;
    task_id: number | null;
    run_id: number | null;
    path: string;
    change_type: string;
    before_content: string | null;
    after_content: string | null;
    diff: string;
    created_at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    path: row.path,
    changeType: row.change_type,
    beforeContent: row.before_content,
    afterContent: row.after_content,
    diff: row.diff,
    createdAt: row.created_at,
  }));
}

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

type CheckpointRow = {
  id: number;
  project_id: number;
  task_id: number | null;
  run_id: number | null;
  label: string;
  snapshot_key: string;
  file_count: number;
  total_bytes: number;
  created_at: string;
};

function toCheckpoint(row: CheckpointRow): WorkspaceCheckpointInfo {
  return {
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    runId: row.run_id,
    label: row.label,
    snapshotKey: row.snapshot_key,
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    createdAt: row.created_at,
  };
}

export function createCheckpointRecord(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  label: string;
  snapshotKey: string;
  fileCount: number;
  totalBytes: number;
}): WorkspaceCheckpointInfo {
  const info = getDb()
    .prepare(
      'INSERT INTO workspace_checkpoints (project_id, task_id, run_id, label, snapshot_key, file_count, total_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.label,
      input.snapshotKey,
      input.fileCount,
      input.totalBytes,
    );
  return getCheckpointRecord(Number(info.lastInsertRowid))!;
}

export function getCheckpointRecord(id: number): WorkspaceCheckpointInfo | null {
  const row = getDb().prepare('SELECT * FROM workspace_checkpoints WHERE id = ?').get(id) as CheckpointRow | undefined;
  return row ? toCheckpoint(row) : null;
}

export function listCheckpoints(projectId: number, limit = 50): WorkspaceCheckpointInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM workspace_checkpoints WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit)) as CheckpointRow[];
  return rows.map(toCheckpoint);
}

export function createAgentStep(input: {
  projectId: number;
  taskId: number;
  runId?: number | null;
  role?: AgentRole;
  iteration: number;
  promptId?: string | null;
  promptVersion?: string | null;
  actionType?: string | null;
  action?: unknown;
  status?: string;
  observation?: string | null;
}): number {
  const info = getDb()
    .prepare(
      'INSERT INTO agent_steps (project_id, task_id, run_id, agent_role, iteration, prompt_id, prompt_version, action_type, action_json, status, observation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.projectId,
      input.taskId,
      input.runId ?? null,
      input.role ?? 'developer',
      input.iteration,
      input.promptId ?? null,
      input.promptVersion ?? null,
      input.actionType ?? null,
      input.action === undefined ? null : JSON.stringify(input.action),
      input.status ?? 'running',
      input.observation ?? null,
    );
  return Number(info.lastInsertRowid);
}

export function finishAgentStep(
  id: number,
  status: string,
  observation?: string | null,
): void {
  getDb()
    .prepare(`UPDATE agent_steps SET status = ?, observation = ?, finished_at = ${NOW} WHERE id = ?`)
    .run(status, observation ?? null, id);
}

export function listAgentSteps(projectId: number, limit = 100): AgentStepInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM agent_steps WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit, 500)) as {
    id: number;
    task_id: number;
    run_id: number | null;
    agent_role: string;
    iteration: number;
    prompt_id: string | null;
    prompt_version: string | null;
    action_type: string | null;
    action_json: string | null;
    status: string;
    observation: string | null;
    created_at: string;
    finished_at: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    role: row.agent_role as AgentRole,
    iteration: row.iteration,
    promptId: row.prompt_id,
    promptVersion: row.prompt_version,
    actionType: row.action_type,
    action: parseJson(row.action_json),
    status: row.status,
    observation: row.observation,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  }));
}

export function createToolCall(input: {
  projectId: number;
  taskId: number;
  runId?: number | null;
  toolName: string;
  args: unknown;
  status?: string;
}): number {
  const info = getDb()
    .prepare(
      'INSERT INTO tool_calls (project_id, task_id, run_id, tool_name, args_json, status) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.projectId,
      input.taskId,
      input.runId ?? null,
      input.toolName,
      JSON.stringify(input.args ?? {}),
      input.status ?? 'running',
    );
  return Number(info.lastInsertRowid);
}

export function finishToolCall(
  id: number,
  status: string,
  result?: unknown,
  error?: string | null,
): void {
  getDb()
    .prepare(`UPDATE tool_calls SET status = ?, result_json = ?, error = ?, finished_at = ${NOW} WHERE id = ?`)
    .run(status, result === undefined ? null : JSON.stringify(result), error ?? null, id);
}

export function listToolCalls(projectId: number, limit = 200): ToolCallInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM tool_calls WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit, 500)) as {
    id: number;
    task_id: number;
    run_id: number | null;
    tool_name: string;
    args_json: string;
    status: string;
    result_json: string | null;
    error: string | null;
    created_at: string;
    finished_at: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    toolName: row.tool_name,
    args: parseJson(row.args_json),
    status: row.status,
    result: parseJson(row.result_json),
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  }));
}

export function recordCommandRun(input: {
  projectId: number;
  taskId?: number | null;
  runId?: number | null;
  commandId: string;
  command: string;
  args: string[];
  cwd?: string | null;
  status: string;
  exitCode?: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}): number {
  const info = getDb()
    .prepare(
      `INSERT INTO command_runs
         (project_id, task_id, run_id, command_id, command, args_json, cwd, status, exit_code, stdout, stderr, timed_out, truncated, duration_ms, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${NOW})`,
    )
    .run(
      input.projectId,
      input.taskId ?? null,
      input.runId ?? null,
      input.commandId,
      input.command,
      JSON.stringify(input.args),
      input.cwd ?? null,
      input.status,
      input.exitCode ?? null,
      input.stdout,
      input.stderr,
      input.timedOut ? 1 : 0,
      input.truncated ? 1 : 0,
      input.durationMs,
    );
  return Number(info.lastInsertRowid);
}

export function listCommandRuns(projectId: number, limit = 100): CommandRunInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM command_runs WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit, 300)) as {
    id: number;
    task_id: number | null;
    run_id: number | null;
    command_id: string;
    command: string;
    args_json: string;
    cwd: string | null;
    status: string;
    exit_code: number | null;
    stdout: string;
    stderr: string;
    timed_out: number;
    truncated: number;
    duration_ms: number | null;
    created_at: string;
    finished_at: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    commandId: row.command_id,
    command: row.command,
    args: Array.isArray(parseJson(row.args_json)) ? (parseJson(row.args_json) as string[]) : [],
    cwd: row.cwd,
    status: row.status,
    exitCode: row.exit_code,
    stdout: row.stdout,
    stderr: row.stderr,
    timedOut: row.timed_out === 1,
    truncated: row.truncated === 1,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  }));
}

export function recordVerification(input: {
  projectId: number;
  taskId: number;
  runId?: number | null;
  passed: boolean;
  summary: string;
  checks: unknown[];
  commands: unknown[];
}): number {
  const info = getDb()
    .prepare(
      'INSERT INTO verification_results (project_id, task_id, run_id, passed, summary, checks_json, commands_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.projectId,
      input.taskId,
      input.runId ?? null,
      input.passed ? 1 : 0,
      input.summary,
      JSON.stringify(input.checks),
      JSON.stringify(input.commands),
    );
  return Number(info.lastInsertRowid);
}

export function listVerificationResults(projectId: number, limit = 50): VerificationInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM verification_results WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit, 200)) as {
    id: number;
    task_id: number;
    run_id: number | null;
    passed: number;
    summary: string;
    checks_json: string;
    commands_json: string;
    created_at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    passed: row.passed === 1,
    summary: row.summary,
    checks: Array.isArray(parseJson(row.checks_json)) ? (parseJson(row.checks_json) as unknown[]) : [],
    commands: Array.isArray(parseJson(row.commands_json)) ? (parseJson(row.commands_json) as unknown[]) : [],
    createdAt: row.created_at,
  }));
}

type ApprovalRow = {
  id: number;
  project_id: number;
  task_id: number;
  run_id: number | null;
  tool_call_id: number | null;
  tool_name: string;
  risk_level: string;
  summary: string;
  args_json: string;
  action_json: string;
  status: string;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  executed_at: string | null;
};

function toApproval(row: ApprovalRow): ApprovalInfo {
  return {
    id: row.id,
    taskId: row.task_id,
    runId: row.run_id,
    toolName: row.tool_name,
    riskLevel: row.risk_level,
    summary: row.summary,
    args: parseJson(row.args_json),
    action: parseJson(row.action_json),
    status: row.status,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    executedAt: row.executed_at,
  };
}

export function createApprovalRequest(input: {
  projectId: number;
  taskId: number;
  runId?: number | null;
  toolCallId?: number | null;
  toolName: string;
  riskLevel: string;
  summary: string;
  args: unknown;
  action: unknown;
}): ApprovalInfo {
  const info = getDb()
    .prepare(
      'INSERT INTO approval_requests (project_id, task_id, run_id, tool_call_id, tool_name, risk_level, summary, args_json, action_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.projectId,
      input.taskId,
      input.runId ?? null,
      input.toolCallId ?? null,
      input.toolName,
      input.riskLevel,
      input.summary,
      JSON.stringify(input.args ?? {}),
      JSON.stringify(input.action ?? {}),
    );
  return getApprovalRequest(Number(info.lastInsertRowid))!;
}

export function getApprovalRequest(id: number): ApprovalInfo | null {
  const row = getDb().prepare('SELECT * FROM approval_requests WHERE id = ?').get(id) as ApprovalRow | undefined;
  return row ? toApproval(row) : null;
}

export function listApprovalRequests(projectId: number, limit = 100): ApprovalInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM approval_requests WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, clampLimit(limit, 300)) as ApprovalRow[];
  return rows.map(toApproval);
}

export function decideApproval(
  id: number,
  status: 'approved' | 'rejected',
  note?: string | null,
): ApprovalInfo | null {
  getDb()
    .prepare(`UPDATE approval_requests SET status = ?, decision_note = ?, decided_at = ${NOW} WHERE id = ? AND status = 'pending'`)
    .run(status, note ?? null, id);
  return getApprovalRequest(id);
}

export function getApprovedPendingApproval(taskId: number): ApprovalInfo | null {
  const row = getDb()
    .prepare(
      "SELECT * FROM approval_requests WHERE task_id = ? AND status = 'approved' AND executed_at IS NULL ORDER BY id ASC LIMIT 1",
    )
    .get(taskId) as ApprovalRow | undefined;
  return row ? toApproval(row) : null;
}

export function markApprovalExecuted(id: number): void {
  getDb().prepare(`UPDATE approval_requests SET executed_at = ${NOW} WHERE id = ?`).run(id);
}

export function getLatestExecutionReport(projectId: number): string | null {
  const row = getDb()
    .prepare("SELECT content FROM artifacts WHERE project_id = ? AND type = 'execution_report' ORDER BY id DESC LIMIT 1")
    .get(projectId) as { content: string } | undefined;
  return row?.content ?? null;
}
