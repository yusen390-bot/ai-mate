import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject } from '../src/db.ts';
import {
  deleteTextFile,
  editTextFile,
  getOrCreateWorkspace,
  listWorkspaceFiles,
  readTextFile,
  removeProjectWorkspace,
  resolveWorkspacePath,
  searchWorkspaceFiles,
  WorkspaceError,
  writeTextFile,
} from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

const envBackup: Record<string, string | undefined> = {};
const envKeys = ['WORKSPACE_ROOT', 'CODE_MAX_FILE_BYTES', 'CODE_MAX_FILES'];
let tempRoot = '';

beforeEach(() => {
  resetDatabase();
  for (const key of envKeys) envBackup[key] = process.env[key];
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-ws-'));
  process.env.WORKSPACE_ROOT = tempRoot;
  delete process.env.CODE_MAX_FILE_BYTES;
  delete process.env.CODE_MAX_FILES;
});

afterEach(() => {
  for (const key of envKeys) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function workspace() {
  const project = createProject({ title: '隔离测试', goal: '测试独立工作区' });
  return { project, ws: getOrCreateWorkspace(project.id) };
}

function expectWorkspaceError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(WorkspaceError);
    expect((error as WorkspaceError).code).toBe(code);
    return;
  }
  throw new Error('预期抛出 WorkspaceError: ' + code);
}

describe('V1.3 Workspace 隔离与文件操作', () => {
  it('每个项目获得独立目录', () => {
    const first = createProject({ title: 'A', goal: 'a' });
    const second = createProject({ title: 'B', goal: 'b' });
    const a = getOrCreateWorkspace(first.id);
    const b = getOrCreateWorkspace(second.id);
    expect(a.root).not.toBe(b.root);
    expect(a.workspaceKey).toBe('project-' + first.id);
    expect(b.workspaceKey).toBe('project-' + second.id);
    expect(fs.existsSync(a.root)).toBe(true);
    expect(fs.existsSync(b.root)).toBe(true);
  });

  it('支持创建、读取、修改、搜索、删除并生成 diff', () => {
    const { ws } = workspace();
    const created = writeTextFile(ws, 'src/math.ts', 'export const add = (a: number, b: number) => a + b;\n', { createOnly: true });
    expect(created.changeType).toBe('create');
    expect(readTextFile(ws, 'src/math.ts')).toContain('a + b');
    expect(created.diff).toContain('+export const add');

    const edited = editTextFile(ws, 'src/math.ts', 'a + b', 'a + b + 0');
    expect(edited.changeType).toBe('update');
    expect(readTextFile(ws, 'src/math.ts')).toContain('a + b + 0');

    const matches = searchWorkspaceFiles(ws, 'add');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ path: 'src/math.ts', line: 1 });

    const removed = deleteTextFile(ws, 'src/math.ts');
    expect(removed.changeType).toBe('delete');
    expect(fs.existsSync(path.join(ws.root, 'src/math.ts'))).toBe(false);
    expect(() => readTextFile(ws, 'src/math.ts')).toThrowError(WorkspaceError);
  });

  it('拒绝路径穿越、绝对路径、盘符路径与敏感文件', () => {
    const { ws } = workspace();
    expectWorkspaceError(() => resolveWorkspacePath(ws, '../outside.txt'), 'WORKSPACE_PATH_ESCAPE');
    expectWorkspaceError(() => resolveWorkspacePath(ws, 'a/../../outside.txt'), 'WORKSPACE_PATH_ESCAPE');
    expectWorkspaceError(() => resolveWorkspacePath(ws, '/etc/passwd'), 'WORKSPACE_PATH_ESCAPE');
    expectWorkspaceError(() => resolveWorkspacePath(ws, 'C:\\Windows\\win.ini'), 'WORKSPACE_PATH_ESCAPE');
    expectWorkspaceError(() => readTextFile(ws, '.env'), 'WORKSPACE_SENSITIVE_PATH');
    expectWorkspaceError(() => readTextFile(ws, 'config/.env.local'), 'WORKSPACE_SENSITIVE_PATH');
    expectWorkspaceError(() => resolveWorkspacePath(ws, 'node_modules/pkg/index.js'), 'WORKSPACE_SENSITIVE_PATH');
    expectWorkspaceError(() => resolveWorkspacePath(ws, '.git/config'), 'WORKSPACE_SENSITIVE_PATH');
    expect(resolveWorkspacePath(ws, '.env.example').relative).toBe('.env.example');
  });

  it('拒绝符号链接/目录联接逃逸', () => {
    const { ws } = workspace();
    const outside = path.join(tempRoot, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret', 'utf8');
    const link = path.join(ws.root, 'link');
    fs.symlinkSync(outside, link, 'junction');
    try {
      expectWorkspaceError(() => readTextFile(ws, 'link/secret.txt'), 'WORKSPACE_SYMLINK_DENIED');
      expectWorkspaceError(() => writeTextFile(ws, 'link/new.txt', 'x'), 'WORKSPACE_SYMLINK_DENIED');
      expect(listWorkspaceFiles(ws).some((file) => file.path.startsWith('link/'))).toBe(false);
    } finally {
      fs.unlinkSync(link);
    }
  });

  it('执行文件大小和数量限制，并拒绝二进制内容', () => {
    const { ws } = workspace();
    process.env.CODE_MAX_FILE_BYTES = '32';
    expectWorkspaceError(() => writeTextFile(ws, 'large.txt', 'x'.repeat(33)), 'WORKSPACE_FILE_TOO_LARGE');
    fs.writeFileSync(path.join(ws.root, 'binary.bin'), Buffer.from([0, 1, 2, 3]));
    expectWorkspaceError(() => readTextFile(ws, 'binary.bin'), 'WORKSPACE_BINARY_FILE');

    delete process.env.CODE_MAX_FILE_BYTES;
    fs.unlinkSync(path.join(ws.root, 'binary.bin'));
    process.env.CODE_MAX_FILES = '2';
    writeTextFile(ws, 'a.txt', 'a');
    writeTextFile(ws, 'b.txt', 'b');
    expectWorkspaceError(() => writeTextFile(ws, 'c.txt', 'c'), 'WORKSPACE_FILE_LIMIT');
  });

  it('删除项目时可清理独立工作区', () => {
    const { project, ws } = workspace();
    writeTextFile(ws, 'keep.txt', 'content');
    expect(fs.existsSync(ws.root)).toBe(true);
    expect(removeProjectWorkspace(project.id)).toBe(true);
    expect(fs.existsSync(ws.root)).toBe(false);
  });
});
