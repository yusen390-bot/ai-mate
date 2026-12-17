/**
 * 文件说明：Workspace 管理器：创建项目隔离目录，校验真实路径/符号链接，提供安全读写与差异生成。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config, getWorkspaceRoot } from '../../config.ts';
import { getProject } from '../../db.ts';
import type { WorkspaceFileEntry, WorkspaceInfo } from '../../../../shared/types.ts';
import { ensureWorkspaceRecord, getWorkspaceRecord, touchWorkspace } from '../execution/repository.ts';

export class WorkspaceError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export type Workspace = {
  projectId: number;
  workspaceKey: string;
  root: string;
  record: WorkspaceInfo;
};

export type FileMutationResult = {
  path: string;
  changeType: 'create' | 'update' | 'delete';
  beforeContent: string | null;
  afterContent: string | null;
  diff: string;
  bytes: number;
};

export type SearchMatch = { path: string; line: number; text: string };

const BLOCKED_DIRS = new Set(['.git', 'node_modules', '.checkpoints']);
const BLOCKED_FILES = new Set(['.env', '.git-credentials', '.npmrc', 'id_rsa', 'id_ed25519', 'credentials', 'secrets']);

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function normalizeRequestedPath(input: string): string {
  if (typeof input !== 'string') throw new WorkspaceError('WORKSPACE_INVALID_PATH', '文件路径必须是字符串', 400);
  const raw = input.trim().replaceAll('\\', '/');
  if (raw.includes('\0')) throw new WorkspaceError('WORKSPACE_INVALID_PATH', '文件路径不能包含空字符', 400);
  if (raw === '' || raw === '.') return '.';
  if (raw.startsWith('/') || raw.startsWith('//') || /^[A-Za-z]:/.test(raw)) {
    throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '禁止使用绝对路径或工作区外路径', 403);
  }
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0) return '.';
  if (parts.some((part) => part === '..')) {
    throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '禁止使用 .. 路径穿越', 403);
  }
  return parts.join('/');
}

export function isBlockedRelativePath(relativePath: string): boolean {
  const parts = relativePath.split('/').filter(Boolean);
  for (const part of parts) {
    if (BLOCKED_DIRS.has(part)) return true;
    if (part === '.env.example') continue;
    if (BLOCKED_FILES.has(part) || part.startsWith('.env.')) return true;
    if (/\.(pem|key|p12|pfx)$/i.test(part)) return true;
  }
  return false;
}

function assertNoSymlinkEscape(workspace: Workspace, targetAbs: string): void {
  const rootAbs = path.resolve(workspace.root);
  const rootReal = fs.realpathSync(rootAbs);
  const relative = path.relative(rootAbs, targetAbs);
  let cursor = rootAbs;

  for (const part of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        throw new WorkspaceError('WORKSPACE_SYMLINK_DENIED', '禁止访问符号链接或目录联接', 403, { path: part });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }

  if (fs.existsSync(targetAbs)) {
    const realTarget = fs.realpathSync(targetAbs);
    if (!isInside(rootReal, realTarget)) {
      throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '真实路径超出项目工作区', 403);
    }
  } else {
    let parent = path.dirname(targetAbs);
    while (!fs.existsSync(parent) && parent !== rootAbs) parent = path.dirname(parent);
    if (!isInside(rootReal, fs.realpathSync(parent))) {
      throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '父目录真实路径超出项目工作区', 403);
    }
  }
}

// 路径守卫是文件工具的安全边界：先规范化，再检查穿越、敏感文件、符号链接和真实路径。
export function resolveWorkspacePath(
  workspace: Workspace,
  requestedPath: string,
  options: { allowRoot?: boolean } = {},
): { absolute: string; relative: string } {
  const normalized = normalizeRequestedPath(requestedPath);
  if (normalized === '.' && !options.allowRoot) {
    throw new WorkspaceError('WORKSPACE_INVALID_PATH', '需要提供工作区内的具体文件路径', 400);
  }
  if (normalized !== '.' && isBlockedRelativePath(normalized)) {
    throw new WorkspaceError('WORKSPACE_SENSITIVE_PATH', '禁止访问敏感文件或受保护目录', 403, { path: normalized });
  }

  const rootAbs = path.resolve(workspace.root);
  const targetAbs = path.resolve(rootAbs, normalized === '.' ? '' : normalized);
  if (!isInside(rootAbs, targetAbs)) {
    throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '文件路径超出项目工作区', 403);
  }
  assertNoSymlinkEscape(workspace, targetAbs);
  const relative = path.relative(rootAbs, targetAbs).split(path.sep).join('/');
  return { absolute: targetAbs, relative: relative || '.' };
}

function ensureDirectoryInside(workspace: Workspace, relativeDir: string): void {
  if (relativeDir === '.' || relativeDir === '') return;
  const normalized = normalizeRequestedPath(relativeDir);
  const rootAbs = path.resolve(workspace.root);
  let cursor = rootAbs;
  for (const part of normalized.split('/').filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        throw new WorkspaceError('WORKSPACE_SYMLINK_DENIED', '禁止在符号链接下写入文件', 403);
      }
      if (!stat.isDirectory()) {
        throw new WorkspaceError('WORKSPACE_NOT_DIRECTORY', '父路径不是目录：' + part, 400);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        fs.mkdirSync(cursor);
      } else {
        throw error;
      }
    }
  }
}

// 每个项目固定映射到独立目录，并拒绝根目录被符号链接替换。
export function getOrCreateWorkspace(projectId: number): Workspace {
  const project = getProject(projectId);
  if (!project) throw new WorkspaceError('PROJECT_NOT_FOUND', '项目 ' + projectId + ' 不存在', 404);

  const proposedKey = 'project-' + projectId;
  const record = ensureWorkspaceRecord(projectId, proposedKey);
  const workspaceKey = record.workspaceKey;
  if (!/^project-\d+$/.test(workspaceKey)) throw new WorkspaceError('WORKSPACE_INVALID_KEY', '工作区标识不合法', 500);

  const rootBase = path.resolve(getWorkspaceRoot());
  fs.mkdirSync(rootBase, { recursive: true });
  const root = path.resolve(rootBase, workspaceKey);
  if (!isInside(rootBase, root)) throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '工作区路径越界', 403);
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) {
    throw new WorkspaceError('WORKSPACE_SYMLINK_DENIED', '工作区根目录不能是符号链接', 403);
  }
  const rootReal = fs.realpathSync(root);
  if (!isInside(fs.realpathSync(rootBase), rootReal)) {
    throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '工作区真实路径越界', 403);
  }

  return { projectId, workspaceKey, root: rootReal, record };
}

export function listWorkspaceFiles(workspace: Workspace): WorkspaceFileEntry[] {
  const limit = config.code.maxFiles;
  const entries: WorkspaceFileEntry[] = [];

  function walk(directory: string, prefix: string): void {
    for (const dirent of fs.readdirSync(directory, { withFileTypes: true })) {
      if (BLOCKED_DIRS.has(dirent.name)) continue;
      const relative = prefix ? prefix + '/' + dirent.name : dirent.name;
      if (isBlockedRelativePath(relative)) continue;
      const absolute = path.join(directory, dirent.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(absolute, relative);
        continue;
      }
      if (!stat.isFile()) continue;
      entries.push({ path: relative, type: 'file', size: stat.size });
      if (entries.length > limit) {
        throw new WorkspaceError('WORKSPACE_FILE_LIMIT', '工作区文件数量超过限制（' + limit + '）', 413);
      }
    }
  }

  walk(workspace.root, '');
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function readTextFile(workspace: Workspace, requestedPath: string): string {
  const resolved = resolveWorkspacePath(workspace, requestedPath);
  if (!fs.existsSync(resolved.absolute)) {
    throw new WorkspaceError('WORKSPACE_FILE_NOT_FOUND', '文件不存在：' + resolved.relative, 404);
  }
  const stat = fs.lstatSync(resolved.absolute);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new WorkspaceError('WORKSPACE_NOT_FILE', '目标不是普通文件：' + resolved.relative, 400);
  }
  if (stat.size > config.code.maxFileBytes) {
    throw new WorkspaceError('WORKSPACE_FILE_TOO_LARGE', '文件超过大小限制：' + resolved.relative, 413);
  }
  const buffer = fs.readFileSync(resolved.absolute);
  if (buffer.includes(0)) {
    throw new WorkspaceError('WORKSPACE_BINARY_FILE', '不允许读取二进制文件：' + resolved.relative, 400);
  }
  return buffer.toString('utf8');
}

export function makeLineDiff(relativePath: string, before: string, after: string): string {
  if (before === after) return '';
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const removed = oldLines.slice(prefix, oldEnd);
  const added = newLines.slice(prefix, newEnd);
  const start = prefix + 1;
  return [
    '--- a/' + relativePath,
    '+++ b/' + relativePath,
    '@@ -' + start + ',' + removed.length + ' +' + start + ',' + added.length + ' @@',
    ...removed.map((line) => '-' + line),
    ...added.map((line) => '+' + line),
  ].join('\n');
}

export function writeTextFile(
  workspace: Workspace,
  requestedPath: string,
  content: string,
  options: { createOnly?: boolean; mustExist?: boolean } = {},
): FileMutationResult {
  if (typeof content !== 'string') throw new WorkspaceError('WORKSPACE_INVALID_CONTENT', '文件内容必须是字符串', 400);
  const resolved = resolveWorkspacePath(workspace, requestedPath);
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > config.code.maxFileBytes) {
    throw new WorkspaceError('WORKSPACE_FILE_TOO_LARGE', '文件内容超过大小限制（' + config.code.maxFileBytes + ' 字节）', 413);
  }

  const exists = fs.existsSync(resolved.absolute);
  if (exists) {
    const stat = fs.lstatSync(resolved.absolute);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new WorkspaceError('WORKSPACE_NOT_FILE', '目标不是普通文件：' + resolved.relative, 400);
    }
  }
  if (options.createOnly && exists) {
    throw new WorkspaceError('WORKSPACE_FILE_EXISTS', '文件已存在：' + resolved.relative, 409);
  }
  if (options.mustExist && !exists) {
    throw new WorkspaceError('WORKSPACE_FILE_NOT_FOUND', '文件不存在：' + resolved.relative, 404);
  }
  if (!exists && listWorkspaceFiles(workspace).length >= config.code.maxFiles) {
    throw new WorkspaceError('WORKSPACE_FILE_LIMIT', '工作区文件数量超过限制', 413);
  }

  const before = exists ? readTextFile(workspace, resolved.relative) : null;
  ensureDirectoryInside(workspace, path.relative(workspace.root, path.dirname(resolved.absolute)).split(path.sep).join('/'));
  assertNoSymlinkEscape(workspace, resolved.absolute);
  fs.writeFileSync(resolved.absolute, content, 'utf8');
  touchWorkspace(workspace.projectId);

  return {
    path: resolved.relative,
    changeType: exists ? 'update' : 'create',
    beforeContent: before,
    afterContent: content,
    diff: makeLineDiff(resolved.relative, before ?? '', content),
    bytes,
  };
}

export function editTextFile(workspace: Workspace, requestedPath: string, oldText: string, newText: string): FileMutationResult {
  if (oldText.length === 0) throw new WorkspaceError('WORKSPACE_EDIT_EMPTY', 'oldText 不能为空', 400);
  if (oldText === newText) throw new WorkspaceError('WORKSPACE_EDIT_NO_CHANGE', 'oldText 与 newText 相同', 400);
  const before = readTextFile(workspace, requestedPath);
  const first = before.indexOf(oldText);
  const last = before.lastIndexOf(oldText);
  if (first < 0) throw new WorkspaceError('WORKSPACE_EDIT_NO_MATCH', '没有找到要替换的文本', 422);
  if (first !== last) throw new WorkspaceError('WORKSPACE_EDIT_AMBIGUOUS', '要替换的文本出现多次，请提供更精确的片段', 422);
  const after = before.slice(0, first) + newText + before.slice(first + oldText.length);
  return writeTextFile(workspace, requestedPath, after, { mustExist: true });
}

export function deleteTextFile(workspace: Workspace, requestedPath: string): FileMutationResult {
  const resolved = resolveWorkspacePath(workspace, requestedPath);
  if (!fs.existsSync(resolved.absolute)) {
    throw new WorkspaceError('WORKSPACE_FILE_NOT_FOUND', '文件不存在：' + resolved.relative, 404);
  }
  const stat = fs.lstatSync(resolved.absolute);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new WorkspaceError('WORKSPACE_NOT_FILE', '只能删除普通文件：' + resolved.relative, 400);
  }
  const before = readTextFile(workspace, resolved.relative);
  fs.unlinkSync(resolved.absolute);
  touchWorkspace(workspace.projectId);
  return {
    path: resolved.relative,
    changeType: 'delete',
    beforeContent: before,
    afterContent: null,
    diff: makeLineDiff(resolved.relative, before, ''),
    bytes: Buffer.byteLength(before, 'utf8'),
  };
}

export function searchWorkspaceFiles(workspace: Workspace, query: string, requestedPath = '.'): SearchMatch[] {
  if (query.trim().length === 0) throw new WorkspaceError('WORKSPACE_INVALID_QUERY', '搜索内容不能为空', 400);
  const normalized = normalizeRequestedPath(requestedPath);
  if (normalized !== '.' && isBlockedRelativePath(normalized)) {
    throw new WorkspaceError('WORKSPACE_SENSITIVE_PATH', '禁止搜索敏感文件或受保护目录', 403);
  }
  const resolved = resolveWorkspacePath(workspace, normalized, { allowRoot: true });
  if (fs.existsSync(resolved.absolute) && fs.lstatSync(resolved.absolute).isFile()) {
    const content = readTextFile(workspace, resolved.relative);
    return content.split(/\r?\n/).flatMap((line, index) =>
      line.toLowerCase().includes(query.toLowerCase())
        ? [{ path: resolved.relative, line: index + 1, text: line.slice(0, 500) }]
        : [],
    ).slice(0, 50);
  }

  const files = listWorkspaceFiles(workspace).filter((file) => normalized === '.' || file.path.startsWith(normalized + '/'));
  const matches: SearchMatch[] = [];
  for (const file of files) {
    if (file.size > config.code.maxFileBytes) continue;
    let content: string;
    try {
      content = readTextFile(workspace, file.path);
    } catch {
      continue;
    }
    for (const [index, line] of content.split(/\r?\n/).entries()) {
      if (line.toLowerCase().includes(query.toLowerCase())) {
        matches.push({ path: file.path, line: index + 1, text: line.slice(0, 500) });
        if (matches.length >= 50) return matches;
      }
    }
  }
  return matches;
}


/** 删除项目时清理其独立工作区和检查点目录（数据库行由外键级联删除）。 */
export function removeProjectWorkspace(projectId: number): boolean {
  const record = getWorkspaceRecord(projectId);
  if (!record) return false;
  if (!/^project-\d+$/.test(record.workspaceKey)) {
    throw new WorkspaceError('WORKSPACE_INVALID_KEY', '工作区标识不合法', 500);
  }
  const base = path.resolve(getWorkspaceRoot());
  const root = path.resolve(base, record.workspaceKey);
  const checkpointBase = path.resolve(base, '.checkpoints');
  const checkpointDir = path.resolve(checkpointBase, record.workspaceKey);
  if (!isInside(base, root) || !isInside(checkpointBase, checkpointDir)) {
    throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', '工作区清理路径越界', 403);
  }
  for (const target of [root, checkpointDir]) {
    if (!fs.existsSync(target)) continue;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) fs.unlinkSync(target);
    else fs.rmSync(target, { recursive: true, force: true });
  }
  return true;
}
