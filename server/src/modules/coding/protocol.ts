/**
 * 文件说明：代码 Agent 动作协议：用 Zod 校验文件工具、固定命令、浏览器检查和 finish 动作。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { z } from 'zod';
import { CODE_COMMAND_IDS } from '../../../../shared/types.ts';
import { browserStepSchema } from '../browser/protocol.ts';

const pathSchema = z.string().trim().min(1, 'path 不能为空').max(500, 'path 过长');
const maxContent = 2_000_000;

export const agentActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list_files'), path: z.string().trim().max(500).default('.') }),
  z.object({ action: z.literal('read_file'), path: pathSchema }),
  z.object({ action: z.literal('search_files'), query: z.string().trim().min(1).max(200), path: z.string().trim().max(500).default('.') }),
  z.object({ action: z.literal('create_file'), path: pathSchema, content: z.string().max(maxContent) }),
  z.object({ action: z.literal('write_file'), path: pathSchema, content: z.string().max(maxContent) }),
  z.object({ action: z.literal('edit_file'), path: pathSchema, oldText: z.string().min(1).max(maxContent), newText: z.string().max(maxContent) }),
  z.object({ action: z.literal('delete_file'), path: pathSchema }),
  z.object({ action: z.literal('run_command'), commandId: z.enum(CODE_COMMAND_IDS) }),
  z.object({ action: z.literal('browser_check'), steps: z.array(browserStepSchema).max(20).default([]) }),
  z.object({ action: z.literal('finish'), summary: z.string().trim().min(1).max(5000) }),
]);

export type AgentAction = z.infer<typeof agentActionSchema>;

export class AgentProtocolError extends Error {
  code = 'AGENT_INVALID_ACTION';
  status = 422;
  details?: unknown;

  constructor(message: string, details?: unknown) {
    super(message);
    this.name = 'AgentProtocolError';
    this.details = details;
  }
}

export function parseAgentAction(text: string): AgentAction {
  const trimmed = text.trim();
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenced ? fenced[1] : trimmed).trim();
    try {
      raw = JSON.parse(candidate);
    } catch {
      const start = candidate.indexOf('{');
      const end = candidate.lastIndexOf('}');
      if (start < 0 || end <= start) {
        throw new AgentProtocolError('模型没有返回合法的 JSON 工具动作', { raw: trimmed.slice(0, 500) });
      }
      try {
        raw = JSON.parse(candidate.slice(start, end + 1));
      } catch {
        throw new AgentProtocolError('模型返回的 JSON 工具动作无法解析', { raw: trimmed.slice(0, 500) });
      }
    }
  }

  const parsed = agentActionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AgentProtocolError('模型动作不符合工具协议', {
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.') || 'action', message: issue.message })),
    });
  }
  return parsed.data;
}

export function actionToArgs(action: AgentAction): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...action };
  delete copy.action;
  return copy;
}

export function describeAction(action: AgentAction): string {
  switch (action.action) {
    case 'list_files':
      return '列出文件 ' + action.path;
    case 'read_file':
      return '读取文件 ' + action.path;
    case 'search_files':
      return '搜索 ' + action.query;
    case 'create_file':
      return '创建文件 ' + action.path;
    case 'write_file':
      return '写入文件 ' + action.path;
    case 'edit_file':
      return '修改文件 ' + action.path;
    case 'delete_file':
      return '删除文件 ' + action.path;
    case 'run_command':
      return '运行命令 ' + action.commandId;
    case 'browser_check':
      return '浏览器验证（' + action.steps.length + ' 步）';
    case 'finish':
      return '提交完成';
  }
}
