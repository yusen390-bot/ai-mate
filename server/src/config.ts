import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_PORT = 3001;
export const DEFAULT_MODEL_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_MODEL_NAME = 'gpt-4o-mini';
export const DEFAULT_MODEL_TIMEOUT_MS = 60000;

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
};

const portSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(65535).default(DEFAULT_PORT),
);

const modelBaseUrlSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .url()
    .refine((value) => /^https?:\/\//i.test(value))
    .default(DEFAULT_MODEL_BASE_URL),
);

const modelNameSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).default(DEFAULT_MODEL_NAME),
);

const timeoutSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().positive().max(2_147_483_647).optional(),
);

const workspaceRootSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().refine((value) => !value.includes('\0')).optional(),
);

const codeLimit = (fallback: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().max(max).default(fallback),
  );

const codeMaxIterationsSchema = codeLimit(12, 50);
const codeMaxRepairAttemptsSchema = codeLimit(2, 10);
const codeMaxFileBytesSchema = codeLimit(262144, 10000000);
const codeMaxFilesSchema = codeLimit(2000, 100000);
const codeMaxOutputBytesSchema = codeLimit(131072, 10000000);
const codeCommandTimeoutSchema = codeLimit(60000, 600000);
const codeAgentTimeoutSchema = codeLimit(120000, 3600000);

const dbFileSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .refine((value) => !value.includes('\0'))
    .default(''),
);

const optionalStringSchema = z.preprocess(emptyToUndefined, z.string().default(''));

/** 启动校验：所有变量均可缺省，但一旦填写就必须格式正确（MODEL_API_KEY 允许留空） */
export const envSchema = z.object({
  PORT: portSchema,
  MODEL_BASE_URL: modelBaseUrlSchema,
  MODEL_API_KEY: optionalStringSchema,
  MODEL_NAME: modelNameSchema,
  MODEL_TIMEOUT_MS: timeoutSchema,
  MODEL_TIMEOUT: timeoutSchema,
  DB_FILE: dbFileSchema,
  WORKSPACE_ROOT: workspaceRootSchema,
  CODE_MAX_ITERATIONS: codeMaxIterationsSchema,
  CODE_MAX_REPAIR_ATTEMPTS: codeMaxRepairAttemptsSchema,
  CODE_MAX_FILE_BYTES: codeMaxFileBytesSchema,
  CODE_MAX_FILES: codeMaxFilesSchema,
  CODE_MAX_OUTPUT_BYTES: codeMaxOutputBytesSchema,
  CODE_COMMAND_TIMEOUT_MS: codeCommandTimeoutSchema,
  CODE_AGENT_TIMEOUT_MS: codeAgentTimeoutSchema,
  APP_PASSWORD: optionalStringSchema,
  GITHUB_TOKEN: optionalStringSchema,
});

export type EnvConfig = z.infer<typeof envSchema>;

const FIELD_HINTS: Record<string, string> = {
  PORT: '必须是 1~65535 的整数（默认 3001）',
  MODEL_BASE_URL: '必须是合法的 http:// 或 https:// 地址（默认 https://api.openai.com/v1）',
  MODEL_API_KEY: '必须是字符串；本地开发可以留空',
  MODEL_NAME: '不能为空（默认 gpt-4o-mini）',
  MODEL_TIMEOUT_MS: '必须是正整数，单位为毫秒（默认 60000）',
  MODEL_TIMEOUT: '必须是正整数，单位为毫秒（兼容别名）',
  DB_FILE: '必须是文件路径、:memory: 或 file: URI，且不能包含空字符',
  APP_PASSWORD: '必须是字符串（可选）',
  GITHUB_TOKEN: '必须是字符串（可选）',
  WORKSPACE_ROOT: '必须是工作区根目录路径（可留空使用 server/workspaces）',
  CODE_MAX_ITERATIONS: '必须是 1~50 的整数（默认 12）',
  CODE_MAX_REPAIR_ATTEMPTS: '必须是 1~10 的整数（默认 2）',
  CODE_MAX_FILE_BYTES: '必须是正整数，单位为字节（默认 262144）',
  CODE_MAX_FILES: '必须是正整数（默认 2000）',
  CODE_MAX_OUTPUT_BYTES: '必须是正整数，单位为字节（默认 131072）',
  CODE_COMMAND_TIMEOUT_MS: '必须是正整数，单位为毫秒（默认 60000）',
  CODE_AGENT_TIMEOUT_MS: '必须是正整数，单位为毫秒（默认 120000）',
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function validateEnv(input: NodeJS.ProcessEnv = process.env): EnvConfig {
  const result = envSchema.safeParse(input);
  if (result.success) return result.data;

  const details = result.error.issues.map((issue) => {
    const field = String(issue.path[0] ?? 'ENV');
    return `  - ${field}: ${FIELD_HINTS[field] ?? issue.message}`;
  });

  throw new ConfigError(
    ['环境变量配置错误：', ...details, '请检查项目根目录 .env（可参考 .env.example）。'].join('\n'),
  );
}

function readEnv(key: string): string {
  return (process.env[key] ?? '').trim();
}

export function getModelTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.MODEL_TIMEOUT_MS ?? '').trim() || (env.MODEL_TIMEOUT ?? '').trim();
  return raw === '' ? DEFAULT_MODEL_TIMEOUT_MS : Number(raw);
}

export function getDbFile(): string {
  const raw = readEnv('DB_FILE');
  if (raw === '') return path.join(here, '..', 'data', 'ai-mate.db');
  if (raw === ':memory:' || raw.startsWith('file:')) return raw;
  return path.resolve(raw);
}

export function getWorkspaceRoot(): string {
  const raw = readEnv('WORKSPACE_ROOT');
  if (raw === '') return path.join(here, '..', 'workspaces');
  return path.resolve(raw);
}

/** 模型配置用 getter 读取：测试里可以临时改环境变量验证失败兜底 */
export const config = {
  get port(): number {
    return Number(readEnv('PORT') || DEFAULT_PORT);
  },
  model: {
    get baseUrl(): string {
      return (readEnv('MODEL_BASE_URL') || DEFAULT_MODEL_BASE_URL).replace(/\/+$/, '');
    },
    get apiKey(): string {
      return process.env.MODEL_API_KEY ?? '';
    },
    get name(): string {
      return readEnv('MODEL_NAME') || DEFAULT_MODEL_NAME;
    },
    get timeoutMs(): number {
      return getModelTimeoutMs();
    },
  },
  code: {
    get workspaceRoot(): string {
      return getWorkspaceRoot();
    },
    get maxIterations(): number {
      return Number(readEnv('CODE_MAX_ITERATIONS') || 12);
    },
    get maxRepairAttempts(): number {
      return Number(readEnv('CODE_MAX_REPAIR_ATTEMPTS') || 2);
    },
    get maxFileBytes(): number {
      return Number(readEnv('CODE_MAX_FILE_BYTES') || 262144);
    },
    get maxFiles(): number {
      return Number(readEnv('CODE_MAX_FILES') || 2000);
    },
    get maxOutputBytes(): number {
      return Number(readEnv('CODE_MAX_OUTPUT_BYTES') || 131072);
    },
    get commandTimeoutMs(): number {
      return Number(readEnv('CODE_COMMAND_TIMEOUT_MS') || 60000);
    },
    get agentTimeoutMs(): number {
      return Number(readEnv('CODE_AGENT_TIMEOUT_MS') || 120000);
    },
  },
};

export function isModelConfigured(): boolean {
  return config.model.apiKey.trim().length > 0;
}
