/**
 * 文件说明：Prompt 注册表：管理 ID/版本、变量校验、模板渲染和显式版本选择。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import type { ZodType } from 'zod';

export type PromptVariables = Record<string, string>;
export type PromptMessageRole = 'system' | 'user';
export type PromptMessage = { role: PromptMessageRole; content: string };

export type PromptDefinition = {
  id: string;
  version: string;
  name: string;
  description: string;
  variables: readonly string[];
  system?: string;
  user: string;
  validate: (input: unknown) => PromptVariables;
};

export type PromptDefinitionInput<T extends PromptVariables> = {
  id: string;
  version: string;
  name: string;
  description: string;
  variables: readonly string[];
  schema: ZodType<T>;
  system?: string;
  user: string;
};

export type PromptTemplateSummary = {
  id: string;
  name: string;
  description: string;
  latestVersion: string;
  versions: string[];
  variables: readonly string[];
};

export type RenderedPrompt = {
  id: string;
  version: string;
  name: string;
  description: string;
  variables: PromptVariables;
  messages: PromptMessage[];
  renderedSummary: string;
};

export class PromptDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptDefinitionError';
  }
}

export class PromptNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptNotFoundError';
  }
}

export type PromptValidationIssue = { path: string; message: string };

export class PromptValidationError extends Error {
  promptId: string;
  promptVersion: string;
  issues: PromptValidationIssue[];

  constructor(promptId: string, promptVersion: string, issues: PromptValidationIssue[]) {
    super('Prompt 变量校验失败：' + promptId + '@' + promptVersion);
    this.name = 'PromptValidationError';
    this.promptId = promptId;
    this.promptVersion = promptVersion;
    this.issues = issues;
  }
}

export class PromptTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptTemplateError';
  }
}

const PROMPT_ID_RE = /^[a-z][a-z0-9._-]*$/;
const PROMPT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const VARIABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TEMPLATE_TOKEN_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function extractTemplateVariables(template: string, promptLabel: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(new RegExp(TEMPLATE_TOKEN_RE))) {
    names.push(match[1]);
  }
  const residual = template.replace(TEMPLATE_TOKEN_RE, '');
  if (residual.includes('{{') || residual.includes('}}')) {
    throw new PromptDefinitionError('Prompt ' + promptLabel + ' 含未闭合或格式错误的模板变量');
  }
  return names;
}

function assertPromptCore(input: {
  id: string;
  version: string;
  name: string;
  description: string;
  variables: readonly string[];
  system?: string;
  user: string;
}): void {
  if (!PROMPT_ID_RE.test(input.id)) {
    throw new PromptDefinitionError('Prompt ID 格式不合法：' + input.id);
  }
  if (!PROMPT_VERSION_RE.test(input.version)) {
    throw new PromptDefinitionError('Prompt ' + input.id + ' 的版本号必须是 semver，例如 1.0.0');
  }
  if (input.name.trim() === '' || input.description.trim() === '') {
    throw new PromptDefinitionError('Prompt ' + input.id + ' 必须提供 name 和 description');
  }
  if (typeof input.user !== 'string' || input.user.trim() === '') {
    throw new PromptDefinitionError('Prompt ' + input.id + ' 必须提供 user 模板');
  }
  if (input.system !== undefined && input.system.trim() === '') {
    throw new PromptDefinitionError('Prompt ' + input.id + ' 的 system 模板不能为空字符串');
  }

  const declared = new Set(input.variables);
  if (declared.size !== input.variables.length) {
    throw new PromptDefinitionError('Prompt ' + input.id + ' 的 variables 不能重复');
  }
  for (const variable of input.variables) {
    if (!VARIABLE_NAME_RE.test(variable)) {
      throw new PromptDefinitionError('Prompt ' + input.id + ' 的变量名不合法：' + variable);
    }
  }

  const promptLabel = input.id + '@' + input.version;
  const used = new Set([
    ...extractTemplateVariables(input.system ?? '', promptLabel),
    ...extractTemplateVariables(input.user, promptLabel),
  ]);
  for (const variable of used) {
    if (!declared.has(variable)) {
      throw new PromptDefinitionError('Prompt ' + promptLabel + ' 使用了未声明的变量：' + variable);
    }
  }
  for (const variable of declared) {
    if (!used.has(variable)) {
      throw new PromptDefinitionError('Prompt ' + promptLabel + ' 声明了未使用的变量：' + variable);
    }
  }
}

export function definePrompt<T extends PromptVariables>(input: PromptDefinitionInput<T>): PromptDefinition {
  assertPromptCore(input);
  return {
    id: input.id,
    version: input.version,
    name: input.name,
    description: input.description,
    variables: [...input.variables],
    system: input.system,
    user: input.user,
    validate(raw: unknown): PromptVariables {
      const parsed = input.schema.safeParse(raw);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => ({
          path: issue.path.join('.') || 'input',
          message: issue.message,
        }));
        throw new PromptValidationError(input.id, input.version, issues);
      }
      const values = parsed.data;
      for (const variable of input.variables) {
        if (typeof values[variable] !== 'string') {
          throw new PromptValidationError(input.id, input.version, [
            { path: variable, message: '模板变量必须是字符串' },
          ]);
        }
      }
      return values;
    },
  };
}

function renderTemplate(template: string, values: PromptVariables, promptLabel: string): string {
  return template.replace(TEMPLATE_TOKEN_RE, (_match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) {
      throw new PromptTemplateError('Prompt ' + promptLabel + ' 缺少模板变量：' + name);
    }
    return values[name];
  });
}

function shorten(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, Math.max(0, maxLength - 3)) + '...';
}

function summarizeMessages(messages: PromptMessage[]): string {
  const parts = messages.map((message) => {
    const flat = message.content.replace(/\s+/g, ' ').trim();
    return message.role + ': ' + shorten(flat, 120);
  });
  return shorten(parts.join(' | '), 240);
}

function parseVersion(version: string): { numbers: number[]; prerelease: string } {
  const [main, prerelease = ''] = version.split('-', 2);
  return { numbers: main.split('.').map(Number), prerelease };
}

function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.prerelease === '' && right.prerelease !== '') return 1;
  if (left.prerelease !== '' && right.prerelease === '') return -1;
  return left.prerelease.localeCompare(right.prerelease);
}

export class PromptRegistry {
  private readonly definitions = new Map<string, PromptDefinition>();

  register(definition: PromptDefinition): void {
    assertPromptCore(definition);
    const key = definition.id + '@' + definition.version;
    if (this.definitions.has(key)) {
      throw new PromptDefinitionError('Prompt 已注册：' + key);
    }
    this.definitions.set(key, { ...definition, variables: [...definition.variables] });
  }

  list(): PromptTemplateSummary[] {
    const groups = new Map<string, PromptDefinition[]>();
    for (const definition of this.definitions.values()) {
      const group = groups.get(definition.id) ?? [];
      group.push(definition);
      groups.set(definition.id, group);
    }

    return [...groups.entries()]
      .map(([id, definitions]) => {
        const sorted = [...definitions].sort((a, b) => compareVersions(b.version, a.version));
        const latest = sorted[0];
        return {
          id,
          name: latest.name,
          description: latest.description,
          latestVersion: latest.version,
          versions: sorted.map((definition) => definition.version),
          variables: latest.variables,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string, version?: string): PromptDefinition {
    if (version) {
      const exact = this.definitions.get(id + '@' + version);
      if (!exact) throw new PromptNotFoundError('找不到 Prompt：' + id + '@' + version);
      return exact;
    }

    const candidates = [...this.definitions.values()]
      .filter((definition) => definition.id === id)
      .sort((a, b) => compareVersions(b.version, a.version));
    if (candidates.length === 0) throw new PromptNotFoundError('找不到 Prompt：' + id);
    return candidates[0];
  }

  render(id: string, variables: unknown, version?: string): RenderedPrompt {
    const definition = this.get(id, version);
    const values = definition.validate(variables);
    const label = definition.id + '@' + definition.version;
    const messages: PromptMessage[] = [];

    if (definition.system !== undefined) {
      messages.push({ role: 'system', content: renderTemplate(definition.system, values, label) });
    }
    messages.push({ role: 'user', content: renderTemplate(definition.user, values, label) });

    return {
      id: definition.id,
      version: definition.version,
      name: definition.name,
      description: definition.description,
      variables: values,
      messages,
      renderedSummary: summarizeMessages(messages),
    };
  }
}
