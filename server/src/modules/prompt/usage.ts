/**
 * 文件说明：Prompt 使用记录：将实际调用的 Prompt ID、版本、摘要和时间写入数据库或日志。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { getDb } from '../../db.ts';
import type { RenderedPrompt } from './registry.ts';

export type PromptUsage = {
  id: number;
  promptId: string;
  promptVersion: string;
  promptName: string;
  renderedSummary: string;
  createdAt: string;
};

type PromptUsageRow = {
  id: number;
  prompt_id: string;
  prompt_version: string;
  prompt_name: string;
  rendered_summary: string;
  created_at: string;
};

type PromptUsageInput = Pick<RenderedPrompt, 'id' | 'version' | 'name' | 'renderedSummary'>;

function toPromptUsage(row: PromptUsageRow): PromptUsage {
  return {
    id: row.id,
    promptId: row.prompt_id,
    promptVersion: row.prompt_version,
    promptName: row.prompt_name,
    renderedSummary: row.rendered_summary,
    createdAt: row.created_at,
  };
}

/** 仅输出结构化日志，不写数据库（用于 /api/chat 等不落库的调用） */
export function logPromptUsage(prompt: PromptUsageInput): void {
  console.info('[prompt-use] ' + prompt.id + '@' + prompt.version + ' | ' + prompt.renderedSummary);
}

/** 记录一次实际模型调用的 Prompt ID、版本与渲染摘要 */
export function recordPromptUsage(prompt: PromptUsageInput): number | null {
  try {
    const info = getDb()
      .prepare(
        'INSERT INTO prompt_usages (prompt_id, prompt_version, prompt_name, rendered_summary) VALUES (?, ?, ?, ?)',
      )
      .run(prompt.id, prompt.version, prompt.name, prompt.renderedSummary);
    return Number(info.lastInsertRowid);
  } catch (error) {
    // 记录失败不能阻断模型调用主流程
    console.warn('[prompt-usage] 写入失败 ' + prompt.id + '@' + prompt.version + '：' + (error as Error).message);
    return null;
  }
}

export function listPromptUsage(limit = 20): PromptUsage[] {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const rows = getDb()
    .prepare('SELECT * FROM prompt_usages ORDER BY id DESC LIMIT ?')
    .all(safeLimit) as PromptUsageRow[];
  return rows.map(toPromptUsage);
}
