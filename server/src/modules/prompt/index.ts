/**
 * 文件说明：Prompt 模块统一出口：提供纯渲染、调用记录和注册表导出。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { PROMPT_IDS, promptRegistry } from './definitions.ts';
import type { RenderedPrompt } from './registry.ts';
import { logPromptUsage, recordPromptUsage } from './usage.ts';

export * from './registry.ts';
export { PROMPT_IDS, promptRegistry };
export { listPromptUsage } from './usage.ts';
export type { PromptUsage } from './usage.ts';

export type RenderPromptForCallOptions = {
  version?: string;
  /** false = 只输出日志，不写数据库（默认 true） */
  persist?: boolean;
};

/** 纯渲染：校验变量并返回可直接传给 chatCompletion 的消息 */
export function renderPrompt(id: string, variables: unknown, version?: string): RenderedPrompt {
  return promptRegistry.render(id, variables, version);
}

/** 生产调用入口：渲染 Prompt 并记录调用（默认落库） */
export function renderPromptForCall(
  id: string,
  variables: unknown,
  options: RenderPromptForCallOptions = {},
): RenderedPrompt {
  const rendered = promptRegistry.render(id, variables, options.version);
  if (options.persist === false) {
    logPromptUsage(rendered);
  } else {
    recordPromptUsage(rendered);
  }
  return rendered;
}
