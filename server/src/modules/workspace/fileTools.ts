/**
 * 文件说明：受控文件工具：用 Zod 校验 list/read/write/edit/create/delete/search 七类动作。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { z } from 'zod';
import type { Workspace } from './workspaceManager.ts';
import {
  deleteTextFile,
  editTextFile,
  listWorkspaceFiles,
  readTextFile,
  resolveWorkspacePath,
  searchWorkspaceFiles,
  WorkspaceError,
  writeTextFile,
  type FileMutationResult,
} from './workspaceManager.ts';

export const FILE_TOOL_NAMES = [
  'list_files',
  'read_file',
  'write_file',
  'edit_file',
  'create_file',
  'delete_file',
  'search_files',
] as const;

export type FileToolName = (typeof FILE_TOOL_NAMES)[number];

const pathField = z.string().trim().min(1, 'path 不能为空').max(500, 'path 过长');

export const fileToolSchemas = {
  list_files: z.object({ path: z.string().trim().max(500).default('.') }),
  read_file: z.object({ path: pathField }),
  write_file: z.object({ path: pathField, content: z.string() }),
  edit_file: z.object({ path: pathField, oldText: z.string().min(1, 'oldText 不能为空'), newText: z.string() }),
  create_file: z.object({ path: pathField, content: z.string() }),
  delete_file: z.object({ path: pathField }),
  search_files: z.object({
    query: z.string().trim().min(1, 'query 不能为空').max(200, 'query 过长'),
    path: z.string().trim().max(500).default('.'),
  }),
} as const;

export type FileToolResult = {
  tool: FileToolName;
  result: unknown;
  change?: FileMutationResult;
};

export function parseFileToolArgs(tool: FileToolName, args: unknown): unknown {
  const parsed = fileToolSchemas[tool].safeParse(args);
  if (!parsed.success) {
    throw new WorkspaceError('WORKSPACE_INVALID_TOOL_ARGS', '文件工具参数不合法', 400, {
      tool,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || 'args',
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

export function executeFileTool(tool: FileToolName, args: unknown, workspace: Workspace): FileToolResult {
  const parsed = parseFileToolArgs(tool, args);

  if (tool === 'list_files') {
    const input = parsed as { path: string };
    const base = input.path === '.' ? '.' : resolveWorkspacePath(workspace, input.path, { allowRoot: true }).relative;
    const files = listWorkspaceFiles(workspace).filter((file) => base === '.' || file.path === base || file.path.startsWith(base + '/'));
    return { tool, result: { files } };
  }

  if (tool === 'read_file') {
    const input = parsed as { path: string };
    const content = readTextFile(workspace, input.path);
    const resolved = resolveWorkspacePath(workspace, input.path);
    return { tool, result: { path: resolved.relative, content, bytes: Buffer.byteLength(content, 'utf8') } };
  }

  if (tool === 'search_files') {
    const input = parsed as { query: string; path: string };
    return { tool, result: { matches: searchWorkspaceFiles(workspace, input.query, input.path) } };
  }

  if (tool === 'write_file') {
    const input = parsed as { path: string; content: string };
    const change = writeTextFile(workspace, input.path, input.content);
    return { tool, result: { path: change.path, changeType: change.changeType, bytes: change.bytes }, change };
  }

  if (tool === 'create_file') {
    const input = parsed as { path: string; content: string };
    const change = writeTextFile(workspace, input.path, input.content, { createOnly: true });
    return { tool, result: { path: change.path, changeType: change.changeType, bytes: change.bytes }, change };
  }

  if (tool === 'edit_file') {
    const input = parsed as { path: string; oldText: string; newText: string };
    const change = editTextFile(workspace, input.path, input.oldText, input.newText);
    return { tool, result: { path: change.path, changeType: change.changeType, bytes: change.bytes }, change };
  }

  const input = parsed as { path: string };
  const change = deleteTextFile(workspace, input.path);
  return { tool, result: { path: change.path, changeType: change.changeType }, change };
}
