import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject } from '../src/db.ts';
import { executeFileTool, parseFileToolArgs } from '../src/modules/workspace/fileTools.ts';
import { getOrCreateWorkspace, WorkspaceError } from '../src/modules/workspace/workspaceManager.ts';
import { resetDatabase } from './helpers.ts';

let tempRoot = '';
let originalRoot: string | undefined;

beforeEach(() => {
  resetDatabase();
  originalRoot = process.env.WORKSPACE_ROOT;
  tempRoot = fs.mkdtempSync(path.join(process.cwd(), 'ai-mate-tools-'));
  process.env.WORKSPACE_ROOT = tempRoot;
});

afterEach(() => {
  if (originalRoot === undefined) delete process.env.WORKSPACE_ROOT;
  else process.env.WORKSPACE_ROOT = originalRoot;
  if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function workspace() {
  const project = createProject({ title: '工具测试', goal: '测试受控文件工具' });
  return getOrCreateWorkspace(project.id);
}

describe('受控文件工具层', () => {
  it('使用 Zod 拒绝非法工具参数', () => {
    expect(() => parseFileToolArgs('read_file', {})).toThrowError(WorkspaceError);
    try {
      parseFileToolArgs('create_file', { path: 'x.txt', content: 123 });
    } catch (error) {
      expect((error as WorkspaceError).code).toBe('WORKSPACE_INVALID_TOOL_ARGS');
      expect((error as WorkspaceError).status).toBe(400);
    }
  });

  it('七个工具都返回真实执行结果', () => {
    const ws = workspace();
    expect(executeFileTool('list_files', { path: '.' }, ws).result).toEqual({ files: [] });

    const created = executeFileTool('create_file', { path: 'src/app.ts', content: 'const answer = 41;\n' }, ws);
    expect((created.result as { changeType: string }).changeType).toBe('create');

    const read = executeFileTool('read_file', { path: 'src/app.ts' }, ws);
    expect((read.result as { content: string }).content).toContain('41');

    const edited = executeFileTool('edit_file', { path: 'src/app.ts', oldText: '41', newText: '42' }, ws);
    expect(edited.change?.afterContent).toContain('42');

    const written = executeFileTool('write_file', { path: 'src/app.ts', content: 'export const answer = 42;\n' }, ws);
    expect(written.change?.changeType).toBe('update');

    const listed = executeFileTool('list_files', { path: 'src' }, ws);
    expect((listed.result as { files: { path: string }[] }).files.map((file) => file.path)).toContain('src/app.ts');

    const searched = executeFileTool('search_files', { query: 'answer', path: '.' }, ws);
    expect((searched.result as { matches: unknown[] }).matches).toHaveLength(1);

    const deleted = executeFileTool('delete_file', { path: 'src/app.ts' }, ws);
    expect(deleted.change?.changeType).toBe('delete');
    expect(fs.existsSync(path.join(ws.root, 'src/app.ts'))).toBe(false);
  });

  it('create_file 不覆盖已有文件，edit_file 要求匹配且唯一', () => {
    const ws = workspace();
    executeFileTool('create_file', { path: 'same.txt', content: 'hello hello' }, ws);
    try {
      executeFileTool('create_file', { path: 'same.txt', content: 'new' }, ws);
    } catch (error) {
      expect((error as WorkspaceError).code).toBe('WORKSPACE_FILE_EXISTS');
    }
    try {
      executeFileTool('edit_file', { path: 'same.txt', oldText: 'hello', newText: 'hi' }, ws);
    } catch (error) {
      expect((error as WorkspaceError).code).toBe('WORKSPACE_EDIT_AMBIGUOUS');
    }
    try {
      executeFileTool('edit_file', { path: 'same.txt', oldText: 'missing', newText: 'hi' }, ws);
    } catch (error) {
      expect((error as WorkspaceError).code).toBe('WORKSPACE_EDIT_NO_MATCH');
    }
  });
});
